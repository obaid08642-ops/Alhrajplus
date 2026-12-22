// Phase 1 integration wiring.
// Wires #321 cores (social-auth, session-account, mfa) + native app auth
// (POST /api/auth/google, POST /api/auth/apple/native) into the router.
// Country isolation: a new account's home country is the explicit supported
// choice only -- never silently substituted; an existing account keeps its
// home country (mismatch is reported, never switched). Unconfigured
// providers/DB/signing key answer honest 503, never fake success.
import type { Env } from './env.ts';
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { bearerToken, parseSupportedCountry, sha256Hex, normalizeEmail, validatePassword, hashPassword, verifyPassword } from './auth.mjs';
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
import { verifyOtpChallenge } from './auth.mjs';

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
    '/api/auth/reset-password','/api/auth/verify-email','/api/auth/resend-verification',
    '/api/auth/phone-verification/start','/api/auth/phone-verification/confirm'];
  if (!legacy.includes(path)) return null;
  if (path.startsWith('/api/auth/phone-verification/')) {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    // No SMS provider wired (expensive; owner decision). Telegram/email OTP
    // is the free path -- say so honestly instead of faking a send.
    return errorJson(503, 'provider_not_configured', 'provider_not_configured',
      { alternative: 'telegram_or_email_otp' });
  }
  if (path === '/api/auth/verify-email') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const d = deps(env); if (!d) return notConfigured();
    const userId = await consumeAuthToken(env, new URL(request.url).searchParams.get('token'), 'verify_email');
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
    const pw = body.new_password ?? body.password;
    const bad = validatePassword(pw);
    if (bad) return errorJson(400, bad, bad);
    const userId = await consumeAuthToken(env, body.token, 'reset_password');
    if (!userId) return errorJson(400, 'invalid_token', 'invalid_token');
    const hash = await hashPassword(pw as string);
    const now = Date.now();
    await db.prepare(
      `INSERT INTO identities (id,user_id,provider,provider_subject,password_hash,password_algo,linked_at,last_used_at)
       VALUES (?,?, 'password', ?, ?, 'pbkdf2-sha256', ?, ?)
       ON CONFLICT(provider,provider_subject) DO UPDATE SET password_hash = excluded.password_hash, password_algo = excluded.password_algo`,
    ).bind(crypto.randomUUID(), userId, userId, hash, now, now).run();
    await db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .bind(now, userId).run();
    return jsonNoStore({ success: true, message: 'password_reset' });
  }
  const email = normalizeEmail(body.email);
  if (!email) return errorJson(400, 'invalid_email', 'invalid_email');
  if (path === '/api/auth/forgot-password' || path === '/api/auth/resend-verification') {
    const user = await d.store.findUserByEmail(email);
    let sent = false;
    if (user && user.status === 'active') {
      const purpose = path.endsWith('forgot-password') ? 'reset_password' : 'verify_email';
      const recent = await db.prepare(
        'SELECT COUNT(*) AS n FROM auth_tokens WHERE user_id = ? AND purpose = ? AND created_at > ?',
      ).bind(user.id, purpose, Date.now() - 3600000).first<{ n: number }>();
      if ((recent?.n ?? 0) < 3 && (purpose === 'reset_password' || user.email_verified_at == null)) {
        const token = await mintAuthToken(env, user.id, purpose);
        const base = (env.PUBLIC_SITE_URL ?? '').replace(/\/$/, '');
        sent = await sendAuthEmail(env, email, 'Alhrajplus',
          `${base}${purpose === 'reset_password' ? '/reset-password' : '/api/auth/verify-email'}?token=${token}`);
      }
    }
    // Generic answer either way: no account enumeration.
    return jsonNoStore({ success: true, message: 'if_account_exists_email_sent', email_sent: sent });
  }
  if (path === '/api/auth/register') {
    if (body.password === undefined || body.password === null || body.password === '') {
      return errorJson(422, 'password_optional_use_otp', 'password_optional_use_otp',
        { alternatives: ['email_otp', 'telegram_otp', 'social'] });
    }
    const bad = validatePassword(body.password);
    if (bad) return errorJson(400, bad, bad);
    const countryRaw = body.country ?? body.country_code;
    const country = countryRaw == null ? null : parseSupportedCountry(countryRaw);
    if (!country) return errorJson(400, 'country_required', 'country_required');
    const seeded = await db.prepare('SELECT code FROM countries WHERE code = ? AND is_active = 1')
      .bind(country).first();
    if (!seeded) return errorJson(503, 'country_not_configured', 'country_not_configured', { country });
    if (await d.store.findUserByEmail(email)) {
      return errorJson(409, 'email_already_registered', 'email_already_registered');
    }
    const now = Date.now();
    const user = {
      id: crypto.randomUUID(), country_code: country,
      display_name: typeof body.name === 'string' ? body.name.slice(0, 80)
        : typeof body.display_name === 'string' ? body.display_name.slice(0, 80) : '',
      email, phone_e164: null, locale: 'ar', role: 'user', status: 'active',
      email_verified_at: null, phone_verified_at: null,
      presence_visibility: 'everyone', created_at: now, updated_at: now, deleted_at: null,
    } as UserRow;
    try {
      await db.prepare(
        `INSERT INTO users (id,country_code,display_name,email,phone_e164,locale,role,status,
           email_verified_at,phone_verified_at,last_seen_at,created_at,updated_at)
         VALUES (?,?,?,?,NULL,'ar','user','active',NULL,NULL,?,?,?)`,
      ).bind(user.id, country, user.display_name, email, now, now, now).run();
    } catch { return errorJson(409, 'email_already_registered', 'email_already_registered'); }
    await db.prepare(
      `INSERT INTO identities (id,user_id,provider,provider_subject,email,password_hash,password_algo,linked_at,last_used_at)
       VALUES (?,?, 'password', ?, ?, ?, 'pbkdf2-sha256', ?, ?)`,
    ).bind(crypto.randomUUID(), user.id, user.id, email,
      await hashPassword(body.password as string), now, now).run();
    const token = await mintAuthToken(env, user.id, 'verify_email');
    const base = (env.PUBLIC_SITE_URL ?? '').replace(/\/$/, '');
    const sent = await sendAuthEmail(env, email, 'Alhrajplus',
      `${base}/api/auth/verify-email?token=${token}`);
    const res = await issueForUser(env, d, user);
    const payload = await res.json() as Record<string, unknown>;
    return jsonNoStore({ ...payload, verification_sent: sent }, res.status);
  }
  // login
  const user = await d.store.findUserByEmail(email);
  const identity = user ? await db.prepare(
    "SELECT password_hash FROM identities WHERE provider = 'password' AND user_id = ?",
  ).bind(user.id).first<{ password_hash: string | null }>() : null;
  const ok = identity?.password_hash
    ? await verifyPassword(body.password, identity.password_hash) : false;
  if (!user || !ok || user.status !== 'active' || user.deleted_at != null) {
    return errorJson(401, 'invalid_credentials', 'invalid_credentials');
  }
  return issueForUser(env, d, user);
}

