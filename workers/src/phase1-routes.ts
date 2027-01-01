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
  DUMMY_PASSWORD_HASH, normalizePhoneE164,
} from './auth.mjs';
import {
  handleSocialAuthRequest, verifyIdToken, normalizeProfile, resolveAccountPlan,
  type SocialProfile, type AccountPlan,
} from './social-auth.mjs';
import {
  createD1Store, authenticate, issueSession, handleRefresh, handleLogout,
  handleLogoutAll, handleListSessions, handleRevokeSession, handleGetMe,
  handleUpdateProfile, handleLinkContact, handleListIdentities,
  handleUnlinkIdentity,
  presentMe, type SessionAccountDeps, type HandlerResult, type UserRow,
} from './session-account.mjs';
import {
  beginMfaEnrollment, confirmMfaEnrollment, verifyLoginMfa, disableMfa,
  regenerateRecoveryCodes, isMfaEncryptionConfigured, MFA_PENDING_TTL_MS,
  type UserMfaRecord,
  type RecoveryCodeRecord,
} from './mfa.mjs';
import { mfaGateResponse, mfaGateBody, handleMfaLoginVerify } from './mfa-gate.ts';
import { adminMfaRequired } from './admin-gate.ts';
import {
  verifyOtpChallenge, maskDestination, PASSWORD_POLICY,
  createOtpChallenge,
} from './auth.mjs';
import { cookieValue, ACCESS_COOKIE } from './auth-cookies.mjs';
import { isDbUnavailableError, serviceBusyResponse } from './service-busy.mjs';

type Body = Record<string, unknown>;
// --- Malformed-input containment helpers (2026-12-22 hardening) ---
// DB rows, write results, env bindings and core-handler results are
// untrusted shapes at runtime: a garbage row must fail closed
// (400/401/404/500 generic), never leak another country's data, fake a
// success, bypass a rate limit, or throw an internal message out.
const MAX_BODY_BYTES = 65536;
const CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const ROLES = ['user', 'moderator', 'admin'];
const MAX_TS = 4102444800000; // 2100-01-01
class RouteError extends Error {
  status: number; code: string; extra: Record<string, unknown>;
  constructor(status: number, code: string, extra: Record<string, unknown> = {}) {
    super(code); this.status = status; this.code = code; this.extra = extra;
  }
}
function fail(status: number, code: string, extra?: Record<string, unknown>): never {
  throw new RouteError(status, code, extra);
}
function isRow(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function cleanId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v) && !/^\.+$/.test(v);
}
function cleanText(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max &&
    !CONTROL_OR_BIDI_RE.test(v);
}
function cleanInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}
const cleanTs = (v: unknown): v is number => cleanInt(v, 1, MAX_TS);
const cleanTsOrNull = (v: unknown): v is number | null => v === null || cleanTs(v);
function metaChanges(result: unknown): number | null {
  if (!isRow(result) || !isRow(result.meta)) return null;
  return cleanInt(result.meta.changes, 0, 1000000000) ? result.meta.changes : null;
}
function requireChanges(result: unknown, expected: number): void {
  if (metaChanges(result) !== expected) fail(500, 'internal_error');
}
function requireBatch(results: unknown, expected: number[]): void {
  if (!Array.isArray(results) || results.length !== expected.length) {
    fail(500, 'internal_error');
  }
  results.forEach((r, i) => {
    // -1 = any clean count (deletes whose row count legitimately varies)
    if (expected[i] === -1) {
      if (metaChanges(r) === null) fail(500, 'internal_error');
    } else requireChanges(r, expected[i]!);
  });
}
function dbOk(db: unknown): db is D1Database {
  return !!db && typeof (db as D1Database).prepare === 'function' &&
    typeof (db as D1Database).batch === 'function';
}
function firstRow(result: unknown): Record<string, unknown> | null {
  if (result === null || result === undefined) return null;
  if (!isRow(result)) fail(500, 'internal_error');
  return result;
}
function countOf(row: Record<string, unknown> | null): number {
  if (!row || !cleanInt(row.n, 0, 1000000000)) fail(500, 'internal_error');
  return row.n;
}
// Exact supported country: no padding/coercion, case-insensitive code.
function exactCountry(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^[A-Za-z]{2}$/.test(raw)) return null;
  const code = raw.toUpperCase();
  return parseSupportedCountry(code) === code ? code : null;
}
// Every alias present must be exact and agree; null = absent, undefined
// value = present-but-invalid (caller picks the error code).
function aliasCountry(body: Body, names: string[]): string | null | undefined {
  let found: string | null = null;
  for (const name of names) {
    if (!(name in body) || body[name] === null || body[name] === undefined) continue;
    const cc = exactCountry(body[name]);
    if (cc === null) return undefined;
    if (found !== null && found !== cc) return undefined;
    found = cc;
  }
  return found;
}
function singleParam(url: URL, name: string): string | null {
  const values = url.searchParams.getAll(name);
  if (values.length > 1) fail(400, 'invalid_query');
  return values[0] ?? null;
}
// A user row is only trusted when its identity fields are well-formed;
// a foreign/garbage country or invented role is never relabelled.
function validUser(v: unknown, expectId?: string): UserRow | null {
  if (!isRow(v)) return null;
  if (!cleanId(v.id) || (expectId !== undefined && v.id !== expectId)) return null;
  if (typeof v.country_code !== 'string' ||
      exactCountry(v.country_code) !== v.country_code) return null;
  if (typeof v.role !== 'string' || !ROLES.includes(v.role)) return null;
  // 'banned' is in the users.status CHECK (0001) but was missing
  // here: a banned row read as garbage, so social login treated the
  // identity as absent (country_required / identity_conflict / 500)
  // instead of the honest account_not_active.
  if (typeof v.status !== 'string' ||
      !['active', 'suspended', 'banned', 'deleted', 'pending'].includes(v.status)) return null;
  if (!cleanText(v.display_name, 0, 500)) return null;
  if (v.email !== null && v.email !== undefined &&
      !cleanText(v.email, 3, 254)) return null;
  if (v.phone_e164 !== null && v.phone_e164 !== undefined &&
      (typeof v.phone_e164 !== 'string' ||
       !/^\+[1-9]\d{6,14}$/.test(v.phone_e164))) return null;
  if (!cleanTsOrNull(v.email_verified_at ?? null) ||
      !cleanTsOrNull(v.phone_verified_at ?? null) ||
      !cleanTsOrNull(v.deleted_at ?? null)) return null;
  if (!cleanTs(v.created_at)) return null;
  return v as unknown as UserRow;
}
// Safe public base URL for emailed links: https (http only for
// localhost dev), no credentials, no control chars; else empty so the
// link is path-only rather than an attacker scheme.
function safeSiteBase(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 512 || CONTROL_OR_BIDI_RE.test(raw)) return '';
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password) return '';
    if (u.protocol !== 'https:' &&
        !(u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))) return '';
    return u.origin + u.pathname.replace(/\/$/, '');
  } catch { return ''; }
}
function hasDuplicateTopLevelKeys(text: string): boolean {
  const seen = new Set<string>();
  let depth = 0; let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      if (depth === 1) {
        let k = j + 1;
        while (k < text.length && ' \t\n\r'.includes(text[k] ?? '')) k++;
        if (text[k] === ':') {
          let key: unknown;
          try { key = JSON.parse(text.slice(i, j + 1)); } catch { return true; }
          if (typeof key !== 'string' || seen.has(key)) return true;
          seen.add(key);
        }
      }
      i = j + 1; continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    i++;
  }
  return false;
}

const present = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= 8192;

async function readBody(request: Request): Promise<Body | null> {
  try {
    const media = request.headers.get('content-type')
      ?.split(';')[0]?.trim().toLowerCase();
    if (media !== 'application/json' && !(media ?? '').endsWith('+json')) return null;
    // Stream with a hard BYTE cap (text.length counts UTF-16 units, so
    // multibyte bodies slipped past) and fatal UTF-8 decoding.
    let text: string;
    const stream = request.body;
    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
      const buf = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } else {
      text = await request.text();
      if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return null;
    }
    if (hasDuplicateTopLevelKeys(text)) return null;
    const p: unknown = JSON.parse(text);
    if (!isRow(p)) return null;
    const keys = Object.keys(p);
    if (keys.length > 100 ||
        keys.some((k) => ['__proto__', 'constructor', 'prototype'].includes(k))) {
      return null;
    }
    return p;
  } catch { return null; }
}
const send = (r: HandlerResult): Response => {
  const raw: unknown = r;
  if (!isRow(raw) || !isRow(raw.body) ||
      !cleanInt(raw.status, 100, 599)) {
    return errorJson(500, 'internal_error', 'internal_error');
  }
  return jsonNoStore(raw.body, raw.status);
};
const notConfigured = (): Response =>
  errorJson(503, 'provider_not_configured', 'provider_not_configured');

function deps(env: Env): SessionAccountDeps | null {
  if (!dbOk(env.DB) || !present(env.SESSION_SIGNING_KEY) ||
      env.SESSION_SIGNING_KEY.length < 16) return null;
  const db = env.DB;
  return {
    store: createD1Store(db),
    signingKey: env.SESSION_SIGNING_KEY,
    adminMfaRequired: adminMfaRequired(env),
    // Link-contact OTP consumption (purpose verify_contact), atomic
    // single-use with the same attempt accounting as login OTP.
    consumeOtpChallenge: async ({ channel, destination, code, purpose, nowMs }) => {
      if (channel !== 'email' && channel !== 'telegram') return { ok: false, reason: 'provider_not_configured' };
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
      const rowOk = row === null || row === undefined ? null
        : isRow(row) && cleanId(row.id) && row.channel === channel &&
          row.destination === destination && row.purpose === purpose &&
          cleanText(row.code_hash, 1, 512) &&
          cleanInt(row.attempts, 0, 1000) &&
          cleanInt(row.max_attempts, 1, 1000) &&
          cleanTs(row.expires_at) && cleanTsOrNull(row.consumed_at)
          ? row : undefined;
      if (rowOk === undefined) return { ok: false, reason: 'invalid_code' };
      const verdict = await verifyOtpChallenge(
        rowOk
          ? {
              channel: rowOk.channel, destination: rowOk.destination,
              codeHash: rowOk.code_hash, attempts: rowOk.attempts,
              maxAttempts: rowOk.max_attempts, expiresAtMs: rowOk.expires_at,
              consumedAtMs: rowOk.consumed_at,
            }
          : null,
        code,
        nowMs,
      );
      if (!isRow(verdict) || typeof verdict.ok !== 'boolean') {
        return { ok: false, reason: 'invalid_code' };
      }
      if (!verdict.ok || !rowOk) {
        if (rowOk && cleanInt(verdict.attempts, 0, 1000) &&
            verdict.attempts > (rowOk.attempts as number)) {
          requireChanges(await db
            .prepare(
              'UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ? AND consumed_at IS NULL AND attempts < max_attempts',
            )
            .bind(rowOk.id)
            .run(), 1);
        }
        return { ok: false,
          reason: cleanText(verdict.reason, 1, 64) ? verdict.reason : 'invalid_code' };
      }
      const consumed = await db
        .prepare('UPDATE otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL')
        .bind(nowMs, rowOk.id)
        .run();
      return metaChanges(consumed) === 1
        ? { ok: true }
        : { ok: false, reason: 'consumed' };
    },
  };
}

