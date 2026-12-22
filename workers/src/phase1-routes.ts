// Phase 1 integration wiring.
// Wires #321 cores (social-auth, session-account, mfa) + native app auth
// (POST /api/auth/google, POST /api/auth/apple/native) into the router.
// Country isolation: a new account's home country is the explicit supported
// choice only -- never silently substituted; an existing account keeps its
// home country (mismatch is reported, never switched). Unconfigured
// providers/DB/signing key answer honest 503, never fake success.
import type { Env } from './env.ts';
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import {
  bearerToken, parseSupportedCountry, sha256Hex, normalizeEmail,
  validatePassword, hashPassword, verifyPassword, passwordAuthMode,
  DUMMY_PASSWORD_HASH, normalizePhoneE164, normalizeIdentifier,
  createOtpChallenge, OTP_TTL_MS,
} from './auth.mjs';
import {
  handleSocialAuthRequest, verifyIdToken, normalizeProfile, resolveAccountPlan,
  type SocialProfile, type AccountPlan,
} from './social-auth.mjs';
import {
  createD1Store, authenticate, issueSession, handleRefresh, handleLogout,
  handleLogoutAll, handleListSessions, handleRevokeSession, handleGetMe,
  handleUpdateProfile, handleLinkContact, handleListIdentities,
  handleUnlinkIdentity, handleRequestAccountDeletion,
  presentMe, type SessionAccountDeps, type HandlerResult, type UserRow,
} from './session-account.mjs';
import {
  beginMfaEnrollment, confirmMfaEnrollment, verifyLoginMfa, disableMfa,
  regenerateRecoveryCodes, isMfaEncryptionConfigured, type UserMfaRecord,
  type RecoveryCodeRecord,
} from './mfa.mjs';
import { mfaGateResponse, mfaGateBody, handleMfaLoginVerify } from './mfa-gate.ts';
import { verifyOtpChallenge, maskDestination } from './auth.mjs';

type Body = Record<string, unknown>;
const present = (v: string | undefined): v is string =>
  typeof v === 'string' && v.trim().length > 0;

async function readBody(request: Request): Promise<Body | null> {
  try {
    const text = await request.text();
    if (text.length > 65536) return null;
    const p: unknown = JSON.parse(text);
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Body) : null;
  } catch { return null; }
}
const send = (r: HandlerResult): Response => jsonNoStore(r.body, r.status);
const notConfigured = (): Response =>
  errorJson(503, 'provider_not_configured', 'provider_not_configured');

function deps(env: Env): SessionAccountDeps | null {
  if (!env.DB || !present(env.SESSION_SIGNING_KEY)) return null;
  const db = env.DB;
  return {
    store: createD1Store(db),
    signingKey: env.SESSION_SIGNING_KEY,
    // Link-contact OTP consumption (purpose verify_contact), atomic
    // single-use with the same attempt accounting as login OTP.
    consumeOtpChallenge: async ({ channel, destination, code, purpose, nowMs }) => {
      if (channel !== 'email') return { ok: false, reason: 'provider_not_configured' };
      const row = await db
        .prepare(
          'SELECT id, channel, destination, purpose, code_hash, attempts, max_attempts, expires_at, consumed_at ' +
            'FROM otp_challenges WHERE channel = ? AND destination = ? AND purpose = ? AND consumed_at IS NULL ' +
            'ORDER BY created_at DESC LIMIT 1',
        )
        .bind(channel, destination, purpose)
        .first<{
          id: string; channel: string; destination: string; purpose: string;
          code_hash: string; attempts: number; max_attempts: number;
          expires_at: number; consumed_at: number | null;
        }>();
      const verdict = await verifyOtpChallenge(
        row
          ? {
              channel: row.channel, destination: row.destination,
              codeHash: row.code_hash, attempts: row.attempts,
              maxAttempts: row.max_attempts, expiresAtMs: row.expires_at,
              consumedAtMs: row.consumed_at,
            }
          : null,
        code,
        nowMs,
      );
      if (!verdict.ok || !row) {
        if (row && verdict.attempts > row.attempts) {
          await db
            .prepare(
              'UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ? AND consumed_at IS NULL AND attempts < max_attempts',
            )
            .bind(row.id)
            .run();
        }
        return { ok: false, reason: verdict.reason };
      }
      const consumed = await db
        .prepare('UPDATE otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL')
        .bind(nowMs, row.id)
        .run();
      return consumed.meta.changes === 1
        ? { ok: true }
        : { ok: false, reason: 'consumed' };
    },
  };
}