// Returns null when the path is not a Phase 1 route (router falls through).
export async function handlePhase1Request(
  request: Request, env: Env,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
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

  if (path === '/api/auth/me/stats') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    const db = env.DB!;
    const one = async (sql: string) =>
      (await db.prepare(sql).bind(auth.user.id).first<{ n: number }>())?.n ?? 0;
    const rating = await db.prepare(
      'SELECT COALESCE(AVG(stars),0) AS avg, COUNT(*) AS n FROM seller_ratings WHERE seller_id = ?',
    ).bind(auth.user.id).first<{ avg: number; n: number }>().catch(() => null);
    return jsonNoStore({
      total_listings: await one('SELECT COUNT(*) AS n FROM listings WHERE seller_id = ?'),
      active_listings: await one("SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? AND status = 'active'"),
      sold_listings: await one("SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? AND status = 'sold'"),
      favorites_count: await one('SELECT COUNT(*) AS n FROM favorites WHERE user_id = ?'),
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
      badge_active: enabled && latest?.status === 'approved',
      badge_expires_at: latest?.badge_expires_at ?? null,
      claim: 'identity_document_reviewed_not_platform_guarantee',
      consent_version: 'v1',
      document_types: ['national_id', 'passport', 'residence_permit'],
      retention_days_after_decision: 30,
    };
    if (method === 'GET') return jsonNoStore(shape);
    if (method === 'DELETE') {
      await db.prepare(
        "UPDATE kyc_submissions SET status = 'withdrawn', updated_at = ? WHERE user_id = ? AND status = 'pending'",
      ).bind(now, auth.user.id).run().catch(() => null);
      return jsonNoStore({ ...shape, status: 'withdrawn', badge_revoked: true });
    }
    if (method !== 'POST') return methodNotAllowed(['GET', 'POST', 'DELETE']);
    if (!enabled) return errorJson(403, 'kyc_disabled', 'kyc_disabled');
    const body = await readBody(request);
    const docType = typeof body?.document_type === 'string' ? body.document_type : '';
    if (!shape.document_types.includes(docType)) {
      return errorJson(400, 'document_type_invalid', 'document_type_invalid');
    }
    const key = (v: unknown) => typeof v === 'string' && v.startsWith(`${auth.user.country_code}/`) ? v : null;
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