function identityInsertStmt(env: Env, userId: string, profile: SocialProfile, now: number) {
  // Plain INSERT: OR IGNORE masked an identity owned by another user
  // (race) while the caller still issued a session for the wrong account.
  if (!cleanId(userId) || !isRow(profile) ||
      !['google', 'apple', 'x', 'snapchat'].includes(profile.provider as string) ||
      !cleanText(profile.subject, 1, 512) ||
      (profile.email !== null && profile.email !== undefined &&
       !cleanText(profile.email, 3, 254))) {
    fail(500, 'internal_error');
  }
  return env.DB!.prepare(
    `INSERT INTO identities
       (id, user_id, provider, provider_subject, email, phone_e164, linked_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
  ).bind(crypto.randomUUID(), userId, profile.provider, profile.subject,
    profile.email ?? null, now, now);
}

async function insertIdentity(env: Env, userId: string, profile: SocialProfile): Promise<void> {
  requireChanges(await identityInsertStmt(env, userId, profile, Date.now()).run(), 1);
}

// Social logins never refreshed identities.last_used_at (only
// OTP/password paths did), so the identities list showed the link
// date forever. Best-effort stamp on a proven login; a failed stamp
// must not block the session.
async function touchIdentity(
  env: Env, userId: string, profile: SocialProfile | undefined,
): Promise<void> {
  if (!profile || !cleanId(userId) ||
      !['google', 'apple', 'x', 'snapchat'].includes(profile.provider as string) ||
      !cleanText(profile.subject, 1, 512)) return;
  try {
    await env.DB!.prepare(
      'UPDATE identities SET last_used_at = ?, ' +
      'email = COALESCE(?, email) ' +
      'WHERE user_id = ? AND provider = ? AND provider_subject = ?',
    ).bind(Date.now(),
      typeof profile.email === 'string' && cleanText(profile.email, 3, 254)
        ? profile.email : null,
      userId, profile.provider, profile.subject).run();
  } catch { /* stamp only */ }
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
  if (exactCountry(plan.homeCountry) !== plan.homeCountry ||
      !cleanText(plan.profile?.name ?? '', 0, 500) ||
      (plan.email !== null && plan.email !== undefined &&
       !cleanText(plan.email, 3, 254))) {
    fail(500, 'internal_error');
  }
  const seeded = firstRow(await env.DB!.prepare(
    'SELECT code FROM countries WHERE code = ? AND is_active = 1',
  ).bind(plan.homeCountry).first());
  if (!seeded || seeded.code !== plan.homeCountry) {
    throw new Error('country_not_configured');
  }
  // Provider avatar (Google picture / X profile_image_url /
  // Snapchat bitmoji) was normalized then dropped: persist it where
  // presentMe reads it (profile_json.avatar_url), https only.
  const avatar = plan.profile.avatar;
  const profileJson = typeof avatar === 'string' && avatar.length <= 1024 &&
      /^https:\/\/[^/\s]+/i.test(avatar) && !CONTROL_OR_BIDI_RE.test(avatar)
    ? JSON.stringify({ avatar_url: avatar }) : '{}';
  // User + identity in ONE D1 batch (transactional): the previous
  // two-step insert left an orphan user (email claimed, no identity)
  // when the identity insert lost a concurrent-first-login race.
  const results = await env.DB!.batch([
    env.DB!.prepare(
      `INSERT INTO users (id, country_code, display_name, email, phone_e164,
         locale, role, status, email_verified_at, phone_verified_at,
         profile_json, last_seen_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, 'ar', 'user', 'active', ?, NULL, ?, ?, ?, ?)`,
    ).bind(user.id, user.country_code, user.display_name, user.email ?? null,
      user.email_verified_at, profileJson, now, now, now),
    identityInsertStmt(env, user.id, plan.profile, now),
  ]);
  requireBatch(results, [1, 1]);
  return user;
}

function socialDeps(env: Env, d: SessionAccountDeps) {
  return {
    // Single-use OAuth state (0075): claim the nonce hash before
    // code exchange. Unique conflict = replay (false); any other
    // store error propagates so the callback fails closed (503).
    consumeStateNonce: async (args: {
      provider: string; nonce: string; expiresAtMs: number;
      nowMs: number;
    }) => {
      const hash = await sha256Hex(`${args.provider}:${args.nonce}`);
      try {
        const res = await env.DB!.prepare(
          'INSERT INTO oauth_state_nonces ' +
          '(nonce_hash, provider, expires_at, created_at) ' +
          'VALUES (?, ?, ?, ?)',
        ).bind(hash, args.provider,
          Math.max(args.expiresAtMs, args.nowMs), args.nowMs).run();
        return metaChanges(res) === 1;
      } catch (err) {
        if (/unique|constraint/i.test(
          String((err as Error)?.message ?? err))) return false;
        throw err;
      }
    },
    // Outage counterpart: when D1 fails AFTER the nonce claim, the
    // callback releases the claim so the same state can complete
    // once the service recovers instead of dying as state_replayed.
    releaseStateNonce: async (args: {
      provider: string; nonce: string;
    }) => {
      const hash = await sha256Hex(`${args.provider}:${args.nonce}`);
      await env.DB!.prepare(
        'DELETE FROM oauth_state_nonces WHERE nonce_hash = ?',
      ).bind(hash).run();
    },
    findIdentityUser: async (provider: SocialProfile['provider'], subject: string) => {
      const idn: unknown = await d.store.getIdentityByProviderSubject(provider, subject);
      if (idn === null || idn === undefined) return null;
      if (!isRow(idn) || idn.provider !== provider ||
          idn.provider_subject !== subject || !cleanId(idn.user_id)) {
        fail(500, 'internal_error');
      }
      return validUser(await d.store.getUserById(idn.user_id as string),
        idn.user_id as string);
    },
    findUserByEmail: async (email: string) => {
      const row: unknown = await d.store.findUserByEmail(email);
      if (row === null || row === undefined) return null;
      const user = validUser(row);
      if (!user || normalizeEmail(user.email) !== email) fail(500, 'internal_error');
      return user;
    },
    linkIdentity: (userId: string, profile: SocialProfile) =>
      insertIdentity(env, userId, profile),
    createUser: (plan: AccountPlan) => createSocialUser(env, plan),
    issueSession: async (user: { id: string } | null, plan?: AccountPlan) => {
      if (!user || !cleanId(user.id)) return null;
      const full = validUser(await d.store.getUserById(user.id), user.id);
      if (!full || full.status !== 'active' || full.deleted_at != null) return null;
      await touchIdentity(env, full.id, plan?.profile);
      const gate = await mfaGateBody(env, env.DB!, full);
      if (gate) return gate;
      const issued: unknown = await issueSession(d, { user: full, nowMs: Date.now() });
      if (!isRow(issued)) fail(500, 'internal_error');
      return { ...issued, user: { id: full.id, country_code: full.country_code,
        display_name: full.display_name, email: full.email ?? null, role: full.role } };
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
  const tokenNames = provider === 'google'
    ? ['id_token', 'credential', 'identity_token'] : ['identity_token'];
  const tokenValues = tokenNames
    .filter((n) => body[n] !== null && body[n] !== undefined)
    .map((n) => body[n]);
  if (tokenValues.length > 1 &&
      tokenValues.some((v) => v !== tokenValues[0])) {
    return errorJson(400, 'identity_token_conflict', 'identity_token_conflict');
  }
  const tokenRaw = tokenValues[0];
  if (typeof tokenRaw !== 'string' || !tokenRaw ||
      tokenRaw !== tokenRaw.trim() || tokenRaw.length > 8192 ||
      CONTROL_OR_BIDI_RE.test(tokenRaw)) {
    return errorJson(400, 'identity_token_required', 'identity_token_required');
  }
  if (body.nonce !== null && body.nonce !== undefined &&
      !cleanText(body.nonce, 1, 512)) {
    return errorJson(400, 'invalid_nonce', 'invalid_nonce');
  }
  if (body.full_name !== null && body.full_name !== undefined &&
      !cleanText(body.full_name, 0, 200)) {
    return errorJson(400, 'invalid_name', 'invalid_name');
  }
  if (body.user_id !== null && body.user_id !== undefined &&
      !cleanText(body.user_id, 1, 512)) {
    return errorJson(400, 'user_mismatch', 'user_mismatch');
  }
  const audList = (raw: unknown): string[] =>
    typeof raw === 'string' ? raw.split(',') : [];
  const audiences = provider === 'google'
    ? [env.GOOGLE_CLIENT_ID, ...audList(env.GOOGLE_NATIVE_CLIENT_IDS)]
    : [env.APPLE_CLIENT_ID, ...audList((env as unknown as Body).APPLE_BUNDLE_ID)];
  const auds = audiences
    .filter((a): a is string => typeof a === 'string')
    .map((a) => a.trim())
    .filter((a) => a.length > 0 && a.length <= 512 && !CONTROL_OR_BIDI_RE.test(a));
  if (!auds.length) return notConfigured();
  const requestedCountry = aliasCountry(body, ['country', 'country_code', 'cc']);
  if (requestedCountry === undefined) {
    return errorJson(400, 'country_unsupported', 'country_unsupported');
  }
  let claims: Record<string, unknown> | null = null;
  for (const aud of auds) {
    const v = await verifyIdToken({ provider, idToken: tokenRaw,
      clientId: aud, nonce: typeof body.nonce === 'string' ? body.nonce : null,
      nowMs: Date.now() });
    if (isRow(v) && v.ok === true && isRow(v.claims)) { claims = v.claims; break; }
  }
  if (!claims) return errorJson(401, 'invalid_identity_token', 'invalid_identity_token');
  const profile = normalizeProfile(provider, claims,
    provider === 'apple' && typeof body.full_name === 'string'
      ? { appleUser: { name: { firstName: body.full_name } } }
      : undefined);
  if (!profile || profile.provider !== provider ||
      !cleanText(profile.subject, 1, 512) ||
      (profile.email !== null && profile.email !== undefined &&
       !cleanText(profile.email, 3, 254)) ||
      !cleanText(profile.name ?? '', 0, 500)) {
    return errorJson(401, 'invalid_identity_token', 'invalid_identity_token');
  }
  if (provider === 'apple' && typeof body.user_id === 'string' &&
      body.user_id !== profile.subject) {
    return errorJson(401, 'user_mismatch', 'user_mismatch');
  }
  const sd = socialDeps(env, d);
  const identityUser = await sd.findIdentityUser(provider, profile.subject);
  // Look the email up regardless of provider verification (U-100):
  // skipping it for unverified provider email made resolveAccountPlan
  // choose create_user against an existing unique email (500 / fork
  // attempt) instead of the honest conflict the web flow returns.
  const emailUser = !identityUser && profile.email
    ? await sd.findUserByEmail(profile.email) : null;
  const plan: AccountPlan = resolveAccountPlan({ profile, identityUser, emailUser, requestedCountry });
  if (!isRow(plan) || typeof plan.action !== 'string') fail(500, 'internal_error');
  if (plan.action === 'needs_country') {
    return errorJson(400, 'country_required', 'country_required',
      { supported_countries: plan.supportedCountries });
  }
  if (plan.action === 'conflict' || plan.action === 'reject') {
    return errorJson(409, plan.code, plan.code);
  }
  // One-time replay claim for BOTH providers: a stolen native
  // id_token must not be replayable until its exp (~1h). A D1
  // outage after the claim releases it (below) so the same token
  // can complete once the service recovers.
  const replayHash = await sha256Hex(provider + '-native:' + tokenRaw);
  {
    let replay: unknown;
    try {
      replay = await env.DB!.prepare(
        `INSERT INTO native_token_replays (token_hash, provider, subject, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(replayHash, provider, profile.subject, Date.now() + 24 * 60 * 60 * 1000,
        Date.now()).run();
    } catch (err) {
      // Only a unique conflict is a replay; a store outage masked as
      // token_already_used sent users retrying a dead backend.
      if (/unique|constraint/i.test(String((err as Error)?.message ?? err))) {
        return errorJson(401, 'token_already_used', 'token_already_used');
      }
      if (isDbUnavailableError(err)) throw err;
      fail(500, 'internal_error');
    }
    requireChanges(replay, 1);
  }
  try {
  let user: UserRow | null = null;
  if (plan.action === 'create_user') user = await createSocialUser(env, plan);
  else {
    if (!cleanId(plan.userId)) fail(500, 'internal_error');
    user = validUser(await d.store.getUserById(plan.userId), plan.userId);
    if (plan.action === 'link_and_login') await insertIdentity(env, plan.userId, profile);
  }
  if (!user || user.status !== 'active' || user.deleted_at != null) {
    return errorJson(403, 'account_not_active', 'account_not_active');
  }
  await touchIdentity(env, user.id, profile);
  const gate = await mfaGateResponse(env, env.DB!, user);
  if (gate) {
    // Busy gate = no session and no MFA challenge was issued, so
    // the replay claim must not burn the token either.
    if (gate.status === 503) {
      const gateBody: unknown = await gate.clone().json().catch(() => null);
      if (isRow(gateBody) && gateBody.code === 'service_busy') {
        try {
          await env.DB!.prepare(
            'DELETE FROM native_token_replays WHERE token_hash = ?',
          ).bind(replayHash).run();
        } catch { /* best effort on a sick DB */ }
      }
    }
    return gate;
  }
  const issued: unknown = await issueSession(d, { user, nowMs: Date.now(),
    ...(provider === 'apple' ? { platform: 'ios' } : {}) });
  if (!isRow(issued) || !cleanText(issued.access_token, 1, 8192)) {
    fail(500, 'internal_error');
  }
  return jsonNoStore({ ...issued, token: issued.access_token,
    country_mismatch: plan.action === 'login' ? plan.countryMismatch : false,
    user: { id: user.id, country_code: user.country_code,
      display_name: user.display_name, email: user.email,
      phone_e164: user.phone_e164, role: user.role, status: user.status } });
  } catch (err) {
    if (isDbUnavailableError(err)) {
      try {
        await env.DB!.prepare(
          'DELETE FROM native_token_replays WHERE token_hash = ?',
        ).bind(replayHash).run();
      } catch { /* best effort on a sick DB */ }
    }
    throw err;
  }
}

interface MfaRow {
  user_id: string; secret_encrypted: string; enabled_at: number | null;
  last_counter: number | null; failed_attempts: number;
  locked_until: number | null; created_at: number; updated_at: number;
}
const toRecord = (r: MfaRow): UserMfaRecord => r;