async function insertIdentity(env: Env, userId: string, profile: SocialProfile): Promise<void> {
  const now = Date.now();
  // Plain INSERT: OR IGNORE masked an identity owned by another user
  // (race) while the caller still issued a session for the wrong account.
  await env.DB!.prepare(
    `INSERT INTO identities
       (id, user_id, provider, provider_subject, email, phone_e164, linked_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
  ).bind(crypto.randomUUID(), userId, profile.provider, profile.subject,
    profile.email, now, now).run();
}

async function createSocialUser(env: Env, plan: AccountPlan): Promise<UserRow> {
  if (plan.action !== 'create_user') throw new Error('bad_plan');
  const now = Date.now();
  const user = {
    id: crypto.randomUUID(), country_code: plan.homeCountry,
    display_name: plan.profile.name ?? '', email: plan.email,
    phone_e164: null, locale: 'ar', role: 'user', status: 'active',
    email_verified_at: plan.emailVerified ? now : null,
    phone_verified_at: null, presence_visibility: 'everyone',
    created_at: now, updated_at: now, deleted_at: null,
  } as UserRow;
  const seeded = await env.DB!.prepare(
    'SELECT code FROM countries WHERE code = ? AND is_active = 1',
  ).bind(plan.homeCountry).first();
  if (!seeded) throw new Error('country_not_configured');
  await env.DB!.prepare(
    `INSERT INTO users (id, country_code, display_name, email, phone_e164,
       locale, role, status, email_verified_at, phone_verified_at,
       last_seen_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, 'ar', 'user', 'active', ?, NULL, ?, ?, ?)`,
  ).bind(user.id, user.country_code, user.display_name, user.email,
    user.email_verified_at, now, now, now).run();
  await insertIdentity(env, user.id, plan.profile);
  return user;
}

function socialDeps(env: Env, d: SessionAccountDeps) {
  return {
    findIdentityUser: async (provider: SocialProfile['provider'], subject: string) => {
      const idn = await d.store.getIdentityByProviderSubject(provider, subject);
      return idn ? d.store.getUserById(idn.user_id) : null;
    },
    findUserByEmail: (email: string) => d.store.findUserByEmail(email),
    linkIdentity: (userId: string, profile: SocialProfile) =>
      insertIdentity(env, userId, profile),
    createUser: (plan: AccountPlan) => createSocialUser(env, plan),
    issueSession: async (user: { id: string } | null) => {
      if (!user) return null;
      const full = await d.store.getUserById(user.id);
      if (!full || full.status !== 'active') return null;
      const gate = await mfaGateBody(env, env.DB!, full);
      if (gate) return gate;
      const issued = await issueSession(d, { user: full, nowMs: Date.now() });
      return { ...issued, user: { id: full.id, country_code: full.country_code,
        display_name: full.display_name, email: full.email, role: full.role } };
    },
  };
}

// Native app sign-in: client sends provider identity token; we verify it
// against provider JWKS (aud = web client id or native ids), then the same
// account plan as web OAuth. Apple replay: one-time token hash claim.
async function handleNative(
  request: Request, env: Env, provider: 'google' | 'apple',
): Promise<Response> {
  const d = deps(env);
  if (!d) return notConfigured();
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const tokenRaw = provider === 'google'
    ? (body.id_token ?? body.credential ?? body.identity_token)
    : body.identity_token;
  if (typeof tokenRaw !== 'string' || !tokenRaw.trim()) {
    return errorJson(400, 'identity_token_required', 'identity_token_required');
  }
  const audiences = provider === 'google'
    ? [env.GOOGLE_CLIENT_ID, ...(env.GOOGLE_NATIVE_CLIENT_IDS ?? '').split(',')]
    : [env.APPLE_CLIENT_ID, ...(env.APPLE_BUNDLE_ID ?? '').split(',')];
  const auds = audiences.map((a) => a?.trim()).filter((a): a is string => !!a);
  if (!auds.length) return notConfigured();
  const countryRaw = body.country ?? body.country_code;
  const requestedCountry = countryRaw == null ? null : parseSupportedCountry(countryRaw);
  if (countryRaw != null && requestedCountry === null) {
    return errorJson(400, 'country_unsupported', 'country_unsupported');
  }
  let claims: Record<string, unknown> | null = null;
  for (const aud of auds) {
    const v = await verifyIdToken({ provider, idToken: tokenRaw.trim(),
      clientId: aud, nonce: typeof body.nonce === 'string' ? body.nonce : null,
      nowMs: Date.now() });
    if (v.ok) { claims = v.claims; break; }
  }
  if (!claims) return errorJson(401, 'invalid_identity_token', 'invalid_identity_token');
  const profile = normalizeProfile(provider, claims,
    provider === 'apple' && typeof body.full_name === 'string'
      ? { appleUser: { name: { firstName: body.full_name } } }
      : undefined);
  if (!profile) return errorJson(401, 'invalid_identity_token', 'invalid_identity_token');
  if (provider === 'apple' && typeof body.user_id === 'string' &&
      body.user_id !== profile.subject) {
    return errorJson(401, 'user_mismatch', 'user_mismatch');
  }
  const sd = socialDeps(env, d);
  const identityUser = await sd.findIdentityUser(provider, profile.subject);
  const emailUser = !identityUser && profile.email && profile.emailVerified
    ? await sd.findUserByEmail(profile.email) : null;
  const plan = resolveAccountPlan({ profile, identityUser, emailUser, requestedCountry });
  if (plan.action === 'needs_country') {
    return errorJson(400, 'country_required', 'country_required',
      { supported_countries: plan.supportedCountries });
  }
  if (plan.action === 'conflict' || plan.action === 'reject') {
    return errorJson(409, plan.code, plan.code);
  }
  {
    // One-time replay claim for BOTH providers: a stolen native
    // id_token must not be replayable until its exp (~1h).
    const hash = await sha256Hex(provider + '-native:' + tokenRaw.trim());
    try {
      await env.DB!.prepare(
        `INSERT INTO native_token_replays (token_hash, provider, subject, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(hash, provider, profile.subject, Date.now() + 24 * 60 * 60 * 1000,
        Date.now()).run();
    } catch { return errorJson(401, 'token_already_used', 'token_already_used'); }
  }
  let user: UserRow | null = null;
  if (plan.action === 'create_user') user = await createSocialUser(env, plan);
  else {
    user = await d.store.getUserById(plan.userId);
    if (plan.action === 'link_and_login') await insertIdentity(env, plan.userId, profile);
  }
  if (!user || user.status !== 'active') {
    return errorJson(403, 'account_not_active', 'account_not_active');
  }
  const gate = await mfaGateResponse(env, env.DB!, user);
  if (gate) return gate;
  const issued = await issueSession(d, { user, nowMs: Date.now(),
    ...(provider === 'apple' ? { platform: 'ios' } : {}) });
  return jsonNoStore({ ...issued, token: issued.access_token,
    country_mismatch: plan.action === 'login' ? plan.countryMismatch : false,
    user: { id: user.id, country_code: user.country_code,
      display_name: user.display_name, email: user.email,
      phone_e164: user.phone_e164, role: user.role, status: user.status } });
}

interface MfaRow {
  user_id: string; secret_encrypted: string; enabled_at: number | null;
  last_counter: number | null; failed_attempts: number;
  locked_until: number | null; created_at: number; updated_at: number;
}
const toRecord = (r: MfaRow): UserMfaRecord => r;

