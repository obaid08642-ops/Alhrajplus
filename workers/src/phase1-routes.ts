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
  regenerateRecoveryCodes, isMfaEncryptionConfigured, MFA_PENDING_TTL_MS,
  type UserMfaRecord,
  type RecoveryCodeRecord,
} from './mfa.mjs';
import { mfaGateResponse, mfaGateBody, handleMfaLoginVerify } from './mfa-gate.ts';
import { adminMfaRequired } from './admin-gate.ts';
import { verifyOtpChallenge, maskDestination } from './auth.mjs';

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
  if (typeof v.status !== 'string' ||
      !['active', 'suspended', 'deleted', 'pending'].includes(v.status)) return null;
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

async function insertIdentity(env: Env, userId: string, profile: SocialProfile): Promise<void> {
  const now = Date.now();
  // Plain INSERT: OR IGNORE masked an identity owned by another user
  // (race) while the caller still issued a session for the wrong account.
  if (!cleanId(userId) || !isRow(profile) ||
      !['google', 'apple', 'x', 'snapchat'].includes(profile.provider as string) ||
      !cleanText(profile.subject, 1, 512) ||
      (profile.email !== null && profile.email !== undefined &&
       !cleanText(profile.email, 3, 254))) {
    fail(500, 'internal_error');
  }
  requireChanges(await env.DB!.prepare(
    `INSERT INTO identities
       (id, user_id, provider, provider_subject, email, phone_e164, linked_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
  ).bind(crypto.randomUUID(), userId, profile.provider, profile.subject,
    profile.email ?? null, now, now).run(), 1);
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
  requireChanges(await env.DB!.prepare(
    `INSERT INTO users (id, country_code, display_name, email, phone_e164,
       locale, role, status, email_verified_at, phone_verified_at,
       last_seen_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, 'ar', 'user', 'active', ?, NULL, ?, ?, ?)`,
  ).bind(user.id, user.country_code, user.display_name, user.email ?? null,
    user.email_verified_at, now, now, now).run(), 1);
  await insertIdentity(env, user.id, plan.profile);
  return user;
}

function socialDeps(env: Env, d: SessionAccountDeps) {
  return {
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
    issueSession: async (user: { id: string } | null) => {
      if (!user || !cleanId(user.id)) return null;
      const full = validUser(await d.store.getUserById(user.id), user.id);
      if (!full || full.status !== 'active' || full.deleted_at != null) return null;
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
  const emailUser = !identityUser && profile.email && profile.emailVerified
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
  {
    // One-time replay claim for BOTH providers: a stolen native
    // id_token must not be replayable until its exp (~1h).
    const hash = await sha256Hex(provider + '-native:' + tokenRaw);
    let replay: unknown;
    try {
      replay = await env.DB!.prepare(
        `INSERT INTO native_token_replays (token_hash, provider, subject, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(hash, provider, profile.subject, Date.now() + 24 * 60 * 60 * 1000,
        Date.now()).run();
    } catch { return errorJson(401, 'token_already_used', 'token_already_used'); }
    requireChanges(replay, 1);
  }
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
  const gate = await mfaGateResponse(env, env.DB!, user);
  if (gate) return gate;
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
async function rateRecord(env: Env, kind: string, keyHash: string, country: string | null): Promise<void> {
  requireChanges(await env.DB!.prepare(
    'INSERT INTO auth_rate_events (id,kind,key_hash,country_code,created_at) VALUES (?,?,?,?,?)',
  ).bind(crypto.randomUUID(), kind, keyHash,
    country !== null && exactCountry(country) === country ? country : null,
    Date.now()).run(), 1);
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
async function mintAuthToken(env: Env, userId: string, purpose: string): Promise<string> {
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
  ).bind(crypto.randomUUID(), userId, purpose, await sha256Hex(token), now + 3600000, now).run(), 1);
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
async function issueForUser(env: Env, d: SessionAccountDeps, user: UserRow): Promise<Response> {
  const checked = validUser(user, user?.id);
  if (!checked || checked.status !== 'active' || checked.deleted_at != null) {
    fail(500, 'internal_error');
  }
  const gate: unknown = await mfaGateBody(env, env.DB!, checked);
  if (gate) {
    if (!isRow(gate)) fail(500, 'internal_error');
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
    const tokenRaw = method === 'GET'
      ? singleParam(new URL(request.url), 'token')
      : (await readBody(request))?.token;
    const userId = await consumeAuthToken(env, tokenRaw, 'verify_email');
    if (!userId) return errorJson(400, 'invalid_token', 'invalid_token');
    requireChanges(await env.DB!.prepare(
      'UPDATE users SET email_verified_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    ).bind(Date.now(), Date.now(), userId).run(), 1);
    return jsonNoStore({ success: true, email_verified: true });
  }
  if (method !== 'POST') return methodNotAllowed(['POST']);
  const body = await readBody(request);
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
    if (bad) return errorJson(400, bad, bad);
    // Hash BEFORE consuming the single-use token: a hashing failure must
    // not burn the token and strand the account.
    const mode = passwordAuthMode(env as unknown as Record<string, string | undefined>);
    const hash = mode === 'local_pbkdf2' ? await hashPassword(pw as string) : null;
    const userId = await consumeAuthToken(env, body.token, 'reset_password');
    if (!userId) return errorJson(400, 'invalid_token', 'invalid_token');
    const now = Date.now();
    if (mode === 'external') {
      const owner = firstRow(await db.prepare('SELECT email FROM users WHERE id = ?')
        .bind(userId).first());
      const ownerEmail = owner && cleanText(owner.email, 3, 254)
        ? normalizeEmail(owner.email) : null;
      const okExt = ownerEmail
        ? await externalPassword(env, 'reset', ownerEmail, pw as string) : null;
      if (okExt !== true) return errorJson(503, 'provider_not_configured', 'provider_not_configured');
    } else {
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
    const userRaw: unknown = await d.store.findUserByEmail(email);
    const user = validUser(userRaw);
    if (user && normalizeEmail(user.email) === email &&
        user.status === 'active' && user.deleted_at == null) {
      const purpose = path.endsWith('forgot-password') ? 'reset_password' : 'verify_email';
      const recent = countOf(firstRow(await db.prepare(
        'SELECT COUNT(*) AS n FROM auth_tokens WHERE user_id = ? AND purpose = ? AND created_at > ?',
      ).bind(user.id, purpose, Date.now() - 3600000).first()));
      if (recent < 3 && (purpose === 'reset_password' || user.email_verified_at == null)) {
        const token = await mintAuthToken(env, user.id, purpose);
        const base = safeSiteBase(env.PUBLIC_SITE_URL);
        await sendAuthEmail(env, email, 'Shaary',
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
      email, phone_e164: phoneE164, locale: 'ar', role: 'user', status: 'active',
      email_verified_at: null, phone_verified_at: null,
      presence_visibility: 'everyone', created_at: now, updated_at: now, deleted_at: null,
    } as UserRow;
    let regBatch: unknown;
    try {
      // User + identity in one batch: no orphan account if identity fails.
      regBatch = await db.batch([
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
    requireBatch(regBatch, [1, 1]);
    const token = await mintAuthToken(env, user.id, 'verify_email');
    const base = safeSiteBase(env.PUBLIC_SITE_URL);
    const sent = await sendAuthEmail(env, email, 'Shaary',
      `${base}/api/auth/verify-email?token=${token}`);
    const res = await issueForUser(env, d, user);
    const payload: unknown = await res.json().catch(() => null);
    if (!isRow(payload)) fail(500, 'internal_error');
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
    await rateRecord(env, 'login_fail', idHash, user?.country_code ?? null);
    await rateRecord(env, 'login_fail', ipHash, null);
    return errorJson(401, 'invalid_credentials', 'invalid_credentials');
  }
  const cleared = await db.prepare(
    "DELETE FROM auth_rate_events WHERE kind = 'login_fail' AND key_hash = ?",
  ).bind(idHash).run();
  if (metaChanges(cleared) === null) fail(500, 'internal_error');
  return issueForUser(env, d, user);
}

// Phone verification without SMS (owner decision: no Twilio): an OTP is
// sent to a channel the account already controls -- linked Telegram or
// verified email (or an explicit channel+identifier in the body) -- and
// confirming it claims the phone for the account's own country only.
async function sendOtpText(env: Env, channel: string, destination: string, code: string): Promise<boolean> {
  const text = 'Your Shaary verification code is ' + code +
    '. It expires in ' + Math.round(OTP_TTL_MS / 60000) + ' minutes.';
  if (channel === 'email') return sendAuthEmail(env, destination, 'Shaary code', text);
  if (!present(env.TELEGRAM_BOT_TOKEN) ||
      !/^[A-Za-z0-9:_-]{10,128}$/.test(env.TELEGRAM_BOT_TOKEN) ||
      !cleanText(destination, 1, 128)) return false;
  try {
    const res = await fetch(
      'https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage',
      { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: destination, text }) });
    return isRow(res) && res.ok === true;
  } catch { return false; }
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
  if (action === 'start') {
    const keyHash = await sha256Hex('phone_start:' + user.id);
    if (await rateCount(env, 'phone_start', keyHash, 900000) >= 3) {
      return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 900 });
    }
    // Destination: explicit channel+identifier, else linked telegram,
    // else verified email. No channel = honest 422, never a fake send.
    // An explicit channel/identifier is honoured exactly or rejected:
    // silently falling back would send the code somewhere the user
    // did not ask for.
    if (body.channel !== null && body.channel !== undefined &&
        body.channel !== 'telegram' && body.channel !== 'email') {
      return errorJson(400, 'otp_channel_invalid', 'otp_channel_invalid');
    }
    let channel: 'telegram' | 'email' | null =
      body.channel === 'telegram' || body.channel === 'email'
        ? body.channel : null;
    let destination: string | null = null;
    if (channel) {
      destination = typeof body.identifier === 'string'
        ? normalizeIdentifier(channel, body.identifier) : null;
      if (!destination || !cleanText(destination, 1, 254)) {
        return errorJson(400, 'otp_identifier_invalid', 'otp_identifier_invalid');
      }
    } else {
      if (body.identifier !== null && body.identifier !== undefined) {
        return errorJson(400, 'otp_channel_invalid', 'otp_channel_invalid');
      }
      const tg = firstRow(await db.prepare(
        "SELECT provider_subject FROM identities WHERE provider = 'telegram_otp' AND user_id = ?",
      ).bind(user.id).first());
      if (tg && cleanText(tg.provider_subject, 1, 128)) {
        channel = 'telegram'; destination = tg.provider_subject;
      } else if (!tg && user.email && user.email_verified_at != null &&
                 normalizeEmail(user.email)) {
        channel = 'email'; destination = normalizeEmail(user.email);
      }
    }
    if (!channel || !destination) {
      return errorJson(422, 'otp_channel_required', 'otp_channel_required',
        { alternatives: ['telegram_otp', 'email_otp'],
          note: 'No SMS: link Telegram or verify email first, or pass channel+identifier.' });
    }
    const owner = firstRow(await db.prepare(
      'SELECT id FROM users WHERE phone_e164 = ? AND deleted_at IS NULL AND id <> ?',
    ).bind(phone, user.id).first());
    if (owner) {
      if (!cleanId(owner.id)) fail(500, 'internal_error');
      return errorJson(409, 'phone_already_registered', 'phone_already_registered');
    }
    const now = Date.now();
    const challenge: unknown = await createOtpChallenge(
      { channel, destination, nowMs: now, purpose: 'verify_contact' });
    if (!isRow(challenge) || !cleanId(challenge.id) ||
        !cleanText(challenge.code, 4, 12) ||
        !cleanText(challenge.codeHash, 1, 512) ||
        !cleanInt(challenge.maxAttempts, 1, 100) ||
        !cleanTs(challenge.expiresAtMs)) {
      fail(500, 'internal_error');
    }
    requireBatch(await db.batch([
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
    ]), [-1, 1, -1, 1]);
    const sent = await sendOtpText(env, channel, destination, challenge.code as string);
    if (!sent) {
      requireBatch(await db.batch([
        db.prepare('UPDATE otp_challenges SET consumed_at = ? WHERE id = ?')
          .bind(Date.now(), challenge.id),
        db.prepare('DELETE FROM phone_verifications WHERE user_id = ?').bind(user.id),
      ]), [1, 1]);
      return errorJson(502, 'provider_send_failed', 'provider_send_failed', { channel });
    }
    await rateRecord(env, 'phone_start', keyHash, user.country_code);
    return jsonNoStore({
      sent: true, channel,
      destination_masked: maskDestination(channel, destination as string),
      phone_last4: phone.slice(-4),
      expires_in: Math.round(OTP_TTL_MS / 1000),
    });
  }
  // confirm
  const pending = firstRow(await db.prepare(
    'SELECT * FROM phone_verifications WHERE user_id = ? AND phone_e164 = ? AND country_code = ?',
  ).bind(user.id, phone, user.country_code).first());
  if (!pending || !cleanId(pending.id) || pending.user_id !== user.id ||
      pending.phone_e164 !== phone || pending.country_code !== user.country_code ||
      (pending.channel !== 'telegram' && pending.channel !== 'email') ||
      !cleanText(pending.destination, 1, 254) ||
      !cleanId(pending.challenge_id) || !cleanTs(pending.expires_at) ||
      pending.expires_at <= Date.now()) {
    return errorJson(400, 'invalid_code', 'invalid_code');
  }
  const row = firstRow(await db.prepare(
    'SELECT id,channel,destination,purpose,code_hash,attempts,max_attempts,expires_at,consumed_at FROM otp_challenges WHERE id = ?',
  ).bind(pending.challenge_id).first());
  if (row && (row.id !== pending.challenge_id ||
      row.channel !== pending.channel ||
      row.destination !== pending.destination ||
      row.purpose !== 'verify_contact' ||
      !cleanText(row.code_hash, 1, 512) ||
      !cleanInt(row.attempts, 0, 1000) ||
      !cleanInt(row.max_attempts, 1, 1000) ||
      !cleanTs(row.expires_at) || !cleanTsOrNull(row.consumed_at))) {
    return errorJson(400, 'invalid_code', 'invalid_code');
  }
  const verdict: unknown = await verifyOtpChallenge(
    row ? { channel: row.channel as string, destination: row.destination as string,
      codeHash: row.code_hash as string, attempts: row.attempts as number,
      maxAttempts: row.max_attempts as number, expiresAtMs: row.expires_at as number,
      consumedAtMs: row.consumed_at as number | null } : null,
    body.code, Date.now());
  if (!isRow(verdict) || typeof verdict.ok !== 'boolean') {
    return errorJson(400, 'invalid_code', 'invalid_code');
  }
  if (!verdict.ok || !row) {
    if (row && cleanInt(verdict.attempts, 0, 1000) &&
        verdict.attempts > (row.attempts as number)) {
      requireChanges(await db.prepare(
        'UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ? AND consumed_at IS NULL AND attempts < max_attempts',
      ).bind(row.id).run(), 1);
    }
    return errorJson(400, 'invalid_code', 'invalid_code',
      { attempts_remaining: cleanInt(verdict.attemptsRemaining, 0, 1000)
          ? verdict.attemptsRemaining : 0 });
  }
  const consumed = await db.prepare(
    'UPDATE otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
  ).bind(Date.now(), row.id).run();
  if (metaChanges(consumed) !== 1) return errorJson(400, 'invalid_code', 'invalid_code');
  const now = Date.now();
  let claimBatch: unknown;
  try {
    claimBatch = await db.batch([
      db.prepare(
        'UPDATE users SET phone_e164 = ?, phone_verified_at = ?, updated_at = ? WHERE id = ?',
      ).bind(phone, now, now, user.id),
      db.prepare('DELETE FROM phone_verifications WHERE user_id = ?').bind(user.id),
    ]);
  } catch {
    return errorJson(409, 'phone_already_registered', 'phone_already_registered');
  }
  requireBatch(claimBatch, [1, 1]);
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
  if (await rateCount(env, 'verify_phone', ipHash, 3600000) >= 30) {
    return errorJson(429, 'rate_limited', 'rate_limited', { retry_after_seconds: 3600 });
  }
  await rateRecord(env, 'verify_phone', ipHash, cc);
  const row = firstRow(await env.DB.prepare(
    `SELECT phone_verified_at, created_at FROM users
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
    phone_verified: row.phone_verified_at != null,
    identity_verified: !!kyc && env.KYC_ENABLED === 'true',
    member_since: String(new Date(row.created_at as number).getUTCFullYear()),
    country_code: cc,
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
    const target = new URL('/auth/callback', url.origin);
    target.searchParams.set('provider', callbackRedirect[1]!);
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

  if (path === '/api/auth/google' || path === '/api/auth/apple/native') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return handleNative(request, env, path.endsWith('native') ? 'apple' : 'google');
  }
  const socialDepsReady = deps(env);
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
      "SELECT COALESCE(AVG(stars),0) AS avg, COUNT(*) AS n FROM seller_ratings WHERE seller_id = ? AND country_code = ? AND status = 'visible'",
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
      favorites_count: await one('SELECT COUNT(*) AS n FROM favorites WHERE user_id = ? AND country_code = ?'),
      rating_avg: rating.avg, rating_count: rating.n,
      joined_at: auth.user.created_at,
    });
  }
  if (path === '/api/auth/request-account-deletion') {
    return method === 'POST'
      ? send(await handleRequestAccountDeletion(d, auth as never, await readBody(request), now))
      : methodNotAllowed(['POST']);
  }
  if (path === '/api/users/me/kyc') {
    const db = env.DB!;
    const enabled = env.KYC_ENABLED === 'true';
    const latest = firstRow(await db.prepare(
      'SELECT * FROM kyc_submissions WHERE user_id = ? AND country_code = ? ORDER BY created_at DESC LIMIT 1',
    ).bind(auth.user.id, auth.user.country_code).first());
    if (latest && (latest.user_id !== auth.user.id ||
        latest.country_code !== auth.user.country_code ||
        typeof latest.status !== 'string' ||
        !['pending', 'approved', 'rejected', 'withdrawn', 'expired']
          .includes(latest.status) ||
        !cleanTsOrNull(latest.badge_expires_at ?? null))) {
      fail(500, 'internal_error');
    }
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
        "UPDATE kyc_submissions SET status = 'withdrawn', badge_expires_at = NULL, updated_at = ? WHERE user_id = ? AND country_code = ? AND status IN ('pending','approved')",
      ).bind(now, auth.user.id, auth.user.country_code).run();
      const changed = metaChanges(res);
      if (changed === null || changed > 1000) fail(500, 'internal_error');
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
    const key = (v: unknown): string | null =>
      typeof v === 'string' && v.startsWith(prefix) &&
      v.length > prefix.length && v.length <= 512 &&
      !v.includes('..') && !v.includes('\\') && !v.includes('//') &&
      !v.startsWith('/') && !CONTROL_OR_BIDI_RE.test(v) &&
      v.split('/').every((seg) => seg.length > 0 && seg !== '.' &&
        /^[A-Za-z0-9._-]+$/.test(seg)) ? v : null;
    if (!key(body?.front_key)) {
      return errorJson(400, 'front_document_required', 'front_document_required',
        { key_prefix: prefix });
    }
    for (const name of ['back_key', 'selfie_key'] as const) {
      if (body?.[name] !== null && body?.[name] !== undefined &&
          !key(body[name])) {
        return errorJson(400, 'document_key_invalid', 'document_key_invalid',
          { key_prefix: prefix });
      }
    }
    const pending = firstRow(await db.prepare(
      "SELECT id FROM kyc_submissions WHERE user_id = ? AND country_code = ? AND status = 'pending'",
    ).bind(auth.user.id, auth.user.country_code).first());
    if (pending) {
      if (!cleanId(pending.id)) fail(500, 'internal_error');
      return errorJson(409, 'kyc_already_pending', 'kyc_already_pending');
    }
    requireChanges(await db.prepare(
      `INSERT INTO kyc_submissions (id,user_id,country_code,document_type,front_key,back_key,selfie_key,status,consent_version,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,'pending','v1',?,?)`,
    ).bind(crypto.randomUUID(), auth.user.id, auth.user.country_code, docType,
      key(body?.front_key), key(body?.back_key), key(body?.selfie_key), now, now).run(), 1);
    return jsonNoStore({ ...shape, status: 'pending' }, 201);
  }
  switch (path) {
    case '/api/auth/logout':
      return method === 'POST' ? send(await handleLogout(d, auth as never, now))
        : methodNotAllowed(['POST']);
    case '/api/auth/logout-all':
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
        ? send(await handleUnlinkIdentity(d, auth as never, await readBody(request), now))
        : methodNotAllowed(['POST']);
    case '/api/auth/me/delete':
      return method === 'POST'
        ? send(await handleRequestAccountDeletion(d, auth as never, await readBody(request), now))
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