async function handleMfa(
  request: Request, env: Env,
  auth: { user: UserRow; session?: { id?: unknown } }, action: string,
): Promise<Response> {
  if (!isMfaEncryptionConfigured(env.MFA_ENCRYPTION_KEY)) return notConfigured();
  const db = env.DB!;
  const now = Date.now();
  const rowRaw: unknown = await db.prepare('SELECT * FROM user_mfa WHERE user_id = ?')
    .bind(auth.user.id).first();
  let row: MfaRow | null = null;
  if (rowRaw !== null && rowRaw !== undefined) {
    if (!isRow(rowRaw) || rowRaw.user_id !== auth.user.id ||
        !cleanText(rowRaw.secret_encrypted, 1, 4096) ||
        !cleanTsOrNull(rowRaw.enabled_at) ||
        !(rowRaw.last_counter === null ||
          cleanInt(rowRaw.last_counter, 0, Number.MAX_SAFE_INTEGER)) ||
        !cleanInt(rowRaw.failed_attempts, 0, 1000000) ||
        !cleanTsOrNull(rowRaw.locked_until) ||
        !cleanTs(rowRaw.created_at) || !cleanTs(rowRaw.updated_at)) {
      fail(500, 'internal_error');
    }
    row = rowRaw as unknown as MfaRow;
  }
  const record = row ? toRecord(row) : null;
  if (action === 'status') {
    // Backend mfa_status also reports recovery_codes_remaining: the
    // unused recovery codes still held (used_at IS NULL, migration 0002).
    const recRaw: unknown = await db.prepare(
      'SELECT COUNT(*) AS n FROM mfa_recovery_codes ' +
      'WHERE user_id = ? AND used_at IS NULL',
    ).bind(auth.user.id).first();
    if (!isRow(recRaw) || !cleanInt(recRaw.n, 0, 1000000)) {
      fail(500, 'internal_error');
    }
    return jsonNoStore({ enabled: !!row?.enabled_at,
      pending: !!row && !row.enabled_at,
      recovery_codes_remaining: recRaw.n });
  }
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  if (action === 'enroll') {
    // Re-proof (S07): a stolen session must not plant the attacker's
    // TOTP. Accounts with a password identity must re-enter it;
    // passwordless (social/OTP) accounts have nothing to re-prove.
    const pwIdentity = firstRow(await db.prepare(
      "SELECT password_hash FROM identities WHERE provider = 'password' AND user_id = ?",
    ).bind(auth.user.id).first());
    const storedHash = pwIdentity && cleanText(pwIdentity.password_hash, 1, 1024)
      ? pwIdentity.password_hash : null;
    if (storedHash) {
      const given = typeof body.current_password === 'string'
        ? body.current_password : body.password;
      const okPw = await verifyPassword(given, storedHash);
      if (!okPw) {
        return errorJson(403, 'password_reproof_required', 'password_reproof_required');
      }
    }
    const r = await beginMfaEnrollment({ userId: auth.user.id,
      accountLabel: auth.user.email ?? auth.user.id,
      encryptionKey: env.MFA_ENCRYPTION_KEY, nowMs: now,
      ...(present(env.MFA_ISSUER) && cleanText(env.MFA_ISSUER, 1, 128)
        ? { issuer: env.MFA_ISSUER } : {}),
      existingRecord: record });
    if (!isRow(r) || r.ok !== true || !isRow(r.record) ||
        !cleanText(r.record.secret_encrypted, 1, 4096) ||
        !cleanText(r.secretBase32, 1, 512) ||
        !cleanText(r.otpauthUri, 1, 2048)) {
      const status = isRow(r) && cleanInt(r.status, 400, 599) ? r.status : 400;
      const reason = isRow(r) && cleanText(r.reason, 1, 64) ? r.reason : 'mfa_enroll_failed';
      return errorJson(status, reason, reason);
    }
    const enrolled = await db.prepare(
      `INSERT INTO user_mfa (user_id, secret_encrypted, enabled_at,
         last_counter, failed_attempts, locked_until, created_at, updated_at)
       VALUES (?, ?, NULL, NULL, 0, NULL, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET secret_encrypted = excluded.secret_encrypted,
         enabled_at = NULL, last_counter = NULL, failed_attempts = 0,
         locked_until = NULL, created_at = excluded.created_at,
         updated_at = excluded.updated_at WHERE user_mfa.enabled_at IS NULL`,
    ).bind(auth.user.id, r.record.secret_encrypted, now, now).run();
    if (metaChanges(enrolled) !== 1) {
      // Lost a race with an active enrollment: the secret just shown was
      // NOT stored; saying otherwise strands the user on a dead secret.
      return errorJson(409, 'already_enabled', 'already_enabled');
    }
    return jsonNoStore({ secret: r.secretBase32, otpauth_uri: r.otpauthUri,
      otpauth_url: r.otpauthUri,
      expires_in: Math.round(MFA_PENDING_TTL_MS / 1000) });
  }
  const recoveryRaw: unknown = await db.prepare(
    `SELECT id, user_id, code_hash, used_at, created_at
       FROM mfa_recovery_codes WHERE user_id = ?`,
  ).bind(auth.user.id).all();
  if (!isRow(recoveryRaw) || !Array.isArray(recoveryRaw.results) ||
      recoveryRaw.results.length > 100 ||
      recoveryRaw.results.some((c) => !isRow(c) || !cleanId(c.id) ||
        c.user_id !== auth.user.id || !cleanText(c.code_hash, 1, 512) ||
        !cleanTsOrNull(c.used_at) || !cleanTs(c.created_at))) {
    fail(500, 'internal_error');
  }
  const recovery = recoveryRaw.results as RecoveryCodeRecord[];
  if (action === 'enroll/verify') {
    const r = await confirmMfaEnrollment({ record, code: body.code,
      encryptionKey: env.MFA_ENCRYPTION_KEY, nowMs: now });
    if (!isRow(r) || typeof r.ok !== 'boolean') fail(500, 'internal_error');
    if (!r.ok) {
      if (isRow(r.record)) {
        if (!cleanInt(r.record.failed_attempts, 0, 1000000) ||
            !cleanTsOrNull(r.record.locked_until)) fail(500, 'internal_error');
        requireChanges(await db.prepare(
          'UPDATE user_mfa SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE user_id = ? AND enabled_at IS NULL',
        ).bind(r.record.failed_attempts, r.record.locked_until, now, auth.user.id).run(), 1);
      }
      const reason = cleanText(r.reason, 1, 64) ? r.reason : 'invalid_code';
      return errorJson(r.status === 423 ? 423 : 400, reason, reason);
    }
    const upd = await db.prepare(
      `UPDATE user_mfa SET enabled_at = ?, last_counter = ?, failed_attempts = 0,
         locked_until = NULL, updated_at = ?
       WHERE user_id = ? AND enabled_at IS NULL`,
    ).bind(now, r.counter ?? null, now, auth.user.id).run();
    if (metaChanges(upd) !== 1) return errorJson(409, 'already_enabled', 'already_enabled');
    // Replace, never accumulate: recovery codes from a previous
    // enrollment must not survive re-enrollment.
    const newRecords = Array.isArray(r.recoveryRecords) ? r.recoveryRecords : [];
    if (newRecords.length > 100 || newRecords.some((c) => !isRow(c) ||
        !cleanId(c.id) || !cleanText(c.code_hash, 1, 512))) {
      fail(500, 'internal_error');
    }
    requireBatch(await db.batch([
      db.prepare('DELETE FROM mfa_recovery_codes WHERE user_id = ?').bind(auth.user.id),
      ...newRecords.map((c) => db.prepare(
        `INSERT INTO mfa_recovery_codes
           (id, user_id, code_hash, used_at, created_at) VALUES (?, ?, ?, NULL, ?)`,
      ).bind(c.id, auth.user.id, c.code_hash, now)),
    ]), [-1, ...newRecords.map(() => 1)]);
    const codes = Array.isArray(r.recoveryCodes) &&
      r.recoveryCodes.every((c) => cleanText(c, 1, 64)) ? r.recoveryCodes : null;
    if (!codes) fail(500, 'internal_error');
    // Enrollment confirm proved possession of the second factor in THIS
    // session: stamp it so an admin who just enrolled is not locked out
    // of staff routes until the next login (S07).
    const sid = auth.session?.id;
    if (cleanId(sid)) {
      try {
        await db.prepare(
          'UPDATE sessions SET mfa_verified_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
        ).bind(now, sid, auth.user.id).run();
      } catch (err) {
        // Pre-0052 database: enrollment still succeeds; the stamp
        // lands from the next MFA login after the migration applies.
        if (!/(no such column|has no column named).*mfa_verified_at/i.test(String(err))) throw err;
      }
    }
    return jsonNoStore({ enabled: true, recovery_codes: codes });
  }
  if (action === 'disable' || action === 'recovery-codes') {
    const r = action === 'disable'
      ? await disableMfa({ record, recoveryRecords: recovery, code: body.code,
          encryptionKey: env.MFA_ENCRYPTION_KEY, nowMs: now })
      : await verifyLoginMfa({ record, recoveryRecords: recovery, code: body.code,
          encryptionKey: env.MFA_ENCRYPTION_KEY, nowMs: now });
    if (!isRow(r) || typeof r.ok !== 'boolean') fail(500, 'internal_error');
    if (!r.ok) {
      if (isRow(r.record)) {
        if (!cleanInt(r.record.failed_attempts, 0, 1000000) ||
            !cleanTsOrNull(r.record.locked_until)) fail(500, 'internal_error');
        requireChanges(await db.prepare(
          'UPDATE user_mfa SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE user_id = ?',
        ).bind(r.record.failed_attempts, r.record.locked_until, now, auth.user.id).run(), 1);
      }
      const reason = cleanText(r.reason, 1, 64) ? r.reason : 'invalid_code';
      return errorJson(r.status === 423 ? 423 : 400, reason, reason);
    }
    if (r.method === 'totp' && typeof r.counter === 'number') {
      const adv = await db.prepare(
        `UPDATE user_mfa SET last_counter = ?, failed_attempts = 0,
           locked_until = NULL, updated_at = ?
         WHERE user_id = ? AND (last_counter IS NULL OR last_counter < ?)`,
      ).bind(r.counter, now, auth.user.id, r.counter).run();
      if (metaChanges(adv) !== 1) return errorJson(400, 'code_replayed', 'code_replayed');
    }
    if (r.method === 'recovery' && r.recoveryRecordId) {
      const used = await db.prepare(
        `UPDATE mfa_recovery_codes SET used_at = ?
         WHERE id = ? AND user_id = ? AND used_at IS NULL`,
      ).bind(now, r.recoveryRecordId, auth.user.id).run();
      if (metaChanges(used) !== 1) return errorJson(400, 'code_replayed', 'code_replayed');
    }
    if (action === 'disable') {
      requireBatch(await db.batch([
        db.prepare('DELETE FROM mfa_recovery_codes WHERE user_id = ?').bind(auth.user.id),
        db.prepare('DELETE FROM user_mfa WHERE user_id = ?').bind(auth.user.id),
      ]), [-1, 1]);
      // A disabled second factor must not leave verified stamps behind:
      // every session loses staff privilege until re-enrollment (S07).
      try {
        await db.prepare(
          'UPDATE sessions SET mfa_verified_at = NULL WHERE user_id = ?',
        ).bind(auth.user.id).run();
      } catch (err) {
        if (!/(no such column|has no column named).*mfa_verified_at/i.test(String(err))) throw err;
      }
      return jsonNoStore({ enabled: false });
    }
    const regen: unknown = await regenerateRecoveryCodes({ userId: auth.user.id,
      nowMs: now, previousRecords: recovery });
    if (!isRow(regen) || !Array.isArray(regen.records) ||
        regen.records.length > 100 ||
        regen.records.some((c) => !isRow(c) || !cleanId(c.id) ||
          !cleanText(c.code_hash, 1, 512)) ||
        !Array.isArray(regen.codes) ||
        !regen.codes.every((c) => cleanText(c, 1, 64))) {
      fail(500, 'internal_error');
    }
    const records = regen.records as { id: string; code_hash: string }[];
    const codes = regen.codes as string[];
    requireBatch(await db.batch([
      db.prepare('DELETE FROM mfa_recovery_codes WHERE user_id = ?').bind(auth.user.id),
      ...records.map((c) => db.prepare(
        `INSERT INTO mfa_recovery_codes (id, user_id, code_hash, used_at, created_at)
         VALUES (?, ?, ?, NULL, ?)`,
      ).bind(c.id, auth.user.id, c.code_hash, now)),
    ]), [-1, ...records.map(() => 1)]);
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
  const key = present(env.RESEND_API_KEY) ? env.RESEND_API_KEY : env.EMAIL_API_KEY;
  if (!present(key) || !present(env.EMAIL_OTP_FROM) ||
      !cleanText(env.EMAIL_OTP_FROM, 3, 254) ||
      !cleanText(to, 3, 254) || !cleanText(subject, 1, 200) ||
      typeof text !== 'string' || text.length > 4096) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_OTP_FROM, to: [to], subject, text }),
    });
    return isRow(res) && res.ok === true;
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
// Rate limits fail CLOSED: a DB error or garbage count must never
// silently reset the counter and reopen brute force / enumeration.
async function rateCount(env: Env, kind: string, keyHash: string, windowMs: number): Promise<number> {
  const row = firstRow(await env.DB!.prepare(
    'SELECT COUNT(*) AS n FROM auth_rate_events WHERE kind = ? AND key_hash = ? AND created_at > ?',
  ).bind(kind, keyHash, Date.now() - windowMs).first());
  return countOf(row);
}
async function rateRecord(env: Env, kind: string, keyHash: string, country: string | null): Promise<string> {
  const id = crypto.randomUUID();
  requireChanges(await env.DB!.prepare(
    'INSERT INTO auth_rate_events (id,kind,key_hash,country_code,created_at) VALUES (?,?,?,?,?)',
  ).bind(id, kind, keyHash,
    country !== null && exactCountry(country) === country ? country : null,
    Date.now()).run(), 1);
  return id;
}
// Record-then-count (auth-security audit 2027-01-01): the old
// count-then-record order let N concurrent requests all read a
// count below the cap and all proceed (parallel password guesses
// past the 5-failure lockout, parallel registrations past the
// hourly IP cap, parallel forgot/resend mail). Recording the
// attempt FIRST means every concurrent caller is already counted
// before it can act; the count it then reads includes itself, so
// the cap is `> limit` here where it was `>= limit` before.
async function rateReserve(
  env: Env, kind: string, keyHash: string, country: string | null,
  windowMs: number, limit: number,
): Promise<{ id: string; over: boolean }> {
  const id = await rateRecord(env, kind, keyHash, country);
  const n = await rateCount(env, kind, keyHash, windowMs);
  return { id, over: n > limit };
}
async function ipKeyHash(request: Request, env: Env): Promise<string> {
  const ipRaw = request.headers.get('cf-connecting-ip');
  const ip = typeof ipRaw === 'string' && ipRaw.length <= 64 &&
    !CONTROL_OR_BIDI_RE.test(ipRaw) ? ipRaw : 'no-ip';
  const key = typeof env.SESSION_SIGNING_KEY === 'string'
    ? env.SESSION_SIGNING_KEY : '';
  return sha256Hex('ip:' + key + ':' + ip);
}
function passwordModeGate(env: Env): Response | null {
  if (passwordAuthMode(env as unknown as Record<string, string | undefined>) !== 'otp_only') return null;
  return errorJson(503, 'password_auth_not_enabled', 'password_auth_not_enabled',
    { alternatives: ['email_otp', 'telegram_otp', 'social'],
      note: 'Password is optional; enable PASSWORD_AUTH_MODE=local_pbkdf2 (Paid) or external verifier.' });
}
async function externalPassword(env: Env, action: string, email: string, password: string): Promise<boolean | null> {
  if (!present(env.PASSWORD_VERIFIER_URL) || !present(env.PASSWORD_VERIFIER_KEY)) return null;
  let verifierUrl: string;
  try {
    const u = new URL(env.PASSWORD_VERIFIER_URL.trim());
    if (u.username || u.password ||
        (u.protocol !== 'https:' &&
         !(u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)))) {
      return null;
    }
    verifierUrl = u.toString();
  } catch { return null; }
  try {
    const res = await fetch(verifierUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.PASSWORD_VERIFIER_KEY}`,
        'content-type': 'application/json' },
      body: JSON.stringify({ action, email, password }),
    });
    if (!isRow(res) || res.ok !== true || typeof res.text !== 'function') return null;
    const text = await res.text();
    if (typeof text !== 'string' || text.length > 4096) return null;
    const body: unknown = JSON.parse(text);
    return isRow(body) && body.ok === true;
  } catch { return null; }
}
async function mintAuthToken(env: Env, userId: string, purpose: string, ttlMs = 3600000): Promise<string> {
  const token = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  if (!cleanId(userId)) fail(500, 'internal_error');
  const now = Date.now();
  const prior = await env.DB!.prepare(
    'UPDATE auth_tokens SET consumed_at = ? WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL',
  ).bind(now, userId, purpose).run();
  if (metaChanges(prior) === null) fail(500, 'internal_error');
  requireChanges(await env.DB!.prepare(
    'INSERT INTO auth_tokens (id,user_id,purpose,token_hash,expires_at,consumed_at,created_at) VALUES (?,?,?,?,?,NULL,?)',
  ).bind(crypto.randomUUID(), userId, purpose, await sha256Hex(token), now + ttlMs, now).run(), 1);
  return token;
}
async function consumeAuthToken(env: Env, token: unknown, purpose: string): Promise<string | null> {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128 ||
      token !== token.trim() || CONTROL_OR_BIDI_RE.test(token)) return null;
  const row = firstRow(await env.DB!.prepare(
    'SELECT id,user_id FROM auth_tokens WHERE token_hash = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ?',
  ).bind(await sha256Hex(token), purpose, Date.now()).first());
  if (!row) return null;
  if (!cleanId(row.id) || !cleanId(row.user_id)) return null;
  const used = await env.DB!.prepare(
    'UPDATE auth_tokens SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
  ).bind(Date.now(), row.id).run();
  return metaChanges(used) === 1 ? row.user_id : null;
}
// --- S10 account-journey helpers -------------------------------------------
// Languages the clients ship; a registration/profile language outside
// this list is refused, never silently stored as 'ar'.
const ACCOUNT_LANGUAGES = ['ar', 'en', 'ur', 'hi', 'bn', 'fr'];
function cleanLanguage(body: Body): string | null | undefined {
  const raw = body.language ?? body.locale;
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') return undefined;
  const lang = raw.trim().toLowerCase().split('-')[0] ?? '';
  return ACCOUNT_LANGUAGES.includes(lang) ? lang : undefined;
}
// Same-site absolute path only (open-redirect guard for returnTo).
function safeReturnTo(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length >= 1 && raw.length <= 2048 &&
    raw.startsWith('/') && !raw.startsWith('//') &&
    !/[\\\u0000-\u0020\u007f-\u009f]/.test(raw) &&
    !CONTROL_OR_BIDI_RE.test(raw) ? raw : null;
}
// Emailed links land on the WEB page (never raw JSON on the api host),
// carrying the account language and a sanitized returnTo. The page
// then POSTs the confirmation, so a mail-scanner/link-preview GET
// cannot burn the single-use token.
function authEmailLink(env: Env, page: string, token: string,
    lang: string | null, returnTo: string | null): string {
  const base = safeSiteBase(env.PUBLIC_SITE_URL);
  const q = new URLSearchParams({ token });
  if (lang) q.set('lang', lang);
  if (returnTo) q.set('returnTo', returnTo);
  return `${base}${page}?${q.toString()}`;
}
type TokenState = 'pending' | 'expired' | 'consumed' | 'invalid';
async function authTokenState(env: Env, token: unknown,
    purpose: string): Promise<{ state: TokenState; userId: string | null }> {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128 ||
      token !== token.trim() || CONTROL_OR_BIDI_RE.test(token)) {
    return { state: 'invalid', userId: null };
  }
  const row = firstRow(await env.DB!.prepare(
    'SELECT id,user_id,expires_at,consumed_at FROM auth_tokens WHERE token_hash = ? AND purpose = ?',
  ).bind(await sha256Hex(token), purpose).first());
  if (!row || !cleanId(row.id) || !cleanId(row.user_id) ||
      !cleanTs(row.expires_at)) return { state: 'invalid', userId: null };
  if (row.consumed_at !== null && row.consumed_at !== undefined) {
    return { state: 'consumed', userId: row.user_id };
  }
  if (row.expires_at <= Date.now()) {
    return { state: 'expired', userId: row.user_id };
  }
  return { state: 'pending', userId: row.user_id };
}
function tokenStateError(state: TokenState): Response {
  // Consumed/expired are distinct, actionable states (the client
  // shows a working resend button), not one opaque invalid_token.
  if (state === 'expired') {
    return errorJson(410, 'token_expired', 'token_expired',
      { resend_available: true });
  }
  if (state === 'consumed') {
    return errorJson(410, 'token_consumed', 'token_consumed',
      { resend_available: true });
  }
  return errorJson(400, 'invalid_token', 'invalid_token',
    { resend_available: true });
}
// Optional session for legacy routes that also serve guests
// (resend-verification): a presented-but-invalid credential is 401,
// never a silent downgrade to the anonymous path.
async function optionalAuthUser(request: Request, _env: Env,
    d: SessionAccountDeps): Promise<UserRow | null | 'invalid'> {
  const token = bearerToken(request.headers.get('authorization')) ??
    cookieValue(request.headers.get('cookie'), ACCESS_COOKIE);
  if (!token) return null;
  const authRaw: unknown = await authenticate(d, token, Date.now());
  if (!isRow(authRaw) || authRaw.ok !== true) return 'invalid';
  const user = validUser(authRaw.user);
  return user && user.status === 'active' && user.deleted_at == null
    ? user : 'invalid';
}
function userLanguage(user: UserRow): string | null {
  const raw = (user as unknown as Row).locale;
  return typeof raw === 'string' && ACCOUNT_LANGUAGES.includes(raw)
    ? raw : null;
}
type Row = Record<string, unknown>;

async function issueForUser(env: Env, d: SessionAccountDeps, user: UserRow): Promise<Response> {
  const checked = validUser(user, user?.id);
  if (!checked || checked.status !== 'active' || checked.deleted_at != null) {
    fail(500, 'internal_error');
  }
  const gate: unknown = await mfaGateBody(env, env.DB!, checked);
  if (gate) {
    if (!isRow(gate)) fail(500, 'internal_error');
    // A D1 outage at the MFA gate is a real 503 busy response,
    // not a 200 payload clients could misread as a session state.
    if (gate.code === 'service_busy') return serviceBusyResponse();
    return jsonNoStore(gate, 200);
  }
  const issued: unknown = await issueSession(d, { user: checked, nowMs: Date.now() });
  if (!isRow(issued)) fail(500, 'internal_error');
  return jsonNoStore({ ...issued, user: presentMe(checked) }, 200);
}
async function handleLegacyAuth(request: Request, env: Env, path: string, method: string): Promise<Response | null> {
  const legacy = ['/api/auth/login','/api/auth/register','/api/auth/forgot-password',
    '/api/auth/reset-password','/api/auth/verify-email','/api/auth/resend-verification'];
  if (!legacy.includes(path)) return null;
  if (path === '/api/auth/verify-email') {
    if (method !== 'GET' && method !== 'POST') return methodNotAllowed(['GET', 'POST']);
    const d = deps(env); if (!d) return notConfigured();
    if (method === 'GET') {
      // A GET never consumes (S10/U-119): mail scanners and link
      // previews fetch URLs, and the old GET burned the token before
      // the human clicked. Browser navigations redirect to the web
      // confirmation page; API callers get the token state and POST
      // to confirm.
      const url = new URL(request.url);
      const tokenRaw = singleParam(url, 'token');
      const accept = request.headers.get('accept') ?? '';
      if (accept.includes('text/html')) {
        const langRaw = singleParam(url, 'lang');
        const lang = langRaw && ACCOUNT_LANGUAGES.includes(langRaw)
          ? langRaw : null;
        const target = new URL('/verify-email', url.origin);
        if (tokenRaw) target.searchParams.set('token', tokenRaw);
        if (lang) target.searchParams.set('lang', lang);
        const rt = safeReturnTo(singleParam(url, 'returnTo') ??
          singleParam(url, 'return_to'));
        if (rt) target.searchParams.set('returnTo', rt);
        return new Response(null, { status: 302, headers: {
          location: target.toString(), 'cache-control': 'no-store' } });
      }
      const st = await authTokenState(env, tokenRaw, 'verify_email');
      if (st.state === 'invalid') return tokenStateError(st.state);
      return jsonNoStore({
        success: st.state === 'pending',
        status: st.state,
        email_verified: st.state === 'consumed',
        requires_confirmation: st.state === 'pending',
        resend_available: st.state !== 'pending',
      }, st.state === 'pending' ? 200 : 410);
    }
    const body = await readBody(request);
    const st = await authTokenState(env, body?.token, 'verify_email');
    if (st.state !== 'pending') return tokenStateError(st.state);
    const userId = await consumeAuthToken(env, body?.token, 'verify_email');
    if (!userId) return tokenStateError('consumed');
    requireChanges(await env.DB!.prepare(
      'UPDATE users SET email_verified_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    ).bind(Date.now(), Date.now(), userId).run(), 1);
    return jsonNoStore({ success: true, email_verified: true,
      status: 'verified',
      return_to: safeReturnTo(body?.returnTo ?? body?.return_to) });
  }
  if (method !== 'POST') return methodNotAllowed(['POST']);
  // Resend-verification is called by signed-in clients with NO body
  // at all (web AccountPanels, mobile Profile/More): an empty body is
  // the contract, not invalid_body. The account comes from the
  // session. Other legacy routes still require a JSON body.
  const body = (await readBody(request)) ??
    (path === '/api/auth/resend-verification' ? {} : null);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const d = deps(env); if (!d) return notConfigured();
  const db = env.DB!;
  if (path === '/api/auth/reset-password') {
    const gate = passwordModeGate(env); if (gate) return gate;
    if (body.new_password !== null && body.new_password !== undefined &&
        body.password !== null && body.password !== undefined &&
        body.new_password !== body.password) {
      return errorJson(400, 'password_conflict', 'password_conflict');
    }
    const pw = body.new_password ?? body.password;
    const bad = validatePassword(pw);
    if (bad) return errorJson(400, bad, bad, { password_policy: PASSWORD_POLICY });
    const tokenSt = await authTokenState(env, body.token, 'reset_password');
    if (tokenSt.state !== 'pending') return tokenStateError(tokenSt.state);
    // Hash BEFORE consuming the single-use token: a hashing failure must
    // not burn the token and strand the account.
    const mode = passwordAuthMode(env as unknown as Record<string, string | undefined>);
    const hash = mode === 'local_pbkdf2' ? await hashPassword(pw as string) : null;
    // External mode: the verifier call is the mutation, so it runs
    // BEFORE the single-use consume (same rule as hashing above).
    // Consuming first burned the token when the verifier was down:
    // password unchanged, link dead, user stranded. If the consume
    // then loses a race, the password was still reset by a holder
    // of the token, so sessions are revoked below either way.
    if (mode === 'external') {
      const owner = firstRow(await db.prepare('SELECT email FROM users WHERE id = ?')
        .bind(tokenSt.userId).first());
      const ownerEmail = owner && cleanText(owner.email, 3, 254)
        ? normalizeEmail(owner.email) : null;
      const okExt = ownerEmail
        ? await externalPassword(env, 'reset', ownerEmail, pw as string) : null;
      if (okExt !== true) return errorJson(503, 'provider_not_configured', 'provider_not_configured');
    }
    const userId = await consumeAuthToken(env, body.token, 'reset_password');
    const now = Date.now();
    if (!userId) {
      if (mode === 'external' && tokenSt.userId) {
        // Lost the consume race after the verifier already reset:
        // old sessions must still die.
        await db.prepare(
          'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
        ).bind(now, tokenSt.userId).run();
      }
      return tokenStateError('consumed');
    }
    if (mode !== 'external') {
      // Replace every password identity of the user (legacy rows may key
      // provider_subject by email): exactly one survives, subject=user id.
      if (!cleanText(hash, 1, 1024)) fail(500, 'internal_error');
      requireBatch(await db.batch([
        db.prepare("DELETE FROM identities WHERE provider = 'password' AND user_id = ?").bind(userId),
        db.prepare(
          `INSERT INTO identities (id,user_id,provider,provider_subject,password_hash,password_algo,linked_at,last_used_at)
           VALUES (?,?, 'password', ?, ?, 'pbkdf2-sha256', ?, ?)`,
        ).bind(crypto.randomUUID(), userId, userId, hash, now, now),
      ]), [-1, 1]);
    }
    // Session revocation after a reset is a security invariant: a
    // failed batch must not report success with old sessions alive.
    requireBatch(await db.batch([
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
        .bind(now, userId),
      db.prepare("UPDATE auth_tokens SET consumed_at = ? WHERE user_id = ? AND purpose = 'reset_password' AND consumed_at IS NULL")
        .bind(now, userId),
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(userId),
    ]), [-1, -1, -1]);
    return jsonNoStore({ success: true, message: 'password_reset' });
  }
  if (path === '/api/auth/forgot-password' ||
      path === '/api/auth/resend-verification') {
    const isForgot = path.endsWith('forgot-password');
    const kind = isForgot ? 'forgot' : 'resend';
    // Signed-in resend (the broken journey, U-119): clients POST with
    // no body and no email; the account email comes from the session.
    // A body email that disagrees with the session is refused, never
    // mailed. Anonymous resend/forgot keep the generic anti-
    // enumeration answer.
    const sessionUser = isForgot ? null
      : await optionalAuthUser(request, env, d);
    if (sessionUser === 'invalid') {
      return errorJson(401, 'invalid_token', 'invalid_token');
    }
    const bodyEmail = body.email === undefined || body.email === null ||
      body.email === '' ? null : normalizeEmail(body.email);
    if (body.email !== undefined && body.email !== null &&
        body.email !== '' && !bodyEmail) {
      return errorJson(400, 'invalid_email', 'invalid_email');
    }
    if (sessionUser && bodyEmail &&
        normalizeEmail(sessionUser.email) !== bodyEmail) {
      return errorJson(400, 'email_mismatch', 'email_mismatch');
    }
    const email = sessionUser
      ? normalizeEmail(sessionUser.email) : bodyEmail;
    if (!email) {
      // Signed-in account without an email (Telegram/social): honest
      // state with the linking exit, not a dead 400.
      if (sessionUser) {
        return jsonNoStore({ success: true, sent: false,
          already_verified: false, reason: 'no_email',
          alternatives: ['link_email', 'telegram_otp'] });
      }
      return errorJson(400, 'invalid_email', 'invalid_email');
    }
    if (sessionUser && sessionUser.email_verified_at != null) {
      // Already verified: clear message, NO email sent, no rate
      // budget burned (mobile already renders this shape).
      return jsonNoStore({ success: true, sent: false,
        already_verified: true, message: 'already_verified' });
    }
    const keyHash = await sha256Hex(kind + ':' + email);
    const ipHash = await ipKeyHash(request, env);
    const byEmail = await rateReserve(env, kind, keyHash, null, 3600000, 3);
    const byIp = await rateReserve(env, kind, ipHash, null, 3600000, 20);
    if (byEmail.over || byIp.over) {
      return errorJson(429, 'rate_limited', 'rate_limited',
        { retry_after_seconds: 3600 });
    }
    // Forgot in otp_only mode must not mail a reset link whose reset
    // endpoint answers 503 (dead end, U-119): answer generically with
    // the working exits and send nothing.
    const passwordAvailable =
      passwordAuthMode(env as unknown as Record<string, string | undefined>) !== 'otp_only';
    let sent = false;
    if (!isForgot || passwordAvailable) {
      const user = sessionUser ??
        validUser(await d.store.findUserByEmail(email));
      if (user && normalizeEmail(user.email) === email &&
          user.status === 'active' && user.deleted_at == null) {
        const purpose = isForgot ? 'reset_password' : 'verify_email';
        const recent = countOf(firstRow(await db.prepare(
          'SELECT COUNT(*) AS n FROM auth_tokens WHERE user_id = ? AND purpose = ? AND created_at > ?',
        ).bind(user.id, purpose, Date.now() - 3600000).first()));
        if (recent < 3 &&
            (purpose === 'reset_password' || user.email_verified_at == null)) {
          const token = await mintAuthToken(env, user.id, purpose);
          const link = authEmailLink(env,
            purpose === 'reset_password' ? '/reset-password' : '/verify-email',
            token, userLanguage(user) ?? cleanLanguage(body) ?? null,
            safeReturnTo(body.returnTo ?? body.return_to));
          sent = await sendAuthEmail(env, email, 'Shaary', link);
        }
      }
    }
    if (sessionUser) {
      // The caller proved the session, so the send outcome is theirs
      // to know (sent=false when mail is unconfigured: honest, and
      // the minted token still redeems via a later resend).
      return jsonNoStore({ success: true, sent,
        already_verified: false,
        rate_limit: { max_per_hour: 3 },
        message: sent ? 'verification_email_sent' : 'email_not_sent' });
    }
    // Generic answer either way: no account enumeration.
    return jsonNoStore({ success: true,
      message: 'if_account_exists_email_sent',
      ...(isForgot && !passwordAvailable
        ? { password_reset_available: false,
            alternatives: ['email_otp', 'telegram_otp', 'social'] }
        : {}) });
  }
  const email = normalizeEmail(body.email);
  if (!email) return errorJson(400, 'invalid_email', 'invalid_email');
  if (path === '/api/auth/register') {
    if (body.password === undefined || body.password === null || body.password === '') {
      return errorJson(422, 'password_optional_use_otp', 'password_optional_use_otp',
        { alternatives: ['email_otp', 'telegram_otp', 'social'] });
    }
    const gate = passwordModeGate(env); if (gate) return gate;
    const bad = validatePassword(body.password);
    if (bad) return errorJson(400, bad, bad, { password_policy: PASSWORD_POLICY });
    const regIp = await ipKeyHash(request, env);
    if ((await rateReserve(env, 'register', regIp, null, 3600000, 10)).over) {
      return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 3600 });
    }
    const country = aliasCountry(body, ['country', 'country_code', 'cc']);
    if (!country) return errorJson(400, 'country_required', 'country_required');
    const seeded = firstRow(await db.prepare(
      'SELECT code FROM countries WHERE code = ? AND is_active = 1',
    ).bind(country).first());
    if (!seeded || seeded.code !== country) {
      return errorJson(503, 'country_not_configured', 'country_not_configured', { country });
    }
    const existingRaw: unknown = await d.store.findUserByEmail(email);
    if (existingRaw !== null && existingRaw !== undefined) {
      if (!validUser(existingRaw)) fail(500, 'internal_error');
      return errorJson(409, 'email_already_registered', 'email_already_registered');
    }
    const nameRaw = body.name ?? body.display_name;
    if (nameRaw !== null && nameRaw !== undefined &&
        body.name !== null && body.name !== undefined &&
        body.display_name !== null && body.display_name !== undefined &&
        body.name !== body.display_name) {
      return errorJson(400, 'name_conflict', 'name_conflict');
    }
    if (nameRaw !== null && nameRaw !== undefined &&
        !cleanText(nameRaw, 0, 80)) {
      return errorJson(400, 'invalid_name', 'invalid_name');
    }
    if (body.phone !== null && body.phone !== undefined &&
        body.phone !== '' && typeof body.phone !== 'string') {
      return errorJson(400, 'phone_country_mismatch', 'phone_country_mismatch');
    }
    // Phone optional in the OTP era; when given it must belong to the
    // chosen country (dial-code prefix), never silently re-homed.
    let phoneE164: string | null = null;
    if (typeof body.phone === 'string' && body.phone.trim()) {
      phoneE164 = normalizePhoneE164(body.phone, DIAL_CODES[country]);
      if (!phoneE164 || !phoneE164.startsWith('+' + DIAL_CODES[country])) {
        return errorJson(400, 'phone_country_mismatch', 'phone_country_mismatch');
      }
      const phoneOwner = firstRow(await db.prepare(
        'SELECT id FROM users WHERE phone_e164 = ? AND deleted_at IS NULL',
      ).bind(phoneE164).first());
      if (phoneOwner) {
        if (!cleanId(phoneOwner.id)) fail(500, 'internal_error');
        return errorJson(409, 'phone_already_registered', 'phone_already_registered');
      }
    }
    // S10/U-119: no registration field is silently dropped. Language,
    // city and referral code are validated and persisted; an invalid
    // value is a loud 400, not a quiet 'ar'/empty.
    const language = cleanLanguage(body);
    if (language === undefined) {
      return errorJson(400, 'unsupported_language', 'unsupported_language',
        { supported: ACCOUNT_LANGUAGES });
    }
    const profile: Row = {};
    const cityIdRaw = body.city_id ?? body.location_id;
    if (body.city !== undefined && body.city !== null && body.city !== '') {
      if (!cleanText(body.city, 1, 100)) {
        return errorJson(400, 'invalid_city', 'invalid_city');
      }
      profile.city = (body.city as string).trim();
    }
    if (cityIdRaw !== undefined && cityIdRaw !== null && cityIdRaw !== '') {
      if (!cleanId(cityIdRaw)) {
        return errorJson(400, 'invalid_city', 'invalid_city');
      }
      const loc = firstRow(await db.prepare(
        'SELECT id, name_ar FROM locations WHERE id = ? AND country_code = ? AND is_active = 1',
      ).bind(cityIdRaw, country).first());
      if (!loc || loc.id !== cityIdRaw) {
        return errorJson(422, 'location_not_found', 'location_not_found',
          { country_code: country });
      }
      profile.city_id = cityIdRaw;
      profile.location_id = cityIdRaw;
      if (!profile.city && cleanText(loc.name_ar, 1, 100)) {
        profile.city = loc.name_ar;
      }
    }
    const referralRaw = body.referral_code ?? body.ref;
    let referralCode: string | null = null;
    let referrerId: string | null = null;
    if (referralRaw !== undefined && referralRaw !== null &&
        referralRaw !== '') {
      if (typeof referralRaw !== 'string' ||
          !/^[A-Za-z0-9_-]{6,32}$/.test(referralRaw.trim())) {
        return errorJson(400, 'referral_code_invalid', 'referral_code_invalid');
      }
      referralCode = referralRaw.trim().toUpperCase();
      // Earned-coins surface touched ONLY to bind this signup to its
      // inviter (owner rule): same-country profile or no link, and
      // the outcome is reported, never faked.
      try {
        const ref = firstRow(await db.prepare(
          'SELECT user_id FROM referral_profiles WHERE code = ? AND country_code = ?',
        ).bind(referralCode, country).first());
        if (ref && cleanId(ref.user_id)) {
          referrerId = ref.user_id;
          profile.referred_by = referralCode;
        }
      } catch { referrerId = null; }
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
      display_name: typeof nameRaw === 'string' ? nameRaw : '',
      email, phone_e164: phoneE164, locale: language ?? 'ar', role: 'user', status: 'active',
      profile_json: JSON.stringify(profile),
      email_verified_at: null, phone_verified_at: null,
      presence_visibility: 'everyone', created_at: now, updated_at: now, deleted_at: null,
    } as UserRow;
    let regBatch: unknown;
    try {
      // User + identity in one batch: no orphan account if identity fails.
      regBatch = await db.batch([
        db.prepare(
          `INSERT INTO users (id,country_code,display_name,email,phone_e164,locale,role,status,
             email_verified_at,phone_verified_at,last_seen_at,profile_json,created_at,updated_at)
           VALUES (?,?,?,?,?,?,'user','active',NULL,NULL,?,?,?,?)`,
        ).bind(user.id, country, user.display_name, email, phoneE164,
          language ?? 'ar', now, JSON.stringify(profile), now, now),
        db.prepare(
          `INSERT INTO identities (id,user_id,provider,provider_subject,email,password_hash,password_algo,linked_at,last_used_at)
           VALUES (?,?, 'password', ?, ?, ?, ?, ?, ?)`,
        ).bind(crypto.randomUUID(), user.id, user.id, email, pwHash,
          mode === 'local_pbkdf2' ? 'pbkdf2-sha256' : 'external', now, now),
      ]);
    } catch (err) {
      // A D1 outage is not an already-registered verdict.
      if (isDbUnavailableError(err)) throw err;
      return errorJson(409, 'email_already_registered', 'email_already_registered');
    }
    requireBatch(regBatch, [1, 1]);
    // Bind the referral at signup itself (not only via the client's
    // follow-up /referral/open, whose failure used to lose it). The
    // event starts pending; qualification/coins stay in phase5-coins.
    let referralLinked = false;
    if (referrerId && referralCode) {
      try {
        const ev = await db.prepare(
          `INSERT INTO referral_events
             (id, country_code, referrer_id, invitee_id, code, status, created_at)
           VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
        ).bind(crypto.randomUUID(), country, referrerId, user.id,
          referralCode, now).run();
        referralLinked = metaChanges(ev) === 1;
      } catch { referralLinked = false; }
    }
    const token = await mintAuthToken(env, user.id, 'verify_email');
    const sent = await sendAuthEmail(env, email, 'Shaary',
      authEmailLink(env, '/verify-email', token, language,
        safeReturnTo(body.returnTo ?? body.return_to)));
    const res = await issueForUser(env, d, user);
    const payload: unknown = await res.json().catch(() => null);
    if (!isRow(payload)) fail(500, 'internal_error');
    return jsonNoStore({ ...payload, verification_sent: sent,
      referral_linked: referralLinked }, res.status);
  }
  // login (legacy lockout: 5 failures / 15 min per account + per IP)
  const gate = passwordModeGate(env); if (gate) return gate;
  const idHash = await sha256Hex('login:' + email);
  const ipHash = await ipKeyHash(request, env);
  // Reserve the attempt in the failure ledger BEFORE verifying:
  // parallel guesses are each counted before any of them can
  // verify, so the 5/15min lockout cannot be raced. A failure
  // keeps its reservation (it IS the failure record); a success
  // clears the account ledger and its own IP reservation below.
  const loginById = await rateReserve(env, 'login_fail', idHash, null, 900000, 5);
  const loginByIp = await rateReserve(env, 'login_fail', ipHash, null, 900000, 20);
  if (loginById.over || loginByIp.over) {
    return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 900 });
  }
  try {
  const userRaw: unknown = await d.store.findUserByEmail(email);
  const user = validUser(userRaw);
  const identity = user && normalizeEmail(user.email) === email
    ? firstRow(await db.prepare(
        "SELECT password_hash FROM identities WHERE provider = 'password' AND user_id = ?",
      ).bind(user.id).first())
    : null;
  const storedHash = identity && cleanText(identity.password_hash, 1, 1024)
    ? identity.password_hash : null;
  const mode = passwordAuthMode(env as unknown as Record<string, string | undefined>);
  let ok = false;
  if (mode === 'external') {
    ok = (await externalPassword(env, 'login', email,
      typeof body.password === 'string' ? body.password : '')) === true;
  } else {
    // Dummy verify for unknown / passwordless accounts: same cost and
    // same generic error, no enumeration by timing or shape.
    ok = await verifyPassword(body.password,
      storedHash ?? DUMMY_PASSWORD_HASH) && !!storedHash;
  }
  if (!user || !ok || user.status !== 'active' || user.deleted_at != null) {
    // The reservations above are the failure records; stamp the
    // account country on the id record for the admin ledger.
    if (user?.country_code) {
      await db.prepare(
        'UPDATE auth_rate_events SET country_code = ? WHERE id = ?',
      ).bind(user.country_code, loginById.id).run();
    }
    return errorJson(401, 'invalid_credentials', 'invalid_credentials');
  }
  const cleared = await db.prepare(
    "DELETE FROM auth_rate_events WHERE kind = 'login_fail' AND key_hash = ?",
  ).bind(idHash).run();
  if (metaChanges(cleared) === null) fail(500, 'internal_error');
  const clearedIp = await db.prepare(
    'DELETE FROM auth_rate_events WHERE id = ?',
  ).bind(loginByIp.id).run();
  if (metaChanges(clearedIp) === null) fail(500, 'internal_error');
  return await issueForUser(env, d, user);
  } catch (err) {
    // D1 outage after the reservations landed: this was never a
    // failed guess, so the reservations must not count toward the
    // lockout. Delete exactly this attempt's two rows.
    if (isDbUnavailableError(err)) {
      try {
        await db.prepare('DELETE FROM auth_rate_events WHERE id IN (?, ?)')
          .bind(loginById.id, loginByIp.id).run();
      } catch { /* best effort on a sick DB */ }
    }
    throw err;
  }
}