async function handleMfa(
  request: Request, env: Env,
  auth: { user: UserRow }, action: string,
): Promise<Response> {
  if (!isMfaEncryptionConfigured(env.MFA_ENCRYPTION_KEY)) return notConfigured();
  const db = env.DB!;
  const now = Date.now();
  const row = await db.prepare('SELECT * FROM user_mfa WHERE user_id = ?')
    .bind(auth.user.id).first<MfaRow>();
  const record = row ? toRecord(row) : null;
  if (action === 'status') {
    return jsonNoStore({ enabled: !!row?.enabled_at,
      pending: !!row && !row.enabled_at });
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  if (action === 'enroll') {
    const r = await beginMfaEnrollment({ userId: auth.user.id,
      accountLabel: auth.user.email ?? auth.user.id,
      encryptionKey: env.MFA_ENCRYPTION_KEY, nowMs: now,
      ...(env.MFA_ISSUER ? { issuer: env.MFA_ISSUER } : {}),
      existingRecord: record });
    if (!r.ok || !r.record) return errorJson(r.status, r.reason, r.reason);
    const enrolled = await db.prepare(
      `INSERT INTO user_mfa (user_id, secret_encrypted, enabled_at,
         last_counter, failed_attempts, locked_until, created_at, updated_at)
       VALUES (?, ?, NULL, NULL, 0, NULL, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET secret_encrypted = excluded.secret_encrypted,
         enabled_at = NULL, last_counter = NULL, failed_attempts = 0,
         locked_until = NULL, created_at = excluded.created_at,
         updated_at = excluded.updated_at WHERE user_mfa.enabled_at IS NULL`,
    ).bind(auth.user.id, r.record.secret_encrypted, now, now).run();
    if (enrolled.meta.changes !== 1) {
      // Lost a race with an active enrollment: the secret just shown was
      // NOT stored; saying otherwise strands the user on a dead secret.
      return errorJson(409, 'already_enabled', 'already_enabled');
    }
    return jsonNoStore({ secret: r.secretBase32, otpauth_uri: r.otpauthUri });
  }
  const recovery = (await db.prepare(
    `SELECT id, user_id, code_hash, used_at, created_at
       FROM mfa_recovery_codes WHERE user_id = ?`,
  ).bind(auth.user.id).all<RecoveryCodeRecord>()).results;
  if (action === 'enroll/verify') {
    const r = await confirmMfaEnrollment({ record, code: body.code,
      encryptionKey: env.MFA_ENCRYPTION_KEY, nowMs: now });
    if (!r.ok) {
      if (r.record) {
        await db.prepare(
          'UPDATE user_mfa SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE user_id = ? AND enabled_at IS NULL',
        ).bind(r.record.failed_attempts, r.record.locked_until, now, auth.user.id).run();
      }
      return errorJson(r.status === 423 ? 423 : 400, r.reason, r.reason);
    }
    const upd = await db.prepare(
      `UPDATE user_mfa SET enabled_at = ?, last_counter = ?, failed_attempts = 0,
         locked_until = NULL, updated_at = ?
       WHERE user_id = ? AND enabled_at IS NULL`,
    ).bind(now, r.counter ?? null, now, auth.user.id).run();
    if (upd.meta.changes !== 1) return errorJson(409, 'already_enabled', 'already_enabled');
    // Replace, never accumulate: recovery codes from a previous
    // enrollment must not survive re-enrollment.
    await db.batch([
      db.prepare('DELETE FROM mfa_recovery_codes WHERE user_id = ?').bind(auth.user.id),
      ...(r.recoveryRecords ?? []).map((c) => db.prepare(
        `INSERT INTO mfa_recovery_codes
           (id, user_id, code_hash, used_at, created_at) VALUES (?, ?, ?, NULL, ?)`,
      ).bind(c.id, auth.user.id, c.code_hash, now)),
    ]);
    return jsonNoStore({ enabled: true, recovery_codes: r.recoveryCodes ?? [] });
  }
  if (action === 'disable' || action === 'recovery-codes') {
    const r = action === 'disable'
      ? await disableMfa({ record, recoveryRecords: recovery, code: body.code,
          encryptionKey: env.MFA_ENCRYPTION_KEY, nowMs: now })
      : await verifyLoginMfa({ record, recoveryRecords: recovery, code: body.code,
          encryptionKey: env.MFA_ENCRYPTION_KEY, nowMs: now });
    if (!r.ok) {
      if (r.record) {
        await db.prepare(
          'UPDATE user_mfa SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE user_id = ?',
        ).bind(r.record.failed_attempts, r.record.locked_until, now, auth.user.id).run();
      }
      return errorJson(r.status === 423 ? 423 : 400, r.reason, r.reason);
    }
    if (r.method === 'totp' && typeof r.counter === 'number') {
      const adv = await db.prepare(
        `UPDATE user_mfa SET last_counter = ?, failed_attempts = 0,
           locked_until = NULL, updated_at = ?
         WHERE user_id = ? AND (last_counter IS NULL OR last_counter < ?)`,
      ).bind(r.counter, now, auth.user.id, r.counter).run();
      if (adv.meta.changes !== 1) return errorJson(400, 'code_replayed', 'code_replayed');
    }
    if (r.method === 'recovery' && r.recoveryRecordId) {
      const used = await db.prepare(
        `UPDATE mfa_recovery_codes SET used_at = ?
         WHERE id = ? AND user_id = ? AND used_at IS NULL`,
      ).bind(now, r.recoveryRecordId, auth.user.id).run();
      if (used.meta.changes !== 1) return errorJson(400, 'code_replayed', 'code_replayed');
    }
    if (action === 'disable') {
      await db.batch([
        db.prepare('DELETE FROM mfa_recovery_codes WHERE user_id = ?').bind(auth.user.id),
        db.prepare('DELETE FROM user_mfa WHERE user_id = ?').bind(auth.user.id),
      ]);
      return jsonNoStore({ enabled: false });
    }
    const regen = await regenerateRecoveryCodes({ userId: auth.user.id,
      nowMs: now, previousRecords: recovery });
    const records = regen.records;
    const codes = regen.codes;
    await db.batch([
      db.prepare('DELETE FROM mfa_recovery_codes WHERE user_id = ?').bind(auth.user.id),
      ...records.map((c) => db.prepare(
        `INSERT INTO mfa_recovery_codes (id, user_id, code_hash, used_at, created_at)
         VALUES (?, ?, ?, NULL, ?)`,
      ).bind(c.id, auth.user.id, c.code_hash, now)),
    ]);
    return jsonNoStore({ recovery_codes: codes });
  }
  return errorJson(404, 'not_found', 'not_found');
}


// --- Legacy auth contract routes (gap-fix 2026-12-22) ----------------------
// login/register/forgot/reset/verify-email/resend/phone-verification/me-stats/
// request-account-deletion + users/me/kyc. Password OPTIONAL: register
// without one is directed to OTP/social, never forced. Email tokens are
// stored hashed only; sending is honest (verification_sent=false when the
// email provider is unconfigured, token still redeemable via link).
async function sendAuthEmail(env: Env, to: string, subject: string, text: string): Promise<boolean> {
  const key = env.RESEND_API_KEY ?? env.EMAIL_API_KEY;
  if (!present(key) || !present(env.EMAIL_OTP_FROM)) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_OTP_FROM, to: [to], subject, text }),
    });
    return res.ok;
  } catch { return false; }
}
// --- Group A hardening (2026-12-22) ---------------------------------------
// Rate events store hashed keys only. Password mode gate: default
// otp_only (Workers Free CPU) answers an honest 503 with OTP/social
// alternatives; local_pbkdf2 needs Paid CPU; external delegates to
// PASSWORD_VERIFIER_URL (POST {action,email,password} + bearer key,
// expects {ok:boolean}). No weak hashing in any mode.
const DIAL_CODES: Record<string, string> = {
  SA: '966', AE: '971', KW: '965', QA: '974', BH: '973', OM: '968', EG: '20',
};
async function rateCount(env: Env, kind: string, keyHash: string, windowMs: number): Promise<number> {
  const row = await env.DB!.prepare(
    'SELECT COUNT(*) AS n FROM auth_rate_events WHERE kind = ? AND key_hash = ? AND created_at > ?',
  ).bind(kind, keyHash, Date.now() - windowMs).first<{ n: number }>()
    .catch(() => null);
  return row?.n ?? 0;
}
async function rateRecord(env: Env, kind: string, keyHash: string, country: string | null): Promise<void> {
  await env.DB!.prepare(
    'INSERT INTO auth_rate_events (id,kind,key_hash,country_code,created_at) VALUES (?,?,?,?,?)',
  ).bind(crypto.randomUUID(), kind, keyHash, country, Date.now()).run().catch(() => null);
}
async function ipKeyHash(request: Request, env: Env): Promise<string> {
  const ip = request.headers.get('cf-connecting-ip') ?? 'no-ip';
  return sha256Hex('ip:' + (env.SESSION_SIGNING_KEY ?? '') + ':' + ip);
}
function passwordModeGate(env: Env): Response | null {
  if (passwordAuthMode(env as unknown as Record<string, string | undefined>) !== 'otp_only') return null;
  return errorJson(503, 'password_auth_not_enabled', 'password_auth_not_enabled',
    { alternatives: ['email_otp', 'telegram_otp', 'social'],
      note: 'Password is optional; enable PASSWORD_AUTH_MODE=local_pbkdf2 (Paid) or external verifier.' });
}
async function externalPassword(env: Env, action: string, email: string, password: string): Promise<boolean | null> {
  if (!present(env.PASSWORD_VERIFIER_URL) || !present(env.PASSWORD_VERIFIER_KEY)) return null;
  try {
    const res = await fetch(env.PASSWORD_VERIFIER_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.PASSWORD_VERIFIER_KEY}`,
        'content-type': 'application/json' },
      body: JSON.stringify({ action, email, password }),
    });
    if (!res.ok) return null;
    const body = await res.json() as { ok?: unknown };
    return body.ok === true;
  } catch { return null; }
}
async function mintAuthToken(env: Env, userId: string, purpose: string): Promise<string> {
  const token = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  const now = Date.now();
  await env.DB!.prepare(
    'UPDATE auth_tokens SET consumed_at = ? WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL',
  ).bind(now, userId, purpose).run();
  await env.DB!.prepare(
    'INSERT INTO auth_tokens (id,user_id,purpose,token_hash,expires_at,consumed_at,created_at) VALUES (?,?,?,?,?,NULL,?)',
  ).bind(crypto.randomUUID(), userId, purpose, await sha256Hex(token), now + 3600000, now).run();
  return token;
}
async function consumeAuthToken(env: Env, token: unknown, purpose: string): Promise<string | null> {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null;
  const row = await env.DB!.prepare(
    'SELECT id,user_id FROM auth_tokens WHERE token_hash = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ?',
  ).bind(await sha256Hex(token), purpose, Date.now()).first<{ id: string; user_id: string }>();
  if (!row) return null;
  const used = await env.DB!.prepare(
    'UPDATE auth_tokens SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
  ).bind(Date.now(), row.id).run();
  return used.meta.changes === 1 ? row.user_id : null;
}
async function issueForUser(env: Env, d: SessionAccountDeps, user: UserRow): Promise<Response> {
  const gate = await mfaGateBody(env, env.DB!, user);
  if (gate) return jsonNoStore(gate, 200);
  const issued = await issueSession(d, { user, nowMs: Date.now() });
  return jsonNoStore({ ...issued, user: presentMe(user) }, 200);
}
async function handleLegacyAuth(request: Request, env: Env, path: string, method: string): Promise<Response | null> {
  const legacy = ['/api/auth/login','/api/auth/register','/api/auth/forgot-password',
    '/api/auth/reset-password','/api/auth/verify-email','/api/auth/resend-verification'];
  if (!legacy.includes(path)) return null;
  if (path === '/api/auth/verify-email') {
    if (method !== 'GET' && method !== 'POST') return methodNotAllowed(['GET', 'POST']);
    const d = deps(env); if (!d) return notConfigured();
    const tokenRaw = method === 'GET'
      ? new URL(request.url).searchParams.get('token')
      : (await readBody(request))?.token;
    const userId = await consumeAuthToken(env, tokenRaw, 'verify_email');
    if (!userId) return errorJson(400, 'invalid_token', 'invalid_token');
    await env.DB!.prepare('UPDATE users SET email_verified_at = ?, updated_at = ? WHERE id = ?')
      .bind(Date.now(), Date.now(), userId).run();
    return jsonNoStore({ success: true, email_verified: true });
  }
  if (method !== 'POST') return methodNotAllowed(['POST']);
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const d = deps(env); if (!d) return notConfigured();
  const db = env.DB!;
  if (path === '/api/auth/reset-password') {
    const gate = passwordModeGate(env); if (gate) return gate;
    const pw = body.new_password ?? body.password;
    const bad = validatePassword(pw);
    if (bad) return errorJson(400, bad, bad);
    // Hash BEFORE consuming the single-use token: a hashing failure must
    // not burn the token and strand the account.
    const mode = passwordAuthMode(env as unknown as Record<string, string | undefined>);
    const hash = mode === 'local_pbkdf2' ? await hashPassword(pw as string) : null;
    const userId = await consumeAuthToken(env, body.token, 'reset_password');
    if (!userId) return errorJson(400, 'invalid_token', 'invalid_token');
    const now = Date.now();
    if (mode === 'external') {
      const owner = await db.prepare('SELECT email FROM users WHERE id = ?')
        .bind(userId).first<{ email: string | null }>();
      const okExt = owner?.email
        ? await externalPassword(env, 'reset', owner.email, pw as string) : null;
      if (okExt !== true) return errorJson(503, 'provider_not_configured', 'provider_not_configured');
    } else {
      // Replace every password identity of the user (legacy rows may key
      // provider_subject by email): exactly one survives, subject=user id.
      await db.batch([
        db.prepare("DELETE FROM identities WHERE provider = 'password' AND user_id = ?").bind(userId),
        db.prepare(
          `INSERT INTO identities (id,user_id,provider,provider_subject,password_hash,password_algo,linked_at,last_used_at)
           VALUES (?,?, 'password', ?, ?, 'pbkdf2-sha256', ?, ?)`,
        ).bind(crypto.randomUUID(), userId, userId, hash, now, now),
      ]);
    }
    await db.batch([
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
        .bind(now, userId),
      db.prepare("UPDATE auth_tokens SET consumed_at = ? WHERE user_id = ? AND purpose = 'reset_password' AND consumed_at IS NULL")
        .bind(now, userId),
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(userId),
    ]).catch(() => null);
    return jsonNoStore({ success: true, message: 'password_reset' });
  }
  const email = normalizeEmail(body.email);
  if (!email) return errorJson(400, 'invalid_email', 'invalid_email');
  if (path === '/api/auth/forgot-password' || path === '/api/auth/resend-verification') {
    const kind = path.endsWith('forgot-password') ? 'forgot' : 'resend';
    const keyHash = await sha256Hex(kind + ':' + email);
    const ipHash = await ipKeyHash(request, env);
    if (await rateCount(env, kind, keyHash, 3600000) >= 3 ||
        await rateCount(env, kind, ipHash, 3600000) >= 20) {
      return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 3600 });
    }
    await rateRecord(env, kind, keyHash, null);
    await rateRecord(env, kind, ipHash, null);
    const user = await d.store.findUserByEmail(email);
    if (user && user.status === 'active') {
      const purpose = path.endsWith('forgot-password') ? 'reset_password' : 'verify_email';
      const recent = await db.prepare(
        'SELECT COUNT(*) AS n FROM auth_tokens WHERE user_id = ? AND purpose = ? AND created_at > ?',
      ).bind(user.id, purpose, Date.now() - 3600000).first<{ n: number }>();
      if ((recent?.n ?? 0) < 3 && (purpose === 'reset_password' || user.email_verified_at == null)) {
        const token = await mintAuthToken(env, user.id, purpose);
        const base = (env.PUBLIC_SITE_URL ?? '').replace(/\/$/, '');
        await sendAuthEmail(env, email, 'Alhrajplus',
          `${base}${purpose === 'reset_password' ? '/reset-password' : '/api/auth/verify-email'}?token=${token}`);
      }
    }
    // Generic answer either way: no account enumeration (send success
    // is never reported -- it would reveal the account exists).
    return jsonNoStore({ success: true, message: 'if_account_exists_email_sent' });
  }
  if (path === '/api/auth/register') {
    if (body.password === undefined || body.password === null || body.password === '') {
      return errorJson(422, 'password_optional_use_otp', 'password_optional_use_otp',
        { alternatives: ['email_otp', 'telegram_otp', 'social'] });
    }
    const gate = passwordModeGate(env); if (gate) return gate;
    const bad = validatePassword(body.password);
    if (bad) return errorJson(400, bad, bad);
    const regIp = await ipKeyHash(request, env);
    if (await rateCount(env, 'register', regIp, 3600000) >= 10) {
      return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 3600 });
    }
    await rateRecord(env, 'register', regIp, null);
    const countryRaw = body.country ?? body.country_code;
    const country = countryRaw == null ? null : parseSupportedCountry(countryRaw);
    if (!country) return errorJson(400, 'country_required', 'country_required');
    const seeded = await db.prepare('SELECT code FROM countries WHERE code = ? AND is_active = 1')
      .bind(country).first();
    if (!seeded) return errorJson(503, 'country_not_configured', 'country_not_configured', { country });
    if (await d.store.findUserByEmail(email)) {
      return errorJson(409, 'email_already_registered', 'email_already_registered');
    }
    // Phone optional in the OTP era; when given it must belong to the
    // chosen country (dial-code prefix), never silently re-homed.
    let phoneE164: string | null = null;
    if (typeof body.phone === 'string' && body.phone.trim()) {
      phoneE164 = normalizePhoneE164(body.phone, DIAL_CODES[country]);
      if (!phoneE164 || !phoneE164.startsWith('+' + DIAL_CODES[country])) {
        return errorJson(400, 'phone_country_mismatch', 'phone_country_mismatch');
      }
      const phoneOwner = await db.prepare(
        'SELECT id FROM users WHERE phone_e164 = ? AND deleted_at IS NULL',
      ).bind(phoneE164).first();
      if (phoneOwner) return errorJson(409, 'phone_already_registered', 'phone_already_registered');
    }
    const mode = passwordAuthMode(env as unknown as Record<string, string | undefined>);
    if (mode === 'external') {
      const okExt = await externalPassword(env, 'register', email, body.password as string);
      if (okExt !== true) return errorJson(503, 'provider_not_configured', 'provider_not_configured');
    }
    const pwHash = mode === 'local_pbkdf2'
      ? await hashPassword(body.password as string) : null;
    const now = Date.now();
    const user = {
      id: crypto.randomUUID(), country_code: country,
      display_name: typeof body.name === 'string' ? body.name.slice(0, 80)
        : typeof body.display_name === 'string' ? body.display_name.slice(0, 80) : '',
      email, phone_e164: phoneE164, locale: 'ar', role: 'user', status: 'active',
      email_verified_at: null, phone_verified_at: null,
      presence_visibility: 'everyone', created_at: now, updated_at: now, deleted_at: null,
    } as UserRow;
    try {
      // User + identity in one batch: no orphan account if identity fails.
      await db.batch([
        db.prepare(
          `INSERT INTO users (id,country_code,display_name,email,phone_e164,locale,role,status,
             email_verified_at,phone_verified_at,last_seen_at,created_at,updated_at)
           VALUES (?,?,?,?,?,'ar','user','active',NULL,NULL,?,?,?)`,
        ).bind(user.id, country, user.display_name, email, phoneE164, now, now, now),
        db.prepare(
          `INSERT INTO identities (id,user_id,provider,provider_subject,email,password_hash,password_algo,linked_at,last_used_at)
           VALUES (?,?, 'password', ?, ?, ?, ?, ?, ?)`,
        ).bind(crypto.randomUUID(), user.id, user.id, email, pwHash,
          mode === 'local_pbkdf2' ? 'pbkdf2-sha256' : 'external', now, now),
      ]);
    } catch { return errorJson(409, 'email_already_registered', 'email_already_registered'); }
    const token = await mintAuthToken(env, user.id, 'verify_email');
    const base = (env.PUBLIC_SITE_URL ?? '').replace(/\/$/, '');
    const sent = await sendAuthEmail(env, email, 'Alhrajplus',
      `${base}/api/auth/verify-email?token=${token}`);
    const res = await issueForUser(env, d, user);
    const payload = await res.json() as Record<string, unknown>;
    return jsonNoStore({ ...payload, verification_sent: sent }, res.status);
  }
  // login (legacy lockout: 5 failures / 15 min per account + per IP)
  const gate = passwordModeGate(env); if (gate) return gate;
  const idHash = await sha256Hex('login:' + email);
  const ipHash = await ipKeyHash(request, env);
  if (await rateCount(env, 'login_fail', idHash, 900000) >= 5 ||
      await rateCount(env, 'login_fail', ipHash, 900000) >= 20) {
    return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 900 });
  }
  const user = await d.store.findUserByEmail(email);
  const identity = user ? await db.prepare(
    "SELECT password_hash FROM identities WHERE provider = 'password' AND user_id = ?",
  ).bind(user.id).first<{ password_hash: string | null }>() : null;
  const mode = passwordAuthMode(env as unknown as Record<string, string | undefined>);
  let ok = false;
  if (mode === 'external') {
    ok = (await externalPassword(env, 'login', email,
      typeof body.password === 'string' ? body.password : '')) === true;
  } else {
    // Dummy verify for unknown / passwordless accounts: same cost and
    // same generic error, no enumeration by timing or shape.
    ok = await verifyPassword(body.password,
      identity?.password_hash ?? DUMMY_PASSWORD_HASH) && !!identity?.password_hash;
  }
  if (!user || !ok || user.status !== 'active' || user.deleted_at != null) {
    await rateRecord(env, 'login_fail', idHash, user?.country_code ?? null);
    await rateRecord(env, 'login_fail', ipHash, null);
    return errorJson(401, 'invalid_credentials', 'invalid_credentials');
  }
  await db.prepare(
    "DELETE FROM auth_rate_events WHERE kind = 'login_fail' AND key_hash = ?",
  ).bind(idHash).run().catch(() => null);
  return issueForUser(env, d, user);
}

// Phone verification without SMS (owner decision: no Twilio): an OTP is
// sent to a channel the account already controls -- linked Telegram or
// verified email (or an explicit channel+identifier in the body) -- and
// confirming it claims the phone for the account's own country only.
async function sendOtpText(env: Env, channel: string, destination: string, code: string): Promise<boolean> {
  const text = 'Your Alhrajplus verification code is ' + code +
    '. It expires in ' + Math.round(OTP_TTL_MS / 60000) + ' minutes.';
  if (channel === 'email') return sendAuthEmail(env, destination, 'Alhrajplus code', text);
  if (!present(env.TELEGRAM_BOT_TOKEN)) return false;
  try {
    const res = await fetch(
      'https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage',
      { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: destination, text }) });
    return res.ok;
  } catch { return false; }
}
async function handlePhoneVerification(
  request: Request, env: Env, auth: { user: UserRow }, action: string,
): Promise<Response> {
  const db = env.DB!;
  const user = auth.user;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const requested = body.country_code ?? body.country;
  if (requested != null && parseSupportedCountry(requested) !== user.country_code) {
    return errorJson(409, 'country_mismatch', 'country_mismatch',
      { account_country: user.country_code });
  }
  const phone = typeof body.phone === 'string'
    ? normalizePhoneE164(body.phone, DIAL_CODES[user.country_code]) : null;
  if (!phone || !phone.startsWith('+' + DIAL_CODES[user.country_code])) {
    return errorJson(400, 'phone_country_mismatch', 'phone_country_mismatch');
  }
  if (action === 'start') {
    const keyHash = await sha256Hex('phone_start:' + user.id);
    if (await rateCount(env, 'phone_start', keyHash, 900000) >= 3) {
      return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 900 });
    }
    // Destination: explicit channel+identifier, else linked telegram,
    // else verified email. No channel = honest 422, never a fake send.
    let channel: 'telegram' | 'email' | null = body.channel === 'telegram' || body.channel === 'email'
      ? body.channel : null;
    let destination = channel
      ? normalizeIdentifier(channel, body.identifier) : null;
    if (!channel || !destination) {
      const tg = await db.prepare(
        "SELECT provider_subject FROM identities WHERE provider = 'telegram_otp' AND user_id = ?",
      ).bind(user.id).first<{ provider_subject: string }>();
      if (tg) { channel = 'telegram'; destination = tg.provider_subject; }
      else if (user.email && user.email_verified_at != null) {
        channel = 'email'; destination = user.email;
      }
    }
    if (!channel || !destination) {
      return errorJson(422, 'otp_channel_required', 'otp_channel_required',
        { alternatives: ['telegram_otp', 'email_otp'],
          note: 'No SMS: link Telegram or verify email first, or pass channel+identifier.' });
    }
    const owner = await db.prepare(
      'SELECT id FROM users WHERE phone_e164 = ? AND deleted_at IS NULL AND id <> ?',
    ).bind(phone, user.id).first();
    if (owner) return errorJson(409, 'phone_already_registered', 'phone_already_registered');
    const now = Date.now();
    const challenge = await createOtpChallenge(
      { channel, destination, nowMs: now, purpose: 'verify_contact' });
    await db.batch([
      db.prepare(
        'UPDATE otp_challenges SET consumed_at = ? WHERE channel = ? AND destination = ? AND purpose = ? AND consumed_at IS NULL',
      ).bind(now, channel, destination, 'verify_contact'),
      db.prepare(
        `INSERT INTO otp_challenges (id,channel,destination,code_hash,purpose,attempts,max_attempts,expires_at,consumed_at,ip_hash,created_at)
         VALUES (?,?,?,?,?,0,?,?,NULL,?,?)`,
      ).bind(challenge.id, channel, destination, challenge.codeHash,
        'verify_contact', challenge.maxAttempts, challenge.expiresAtMs,
        await ipKeyHash(request, env), now),
      db.prepare('DELETE FROM phone_verifications WHERE user_id = ?').bind(user.id),
      db.prepare(
        `INSERT INTO phone_verifications (id,user_id,country_code,phone_e164,channel,destination,challenge_id,expires_at,created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      ).bind(crypto.randomUUID(), user.id, user.country_code, phone,
        channel, destination, challenge.id, challenge.expiresAtMs, now),
    ]);
    const sent = await sendOtpText(env, channel, destination, challenge.code);
    if (!sent) {
      await db.batch([
        db.prepare('UPDATE otp_challenges SET consumed_at = ? WHERE id = ?')
          .bind(Date.now(), challenge.id),
        db.prepare('DELETE FROM phone_verifications WHERE user_id = ?').bind(user.id),
      ]).catch(() => null);
      return errorJson(502, 'provider_send_failed', 'provider_send_failed', { channel });
    }
    await rateRecord(env, 'phone_start', keyHash, user.country_code);
    return jsonNoStore({
      sent: true, channel,
      destination_masked: maskDestination(channel, destination),
      phone_last4: phone.slice(-4),
      expires_in: Math.round(OTP_TTL_MS / 1000),
    });
  }
  // confirm
  const pending = await db.prepare(
    'SELECT * FROM phone_verifications WHERE user_id = ? AND phone_e164 = ? AND country_code = ?',
  ).bind(user.id, phone, user.country_code).first<{
    id: string; channel: string; destination: string;
    challenge_id: string; expires_at: number;
  }>();
  if (!pending || pending.expires_at <= Date.now()) {
    return errorJson(400, 'invalid_code', 'invalid_code');
  }
  const row = await db.prepare(
    'SELECT id,channel,destination,purpose,code_hash,attempts,max_attempts,expires_at,consumed_at FROM otp_challenges WHERE id = ?',
  ).bind(pending.challenge_id).first<{
    id: string; channel: string; destination: string; purpose: string;
    code_hash: string; attempts: number; max_attempts: number;
    expires_at: number; consumed_at: number | null;
  }>();
  const verdict = await verifyOtpChallenge(
    row ? { channel: row.channel, destination: row.destination,
      codeHash: row.code_hash, attempts: row.attempts,
      maxAttempts: row.max_attempts, expiresAtMs: row.expires_at,
      consumedAtMs: row.consumed_at } : null,
    body.code, Date.now());
  if (!verdict.ok || !row) {
    if (row && verdict.attempts > row.attempts) {
      await db.prepare(
        'UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ? AND consumed_at IS NULL AND attempts < max_attempts',
      ).bind(row.id).run();
    }
    return errorJson(400, 'invalid_code', 'invalid_code',
      { attempts_remaining: verdict.attemptsRemaining });
  }
  const consumed = await db.prepare(
    'UPDATE otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
  ).bind(Date.now(), row.id).run();
  if (consumed.meta.changes !== 1) return errorJson(400, 'invalid_code', 'invalid_code');
  const now = Date.now();
  try {
    await db.batch([
      db.prepare(
        'UPDATE users SET phone_e164 = ?, phone_verified_at = ?, updated_at = ? WHERE id = ?',
      ).bind(phone, now, now, user.id),
      db.prepare('DELETE FROM phone_verifications WHERE user_id = ?').bind(user.id),
    ]);
  } catch {
    return errorJson(409, 'phone_already_registered', 'phone_already_registered');
  }
  const fresh = await db.prepare('SELECT * FROM users WHERE id = ?')
    .bind(user.id).first<UserRow>();
  return jsonNoStore({ verified: true, user: presentMe(fresh ?? user) });
}

// Public coarse seller check (legacy /api/verify/phone): country-scoped,
// minimal fields, unknown number = same coarse shape, rate-limited.
async function handleVerifyPhone(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const cc = parseSupportedCountry(url.searchParams.get('country_code') ?? url.searchParams.get('country'));
  if (!cc) return errorJson(422, 'country_unsupported', 'country_unsupported');
  const phoneRaw = url.searchParams.get('phone') ?? '';
  const phone = normalizePhoneE164(phoneRaw, DIAL_CODES[cc]);
  if (!phone || !phone.startsWith('+' + DIAL_CODES[cc])) {
    return errorJson(422, 'phone_invalid', 'phone_invalid');
  }
  if (!env.DB) return notConfigured();
  const ipHash = await ipKeyHash(request, env);
  if (await rateCount(env, 'verify_phone', ipHash, 3600000) >= 30) {
    return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 3600 });
  }
  await rateRecord(env, 'verify_phone', ipHash, cc);
  const row = await env.DB.prepare(
    `SELECT phone_verified_at, created_at FROM users
      WHERE phone_e164 = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL`,
  ).bind(phone, cc).first<{ phone_verified_at: number | null; created_at: number }>();
  if (!row) return jsonNoStore({ found: false });
  const kyc = await env.DB.prepare(
    `SELECT 1 AS ok FROM kyc_submissions ks JOIN users u ON u.id = ks.user_id
      WHERE u.phone_e164 = ? AND ks.country_code = ? AND ks.status = 'approved'
        AND (ks.badge_expires_at IS NULL OR ks.badge_expires_at > ?) LIMIT 1`,
  ).bind(phone, cc, Date.now()).first().catch(() => null);
  return jsonNoStore({
    found: true,
    phone_verified: row.phone_verified_at != null,
    identity_verified: !!kyc && env.KYC_ENABLED === 'true',
    member_since: String(new Date(row.created_at).getUTCFullYear()),
    country_code: cc,
  });
}