// Phone verification (S09): the proof must prove THE NUMBER ITSELF.
// A code sent to email/Telegram proves that channel only and can
// never verify an arbitrary phone number (the pre-S09 defect; those
// verifications are invalidated by migration 0055). Two honest
// proofs exist:
//  - telegram_contact: the linked Telegram account shares its own
//    contact through the official bot keyboard; the webhook checks
//    contact.user_id == sender and the shared number == claimed.
//  - sms_otp: a code delivered to the claimed number itself via the
//    owner-configured SMS webhook (absent = unavailable, honest 422).
// With neither channel the number is stored UNVERIFIED and the
// response says so; it never claims verification.
const PHONE_PROOF_TTL_MS = 15 * 60 * 1000;

function smsProofConfigured(env: Env): boolean {
  return typeof env.PHONE_OTP_WEBHOOK_URL === 'string' &&
    /^https:\/\//.test(env.PHONE_OTP_WEBHOOK_URL) &&
    typeof env.PHONE_OTP_WEBHOOK_KEY === 'string' &&
    env.PHONE_OTP_WEBHOOK_KEY.length >= 16;
}

async function handlePhoneVerification(
  request: Request, env: Env, auth: { user: UserRow }, action: string,
): Promise<Response> {
  const db = env.DB!;
  const user = auth.user;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const requested = aliasCountry(body, ['country_code', 'country', 'cc']);
  if (requested === undefined ||
      (requested !== null && requested !== user.country_code)) {
    return errorJson(409, 'country_mismatch', 'country_mismatch',
      { account_country: user.country_code });
  }
  const phone = typeof body.phone === 'string'
    ? normalizePhoneE164(body.phone, DIAL_CODES[user.country_code]) : null;
  if (!phone || !phone.startsWith('+' + DIAL_CODES[user.country_code])) {
    return errorJson(400, 'phone_country_mismatch', 'phone_country_mismatch');
  }
  const owner = firstRow(await db.prepare(
    'SELECT id FROM users WHERE phone_e164 = ? AND deleted_at IS NULL AND id <> ?',
  ).bind(phone, user.id).first());
  if (owner) {
    if (!cleanId(owner.id)) fail(500, 'internal_error');
    return errorJson(409, 'phone_already_registered', 'phone_already_registered');
  }
  if (action === 'start') {
    const keyHash = await sha256Hex('phone_start:' + user.id);
    if (await rateCount(env, 'phone_start', keyHash, 900000) >= 3) {
      return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 900 });
    }
    if (body.channel !== null && body.channel !== undefined &&
        body.channel !== 'telegram_contact' && body.channel !== 'sms_otp') {
      // email/telegram codes no longer verify a phone: say why.
      return errorJson(422, 'phone_proof_channel_invalid',
        'phone_proof_channel_invalid',
        { alternatives: ['telegram_contact', 'sms_otp'],
          note: 'A code sent to email or Telegram proves that channel, not this phone number.' });
    }
    const tg = firstRow(await db.prepare(
      "SELECT provider_subject FROM identities WHERE provider = 'telegram_otp' AND user_id = ?",
    ).bind(user.id).first());
    const telegramChat = tg && cleanText(tg.provider_subject, 1, 128)
      ? tg.provider_subject as string : null;
    let channel: 'telegram_contact' | 'sms_otp' | null =
      body.channel === 'telegram_contact' || body.channel === 'sms_otp'
        ? body.channel : null;
    if (!channel) {
      channel = telegramChat ? 'telegram_contact'
        : smsProofConfigured(env) ? 'sms_otp' : null;
    }
    if (channel === 'telegram_contact' && !telegramChat) {
      return errorJson(422, 'phone_proof_unavailable', 'phone_proof_unavailable',
        { alternatives: smsProofConfigured(env) ? ['sms_otp'] : [],
          note: 'Link Telegram first, then share your contact with the Shaary bot.' });
    }
    if (channel === 'sms_otp' && !smsProofConfigured(env)) {
      return errorJson(422, 'phone_proof_unavailable', 'phone_proof_unavailable',
        { alternatives: telegramChat ? ['telegram_contact'] : [],
          note: 'No SMS provider is configured; the number cannot be proven by SMS yet.' });
    }
    if (!channel) {
      // Store as unverified contact only; never claim verification.
      await db.prepare(
        'UPDATE users SET phone_e164 = ?, phone_verified_at = NULL, ' +
        'phone_proof_method = NULL, phone_proof_at = NULL, updated_at = ? WHERE id = ?',
      ).bind(phone, Date.now(), user.id).run();
      return errorJson(422, 'phone_proof_unavailable', 'phone_proof_unavailable',
        { phone_saved_unverified: true, phone_last4: phone.slice(-4),
          alternatives: ['telegram_contact'],
          note: 'Link Telegram and share your contact, or wait for SMS proof. The number is saved unverified.' });
    }
    const now = Date.now();
    const expiresAt = now + PHONE_PROOF_TTL_MS;
    if (channel === 'telegram_contact') {
      requireBatch(await db.batch([
        db.prepare('DELETE FROM phone_verifications WHERE user_id = ?').bind(user.id),
        db.prepare(
          `INSERT INTO phone_verifications (id,user_id,country_code,phone_e164,channel,destination,code_hash,attempts,expires_at,created_at)
           VALUES (?,?,?,?,?,?,NULL,0,?,?)`,
        ).bind(crypto.randomUUID(), user.id, user.country_code, phone,
          channel, telegramChat, expiresAt, now),
      ]), [-1, 1]);
      let sent = false;
      try {
        const res = await fetch(
          'https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage',
          { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              chat_id: telegramChat,
              text: 'Shaary: tap the button to share your own phone number and verify it on your account. Only your own number is accepted.',
              reply_markup: {
                keyboard: [[{ text: 'Share my phone number', request_contact: true }]],
                one_time_keyboard: true, resize_keyboard: true,
              },
            }) });
        sent = isRow(res) && res.ok === true;
      } catch { sent = false; }
      if (!sent) {
        await db.prepare('DELETE FROM phone_verifications WHERE user_id = ?')
          .bind(user.id).run();
        return errorJson(502, 'provider_send_failed', 'provider_send_failed',
          { channel });
      }
      await rateRecord(env, 'phone_start', keyHash, user.country_code);
      return jsonNoStore({
        sent: true, channel, proof: 'share_contact_in_telegram',
        phone_last4: phone.slice(-4),
        expires_in: Math.round(PHONE_PROOF_TTL_MS / 1000),
      });
    }
    // sms_otp: code delivered to the claimed number itself. CSPRNG
    // via the shared generator (rejection sampling, leading zeros
    // allowed) -- Math.random is state-recoverable and must never
    // mint a verification code.
    // Salted challenge hash (same v1 format as email/Telegram
    // OTP): the old unsalted SHA-256 of a 6-digit code is
    // brute-forced offline in milliseconds from any DB leak.
    const challenge = await createOtpChallenge({
      channel: 'phone_sms', destination: user.id + ':' + phone,
      nowMs: now, purpose: 'verify_contact',
    });
    const code = challenge.code;
    const codeHash = challenge.codeHash;
    requireBatch(await db.batch([
      db.prepare('DELETE FROM phone_verifications WHERE user_id = ?').bind(user.id),
      db.prepare(
        `INSERT INTO phone_verifications (id,user_id,country_code,phone_e164,channel,destination,code_hash,attempts,expires_at,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      ).bind(crypto.randomUUID(), user.id, user.country_code, phone,
        channel, phone, codeHash, 0, expiresAt, now),
    ]), [-1, 1]);
    let sent = false;
    try {
      const res = await fetch(env.PHONE_OTP_WEBHOOK_URL as string, {
        method: 'POST',
        headers: { 'content-type': 'application/json',
          authorization: 'Bearer ' + env.PHONE_OTP_WEBHOOK_KEY },
        body: JSON.stringify({ phone_e164: phone, code,
          text: 'Your Shaary verification code is ' + code }),
      });
      sent = isRow(res) && res.ok === true;
    } catch { sent = false; }
    if (!sent) {
      await db.prepare('DELETE FROM phone_verifications WHERE user_id = ?')
        .bind(user.id).run();
      return errorJson(502, 'provider_send_failed', 'provider_send_failed',
        { channel });
    }
    await rateRecord(env, 'phone_start', keyHash, user.country_code);
    return jsonNoStore({
      sent: true, channel, proof: 'code_sent_to_number',
      phone_last4: phone.slice(-4),
      expires_in: Math.round(PHONE_PROOF_TTL_MS / 1000),
    });
  }
  // confirm: sms code, or poll the telegram_contact result.
  const fresh0 = validUser(await db.prepare('SELECT * FROM users WHERE id = ?')
    .bind(user.id).first(), user.id);
  const proven = fresh0 as unknown as Record<string, unknown> | null;
  if (proven && proven.phone_e164 === phone &&
      proven.phone_verified_at != null &&
      (proven.phone_proof_method === 'telegram_contact' ||
       proven.phone_proof_method === 'sms_otp')) {
    return jsonNoStore({ verified: true, user: presentMe(fresh0 as never) });
  }
  const pending = firstRow(await db.prepare(
    'SELECT * FROM phone_verifications WHERE user_id = ? AND phone_e164 = ? AND country_code = ?',
  ).bind(user.id, phone, user.country_code).first());
  if (!pending || pending.user_id !== user.id ||
      pending.phone_e164 !== phone ||
      (pending.channel !== 'telegram_contact' && pending.channel !== 'sms_otp') ||
      !cleanTs(pending.expires_at) || pending.expires_at <= Date.now()) {
    return errorJson(400, 'invalid_code', 'invalid_code');
  }
  if (pending.channel === 'telegram_contact') {
    return jsonNoStore({ verified: false, pending: true,
      proof: 'share_contact_in_telegram', phone_last4: phone.slice(-4) });
  }
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const attempts = cleanInt(pending.attempts, 0, 100) ? pending.attempts as number : 99;
  if (attempts >= 5 || !/^\d{6}$/.test(code) ||
      typeof pending.code_hash !== 'string') {
    return errorJson(400, 'invalid_code', 'invalid_code',
      { attempts_remaining: Math.max(0, 5 - attempts) });
  }
  // Salted v1 challenges verify through the shared OTP verifier
  // (constant-time, channel+destination bound). A legacy unsalted
  // hash (pending <=15min from before this change) still verifies
  // once, then is gone with the row.
  let codeOk = false;
  if (typeof pending.code_hash === 'string' &&
      pending.code_hash.startsWith('v1:')) {
    const verdict = await verifyOtpChallenge({
      channel: 'phone_sms', destination: user.id + ':' + phone,
      codeHash: pending.code_hash, attempts, maxAttempts: 5,
      expiresAtMs: pending.expires_at as number, consumedAtMs: null,
    }, code, Date.now());
    codeOk = verdict.ok;
  } else {
    const presented = await sha256Hex(
      'phone_sms:' + user.id + ':' + phone + ':' + code);
    codeOk = presented === pending.code_hash;
  }
  if (!codeOk) {
    // Atomic conditional increment: parallel guesses each count,
    // so the 5-attempt cap cannot be raced on a stale read.
    const inc = await db.prepare(
      'UPDATE phone_verifications SET attempts = attempts + 1 ' +
      'WHERE id = ? AND attempts < 5',
    ).bind(pending.id).run();
    if (metaChanges(inc) !== 1) {
      return errorJson(400, 'invalid_code', 'invalid_code',
        { attempts_remaining: 0 });
    }
    return errorJson(400, 'invalid_code', 'invalid_code',
      { attempts_remaining: Math.max(0, 4 - attempts) });
  }
  const now = Date.now();
  try {
    requireBatch(await db.batch([
      db.prepare(
        'UPDATE users SET phone_e164 = ?, phone_verified_at = ?, ' +
        "phone_proof_method = 'sms_otp', phone_proof_at = ?, updated_at = ? WHERE id = ?",
      ).bind(phone, now, now, now, user.id),
      db.prepare('DELETE FROM phone_verifications WHERE user_id = ?').bind(user.id),
    ]), [1, 1]);
  } catch {
    return errorJson(409, 'phone_already_registered', 'phone_already_registered');
  }
  const fresh = validUser(await db.prepare('SELECT * FROM users WHERE id = ?')
    .bind(user.id).first(), user.id);
  if (!fresh || fresh.phone_e164 !== phone) fail(500, 'internal_error');
  return jsonNoStore({ verified: true, user: presentMe(fresh) });
}

// Public coarse seller check (legacy /api/verify/phone): country-scoped,
// minimal fields, unknown number = same coarse shape, rate-limited.
async function handleVerifyPhone(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const ccValues = ['country_code', 'country', 'cc']
    .flatMap((n) => url.searchParams.getAll(n));
  const ccSet = new Set(ccValues.map((v) => exactCountry(v)));
  const cc = ccValues.length > 0 && ccSet.size === 1
    ? [...ccSet][0] : null;
  if (!cc) return errorJson(422, 'country_unsupported', 'country_unsupported');
  const phoneValues = url.searchParams.getAll('phone');
  if (phoneValues.length !== 1) return errorJson(422, 'phone_invalid', 'phone_invalid');
  const phoneRaw = phoneValues[0] ?? '';
  const phone = normalizePhoneE164(phoneRaw, DIAL_CODES[cc]);
  if (!phone || !phone.startsWith('+' + DIAL_CODES[cc])) {
    return errorJson(422, 'phone_invalid', 'phone_invalid');
  }
  if (!dbOk(env.DB)) return notConfigured();
  const ipHash = await ipKeyHash(request, env);
  if ((await rateReserve(env, 'verify_phone', ipHash, cc, 3600000, 30)).over) {
    return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 3600 });
  }
  const row = firstRow(await env.DB.prepare(
    `SELECT phone_verified_at, phone_proof_method, created_at FROM users
      WHERE phone_e164 = ? AND country_code = ? AND status = 'active' AND deleted_at IS NULL`,
  ).bind(phone, cc).first());
  if (!row) return jsonNoStore({ found: false });
  if (!cleanTsOrNull(row.phone_verified_at) || !cleanTs(row.created_at)) {
    fail(500, 'internal_error');
  }
  const kyc = firstRow(await env.DB.prepare(
    `SELECT 1 AS ok FROM kyc_submissions ks JOIN users u ON u.id = ks.user_id
      WHERE u.phone_e164 = ? AND ks.country_code = ? AND ks.status = 'approved'
        AND (ks.badge_expires_at IS NULL OR ks.badge_expires_at > ?) LIMIT 1`,
  ).bind(phone, cc, Date.now()).first());
  if (kyc && kyc.ok !== 1) fail(500, 'internal_error');
  return jsonNoStore({
    found: true,
    phone_verified: row.phone_verified_at != null &&
      (row.phone_proof_method === 'telegram_contact' ||
       row.phone_proof_method === 'sms_otp'),
    identity_verified: false, // legally blocked (S09), never from KYC rows
    member_since: String(new Date(row.created_at as number).getUTCFullYear()),
    country_code: cc,
  });
}

// --- S10 account identity management (U-120) -------------------------------
// Email change with confirmation to BOTH addresses, password change,
// data export, and deletion with server-side re-authentication + 48h
// cancel. Deletion contract: POST /auth/request-account-deletion
// { confirm: true, current_password? | code? | mfa_code?, reason? }.
// Exactly one valid proof is required -- the current password when a
// password identity exists, a fresh OTP code (email/Telegram identity,
// purpose verify_contact via /api/auth/otp/request), or an MFA
// TOTP/recovery code when MFA is enrolled; any one of the methods the
// account actually has suffices. A stolen session alone never deletes
// an account. Social-only accounts (no password/OTP/MFA) with a
// verified email confirm through an emailed token instead (202
// confirmation_required, method email_link; POST
// /auth/me/delete/confirm). Cancel is the single POST
// /auth/me/cancel-deletion (48h cancel token returned once + emailed);
// GET /auth/me/deletion-status reports the window. Export first:
// GET /auth/me/export.
const DELETION_GRACE_MS = 48 * 3600000;

async function reauthMethods(env: Env, userId: string): Promise<{
  passwordHash: string | null;
  otp: { channel: 'email' | 'telegram'; destination: string } | null;
  mfaEnabled: boolean;
}> {
  const db = env.DB!;
  const pw = firstRow(await db.prepare(
    "SELECT password_hash FROM identities WHERE provider = 'password' AND user_id = ?",
  ).bind(userId).first());
  const passwordHash = pw && cleanText(pw.password_hash, 1, 1024)
    ? pw.password_hash : null;
  const rows: unknown = await db.prepare(
    "SELECT provider, provider_subject FROM identities WHERE user_id = ? AND provider IN ('email_otp','telegram_otp')",
  ).bind(userId).all();
  let otp: { channel: 'email' | 'telegram'; destination: string } | null = null;
  if (isRow(rows) && Array.isArray(rows.results)) {
    for (const r of rows.results) {
      if (!isRow(r) || !cleanText(r.provider_subject, 1, 254)) continue;
      if (r.provider === 'email_otp' && normalizeEmail(r.provider_subject)) {
        otp = { channel: 'email', destination: normalizeEmail(r.provider_subject)! };
        break;
      }
      if (r.provider === 'telegram_otp') {
        otp = { channel: 'telegram', destination: r.provider_subject };
      }
    }
  }
  let mfaEnabled = false;
  try {
    const mfaRow = firstRow(await db.prepare(
      'SELECT enabled_at FROM user_mfa WHERE user_id = ?',
    ).bind(userId).first());
    mfaEnabled = !!mfaRow && cleanTs(mfaRow.enabled_at);
  } catch { mfaEnabled = false; }
  return { passwordHash, otp, mfaEnabled };
}

// MFA re-auth proof (TOTP or recovery code) with the same lockout,
// replay-counter and recovery-claim persistence as handleMfa.
// Returns true only when the code is consumed successfully.
async function verifyMfaReauth(env: Env, userId: string,
    code: string): Promise<boolean> {
  if (!isMfaEncryptionConfigured(env.MFA_ENCRYPTION_KEY)) return false;
  const db = env.DB!;
  const now = Date.now();
  const rowRaw: unknown = await db.prepare(
    'SELECT * FROM user_mfa WHERE user_id = ?').bind(userId).first();
  if (!isRow(rowRaw) || rowRaw.user_id !== userId ||
      !cleanText(rowRaw.secret_encrypted, 1, 4096) ||
      !cleanTs(rowRaw.enabled_at) ||
      !(rowRaw.last_counter === null ||
        cleanInt(rowRaw.last_counter, 0, Number.MAX_SAFE_INTEGER)) ||
      !cleanInt(rowRaw.failed_attempts, 0, 1000000) ||
      !cleanTsOrNull(rowRaw.locked_until) ||
      !cleanTs(rowRaw.created_at) || !cleanTs(rowRaw.updated_at)) {
    return false;
  }
  const recoveryRaw: unknown = await db.prepare(
    `SELECT id, user_id, code_hash, used_at, created_at
       FROM mfa_recovery_codes WHERE user_id = ?`,
  ).bind(userId).all();
  if (!isRow(recoveryRaw) || !Array.isArray(recoveryRaw.results) ||
      recoveryRaw.results.length > 100 ||
      recoveryRaw.results.some((c) => !isRow(c) || !cleanId(c.id) ||
        c.user_id !== userId || !cleanText(c.code_hash, 1, 512) ||
        !cleanTsOrNull(c.used_at) || !cleanTs(c.created_at))) {
    fail(500, 'internal_error');
  }
  const r = await verifyLoginMfa({
    record: toRecord(rowRaw as unknown as MfaRow),
    recoveryRecords: recoveryRaw.results as RecoveryCodeRecord[],
    code, encryptionKey: env.MFA_ENCRYPTION_KEY, nowMs: now });
  if (!isRow(r) || typeof r.ok !== 'boolean') fail(500, 'internal_error');
  if (!r.ok) {
    if (isRow(r.record)) {
      if (!cleanInt(r.record.failed_attempts, 0, 1000000) ||
          !cleanTsOrNull(r.record.locked_until)) {
        fail(500, 'internal_error');
      }
      requireChanges(await db.prepare(
        'UPDATE user_mfa SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE user_id = ?',
      ).bind(r.record.failed_attempts, r.record.locked_until, now,
        userId).run(), 1);
    }
    return false;
  }
  if (r.method === 'totp' && typeof r.counter === 'number') {
    const adv = await db.prepare(
      `UPDATE user_mfa SET last_counter = ?, failed_attempts = 0,
         locked_until = NULL, updated_at = ?
       WHERE user_id = ? AND (last_counter IS NULL OR last_counter < ?)`,
    ).bind(r.counter, now, userId, r.counter).run();
    if (metaChanges(adv) !== 1) return false; // replayed counter
  } else if (r.method === 'recovery' && r.recoveryRecordId) {
    const used = await db.prepare(
      `UPDATE mfa_recovery_codes SET used_at = ?
       WHERE id = ? AND user_id = ? AND used_at IS NULL`,
    ).bind(now, r.recoveryRecordId, userId).run();
    if (metaChanges(used) !== 1) return false;
    requireChanges(await db.prepare(
      `UPDATE user_mfa SET failed_attempts = 0, locked_until = NULL,
         updated_at = ? WHERE user_id = ?`,
    ).bind(now, userId).run(), 1);
  } else {
    return false;
  }
  return true;
}

// Returns null when re-auth passes, else the error Response. Any ONE
// valid proof among the methods the account has passes (password /
// OTP code / MFA code); no proof at all is 403 reauth_required with
// the available methods, a wrong proof is 403 reauth_failed, and an
// account with no method is 403 reauth_no_method so the deletion
// flow can fall back to the emailed confirmation token.
async function verifyReauth(env: Env, d: SessionAccountDeps,
    user: UserRow, body: Body): Promise<Response | null> {
  const { passwordHash, otp, mfaEnabled } =
    await reauthMethods(env, user.id);
  const methods: string[] = [];
  if (passwordHash) methods.push('current_password');
  if (otp) methods.push('otp_code');
  if (mfaEnabled) methods.push('mfa_code');
  if (!methods.length) {
    return errorJson(403, 'reauth_no_method', 'reauth_no_method',
      { alternatives: ['link_email', 'link_telegram'] });
  }
  const givenPassword = typeof body.current_password === 'string'
    ? body.current_password : '';
  const givenCode = typeof body.code === 'string' ? body.code.trim() : '';
  const givenMfa = typeof body.mfa_code === 'string'
    ? body.mfa_code.trim() : '';
  if (!givenPassword && !givenCode && !givenMfa) {
    return errorJson(403, 'reauth_required', 'reauth_required', {
      methods,
      ...(otp ? {
        channel: otp.channel,
        destination_masked: maskDestination(otp.channel, otp.destination),
        otp_request: { path: '/api/auth/otp/request',
          channel: otp.channel, purpose: 'verify_contact' },
      } : {}),
    });
  }
  if (passwordHash && givenPassword) {
    const mode = passwordAuthMode(
      env as unknown as Record<string, string | undefined>);
    const ok = mode === 'external' && normalizeEmail(user.email)
      ? (await externalPassword(env, 'login',
          normalizeEmail(user.email)!, givenPassword)) === true
      : await verifyPassword(givenPassword, passwordHash);
    if (ok) return null;
  }
  if (otp && givenCode) {
    if (!d.consumeOtpChallenge) return notConfigured();
    const consumed: unknown = await d.consumeOtpChallenge({
      channel: otp.channel, destination: otp.destination, code: givenCode,
      purpose: 'verify_contact', nowMs: Date.now(),
    });
    if (isRow(consumed) && consumed.ok === true) return null;
  }
  if (mfaEnabled && givenMfa &&
      await verifyMfaReauth(env, user.id, givenMfa)) {
    return null;
  }
  return errorJson(403, 'reauth_failed', 'reauth_failed', { methods });
}

// Unlink re-auth (2026-12-31): removing a login method is a
// credential change, so a session alone never unlinks. Target and
// last-method checks run first (same 404/409 contract as before),
// then the same proof set as deletion/password-change
// (current_password / OTP code / mfa_code via verifyReauth).
// Social-only accounts get 403 reauth_no_method with the
// link_email/link_telegram alternatives -- never a silent bypass.
async function handleUnlinkRoute(
  request: Request, env: Env, d: SessionAccountDeps,
  auth: { user: UserRow }, now: number,
): Promise<Response> {
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const listed: unknown = await d.store.listIdentities(auth.user.id);
  const identities = Array.isArray(listed)
    ? listed.filter((i) => isRow(i) && cleanId(i.id)) : [];
  let target: Record<string, unknown> | null = null;
  if (typeof body.identity_id === 'string' && body.identity_id) {
    target = identities.find((i) => i.id === body.identity_id) ?? null;
  } else if (typeof body.provider === 'string' && body.provider) {
    target = identities.find((i) => i.provider === body.provider) ?? null;
  } else {
    return errorJson(400, 'identity_required', 'identity_required');
  }
  if (!target) {
    return errorJson(404, 'identity_not_found', 'identity_not_found');
  }
  if (identities.length <= 1) {
    return errorJson(409, 'last_login_method', 'last_login_method');
  }
  const reauth = await verifyReauth(env, d, auth.user, body);
  if (reauth) return reauth;
  return send(await handleUnlinkIdentity(d, auth as never, body, now));
}

async function scheduleDeletion(env: Env, user: UserRow): Promise<Response> {
  const db = env.DB!;
  const now = Date.now();
  const cancelToken = await mintAuthToken(
    env, user.id, 'cancel_deletion', DELETION_GRACE_MS);
  requireBatch(await db.batch([
    db.prepare(
      "UPDATE users SET status = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
    ).bind(now, now, user.id),
    db.prepare(
      'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
    ).bind(now, user.id),
    db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?')
      .bind(user.id),
  ]), [1, -1, -1]);
  const email = normalizeEmail(user.email);
  let cancelEmailSent = false;
  if (email) {
    cancelEmailSent = await sendAuthEmail(env, email, 'Shaary',
      authEmailLink(env, '/cancel-deletion', cancelToken,
        userLanguage(user), null));
  }
  return jsonNoStore({
    success: true, status: 'deletion_scheduled',
    cancel_deadline: new Date(now + DELETION_GRACE_MS).toISOString(),
    erasure_at: new Date(now + DELETION_GRACE_MS).toISOString(),
    // The caller just re-authenticated; handing them the cancel
    // token (also emailed) is what makes the 48h undo usable after
    // every session is revoked.
    cancel_token: cancelToken,
    cancel_email_sent: cancelEmailSent,
  });
}

async function handleDeleteAccount(request: Request, env: Env,
    d: SessionAccountDeps, auth: { user: UserRow }): Promise<Response> {
  const body = await readBody(request);
  if (!body || body.confirm !== true) {
    return errorJson(400, 'confirmation_required', 'confirmation_required',
      { export_path: '/api/auth/me/export' });
  }
  const reauth = await verifyReauth(env, d, auth.user, body);
  if (!reauth) return scheduleDeletion(env, auth.user);
  const code = await reauth.clone().json()
    .then((b: unknown) => isRow(b) ? b.code : null).catch(() => null);
  if (code !== 'reauth_no_method') return reauth;
  // Social-only account: the confirmed email inbox is the proof.
  // Only a verified, real address may receive the confirm token;
  // otherwise the honest exit is verifying/linking a contact first.
  const email = normalizeEmail(auth.user.email);
  if (!email || email.endsWith('.local') ||
      !cleanTs(auth.user.email_verified_at)) {
    return reauth;
  }
  const token = await mintAuthToken(env, auth.user.id, 'delete_confirm');
  const sent = await sendAuthEmail(env, email, 'Shaary',
    authEmailLink(env, '/delete-account', token,
      userLanguage(auth.user), null));
  return jsonNoStore({ success: true, status: 'confirmation_required',
    method: 'email_link', confirmation_email_sent: sent,
    message: 'confirm_deletion_via_email' }, 202);
}

// Unauthenticated token endpoints: cancel within 48h, confirm an
// emailed deletion, confirm an email change from the new inbox.
async function handleAccountToken(request: Request, env: Env,
    path: string): Promise<Response> {
  const d = deps(env); if (!d) return notConfigured();
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const db = env.DB!;
  if (path === '/api/auth/me/cancel-deletion') {
    if (body.token === undefined || body.token === null || body.token === '') {
      return errorJson(404, 'no_pending_deletion', 'no_pending_deletion');
    }
    const st = await authTokenState(env, body.token, 'cancel_deletion');
    if (st.state !== 'pending' || !st.userId) {
      return tokenStateError(st.state);
    }
    const row = firstRow(await db.prepare(
      'SELECT id, status, deleted_at FROM users WHERE id = ?',
    ).bind(st.userId).first());
    if (!row || row.status !== 'deleted' ||
        !cleanTs(row.deleted_at) ||
        Date.now() - row.deleted_at > DELETION_GRACE_MS) {
      return errorJson(410, 'deletion_cancel_window_closed',
        'deletion_cancel_window_closed');
    }
    const userId = await consumeAuthToken(env, body.token, 'cancel_deletion');
    if (!userId) return tokenStateError('consumed');
    requireChanges(await db.prepare(
      "UPDATE users SET status = 'active', deleted_at = NULL, updated_at = ? WHERE id = ? AND status = 'deleted'",
    ).bind(Date.now(), userId).run(), 1);
    return jsonNoStore({ success: true, status: 'deletion_cancelled',
      message: 'account_restored_login_required' });
  }
  if (path === '/api/auth/me/delete/confirm') {
    const st = await authTokenState(env, body.token, 'delete_confirm');
    if (st.state !== 'pending' || !st.userId) {
      return tokenStateError(st.state);
    }
    const user = validUser(await d.store.getUserById(st.userId), st.userId);
    if (!user || user.status !== 'active' || user.deleted_at != null) {
      return errorJson(409, 'account_not_active', 'account_not_active');
    }
    const userId = await consumeAuthToken(env, body.token, 'delete_confirm');
    if (!userId) return tokenStateError('consumed');
    return scheduleDeletion(env, user);
  }
  return errorJson(404, 'not_found', 'not_found');
}

// GET /api/auth/me/deletion-status: with ?token=<cancel_token> it
// reports the pending window; with a live session and no token the
// account is active, so nothing is pending. No credential = 401.
async function handleDeletionStatus(request: Request, env: Env,
    url: URL): Promise<Response> {
  const d = deps(env); if (!d) return notConfigured();
  const tokenRaw = singleParam(url, 'token');
  if (tokenRaw) {
    const st = await authTokenState(env, tokenRaw, 'cancel_deletion');
    if (st.state !== 'pending' || !st.userId) {
      return jsonNoStore({ requested: false, can_cancel: false,
        can_export: false, requested_at: null, cancel_until: null });
    }
    const row = firstRow(await env.DB!.prepare(
      'SELECT status, deleted_at FROM users WHERE id = ?',
    ).bind(st.userId).first());
    const pending = !!row && row.status === 'deleted' &&
      cleanTs(row.deleted_at) &&
      Date.now() - row.deleted_at <= DELETION_GRACE_MS;
    return jsonNoStore({
      requested: pending, can_cancel: pending, can_export: false,
      requested_at: pending
        ? new Date(row.deleted_at as number).toISOString() : null,
      cancel_until: pending
        ? new Date((row.deleted_at as number) + DELETION_GRACE_MS)
            .toISOString() : null,
    });
  }
  const token = bearerToken(request.headers.get('authorization'));
  const authRaw: unknown = await authenticate(d, token, Date.now());
  if (!isRow(authRaw) || authRaw.ok !== true) {
    return errorJson(401, 'invalid_token', 'invalid_token');
  }
  return jsonNoStore({ requested: false, can_cancel: false,
    can_export: true, requested_at: null, cancel_until: null });
}

async function handlePasswordChange(request: Request, env: Env,
    d: SessionAccountDeps,
    auth: { user: UserRow; session?: { id?: unknown } }): Promise<Response> {
  const gate = passwordModeGate(env); if (gate) return gate;
  const body = await readBody(request);
  if (!body) return errorJson(400, 'invalid_body', 'invalid_body');
  const bad = validatePassword(body.new_password);
  if (bad) {
    return errorJson(400, bad, bad, { password_policy: PASSWORD_POLICY });
  }
  const reauth = await verifyReauth(env, d, auth.user, body);
  if (reauth) return reauth;
  const db = env.DB!;
  const mode = passwordAuthMode(
    env as unknown as Record<string, string | undefined>);
  const now = Date.now();
  if (mode === 'external') {
    const email = normalizeEmail(auth.user.email);
    const ok = email ? await externalPassword(
      env, 'reset', email, body.new_password as string) : null;
    if (ok !== true) return notConfigured();
  } else {
    const hash = await hashPassword(body.new_password as string);
    requireBatch(await db.batch([
      db.prepare(
        "DELETE FROM identities WHERE provider = 'password' AND user_id = ?",
      ).bind(auth.user.id),
      db.prepare(
        `INSERT INTO identities (id,user_id,provider,provider_subject,email,password_hash,password_algo,linked_at,last_used_at)
         VALUES (?,?, 'password', ?, ?, ?, 'pbkdf2-sha256', ?, ?)`,
      ).bind(crypto.randomUUID(), auth.user.id, auth.user.id,
        normalizeEmail(auth.user.email), hash, now, now),
    ]), [-1, 1]);
  }
  // Other sessions die; the current one (which just re-authenticated)
  // survives so the user is not logged out by their own change.
  const sid = cleanId(auth.session?.id) ? auth.session.id : null;
  const revoked = await db.prepare(
    'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?',
  ).bind(now, auth.user.id, sid ?? '').run();
  return jsonNoStore({ success: true, password_changed: true,
    other_sessions_revoked: metaChanges(revoked) ?? 0 });
}

async function handleExport(env: Env, _d: SessionAccountDeps,
    auth: { user: UserRow }): Promise<Response> {
  const db = env.DB!;
  const user = auth.user;
  const rows = async (sql: string, binds: unknown[]): Promise<Row[]> => {
    try {
      const res: unknown = await db.prepare(sql).bind(...binds).all();
      return isRow(res) && Array.isArray(res.results)
        ? res.results.filter(isRow) : [];
    } catch { return []; } // partial deploy: absent table = empty section
  };
  const identities = await rows(
    'SELECT provider, email, linked_at, last_used_at FROM identities WHERE user_id = ? ORDER BY linked_at ASC',
    [user.id]);
  const sessions = await rows(
    'SELECT id, device_label, platform, created_at, last_used_at, expires_at, revoked_at FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 100',
    [user.id]);
  const listings = await rows(
    'SELECT id, title, status, country_code, city_id, price_minor, currency_code, created_at, updated_at FROM listings WHERE seller_id = ? AND country_code = ? ORDER BY created_at DESC LIMIT 500',
    [user.id, user.country_code]);
  const favorites = await rows(
    'SELECT listing_id, country_code, created_at FROM favorites WHERE user_id = ? AND country_code = ? ORDER BY created_at DESC LIMIT 500',
    [user.id, user.country_code]);
  const conversations = await rows(
    `SELECT m.conversation_id, m.sender_id, m.kind, m.body, m.created_at
       FROM messages m
       JOIN conversation_participants cp
         ON cp.conversation_id = m.conversation_id AND cp.user_id = ?
      WHERE m.country_code = ? AND m.deleted_for_all_at IS NULL
        AND m.seq > cp.cleared_before_seq
      ORDER BY m.created_at DESC LIMIT 500`,
    [user.id, user.country_code]);
  return jsonNoStore({
    exported_at: new Date().toISOString(),
    format: 'shaary-account-export/v1',
    account: presentMe(user),
    identities,
    sessions: sessions.map((s) => ({
      ...s, current: false,
      revoked: s.revoked_at !== null && s.revoked_at !== undefined,
    })),
    listings,
    favorites,
    conversations,
    deletion: {
      grace_hours: 48,
      note: 'Deletion is reversible for 48 hours via the cancel token; after that the account is erased.',
    },
  });
}

// Returns null when the path is not a Phase 1 route (router falls through).
export async function handlePhase1Request(
  request: Request, env: Env,
): Promise<Response | null> {
  try {
    return await handlePhase1Inner(request, env);
  } catch (e) {
    if (e instanceof RouteError) return errorJson(e.status, e.code, e.code, e.extra);
    // Containment: DB/auth/core throws never leave with internals.
    const path = (() => { try { return new URL(request.url).pathname; }
      catch { return ''; } })();
    if (!path.startsWith('/api/auth/') && path !== '/api/users/me/kyc' &&
        path !== '/api/verify/phone') return null;
    // D1 outage / daily read limit during sign-in is a temporary
    // busy state (503 + Retry-After + localized message), never a
    // raw 500 and never a wrong-credentials verdict.
    if (isDbUnavailableError(e)) return serviceBusyResponse();
    return errorJson(500, 'internal_error', 'internal_error');
  }
}

async function handlePhase1Inner(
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
  // OAuth mobile bridge: provider returns here, we 302 same-origin to the
  // web callback carrying only provider + bounded code/state/error. Any
  // caller-supplied redirect target is ignored (no open redirect). Must
  // run before the authenticated fallthrough below, which 401s guests.
  const callbackRedirect = path.match(/^\/api\/auth\/(snapchat|x)\/callback-redirect$/);
  if (callbackRedirect) {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    // Forward into the real callback handler: the web /auth/callback
    // page only consumes fragment tokens, so landing there with a
    // raw code/state was a dead end (no_tokens) for web and mobile
    // alike whenever a provider console registered this legacy
    // redirect URI. The handler re-checks cookie/binder/mobile
    // state binding and 302s to the app scheme or web callback.
    const target = new URL(
      '/api/auth/' + callbackRedirect[1]! + '/callback', url.origin);
    for (const name of ['code', 'state', 'error']) {
      const v = url.searchParams.get(name);
      if (v !== null && v.length >= 1 && v.length <= 2048 &&
          !/[\u0000-\u001f\u007f]/.test(v)) {
        target.searchParams.set(name, v);
      }
    }
    if (!target.searchParams.has('code') && !target.searchParams.has('error')) {
      target.searchParams.set('error', 'provider_callback_missing');
    }
    return new Response(null, {
      status: 302,
      headers: { location: target.toString(), 'cache-control': 'no-store' },
    });
  }
  const legacyRes = await handleLegacyAuth(request, env, path, method);
  if (legacyRes) return legacyRes;
  if (path === '/api/auth/me/cancel-deletion' ||
      path === '/api/auth/me/delete/confirm') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handleAccountToken(request, env, path);
  }
  if (path === '/api/auth/me/deletion-status') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    return handleDeletionStatus(request, env, url);
  }

  if (path === '/api/auth/apple/native') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handleNative(request, env, 'apple');
  }
  const socialDepsReady = deps(env);
  // Without DB/signing the flow can never complete: answer 503 at
  // /start instead of 302ing the user through provider consent and
  // burning their code on a 501 at /callback (nonce single-use was
  // also silently unenforced with empty deps).
  if (!socialDepsReady &&
      /^\/api\/auth\/(google|apple|snapchat|x)\/(start|callback)$/.test(path)) {
    return notConfigured();
  }
  const social: unknown = await handleSocialAuthRequest(request,
    env as unknown as Record<string, string | undefined>,
    socialDepsReady ? socialDeps(env, socialDepsReady) : {});
  if (social) {
    if (!(social instanceof Response)) fail(500, 'internal_error');
    return social;
  }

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
  const authRaw: unknown = await authenticate(d, token, now);
  if (!isRow(authRaw) || typeof authRaw.ok !== 'boolean') {
    fail(500, 'internal_error');
  }
  if (!authRaw.ok) return send(authRaw as unknown as HandlerResult);
  const authUser = validUser(authRaw.user);
  const claims = isRow(authRaw.claims) ? authRaw.claims : null;
  if (!authUser || authUser.status !== 'active' || authUser.deleted_at != null ||
      (claims !== null && claims.sub !== undefined && claims.sub !== authUser.id)) {
    return errorJson(401, 'invalid_token', 'invalid_token');
  }
  const auth = { ...authRaw, user: authUser } as { user: UserRow } &
    Record<string, unknown>;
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
      countOf(firstRow(await db.prepare(sql).bind(auth.user.id, cc).first()));
    const rating = firstRow(await db.prepare(
      "SELECT COALESCE(AVG(stars),0) AS avg, COUNT(*) AS n FROM deal_ratings WHERE subject_id = ? AND country_code = ? AND status = 'revealed'",
    ).bind(auth.user.id, cc).first());
    if (!rating || typeof rating.avg !== 'number' ||
        !Number.isFinite(rating.avg) || rating.avg < 0 || rating.avg > 5 ||
        !cleanInt(rating.n, 0, 1000000000)) {
      fail(500, 'internal_error');
    }
    return jsonNoStore({
      country_code: cc,
      total_listings: await one('SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? AND country_code = ?'),
      active_listings: await one("SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? AND country_code = ? AND status = 'active'"),
      sold_listings: await one("SELECT COUNT(*) AS n FROM listings WHERE seller_id = ? AND country_code = ? AND status = 'sold'"),
      confirmed_deals: await one("SELECT COUNT(*) AS n FROM deal_confirmations WHERE seller_id = ? AND country_code = ? AND status = 'confirmed'"),
      favorites_count: await one('SELECT COUNT(*) AS n FROM favorites WHERE user_id = ? AND country_code = ?'),
      rating_avg: rating.avg, rating_count: rating.n,
      joined_at: auth.user.created_at,
    });
  }
  if (path === '/api/auth/request-account-deletion') {
    return method === 'POST'
      ? handleDeleteAccount(request, env, d, auth)
      : methodNotAllowed(['POST']);
  }
  if (path === '/api/auth/me/export') {
    return method === 'GET'
      ? handleExport(env, d, auth)
      : methodNotAllowed(['GET']);
  }
  if (path === '/api/auth/me/password') {
    return method === 'POST'
      ? handlePasswordChange(request, env, d, auth as never)
      : methodNotAllowed(['POST']);
  }
  if (path === '/api/users/me/kyc') {
    // S09 legal block: official identity collection is BLOCKED. No
    // document or selfie is accepted in any environment, whatever
    // KYC_ENABLED says; activation needs an official provider
    // (e.g. Nafath) plus legal review, not an env flag or admin UI.
    const db = env.DB!;
    const latest = firstRow(await db.prepare(
      'SELECT status FROM kyc_submissions WHERE user_id = ? AND country_code = ? ORDER BY created_at DESC LIMIT 1',
    ).bind(auth.user.id, auth.user.country_code).first());
    const shape = {
      enabled: false,
      legally_blocked: true,
      status: typeof latest?.status === 'string' ? latest.status : 'none',
      badge_active: false,
      badge_expires_at: null,
      claim: 'identity_badge_legally_blocked_no_document_collection',
      document_types: [] as string[],
      note_ar: 'شارة الهوية الرسمية محجوبة قانونيًا حاليًا، ولا تُجمع صورة هوية أو سيلفي. الثقة الحالية سلوكية: هاتف مؤكد وصفقات مؤكدة وتقييم بعد صفقة.',
    };
    if (method === 'GET') return jsonNoStore(shape);
    if (method === 'DELETE') {
      const res = await db.prepare(
        "UPDATE kyc_submissions SET status = 'withdrawn', front_key = NULL, " +
        'back_key = NULL, selfie_key = NULL, badge_expires_at = NULL, ' +
        "updated_at = ? WHERE user_id = ? AND country_code = ? " +
        "AND status IN ('pending','approved','purged')",
      ).bind(now, auth.user.id, auth.user.country_code).run();
      const changed = metaChanges(res);
      if (changed === null || changed > 1000) fail(500, 'internal_error');
      return jsonNoStore({ ...shape,
        status: changed > 0 ? 'withdrawn' : shape.status,
        badge_revoked: changed > 0 });
    }
    if (method !== 'POST') return methodNotAllowed(['GET', 'POST', 'DELETE']);
    return errorJson(403, 'kyc_legally_blocked', 'kyc_legally_blocked',
      { note_ar: shape.note_ar });
  }
  switch (path) {
    case '/api/auth/logout':
      return method === 'POST' ? send(await handleLogout(d, auth as never, now))
        : methodNotAllowed(['POST']);
    case '/api/auth/sessions/logout-all':
      return method === 'POST' ? send(await handleLogoutAll(d, auth as never, now))
        : methodNotAllowed(['POST']);
    case '/api/auth/me':
      if (method === 'GET') return send(await handleGetMe(d, auth as never));
      if (method === 'PUT' || method === 'PATCH') {
        return send(await handleUpdateProfile(d, auth as never, await readBody(request), now));
      }
      return methodNotAllowed(['GET', 'PUT', 'PATCH']);
    case '/api/auth/sessions':
      return method === 'GET' ? send(await handleListSessions(d, auth as never, now))
        : methodNotAllowed(['GET']);
    case '/api/auth/me/identities':
      return method === 'GET' ? send(await handleListIdentities(d, auth as never))
        : methodNotAllowed(['GET']);
    case '/api/auth/me/link-contact':
      return method === 'POST'
        ? send(await handleLinkContact(d, auth as never, await readBody(request), now))
        : methodNotAllowed(['POST']);
    case '/api/auth/me/unlink-identity':
      return method === 'POST'
        ? handleUnlinkRoute(request, env, d, auth, now)
        : methodNotAllowed(['POST']);
    default:
      if (sessionMatch) {
        if (method !== 'DELETE') return methodNotAllowed(['DELETE']);
        let sessionId: string;
        try { sessionId = decodeURIComponent(sessionMatch[1]!); }
        catch { return errorJson(404, 'session_not_found', 'session_not_found'); }
        if (!cleanId(sessionId)) {
          return errorJson(404, 'session_not_found', 'session_not_found');
        }
        return send(await handleRevokeSession(d, auth as never, sessionId, now));
      }
      return null;
  }
}