// Returns null when the path is not a Phase 1 route (router falls through).
export async function handlePhase1Request(
  request: Request, env: Env,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  if (path === '/api/verify/phone') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return handleVerifyPhone(request, env);
  }
  if (!path.startsWith('/api/auth/') && path !== '/api/users/me/kyc') return null;
  const legacyRes = await handleLegacyAuth(request, env, path, method);
  if (legacyRes) return legacyRes;

  if (path === '/api/auth/google' || path === '/api/auth/apple/native') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handleNative(request, env, path.endsWith('native') ? 'apple' : 'google');
  }
  const social = await handleSocialAuthRequest(request,
    env as unknown as Record<string, string | undefined>,
    deps(env) ? socialDeps(env, deps(env)!) : {});
  if (social) return social;

  if (path === '/api/auth/mfa/login/verify') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handleMfaLoginVerify(request, env);
  }
  const d = deps(env);
  if (!d) return notConfigured();
  const now = Date.now();
  if (path === '/api/auth/refresh') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return send(await handleRefresh(d, await readBody(request), now));
  }
  const token = bearerToken(request.headers.get('authorization'));
  const auth = await authenticate(d, token, now);
  if (!auth.ok) return send(auth);
  const sessionMatch = path.match(/^\/api\/auth\/sessions\/([^/]+)$/);
  const mfaMatch = path.match(/^\/api\/auth\/mfa\/(status|enroll|enroll\/verify|disable|recovery-codes)$/);
  if (mfaMatch) {
    const action = mfaMatch[1]!;
    if (action === 'status' ? method !== 'GET' : method !== 'POST') {
      return methodNotAllowed([action === 'status' ? 'GET' : 'POST']);
    }
    return handleMfa(request, env, auth, action);
  }

  if (path === '/api/auth/phone-verification/start' ||
      path === '/api/auth/phone-verification/confirm') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handlePhoneVerification(request, env, auth,
      path.endsWith('/start') ? 'start' : 'confirm');
  }
  if (path === '/api/auth/me/stats') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const db = env.DB!;
    const cc = auth.user.country_code;
    const one = async (sql: string) =>
      (await db.prepare(sql).bind(auth.user.id, cc).first<{ n: number }>())?.n ?? 0;
    const rating = await db.prepare(
      "SELECT COALESCE(AVG(stars),0) AS avg, COUNT(*) AS n FROM seller_ratings WHERE seller_id = ? AND country_code = ? AND status = 'visible'",
    ).bind(auth.user.id, cc).first<{ avg: number; n: number }>().catch(() => null);
    return jsonNoStore({
      country_code: cc,
      total_listings: await one('SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? AND country_code = ?'),
      active_listings: await one("SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? AND country_code = ? AND status = 'active'"),
      sold_listings: await one("SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? AND country_code = ? AND status = 'sold'"),
      favorites_count: await one('SELECT COUNT(*) AS n FROM favorites WHERE user_id = ? AND country_code = ?'),
      rating_avg: rating?.avg ?? 0, rating_count: rating?.n ?? 0,
      joined_at: auth.user.created_at,
    });
  }
  if (path === '/api/auth/request-account-deletion') {
    return method === 'POST'
      ? send(await handleRequestAccountDeletion(d, auth, await readBody(request), now))
      : methodNotAllowed(['POST']);
  }
  if (path === '/api/users/me/kyc') {
    const db = env.DB!;
    const enabled = env.KYC_ENABLED === 'true';
    const latest = await db.prepare(
      'SELECT * FROM kyc_submissions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1',
    ).bind(auth.user.id).first<Record<string, unknown>>().catch(() => null);
    const shape = {
      enabled,
      status: latest?.status ?? 'none',
      badge_active: enabled && latest?.status === 'approved' &&
        (latest?.badge_expires_at == null ||
          Number(latest.badge_expires_at) > Date.now()),
      badge_expires_at: latest?.badge_expires_at ?? null,
      claim: 'identity_document_reviewed_not_platform_guarantee',
      consent_version: 'v1',
      document_types: ['national_id', 'passport', 'residence_permit'],
      retention_days_after_decision: 30,
    };
    if (method === 'GET') return jsonNoStore(shape);
    if (method === 'DELETE') {
      const res = await db.prepare(
        "UPDATE kyc_submissions SET status = 'withdrawn', badge_expires_at = NULL, updated_at = ? WHERE user_id = ? AND status IN ('pending','approved')",
      ).bind(now, auth.user.id).run().catch(() => null);
      const changed = res?.meta?.changes ?? 0;
      return jsonNoStore({ ...shape,
        status: changed > 0 ? 'withdrawn' : shape.status,
        badge_active: false, badge_revoked: changed > 0 });
    }
    if (method !== 'POST') return methodNotAllowed(['GET', 'POST', 'DELETE']);
    if (!enabled) return errorJson(403, 'kyc_disabled', 'kyc_disabled');
    const body = await readBody(request);
    const docType = typeof body?.document_type === 'string' ? body.document_type : '';
    if (!shape.document_types.includes(docType)) {
      return errorJson(400, 'document_type_invalid', 'document_type_invalid');
    }
    if (body?.consent !== true && body?.consent_version !== 'v1') {
      return errorJson(400, 'consent_required', 'consent_required',
        { consent_version: 'v1' });
    }
    // Media keys are country-prefixed lowercase (eg/kyc/...); a foreign
    // or unprefixed key is rejected, never stored.
    const prefix = auth.user.country_code.toLowerCase() + '/';
    const key = (v: unknown) => typeof v === 'string' &&
      v.startsWith(prefix) && !v.includes('..') && v.length <= 512 ? v : null;
    if (!key(body?.front_key)) {
      return errorJson(400, 'front_document_required', 'front_document_required',
        { key_prefix: prefix });
    }
    const pending = await db.prepare(
      "SELECT id FROM kyc_submissions WHERE user_id = ? AND status = 'pending'",
    ).bind(auth.user.id).first().catch(() => null);
    if (pending) return errorJson(409, 'kyc_already_pending', 'kyc_already_pending');
    await db.prepare(
      `INSERT INTO kyc_submissions (id,user_id,country_code,document_type,front_key,back_key,selfie_key,status,consent_version,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,'pending','v1',?,?)`,
    ).bind(crypto.randomUUID(), auth.user.id, auth.user.country_code, docType,
      key(body?.front_key), key(body?.back_key), key(body?.selfie_key), now, now).run();
    return jsonNoStore({ ...shape, status: 'pending' }, 201);
  }
  switch (path) {
    case '/api/auth/logout':
      return method === 'POST' ? send(await handleLogout(d, auth, now))
        : methodNotAllowed(['POST']);
    case '/api/auth/logout-all':
    case '/api/auth/sessions/logout-all':
      return method === 'POST' ? send(await handleLogoutAll(d, auth, now))
        : methodNotAllowed(['POST']);
    case '/api/auth/me':
      if (method === 'GET') return send(await handleGetMe(d, auth));
      if (method === 'PUT' || method === 'PATCH') {
        return send(await handleUpdateProfile(d, auth, await readBody(request), now));
      }
      return methodNotAllowed(['GET', 'PUT', 'PATCH']);
    case '/api/auth/sessions':
      return method === 'GET' ? send(await handleListSessions(d, auth, now))
        : methodNotAllowed(['GET']);
    case '/api/auth/me/identities':
      return method === 'GET' ? send(await handleListIdentities(d, auth))
        : methodNotAllowed(['GET']);
    case '/api/auth/me/link-contact':
      return method === 'POST'
        ? send(await handleLinkContact(d, auth, await readBody(request), now))
        : methodNotAllowed(['POST']);
    case '/api/auth/me/unlink-identity':
      return method === 'POST'
        ? send(await handleUnlinkIdentity(d, auth, await readBody(request), now))
        : methodNotAllowed(['POST']);
    case '/api/auth/me/delete':
      return method === 'POST'
        ? send(await handleRequestAccountDeletion(d, auth, await readBody(request), now))
        : methodNotAllowed(['POST']);
    default:
      if (sessionMatch) {
        return method === 'DELETE'
          ? send(await handleRevokeSession(d, auth,
              decodeURIComponent(sessionMatch[1]!), now))
          : methodNotAllowed(['DELETE']);
      }
      return null;
  }
}
