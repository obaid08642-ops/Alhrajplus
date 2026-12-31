// Phase 1 slice: sessions + profile + account linking (handler-level logic).
//
// Pure, dependency-free logic shared by the Worker route layer (later slice
// wires these to HTTP) and the node test suite. Every handler takes injected
// deps and returns { status, body } with the legacy envelope: plain JSON on
// success, { detail, code, ... } on error. No handler reads env, the clock,
// or the network directly: nowMs, ids, the signing key, the store, and OTP
// consumption are all injected, so the exact code that runs on the edge is
// the code under test.
//
// Store interface (deps.store) -- implemented by createD1Store(db) below for
// D1, and by an in-memory fake in tests. Methods whose names say so MUST be
// atomic (single conditional statement, or one D1 batch = one transaction):
//   getUserById(id) -> userRow|null
//   findUserByEmail(email) / findUserByPhone(phoneE164) -> userRow|null
//     (live accounts only: deleted_at IS NULL, matching the partial unique
//     indexes in migration 0001)
//   updateUserProfile(userId, patch, nowMs) -> userRow|null
//     patch keys are column names from PROFILE_COLUMNS only. A
//     country_code change is an account transfer: the D1 store
//     atomically pauses active old-country listings and revokes
//     sessions, and stamps paused_listings on the returned row.
//   getSessionById(id) / getSessionByRefreshHash(hash) -> sessionRow|null
//   listSessionsByUser(userId) -> sessionRow[] (all rows; handler filters)
//   createSession(row) -> row
//   rotateSession({ oldSessionId, nowMs, newSession }) -> boolean
//     Atomically revokes the old row (only if still active) and inserts the
//     new row. Returns false when the old row was already revoked (a
//     concurrent rotation won, or the token was already spent).
//   revokeSessionOwned({ sessionId, userId, nowMs })
//     -> 'revoked' | 'already_revoked' | 'not_found'
//     Ownership is part of the predicate: another user's session is
//     indistinguishable from a nonexistent one (no existence oracle).
//   revokeAllSessions(userId, nowMs) -> number newly revoked
//   listIdentities(userId) -> identityRow[]
//   getIdentityByProviderSubject(provider, subject) -> identityRow|null
//   linkContact({ userId, kind, value, nowMs, identity }) -> void
//     Atomically sets users.email/phone_e164 + verified_at and, for email,
//     inserts the email_otp identity. Throws { code: 'unique_conflict' }.
//   insertIdentity(row) -> void, throws { code: 'unique_conflict' }
//   unlinkIdentity({ userId, identityId, clearEmail, nowMs })
//     -> 'unlinked' | 'last_method' | 'not_found'
//     The delete itself is conditional on >1 identity remaining, so two
//     concurrent unlinks cannot strip the account of every login method.
//   requestAccountDeletion({ userId, nowMs }) -> number of sessions revoked
//     Atomically soft-deletes the user and revokes every session.
//
// OTP consumption abstraction (deps.consumeOtpChallenge):
//   ({ channel, destination, code, purpose, nowMs })
//     -> Promise<{ ok: boolean, reason?: string }>
//   The route layer adapts the otp_challenges table (verifyOtpChallenge in
//   auth.mjs + atomic consumed_at update). This slice never sees code
//   hashes and never returns a code. purpose is 'verify_contact'.
//   NOTE: auth.mjs OTP_CHANNELS is email|telegram only and migration 0001
//   has no phone_otp identity provider, so phone linking depends on a
//   phone-OTP provider that does not exist yet; without an injected
//   consumer the handler answers 503 provider_not_configured, never a
//   fake link. Phone is a verified CONTACT, not a login method, and is
//   therefore not counted by the last-login-method guard.
//
// Session / rotation model:
//   * One sessions row per login (device). Access JWT (1h) and refresh JWT
//     (30d) both carry sid = row id; only SHA-256 hashes are stored.
//   * authenticate() checks the JWT AND the row (exists, owned by sub,
//     not revoked, not expired, token_hash matches). Revocation is
//     therefore immediate -- a revoked session's access token dies at
//     once, it does not live out its JWT expiry.
//   * Refresh ROTATES: a new row is created and the old row is revoked,
//     retaining its refresh_hash as a tombstone. Presenting a refresh
//     token whose row is already revoked is treated as token theft
//     (reuse): ALL of the user's sessions are revoked and the caller gets
//     401 refresh_reuse_detected (concurrent-rotation exception
//     below). Consequence, accepted deliberately:
//     presenting a refresh token after an explicit logout of that
//     session also revokes the user's other sessions -- a spent refresh
//     token should never be presented again, by anyone.
//   * One exception, learned the hard way (owner session dying inside
//     the hour, 2026-12-31): CONCURRENT presentation of the same token
//     is normal -- two tabs hitting the 1h access expiry together, a
//     chat-socket refresh racing a REST 401 refresh, a mobile retry.
//     The loser of that race used to trigger the theft response and
//     revoke EVERY session. So a token whose row was revoked BY
//     ROTATION (token_hash carries the ':rot:' marker) within
//     REFRESH_REUSE_GRACE_MS answers 409 refresh_concurrent with no
//     revocation: the winner's Set-Cookie / stored token is already
//     in the shared jar, and the client retries with it (the 409
//     carries retry_after_seconds). A lost rotateSession CAS is
//     only a 409 when re-reading the row proves that rotation;
//     a logout/revoke race keeps the theft response. The
//     grace window grants no tokens, so a thief replaying inside it
//     gains nothing; replay after it is still full theft response.
//   * Sessions are global to the identity, not per-country: changing the
//     profile country does not revoke sessions. The JWT country claim is
//     a snapshot; the user row is authoritative and the next refresh
//     re-mints claims from it. Country-scoped data access must use the
//     row's country_code (explicit, supported-only; never substituted).
//
// Account deletion: soft delete only (status='deleted', deleted_at set,
// all sessions revoked). Identity rows are RETAINED: they block a fresh
// social sign-up from silently inheriting the deleted account's subject
// and preserve an abuse/audit trail. Hard purge/anonymization of
// identities and profile fields is a later retention job (owner/legal
// decision on the grace period); until it runs, the login slice must
// refuse sign-in for status='deleted' even when the identity matches.
// The partial unique indexes on users.email/phone_e164 exclude deleted
// rows, so the same contact may register a NEW account afterwards.
//
// ASCII-only file (repo guards); user-facing copy lives in the clients.
import {
  signSessionJwt,
  verifySessionJwt,
  sha256Hex,
  normalizeEmail,
  normalizePhoneE164,
  SUPPORTED_COUNTRIES,
} from './auth.mjs';
import { providerFlags } from './logic.mjs';

export const ACCESS_TTL_SECONDS = 60 * 60; // legacy access token: 60 min
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60; // legacy refresh: 30 days
// Concurrent-rotation grace (see rotation model above): a just-rotated
// refresh token re-presented inside this window is a race loser, not
// theft. Long enough for tab/socket races and slow networks, far too
// short to be a useful replay window (and it never issues tokens).
export const REFRESH_REUSE_GRACE_MS = 60 * 1000;
export const SOCIAL_PROVIDERS = ['google', 'apple', 'snapchat', 'x'];
export const PRESENCE_VISIBILITIES = ['everyone', 'contacts', 'nobody'];
export const PROFILE_COLUMNS = [
  'display_name',
  'locale',
  'country_code',
  'presence_visibility',
  'profile_json',
];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function ok(body, status = 200) {
  return { status, body };
}
function fail(status, code, extra = {}) {
  return { status, body: { detail: code, code, ...extra } };
}
function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
// Malformed-input hardening (2026-12-22 audit): every value crossing into
// this slice (client JSON, store rows, deps, env) is read through sget /
// snapshot so throwing getters and proxies fail closed instead of throwing
// out of a handler, and every timestamp/TTL/id is type-checked strictly --
// NaN/Infinity/string expiries previously made sessions never expire, and
// a NaN nowMs made expired tokens verify.
const MAX_DATE_MS = 8.64e15; // JS Date range; beyond it toISOString throws
function sget(o, k) {
  try {
    return o == null ? undefined : o[k];
  } catch {
    return undefined;
  }
}
// Own-enumerable snapshot; null when any key/getter throws (proxy, getter).
function snapshot(input) {
  if (!isPlainObject(input)) return null;
  try {
    const out = Object.create(null);
    for (const k of Object.keys(input)) out[k] = input[k];
    return out;
  } catch {
    return null;
  }
}
function iso(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) && Math.abs(ms) <= MAX_DATE_MS
    ? new Date(ms).toISOString()
    : null;
}
function isTimestamp(v) {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_DATE_MS;
}
function isValidNowMs(v) {
  return isTimestamp(v) && v > 0;
}
// Control, bidi-override and zero-width characters (ZWJ U+200D excluded so
// emoji sequences in display names/labels keep working).
const INVISIBLE_RE = /[\u0000-\u001f\u007f-\u009f\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2064\ufeff]/;
const INVISIBLE_ALL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
function hasVisibleText(v) {
  return typeof v === 'string' && v.replace(INVISIBLE_ALL_RE, '').trim().length > 0;
}
function cleanLabel(v, max) {
  if (typeof v !== 'string') return null;
  const cleaned = v.replace(INVISIBLE_ALL_RE, '').trim().slice(0, max);
  return cleaned ? cleaned : null;
}
function strOrNull(v, max = 255) {
  return typeof v === 'string' && v.length > 0 && v.length <= max && !INVISIBLE_RE.test(v)
    ? v
    : null;
}
function safeUrl(v) {
  if (typeof v !== 'string') return null;
  const url = v.trim();
  if (!url || url.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(url)) return null;
  if (/^https?:\/\/[^/\s]+/i.test(url)) return url;
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  return null; // javascript:/data:/protocol-relative never reach clients
}
function clampNumber(v, fallback, min, max) {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.min(max, Math.max(min, v))
    : fallback;
}
function countOrZero(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}
// TTL config is trusted but a NaN/Infinity/string/huge value must not mint
// never-expiring (or instantly-dead) sessions: fall back to the default.
function ttlSeconds(v, fallback, max) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max
    ? Math.floor(v)
    : fallback;
}
function accessTtl(deps) {
  return ttlSeconds(sget(deps, 'accessTtlSeconds'), ACCESS_TTL_SECONDS, 24 * 60 * 60);
}
function refreshTtl(deps) {
  return ttlSeconds(sget(deps, 'refreshTtlSeconds'), REFRESH_TTL_SECONDS, 90 * 24 * 60 * 60);
}
// A missing/short/non-string signing key must never reach the JWT signer,
// which stringifies its input (undefined -> the literal key "undefined").
function hasSigningKey(deps) {
  const key = sget(deps, 'signingKey');
  return typeof key === 'string' && key.length >= 16;
}
function newId(deps) {
  let id;
  try {
    id = typeof sget(deps, 'newId') === 'function' ? deps.newId() : crypto.randomUUID();
  } catch {
    id = null;
  }
  return strOrNull(id, 128) ?? crypto.randomUUID();
}
function isUniqueConflict(err) {
  if (!err || (typeof err !== 'object' && typeof err !== 'string')) return false;
  if (sget(err, 'code') === 'unique_conflict') return true;
  const message = sget(err, 'message');
  return typeof message === 'string' && message.length <= 4096 && /UNIQUE constraint/i.test(message);
}
// Auth context shape from authenticate(); anything else fails closed.
function authUserId(auth) {
  return strOrNull(sget(sget(auth, 'user'), 'id'), 128);
}
function authSessionId(auth) {
  return strOrNull(sget(sget(auth, 'session'), 'id'), 128);
}
function storeOf(deps) {
  const store = sget(deps, 'store');
  return isPlainObject(store) || (store && typeof store === 'object') ? store : null;
}

// ---------------------------------------------------------------------------
// Session issuance + authentication
// ---------------------------------------------------------------------------

async function mintTokens(deps, { user, sessionId, nowMs }) {
  const role = ['user', 'moderator', 'admin'].includes(sget(user, 'role'))
    ? user.role
    : 'user'; // unknown role claims degrade to least privilege
  const claims = { sub: user.id, country: user.country_code, role, sid: sessionId };
  const accessToken = await signSessionJwt(
    { ...claims, type: 'access' },
    deps.signingKey,
    { nowMs, ttlSeconds: accessTtl(deps) },
  );
  const refreshToken = await signSessionJwt(
    { ...claims, type: 'refresh' },
    deps.signingKey,
    { nowMs, ttlSeconds: refreshTtl(deps) },
  );
  return { accessToken, refreshToken };
}

async function buildSessionRow(deps, { user, nowMs, deviceLabel, platform, ipHash, mfaVerifiedAt }) {
  if (!hasSigningKey(deps)) throw new Error('provider_not_configured');
  if (!isValidNowMs(nowMs)) throw new Error('invalid_now_ms');
  if (!isPlainObject(user) || !strOrNull(sget(user, 'id'), 128)) {
    throw new Error('invalid_user');
  }
  if (!SUPPORTED_COUNTRIES.includes(sget(user, 'country_code'))) {
    // A JWT with an unsupported country claim can never verify; fail fast
    // instead of minting a dead session (no country substitution).
    throw new Error('invalid_user_country');
  }
  const sessionId = newId(deps);
  const { accessToken, refreshToken } = await mintTokens(deps, { user, sessionId, nowMs });
  const row = {
    id: sessionId,
    user_id: user.id,
    token_hash: await sha256Hex(accessToken),
    refresh_hash: await sha256Hex(refreshToken),
    device_label: cleanLabel(deviceLabel, 120),
    platform: ['web', 'android', 'ios'].includes(platform) ? platform : null,
    ip_hash:
      typeof ipHash === 'string' && ipHash.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(ipHash)
        ? ipHash
        : null,
    mfa_verified_at:
      typeof mfaVerifiedAt === 'number' && Number.isSafeInteger(mfaVerifiedAt) && mfaVerifiedAt > 0
        ? mfaVerifiedAt
        : null,
    created_at: nowMs,
    last_used_at: nowMs,
    expires_at: nowMs + refreshTtl(deps) * 1000,
    revoked_at: null,
  };
  return { row, accessToken, refreshToken };
}

function tokenBody({ accessToken, refreshToken }, deps) {
  // Legacy refresh shape: { access_token, refresh_token } (+ additive fields).
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'Bearer',
    expires_in: accessTtl(deps),
  };
}

/** Create a session for a freshly authenticated user (login slices reuse). */
export async function issueSession(deps, args) {
  const { user, nowMs, deviceLabel, platform, ipHash, mfaVerifiedAt } = isPlainObject(args) ? args : {};
  const built = await buildSessionRow(deps, { user, nowMs, deviceLabel, platform, ipHash, mfaVerifiedAt });
  const store = storeOf(deps);
  if (!store || typeof store.createSession !== 'function') {
    throw new Error('provider_not_configured');
  }
  await store.createSession(built.row);
  // The stored row carries token/refresh/ip hashes; presentSession's
  // invariant is that hashes never leave the store, so the issuance
  // response (register/login/OTP/social all spread this body) must
  // not hand them to the client either. Shape otherwise unchanged.
  const { token_hash, refresh_hash, ip_hash, ...publicRow } = built.row;
  return { session: { ...publicRow, ip_hash: null }, ...tokenBody(built, deps) };
}

/**
 * Verify an access token against its session row. This row check is what
 * makes logout/revoke/deletion effective immediately.
 * -> { ok: true, user, session, claims } | { ok: false, status, body }
 */
export async function authenticate(deps, accessToken, nowMs) {
  if (!hasSigningKey(deps)) return { ok: false, ...fail(503, 'provider_not_configured') };
  if (!isValidNowMs(nowMs)) {
    return { ok: false, ...fail(401, 'invalid_token', { reason: 'invalid_now' }) };
  }
  if (typeof accessToken !== 'string' || !accessToken || accessToken.length > 8192) {
    return { ok: false, ...fail(401, 'invalid_token', { reason: 'malformed' }) };
  }
  const verified = await verifySessionJwt(accessToken, deps.signingKey, {
    nowMs,
    expectedType: 'access',
  });
  if (!verified.ok) return { ok: false, ...fail(401, 'invalid_token', { reason: verified.reason }) };
  const claims = isPlainObject(sget(verified, 'claims')) ? verified.claims : {};
  if (!strOrNull(claims.sid, 128) || !strOrNull(claims.sub, 128)) {
    return { ok: false, ...fail(401, 'invalid_token', { reason: 'missing_session' }) };
  }
  const store = storeOf(deps);
  if (!store) return { ok: false, ...fail(503, 'provider_not_configured') };
  const session = await store.getSessionById(claims.sid);
  if (!isPlainObject(session) || sget(session, 'user_id') !== claims.sub) {
    return { ok: false, ...fail(401, 'session_not_found') };
  }
  if (sget(session, 'revoked_at') != null) return { ok: false, ...fail(401, 'session_revoked') };
  // Strict numeric expiry: NaN/Infinity/string/missing = expired, never
  // a never-expiring session.
  if (!isTimestamp(sget(session, 'expires_at')) || session.expires_at <= nowMs) {
    return { ok: false, ...fail(401, 'session_expired') };
  }
  if (sget(session, 'token_hash') !== (await sha256Hex(accessToken))) {
    return { ok: false, ...fail(401, 'invalid_token', { reason: 'token_mismatch' }) };
  }
  const user = await store.getUserById(claims.sub);
  if (!isPlainObject(user) || sget(user, 'deleted_at') != null || sget(user, 'status') === 'deleted') {
    return { ok: false, ...fail(401, 'account_not_active') };
  }
  if (sget(user, 'status') !== 'active') return { ok: false, ...fail(403, 'account_not_active') };
  return { ok: true, user, session, claims };
}

// ---------------------------------------------------------------------------
// Refresh rotation + reuse (theft) detection
// ---------------------------------------------------------------------------

// A session revoked BY ROTATION moments ago (token_hash carries the
// ':rot:<successor>' marker rotateSession stamps; logout/revoke-all
// leave token_hash untouched) -- the concurrent-tab loser, not theft.
function isConcurrentRotation(session, nowMs) {
  const revokedAt = sget(session, 'revoked_at');
  const tokenHash = sget(session, 'token_hash');
  return isTimestamp(revokedAt) && revokedAt <= nowMs
    && nowMs - revokedAt <= REFRESH_REUSE_GRACE_MS
    && typeof tokenHash === 'string' && tokenHash.includes(':rot:');
}

export async function handleRefresh(deps, input, nowMs) {
  if (!hasSigningKey(deps)) return fail(503, 'provider_not_configured');
  if (!isValidNowMs(nowMs)) return fail(500, 'internal_error');
  const body = snapshot(input);
  const refreshToken = body ? body.refresh_token : null;
  if (typeof refreshToken !== 'string' || !refreshToken || refreshToken.length > 8192) {
    return fail(400, 'refresh_token_required');
  }
  const verified = await verifySessionJwt(refreshToken, deps.signingKey, {
    nowMs,
    expectedType: 'refresh',
  });
  if (!verified.ok) {
    return fail(401, 'invalid_refresh_token', { reason: verified.reason });
  }
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  const claims = isPlainObject(sget(verified, 'claims')) ? verified.claims : {};
  const session = await store.getSessionByRefreshHash(await sha256Hex(refreshToken));
  if (
    !isPlainObject(session) ||
    sget(session, 'user_id') !== claims.sub ||
    !strOrNull(sget(session, 'id'), 128) ||
    !strOrNull(sget(session, 'user_id'), 128)
  ) {
    return fail(401, 'invalid_refresh_token');
  }
  if (sget(session, 'revoked_at') != null) {
    if (isConcurrentRotation(session, nowMs)) {
      return fail(409, 'refresh_concurrent', { retry_after_seconds: 1 });
    }
    // A spent (rotated or logged-out) refresh token was presented again:
    // treat as theft and revoke every session the user has.
    await store.revokeAllSessions(session.user_id, nowMs);
    return fail(401, 'refresh_reuse_detected');
  }
  if (!isTimestamp(sget(session, 'expires_at')) || session.expires_at <= nowMs) {
    return fail(401, 'refresh_token_expired');
  }
  const user = await store.getUserById(session.user_id);
  if (!isPlainObject(user) || sget(user, 'deleted_at') != null || sget(user, 'status') !== 'active') {
    await store.revokeAllSessions(session.user_id, nowMs);
    return fail(403, 'account_not_active');
  }
  const built = await buildSessionRow(deps, {
    user,
    nowMs,
    deviceLabel: sget(session, 'device_label'),
    platform: sget(session, 'platform'),
    ipHash: sget(session, 'ip_hash'),
    mfaVerifiedAt: sget(session, 'mfa_verified_at'),
  });
  const rotated = await store.rotateSession({
    oldSessionId: session.id,
    nowMs,
    newSession: built.row,
  });
  if (!rotated) {
    // Lost a concurrent rotation race: the same refresh token was
    // spent by a parallel request (second tab / socket refresh).
    // That is the grace case above, not theft: 409 so the client
    // retries with the successor cookie instead of every session
    // being revoked under the winner.
    const current = await store.getSessionByRefreshHash(
      await sha256Hex(refreshToken));
    if (isPlainObject(current) && isConcurrentRotation(current, nowMs)) {
      return fail(409, 'refresh_concurrent', { retry_after_seconds: 1 });
    }
    await store.revokeAllSessions(session.user_id, nowMs);
    return fail(401, 'refresh_reuse_detected');
  }
  return ok(tokenBody(built, deps));
}

// ---------------------------------------------------------------------------
// Logout / session listing / revoke
// ---------------------------------------------------------------------------

export async function handleLogout(deps, auth, nowMs) {
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth) || !authSessionId(auth)) return fail(401, 'unauthorized');
  if (!isValidNowMs(nowMs)) return fail(500, 'internal_error');
  const outcome = await store.revokeSessionOwned({
    sessionId: authSessionId(auth),
    userId: authUserId(auth),
    nowMs,
  });
  // Idempotent: logging out an already-revoked current session still
  // succeeds (the desired end state holds). Legacy shape: { success }.
  return ok({ success: true, already_revoked: outcome === 'already_revoked' });
}

export async function handleLogoutAll(deps, auth, nowMs) {
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth)) return fail(401, 'unauthorized');
  if (!isValidNowMs(nowMs)) return fail(500, 'internal_error');
  const revoked = await store.revokeAllSessions(authUserId(auth), nowMs);
  return ok({ success: true, revoked_count: countOrZero(revoked) });
}

export function presentSession(row, currentSessionId) {
  // Legacy GET /api/auth/sessions item shape. ip is null because only a
  // peppered hash is stored; token/refresh/ip hashes never leave the store.
  if (!isPlainObject(row)) return null;
  const id = strOrNull(sget(row, 'id'), 128);
  return {
    id,
    user_id: strOrNull(sget(row, 'user_id'), 128),
    ip: null,
    user_agent: cleanLabel(sget(row, 'device_label'), 120),
    platform: ['web', 'android', 'ios'].includes(sget(row, 'platform')) ? row.platform : null,
    created_at: iso(sget(row, 'created_at')),
    last_seen_at: iso(sget(row, 'last_used_at') ?? sget(row, 'created_at')),
    expires_at: iso(sget(row, 'expires_at')),
    revoked_at: iso(sget(row, 'revoked_at')),
    current: id !== null && id === currentSessionId,
    mfa_verified: isTimestamp(sget(row, 'mfa_verified_at')) && row.mfa_verified_at > 0,
  };
}

export async function handleListSessions(deps, auth, nowMs) {
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth)) return fail(401, 'unauthorized');
  if (!isValidNowMs(nowMs)) return fail(500, 'internal_error');
  const rows = await store.listSessionsByUser(authUserId(auth));
  if (!Array.isArray(rows)) return fail(500, 'internal_error');
  const seenAt = (r) => {
    const v = sget(r, 'last_used_at') ?? sget(r, 'created_at');
    return isTimestamp(v) ? v : 0;
  };
  const sessions = rows
    .filter(
      (r) =>
        isPlainObject(r) &&
        sget(r, 'revoked_at') == null &&
        isTimestamp(sget(r, 'expires_at')) &&
        r.expires_at > nowMs,
    )
    .sort((a, b) => seenAt(b) - seenAt(a))
    .map((r) => presentSession(r, authSessionId(auth)))
    .filter((r) => r !== null);
  return ok({ sessions });
}

export async function handleRevokeSession(deps, auth, sessionId, nowMs) {
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth)) return fail(401, 'unauthorized');
  if (!isValidNowMs(nowMs)) return fail(500, 'internal_error');
  if (
    typeof sessionId !== 'string' ||
    !sessionId.trim() ||
    sessionId.length > 128 ||
    INVISIBLE_RE.test(sessionId)
  ) {
    return fail(400, 'invalid_session_id');
  }
  const outcome = await store.revokeSessionOwned({
    sessionId: sessionId.trim(),
    userId: authUserId(auth),
    nowMs,
  });
  if (outcome === 'not_found') return fail(404, 'session_not_found');
  // Legacy DELETE shape: { success, current, already_revoked }.
  return ok({
    success: true,
    current: sessionId.trim() === authSessionId(auth),
    already_revoked: outcome === 'already_revoked',
  });
}

// ---------------------------------------------------------------------------
// GET /me + PUT profile basics
// ---------------------------------------------------------------------------

function parseProfileJson(user) {
  const profile = sget(user, 'profile');
  if (isPlainObject(profile)) return profile;
  const raw = sget(user, 'profile_json');
  if (typeof raw !== 'string' || raw.length > 65536) return {};
  try {
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Legacy GET /api/auth/me shape (phase1 snapshot keys, all present).
 * Fields the core schema does not own yet (trust, city, bio, avatar
 * URL) come from `extras` supplied by their owning slices.
 * coins_balance/referral_code likewise come from extras (the
 * referral-era spendable balance; default honest 0/null).
 * Additive keys (status, display_name, locale,
 * presence_visibility, linked_providers) may be ignored by old clients.
 */
export function presentMe(user, extras = {}) {
  const row = isPlainObject(user) ? user : {};
  const extra = isPlainObject(extras) ? extras : {};
  const profile = parseProfileJson(row);
  // Verified means a real verification timestamp; 'false'/0/objects in a
  // malformed row must never present as verified.
  const emailVerified = isTimestamp(sget(row, 'email_verified_at')) && row.email_verified_at > 0;
  const phoneVerified = isTimestamp(sget(row, 'phone_verified_at')) && row.phone_verified_at > 0;
  const displayName = typeof sget(row, 'display_name') === 'string' ? row.display_name : '';
  const email = normalizeEmail(sget(row, 'email'));
  const phoneRaw = sget(row, 'phone_e164');
  const phone =
    typeof phoneRaw === 'string' && /^\+[1-9]\d{6,14}$/.test(phoneRaw) ? phoneRaw : null;
  const localeRaw = sget(row, 'locale');
  const locale =
    typeof localeRaw === 'string' && /^[a-z]{2}(-[a-z]{2})?$/i.test(localeRaw)
      ? localeRaw
      : 'ar';
  const providers = sget(extra, 'linked_providers');
  const bioRaw = sget(extra, 'bio') ?? sget(profile, 'bio');
  return {
    id: strOrNull(sget(row, 'id'), 128),
    name: displayName,
    display_name: displayName,
    email,
    phone,
    phone_full: phone,
    avatar_url: safeUrl(sget(extra, 'avatar_url') ?? sget(profile, 'avatar_url')),
    bio: typeof bioRaw === 'string' ? bioRaw.slice(0, 2000) : '',
    city: strOrNull(sget(extra, 'city') ?? sget(profile, 'city'), 120),
    city_id: strOrNull(sget(profile, 'city_id'), 120),
    location_id: strOrNull(sget(profile, 'location_id'), 120),
    show_phone: sget(profile, 'show_phone') !== false,
    // Browse country is a viewing preference only; it never rewrites
    // the account country or the stored city (S10/U-120).
    browse_country_code: SUPPORTED_COUNTRIES.includes(
      sget(profile, 'browse_country_code'))
      ? profile.browse_country_code : null,
    country_code: SUPPORTED_COUNTRIES.includes(sget(row, 'country_code'))
      ? row.country_code
      : null,
    language: locale,
    locale,
    role: ['user', 'moderator', 'admin'].includes(sget(row, 'role')) ? row.role : 'user',
    status: strOrNull(sget(row, 'status'), 32),
    presence_visibility: PRESENCE_VISIBILITIES.includes(sget(row, 'presence_visibility'))
      ? row.presence_visibility
      : 'everyone',
    verified: emailVerified || phoneVerified,
    email_verified: emailVerified,
    phone_verified: phoneVerified,
    banned: sget(row, 'status') === 'banned',
    coins_balance: Math.floor(clampNumber(sget(extra, 'coins_balance'), 0, 0, 1e15)),
    referral_code: strOrNull(sget(extra, 'referral_code') ?? sget(profile, 'referral_code'), 64),
    referred_by: strOrNull(sget(extra, 'referred_by') ?? sget(profile, 'referred_by'), 64),
    trust_score: clampNumber(sget(extra, 'trust_score'), 50, 0, 100), // legacy starting score
    admin_mfa_required: sget(extra, 'admin_mfa_required') === true,
    mfa_enabled: sget(extra, 'mfa_enabled') === true,
    mfa_session_verified: sget(extra, 'mfa_session_verified') === true,
    linked_providers: Array.isArray(providers)
      ? providers.filter((x) => strOrNull(x, 32)).slice(0, 32)
      : [],
    created_at: iso(sget(row, 'created_at')),
    updated_at: iso(sget(row, 'updated_at')),
  };
}

export async function handleGetMe(deps, auth) {
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth)) return fail(401, 'unauthorized');
  const identities = await store.listIdentities(authUserId(auth));
  const user = sget(auth, 'user');
  const session = sget(auth, 'session');
  const stamp = isPlainObject(session) ? sget(session, 'mfa_verified_at') : null;
  let mfaEnabled = false;
  if (typeof store.getMfaEnabled === 'function') {
    mfaEnabled = (await store.getMfaEnabled(authUserId(auth))) === true;
  }
  return ok(
    presentMe(user, {
      linked_providers: Array.isArray(identities)
        ? identities.filter(isPlainObject).map((i) => sget(i, 'provider'))
        : [],
      // Honest MFA state (S07): never hard-coded false. admin_mfa_required
      // is the env decision ANDed with the real role; the session flag is
      // the stamp this very session earned at MFA verify/enroll.
      admin_mfa_required:
        sget(deps, 'adminMfaRequired') === true && sget(user, 'role') === 'admin',
      mfa_enabled: mfaEnabled,
      mfa_session_verified: isTimestamp(stamp) && stamp > 0,
    }),
  );
}

const FORBIDDEN_PROFILE_FIELDS = ['role', 'status', 'email', 'phone', 'phone_e164', 'id', 'user_id'];
const KNOWN_PROFILE_INPUTS = new Set([
  'display_name', 'name', 'locale', 'language',
  'country_code', 'country', 'presence_visibility',
  'avatar_url', 'bio', 'city', 'city_id', 'location_id', 'show_phone',
  'browse_country_code', 'account_country_code',
  'confirm_country_transfer',
  ...FORBIDDEN_PROFILE_FIELDS,
]);

export async function handleUpdateProfile(deps, auth, input, nowMs) {
  const body = snapshot(input);
  if (!body) return fail(400, 'invalid_body');
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth)) return fail(401, 'unauthorized');
  if (!isValidNowMs(nowMs)) return fail(500, 'internal_error');
  input = body;
  // Re-read: the auth snapshot may predate a concurrent profile/link change.
  const fresh = await store.getUserById(authUserId(auth));
  const user = isPlainObject(fresh) ? fresh : sget(auth, 'user');
  if (!isPlainObject(user)) return fail(404, 'account_not_found');

  // Direct change of protected fields is refused, never silently applied
  // or silently dropped. Sending back the current value (whole-object
  // PUT from legacy clients) is a no-op, not an error.
  for (const field of FORBIDDEN_PROFILE_FIELDS) {
    if (!(field in input) || input[field] === undefined) continue;
    const current =
      field === 'phone' || field === 'phone_e164' ? sget(user, 'phone_e164')
      : field === 'id' || field === 'user_id' ? sget(user, 'id')
      : sget(user, field);
    if (input[field] !== current) {
      return fail(400, 'forbidden_field', { field });
    }
  }
  const unknown = Object.keys(input).filter((k) => !KNOWN_PROFILE_INPUTS.has(k));
  if (unknown.length > 0) {
    // Fail loud instead of pretending an unbuilt field (city, bio, ...)
    // was saved. Their owning slices extend the allowlist. The echoed
    // list is capped so a huge body cannot amplify the response.
    return fail(400, 'unsupported_field', { fields: unknown.slice(0, 20) });
  }
  // Alias picking is presence-based: an explicit null display_name is an
  // invalid value, not a silent fallthrough to the legacy alias.
  const pick = (...keys) => {
    for (const k of keys) if (k in input) return input[k];
    return undefined;
  };

  const patch = {};
  const displayName = pick('display_name', 'name');
  if (displayName !== undefined) {
    if (
      typeof displayName !== 'string' ||
      !hasVisibleText(displayName) ||
      [...displayName.trim()].length > 80 ||
      INVISIBLE_RE.test(displayName)
    ) {
      return fail(400, 'invalid_display_name');
    }
    patch.display_name = displayName.trim();
  }
  const locale = pick('locale', 'language');
  if (locale !== undefined) {
    if (typeof locale !== 'string' || !/^[a-z]{2}(-[a-z]{2})?$/i.test(locale.trim())) {
      return fail(400, 'invalid_locale');
    }
    patch.locale = locale.trim().toLowerCase();
  }
  // Browse vs account country (S10/U-120): country_code/country/
  // browse_country_code is the marketplace the user is LOOKING at.
  // It is stored as a preference and must never rewrite the account
  // country or wipe the stored city -- the web CountryContext sends
  // exactly this on a browse switch. Moving the ACCOUNT is a
  // separate explicit act: account_country_code +
  // confirm_country_transfer=true, and only then does the city clear
  // (a location never crosses borders implicitly).
  const profile = { ...parseProfileJson(user) };
  let profileDirty = false;
  const browse = pick('browse_country_code', 'country_code', 'country');
  if (browse !== undefined) {
    const code = typeof browse === 'string' ? browse.trim().toUpperCase() : '';
    if (!SUPPORTED_COUNTRIES.includes(code)) {
      return fail(400, 'unsupported_country', { supported: [...SUPPORTED_COUNTRIES] });
    }
    profile.browse_country_code = code;
    profileDirty = true;
  }
  if (input.account_country_code !== undefined) {
    const code = typeof input.account_country_code === 'string'
      ? input.account_country_code.trim().toUpperCase() : '';
    if (!SUPPORTED_COUNTRIES.includes(code)) {
      return fail(400, 'unsupported_country', { supported: [...SUPPORTED_COUNTRIES] });
    }
    if (code !== sget(user, 'country_code') &&
        input.confirm_country_transfer !== true) {
      return fail(400, 'country_transfer_confirmation_required', {
        account_country: sget(user, 'country_code'),
        requested_country: code,
        warning: 'account_country_transfer_clears_city',
      });
    }
    if (code !== sget(user, 'country_code')) {
      patch.country_code = code;
      delete profile.city; delete profile.city_id;
      delete profile.location_id; delete profile.region_id;
      profileDirty = true;
    }
  }
  if (input.avatar_url !== undefined) {
    if (input.avatar_url === null || input.avatar_url === '') {
      delete profile.avatar_url; profileDirty = true;
    } else if (typeof input.avatar_url === 'string' &&
        /^https:\/\/[^/\s]+/i.test(input.avatar_url.trim()) &&
        input.avatar_url.trim().length <= 500 &&
        !INVISIBLE_RE.test(input.avatar_url)) {
      profile.avatar_url = input.avatar_url.trim(); profileDirty = true;
    } else return fail(400, 'invalid_avatar_url');
  }
  if (input.bio !== undefined) {
    if (typeof input.bio !== 'string' || input.bio.length > 1000 ||
        INVISIBLE_RE.test(input.bio)) return fail(400, 'invalid_bio');
    profile.bio = input.bio; profileDirty = true;
  }
  if (input.show_phone !== undefined) {
    if (typeof input.show_phone !== 'boolean') {
      return fail(400, 'invalid_show_phone');
    }
    profile.show_phone = input.show_phone; profileDirty = true;
  }
  const cityId = pick('city_id', 'location_id');
  if (input.city !== undefined || cityId !== undefined) {
    const cityName = typeof input.city === 'string' ? input.city.trim() : '';
    if (input.city !== undefined &&
        (typeof input.city !== 'string' || cityName.length > 100 ||
         INVISIBLE_RE.test(input.city))) return fail(400, 'invalid_city');
    if (cityId !== undefined && cityId !== null && cityId !== '' &&
        !strOrNull(cityId, 120)) return fail(400, 'invalid_city');
    if (cityName) profile.city = cityName; else delete profile.city;
    if (strOrNull(cityId, 120)) {
      profile.city_id = cityId; profile.location_id = cityId;
    } else { delete profile.city_id; delete profile.location_id; }
    profileDirty = true;
  }
  if (profileDirty) patch.profile_json = JSON.stringify(profile);
  if (input.presence_visibility !== undefined) {
    if (!PRESENCE_VISIBILITIES.includes(input.presence_visibility)) {
      return fail(400, 'invalid_presence_visibility', {
        supported: [...PRESENCE_VISIBILITIES],
      });
    }
    patch.presence_visibility = input.presence_visibility;
  }
  if (Object.keys(patch).length === 0) return fail(400, 'no_changes');

  const updated = await store.updateUserProfile(sget(user, 'id'), patch, nowMs);
  if (!isPlainObject(updated)) return fail(404, 'account_not_found');
  const identities = await store.listIdentities(sget(user, 'id'));
  const presented = presentMe(updated, {
    linked_providers: Array.isArray(identities)
      ? identities.filter(isPlainObject).map((i) => sget(i, 'provider'))
      : [],
  });
  // A transferred account's session JWT still carries the old country
  // claim; say so instead of letting routes fail mysteriously.
  return ok(patch.country_code
    ? { ...presented, account_country_transferred: true,
        requires_relogin: true,
        paused_listings: Number.isSafeInteger(sget(updated, 'paused_listings'))
          ? sget(updated, 'paused_listings') : 0 }
    : presented);
}

// ---------------------------------------------------------------------------
// Account linking: email / phone via verified OTP, social identities
// ---------------------------------------------------------------------------

export async function handleLinkContact(deps, auth, input, nowMs) {
  const body = snapshot(input);
  if (!body) return fail(400, 'invalid_body');
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth)) return fail(401, 'unauthorized');
  if (!isValidNowMs(nowMs)) return fail(500, 'internal_error');
  input = body;
  const pick = (...keys) => {
    for (const k of keys) if (k in input) return input[k];
    return undefined;
  };
  const kind = pick('kind', 'channel');
  if (kind !== 'email' && kind !== 'phone') return fail(400, 'invalid_kind');
  const callingCode = input.default_calling_code;
  const value =
    kind === 'email'
      ? normalizeEmail(pick('email', 'destination', 'value'))
      : normalizePhoneE164(
          pick('phone', 'phone_e164', 'destination', 'value'),
          typeof callingCode === 'string' && /^\+?\d{1,4}$/.test(callingCode.trim())
            ? callingCode
            : undefined,
        );
  if (!value) return fail(400, kind === 'email' ? 'invalid_email' : 'invalid_phone');
  const fresh = await store.getUserById(authUserId(auth));
  const user = isPlainObject(fresh) ? fresh : sget(auth, 'user');
  if (!isPlainObject(user)) return fail(404, 'account_not_found');
  const current = kind === 'email' ? sget(user, 'email') : sget(user, 'phone_e164');
  const verifiedAt = kind === 'email' ? sget(user, 'email_verified_at') : sget(user, 'phone_verified_at');
  // Idempotent short-circuit only for an already-VERIFIED contact; an
  // unverified value sitting on the profile still has to prove the OTP.
  if (current === value && isTimestamp(verifiedAt) && verifiedAt > 0) {
    return ok({ success: true, kind, already_linked: true });
  }
  // Conflict check BEFORE consuming the OTP, so a doomed link does not
  // burn the user's code. The unique indexes remain the race backstop.
  const owner =
    kind === 'email'
      ? await store.findUserByEmail(value)
      : await store.findUserByPhone(value);
  if (isPlainObject(owner) && sget(owner, 'id') !== sget(user, 'id')) {
    return fail(409, 'contact_already_linked');
  }
  if (kind === 'email') {
    const identity = await store.getIdentityByProviderSubject('email_otp', value);
    if (isPlainObject(identity) && sget(identity, 'user_id') !== sget(user, 'id')) {
      return fail(409, 'contact_already_linked');
    }
  }
  if (typeof sget(deps, 'consumeOtpChallenge') !== 'function') {
    return fail(503, 'provider_not_configured', { channel: kind });
  }
  if (typeof input.code !== 'string' || !input.code.trim()) {
    return fail(400, 'code_required');
  }
  // Fold Arabic-Indic digits (Egypt/Gulf keyboards) to ASCII, then require
  // a plain digit code: zero-width/huge codes never reach the consumer.
  const code = input.code
    .trim()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
  if (!/^\d{4,10}$/.test(code)) {
    return fail(400, 'invalid_code', { reason: 'malformed' });
  }
  const consumed = await deps.consumeOtpChallenge({
    channel: kind,
    destination: value,
    code,
    purpose: 'verify_contact',
    nowMs,
  });
  // Strictly boolean true: a truthy 'false'/1 from a malformed consumer
  // result must never link a contact.
  if (!isPlainObject(consumed) || sget(consumed, 'ok') !== true) {
    const reason = strOrNull(sget(consumed, 'reason'), 64) ?? 'mismatch';
    return fail(400, 'invalid_code', { reason });
  }
  const identity =
    kind === 'email'
      ? {
          id: newId(deps),
          user_id: sget(user, 'id'),
          provider: 'email_otp',
          provider_subject: value,
          email: value,
          phone_e164: null,
          linked_at: nowMs,
          last_used_at: nowMs,
        }
      : null; // no phone_otp provider in migration 0001 (see header)
  try {
    await store.linkContact({ userId: sget(user, 'id'), kind, value, nowMs, identity });
  } catch (err) {
    if (isUniqueConflict(err)) return fail(409, 'contact_already_linked');
    throw err;
  }
  const updated = await store.getUserById(sget(user, 'id'));
  return ok({
    success: true,
    kind,
    already_linked: false,
    user: presentMe(isPlainObject(updated) ? updated : user),
  });
}

/**
 * Link a social identity. SECURITY CONTRACT: provider_subject (and email)
 * must come from a provider token the CALLER has already verified with
 * the provider (Google/Apple/Snapchat/X slice). This handler must never
 * be wired to raw client-supplied subjects.
 */
export async function handleLinkSocial(deps, auth, input, nowMs) {
  const body = snapshot(input);
  if (!body) return fail(400, 'invalid_body');
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth)) return fail(401, 'unauthorized');
  if (!isValidNowMs(nowMs)) return fail(500, 'internal_error');
  input = body;
  const provider = input.provider;
  if (!SOCIAL_PROVIDERS.includes(provider)) return fail(400, 'invalid_provider');
  const subject = typeof input.provider_subject === 'string' ? input.provider_subject.trim() : '';
  // Zero-width/bidi variants of a subject are a different identity row for
  // the same provider account; reject them outright.
  if (!subject || subject.length > 255 || !hasVisibleText(subject) || INVISIBLE_RE.test(subject) || subject.includes('\u200d')) {
    return fail(400, 'invalid_provider_subject');
  }
  const email = input.email === undefined || input.email === null ? null : normalizeEmail(input.email);
  if (input.email != null && !email) return fail(400, 'invalid_email');
  const existing = await store.getIdentityByProviderSubject(provider, subject);
  if (isPlainObject(existing)) {
    if (sget(existing, 'user_id') === authUserId(auth)) {
      return ok({ success: true, provider, already_linked: true });
    }
    return fail(409, 'identity_already_linked');
  }
  try {
    await store.insertIdentity({
      id: newId(deps),
      user_id: authUserId(auth),
      provider,
      provider_subject: subject,
      email,
      phone_e164: null,
      linked_at: nowMs,
      last_used_at: null,
    });
  } catch (err) {
    if (isUniqueConflict(err)) return fail(409, 'identity_already_linked');
    throw err;
  }
  return ok({ success: true, provider, already_linked: false });
}

export async function handleUnlinkIdentity(deps, auth, input, nowMs) {
  const body = snapshot(input);
  if (!body) return fail(400, 'invalid_body');
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth)) return fail(401, 'unauthorized');
  if (!isValidNowMs(nowMs)) return fail(500, 'internal_error');
  input = body;
  const listed = await store.listIdentities(authUserId(auth));
  const identities = Array.isArray(listed)
    ? listed.filter((i) => isPlainObject(i) && strOrNull(sget(i, 'id'), 128))
    : [];
  let target = null;
  if (typeof input.identity_id === 'string' && input.identity_id && !INVISIBLE_RE.test(input.identity_id)) {
    target = identities.find((i) => sget(i, 'id') === input.identity_id) ?? null;
  } else if (typeof input.provider === 'string' && input.provider && !INVISIBLE_RE.test(input.provider)) {
    target = identities.find((i) => sget(i, 'provider') === input.provider) ?? null;
  } else {
    return fail(400, 'identity_required');
  }
  if (!target) return fail(404, 'identity_not_found');
  if (identities.length <= 1) return fail(409, 'last_login_method');
  // Unlinking the email login that backs users.email clears the contact
  // too, keeping "email on profile" == "email can sign in" invariant.
  const fresh = await store.getUserById(authUserId(auth));
  const freshUser = isPlainObject(fresh) ? fresh : sget(auth, 'user');
  const clearEmail =
    sget(target, 'provider') === 'email_otp' &&
    isPlainObject(freshUser) &&
    sget(freshUser, 'email') === sget(target, 'provider_subject');
  const outcome = await store.unlinkIdentity({
    userId: authUserId(auth),
    identityId: sget(target, 'id'),
    clearEmail,
    nowMs,
  });
  if (outcome === 'last_method') return fail(409, 'last_login_method');
  if (outcome === 'not_found') return fail(404, 'identity_not_found');
  return ok({ success: true, provider: strOrNull(sget(target, 'provider'), 32) });
}

export async function handleListIdentities(deps, auth) {
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth)) return fail(401, 'unauthorized');
  const listed = await store.listIdentities(authUserId(auth));
  const identities = Array.isArray(listed) ? listed.filter(isPlainObject) : [];
  return ok({
    identities: identities.map((i) => ({
      id: strOrNull(sget(i, 'id'), 128),
      provider: strOrNull(sget(i, 'provider'), 32),
      // Subjects are identifiers (email/telegram id/oauth sub); the owner
      // may see their own, but password material never exists here.
      provider_subject:
        sget(i, 'provider') === 'password' ? null : strOrNull(sget(i, 'provider_subject'), 255),
      email: normalizeEmail(sget(i, 'email')),
      linked_at: iso(sget(i, 'linked_at')),
      last_used_at: iso(sget(i, 'last_used_at')),
    })),
    login_methods: identities.length,
  });
}

// ---------------------------------------------------------------------------
// Account deletion request + providers status
// ---------------------------------------------------------------------------

export async function handleRequestAccountDeletion(deps, auth, input, nowMs) {
  const body = snapshot(input);
  if (!body || body.confirm !== true) {
    return fail(400, 'confirmation_required');
  }
  const store = storeOf(deps);
  if (!store) return fail(503, 'provider_not_configured');
  if (!authUserId(auth)) return fail(401, 'unauthorized');
  if (!isValidNowMs(nowMs)) return fail(500, 'internal_error');
  // S10 deletion re-auth: confirm + session alone never deletes.
  // The routed handler (phase1-routes) verifies the proof itself;
  // this core only proceeds when the caller injects a verifier
  // that accepts the supplied proof (password / OTP code / MFA).
  const verify = isPlainObject(deps) ? sget(deps, 'verifyDeletionReauth') : null;
  if (typeof verify !== 'function') return fail(403, 'reauth_required');
  let verified = false;
  try {
    verified = await verify({ userId: authUserId(auth), body, nowMs }) === true;
  } catch { verified = false; }
  if (!verified) return fail(403, 'reauth_failed');
  const fresh = await store.getUserById(authUserId(auth));
  const freshUser = isPlainObject(fresh) ? fresh : sget(auth, 'user');
  if (
    isPlainObject(freshUser) &&
    (sget(freshUser, 'status') === 'deleted' || sget(freshUser, 'deleted_at') != null)
  ) {
    return ok({ success: true, already_requested: true, message: 'Deletion already requested' });
  }
  const revoked = await store.requestAccountDeletion({ userId: authUserId(auth), nowMs });
  // Legacy shape: { success, message }.
  return ok({
    success: true,
    already_requested: false,
    revoked_count: countOrZero(revoked),
    message: 'Deletion request received',
  });
}

/**
 * GET /api/auth/providers: configured flags ONLY. Values are booleans
 * derived from presence of config (logic.mjs providerFlags), plus the
 * public telegram_bot_username; secret values themselves never enter
 * the response. Sync/planted view: index.ts additionally derives the
 * username from getMe when TELEGRAM_BOT_USERNAME is not planted.
 */
const PROVIDER_ENV_KEYS = [
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI',
  'APPLE_CLIENT_ID', 'APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY',
  'APPLE_REDIRECT_URI', 'X_CLIENT_ID', 'X_CLIENT_SECRET', 'X_REDIRECT_URI',
  'SNAPCHAT_CLIENT_ID', 'SNAPCHAT_CLIENT_SECRET', 'SNAPCHAT_REDIRECT_URI',
  'EMAIL_OTP_FROM', 'RESEND_API_KEY', 'EMAIL_API_KEY', 'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_BOT_USERNAME', 'TELEGRAM_WEBHOOK_SECRET',
  'PASSWORD_AUTH_MODE', 'PASSWORD_VERIFIER_URL', 'PASSWORD_VERIFIER_KEY',
  'MFA_ENCRYPTION_KEY',
];
export function handleProvidersStatus(env = {}) {
  // Read only the known flag keys through sget: a throwing getter in env
  // reads as "not configured", never as a thrown handler or a leaked value.
  const safeEnv = {};
  if (isPlainObject(env)) {
    for (const k of PROVIDER_ENV_KEYS) safeEnv[k] = sget(env, k);
  }
  return ok(providerFlags(safeEnv));
}

// ---------------------------------------------------------------------------
// D1 store adapter. SQL is exported so tests/review can pin the exact
// statements; multi-write operations use db.batch (one D1 transaction).
// ---------------------------------------------------------------------------

const USER_COLUMNS =
  'id, country_code, display_name, email, phone_e164, avatar_media_id, locale, ' +
  'role, status, email_verified_at, phone_verified_at, last_seen_at, ' +
  'presence_visibility, profile_json, created_at, updated_at, deleted_at';
const SESSION_COLUMNS =
  'id, user_id, token_hash, refresh_hash, device_label, platform, ip_hash, ' +
  'created_at, last_used_at, expires_at, revoked_at, mfa_verified_at';
const IDENTITY_COLUMNS =
  'id, user_id, provider, provider_subject, email, phone_e164, linked_at, last_used_at';

export const SQL = {
  getUserById: `SELECT ${USER_COLUMNS} FROM users WHERE id = ?`,
  findUserByEmail: `SELECT ${USER_COLUMNS} FROM users WHERE email = ? AND deleted_at IS NULL`,
  findUserByPhone: `SELECT ${USER_COLUMNS} FROM users WHERE phone_e164 = ? AND deleted_at IS NULL`,
  getSessionById: `SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = ?`,
  getSessionByRefreshHash: `SELECT ${SESSION_COLUMNS} FROM sessions WHERE refresh_hash = ?`,
  listSessionsByUser: `SELECT ${SESSION_COLUMNS} FROM sessions WHERE user_id = ? ORDER BY last_used_at DESC`,
  insertSession:
    `INSERT INTO sessions (id, user_id, token_hash, refresh_hash, device_label, platform, ` +
    `ip_hash, created_at, last_used_at, expires_at, revoked_at, mfa_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  // Rotation, statement 1: revoke the old row only if still active, and
  // stamp a per-attempt marker into token_hash (destroying the old access
  // hash). Statement 2 inserts the new row only if THIS attempt's marker
  // is present, so a concurrent rotation with the same timestamp cannot
  // also insert. Both run in one batch transaction.
  rotateRevokeOld:
    `UPDATE sessions SET revoked_at = ?, token_hash = token_hash || ':rot:' || ? ` +
    `WHERE id = ? AND revoked_at IS NULL`,
  rotateInsertNew:
    `INSERT INTO sessions (id, user_id, token_hash, refresh_hash, device_label, platform, ` +
    `ip_hash, created_at, last_used_at, expires_at, revoked_at, mfa_verified_at) ` +
    `SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ? ` +
    `WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ? AND token_hash LIKE '%:rot:' || ?)`,
  revokeSessionOwned:
    `UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
  getSessionOwned: `SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = ? AND user_id = ?`,
  revokeAllSessions:
    `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
  listIdentities: `SELECT ${IDENTITY_COLUMNS} FROM identities WHERE user_id = ? ORDER BY linked_at ASC`,
  getIdentityByProviderSubject:
    `SELECT ${IDENTITY_COLUMNS} FROM identities WHERE provider = ? AND provider_subject = ?`,
  insertIdentity:
    `INSERT INTO identities (id, user_id, provider, provider_subject, email, phone_e164, ` +
    `linked_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  // Conditional delete: refuses when this is the last login method, even
  // under concurrent unlinks.
  unlinkIdentity:
    `DELETE FROM identities WHERE id = ? AND user_id = ? ` +
    `AND (SELECT COUNT(*) FROM identities WHERE user_id = ?) > 1`,
  // Conditional on the identity actually being gone, so a refused
  // last-method delete in the same batch cannot clear the contact.
  clearUserEmail:
    `UPDATE users SET email = NULL, email_verified_at = NULL, updated_at = ? ` +
    `WHERE id = ? AND NOT EXISTS (SELECT 1 FROM identities WHERE id = ?)`,
  linkEmailUser:
    `UPDATE users SET email = ?, email_verified_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
  linkPhoneUser:
    `UPDATE users SET phone_e164 = ?, phone_verified_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
  deleteUser:
    `UPDATE users SET status = 'deleted', deleted_at = ?, updated_at = ? ` +
    `WHERE id = ? AND deleted_at IS NULL`,
};


// Pre-0052 database (migration not yet applied): session reads/writes
// fall back to the legacy column set so ordinary auth keeps working;
// the absent MFA stamp reads as unverified and staff privilege stays
// fail-closed. Once 0052 applies, the primary statements succeed.
function isMissingMfaStampColumn(err) {
  return /(no such column|has no column named).*mfa_verified_at/i.test(String(err && err.message || err));
}
const LEGACY_SQL = {
  getSessionById: SQL.getSessionById.replace(', mfa_verified_at', ''),
  getSessionByRefreshHash: SQL.getSessionByRefreshHash.replace(', mfa_verified_at', ''),
  listSessionsByUser: SQL.listSessionsByUser.replace(', mfa_verified_at', ''),
  getSessionOwned: SQL.getSessionOwned.replace(', mfa_verified_at', ''),
  insertSession: SQL.insertSession
    .replace(', mfa_verified_at)', ')')
    .replace('?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?', '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?'),
  rotateInsertNew: SQL.rotateInsertNew
    .replace(', mfa_verified_at)', ')')
    .replace('NULL, ?', 'NULL'),
};
async function withLegacyFallback(primary, legacy) {
  try {
    return await primary();
  } catch (err) {
    if (!isMissingMfaStampColumn(err)) throw err;
    return legacy();
  }
}

function bindString(v, max, required) {
  if (v == null) {
    if (required) throw new TypeError('invalid_row');
    return null;
  }
  if (typeof v !== 'string' || v.length > max) throw new TypeError('invalid_row');
  return v;
}
function bindTimestamp(v, required) {
  if (v == null) {
    if (required) throw new TypeError('invalid_row');
    return null;
  }
  if (!isTimestamp(v)) throw new TypeError('invalid_row');
  return v;
}
function sessionBinds(row) {
  if (!isPlainObject(row)) throw new TypeError('invalid_row');
  return [
    bindString(sget(row, 'id'), 128, true),
    bindString(sget(row, 'user_id'), 128, true),
    bindString(sget(row, 'token_hash'), 255, true),
    bindString(sget(row, 'refresh_hash'), 255, true),
    bindString(sget(row, 'device_label'), 120, false),
    bindString(sget(row, 'platform'), 32, false),
    bindString(sget(row, 'ip_hash'), 128, false),
    bindTimestamp(sget(row, 'created_at'), true),
    bindTimestamp(sget(row, 'last_used_at'), false),
    bindTimestamp(sget(row, 'expires_at'), true),
    bindTimestamp(sget(row, 'revoked_at'), false),
    bindTimestamp(sget(row, 'mfa_verified_at'), false),
  ];
}
function identityBinds(row) {
  if (!isPlainObject(row)) throw new TypeError('invalid_row');
  return [
    bindString(sget(row, 'id'), 128, true),
    bindString(sget(row, 'user_id'), 128, true),
    bindString(sget(row, 'provider'), 32, true),
    bindString(sget(row, 'provider_subject'), 255, true),
    bindString(sget(row, 'email'), 254, false),
    bindString(sget(row, 'phone_e164'), 32, false),
    bindTimestamp(sget(row, 'linked_at'), true),
    bindTimestamp(sget(row, 'last_used_at'), false),
  ];
}
function changesOf(res) {
  const changes = sget(sget(res, 'meta'), 'changes');
  return typeof changes === 'number' && Number.isFinite(changes) ? changes : 0;
}
function resultsOf(res) {
  const results = sget(res, 'results');
  return Array.isArray(results) ? results : [];
}
function validIdArg(v) {
  return strOrNull(v, 255);
}
function codedUnique(err) {
  if (isUniqueConflict(err)) {
    const coded = new Error('unique_conflict');
    coded.code = 'unique_conflict';
    return coded;
  }
  return err;
}

export function createD1Store(db) {
  if (!db || typeof sget(db, 'prepare') !== 'function') {
    throw new TypeError('invalid_db');
  }
  const batch = async (statements) => {
    if (typeof sget(db, 'batch') === 'function') {
      const results = await db.batch(statements);
      return Array.isArray(results) ? results : [];
    }
    // Fallback for non-D1 test doubles: sequential, NOT atomic. Real D1
    // always provides batch(); route wiring must pass the real binding.
    const results = [];
    for (const s of statements) results.push(await s.run());
    return results;
  };
  return {
    async getUserById(id) {
      if (!validIdArg(id)) return null;
      const row = await db.prepare(SQL.getUserById).bind(id).first();
      return isPlainObject(row) ? row : null;
    },
    async findUserByEmail(email) {
      if (!normalizeEmail(email)) return null;
      const row = await db.prepare(SQL.findUserByEmail).bind(email).first();
      return isPlainObject(row) ? row : null;
    },
    async findUserByPhone(phone) {
      if (typeof phone !== 'string' || !/^\+[1-9]\d{6,14}$/.test(phone)) return null;
      const row = await db.prepare(SQL.findUserByPhone).bind(phone).first();
      return isPlainObject(row) ? row : null;
    },
    async updateUserProfile(userId, patch, nowMs) {
      if (!validIdArg(userId) || !isValidNowMs(nowMs)) return null;
      const body = snapshot(patch);
      if (!body) throw new TypeError('invalid_patch');
      const cols = PROFILE_COLUMNS.filter((c) => c in body);
      for (const c of cols) {
        // Profile columns are short strings; objects/numbers never bind.
        if (body[c] !== null && (typeof body[c] !== 'string' ||
            body[c].length > (c === 'profile_json' ? 65536 : 255))) {
          throw new TypeError('invalid_patch');
        }
      }
      if (cols.length === 0) return this.getUserById(userId);
      const sql =
        `UPDATE users SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? ` +
        `WHERE id = ? AND deleted_at IS NULL`;
      // Account-country transfer (total isolation): atomically pause
      // the seller's active listings in the OLD country (they must
      // not stay sellable in a market the account left -- chat/offer
      // surfaces fence to the account country, so buyers would
      // message a ghost) and revoke sessions carrying the old
      // country claim. Same law as gap-routes updateMe.
      if (typeof body.country_code === 'string') {
        const current = await this.getUserById(userId);
        if (isPlainObject(current) &&
            typeof current.country_code === 'string' &&
            current.country_code !== body.country_code) {
          const results = await batch([
            db.prepare(
              "UPDATE listings SET status = 'paused', updated_at = ?, " +
              'version = version + 1 WHERE seller_id = ? AND country_code = ? ' +
              "AND status = 'active' AND deleted_at IS NULL",
            ).bind(nowMs, userId, current.country_code),
            db.prepare(
              "UPDATE buy_requests SET status = 'closed', updated_at = ? " +
              "WHERE user_id = ? AND country_code = ? AND status = 'open'",
            ).bind(nowMs, userId, current.country_code),
            db.prepare(sql).bind(...cols.map((c) => body[c]), nowMs, userId),
            db.prepare(SQL.revokeAllSessions).bind(nowMs, userId),
          ]);
          if (changesOf(results[2]) !== 1) return null;
          const fresh = await this.getUserById(userId);
          if (isPlainObject(fresh)) {
            const paused = changesOf(results[0]);
            fresh.paused_listings =
              Number.isSafeInteger(paused) && paused > 0 ? paused : 0;
          }
          return fresh;
        }
      }
      const res = await db.prepare(sql).bind(...cols.map((c) => body[c]), nowMs, userId).run();
      if (changesOf(res) !== 1) return null;
      return this.getUserById(userId);
    },
    async getSessionById(id) {
      if (!validIdArg(id)) return null;
      const row = await withLegacyFallback(
        () => db.prepare(SQL.getSessionById).bind(id).first(),
        () => db.prepare(LEGACY_SQL.getSessionById).bind(id).first());
      return isPlainObject(row) ? row : null;
    },
    async getSessionByRefreshHash(hash) {
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return null;
      const row = await withLegacyFallback(
        () => db.prepare(SQL.getSessionByRefreshHash).bind(hash).first(),
        () => db.prepare(LEGACY_SQL.getSessionByRefreshHash).bind(hash).first());
      return isPlainObject(row) ? row : null;
    },
    async listSessionsByUser(userId) {
      if (!validIdArg(userId)) return [];
      const res = await withLegacyFallback(
        () => db.prepare(SQL.listSessionsByUser).bind(userId).all(),
        () => db.prepare(LEGACY_SQL.listSessionsByUser).bind(userId).all());
      return resultsOf(res).filter(isPlainObject);
    },
    async createSession(row) {
      const binds = sessionBinds(row);
      await withLegacyFallback(
        () => db.prepare(SQL.insertSession).bind(...binds).run(),
        () => db.prepare(LEGACY_SQL.insertSession).bind(...binds.slice(0, 11)).run());
      return row;
    },
    async rotateSession(args) {
      const { oldSessionId, nowMs, newSession } = isPlainObject(args) ? args : {};
      if (!validIdArg(oldSessionId) || !isValidNowMs(nowMs)) return false;
      const binds = sessionBinds(newSession);
      const rotate = (insertSql, withStamp) => batch([
        db.prepare(SQL.rotateRevokeOld).bind(nowMs, binds[0], oldSessionId),
        db.prepare(insertSql).bind(
          binds[0], binds[1], binds[2], binds[3], binds[4], binds[5], binds[6],
          binds[7], binds[8], binds[9],
          ...(withStamp ? [binds[11]] : []), oldSessionId, binds[0],
        ),
      ]);
      // A failed primary batch is atomic in D1 (nothing revoked), so
      // the legacy retry cannot double-rotate.
      const results = await withLegacyFallback(
        () => rotate(SQL.rotateInsertNew, true),
        () => rotate(LEGACY_SQL.rotateInsertNew, false));
      return changesOf(results[1]) === 1;
    },
    async revokeSessionOwned(args) {
      const { sessionId, userId, nowMs } = isPlainObject(args) ? args : {};
      if (!validIdArg(sessionId) || !validIdArg(userId) || !isValidNowMs(nowMs)) {
        return 'not_found';
      }
      const res = await db.prepare(SQL.revokeSessionOwned).bind(nowMs, sessionId, userId).run();
      if (changesOf(res) === 1) return 'revoked';
      const existing = await withLegacyFallback(
        () => db.prepare(SQL.getSessionOwned).bind(sessionId, userId).first(),
        () => db.prepare(LEGACY_SQL.getSessionOwned).bind(sessionId, userId).first());
      return isPlainObject(existing) ? 'already_revoked' : 'not_found';
    },
    async revokeAllSessions(userId, nowMs) {
      if (!validIdArg(userId) || !isValidNowMs(nowMs)) return 0;
      const res = await db.prepare(SQL.revokeAllSessions).bind(nowMs, userId).run();
      return countOrZero(changesOf(res));
    },
    async getMfaEnabled(userId) {
      if (!validIdArg(userId)) return false;
      const row = await db
        .prepare('SELECT enabled_at FROM user_mfa WHERE user_id = ?')
        .bind(userId)
        .first();
      return isPlainObject(row) && typeof row.enabled_at === 'number' &&
        Number.isSafeInteger(row.enabled_at) && row.enabled_at > 0;
    },
    async listIdentities(userId) {
      if (!validIdArg(userId)) return [];
      const res = await db.prepare(SQL.listIdentities).bind(userId).all();
      return resultsOf(res).filter(isPlainObject);
    },
    async getIdentityByProviderSubject(provider, subject) {
      if (!strOrNull(provider, 32) || !strOrNull(subject, 255)) return null;
      const row = await db
        .prepare(SQL.getIdentityByProviderSubject)
        .bind(provider, subject)
        .first();
      return isPlainObject(row) ? row : null;
    },
    async insertIdentity(row) {
      try {
        await db.prepare(SQL.insertIdentity).bind(...identityBinds(row)).run();
      } catch (err) {
        throw codedUnique(err);
      }
    },
    async linkContact(args) {
      const { userId, kind, value, nowMs, identity } = isPlainObject(args) ? args : {};
      // Unknown kind must not silently fall through to the phone update.
      if (kind !== 'email' && kind !== 'phone') throw new TypeError('invalid_kind');
      if (!validIdArg(userId) || !isValidNowMs(nowMs)) throw new TypeError('invalid_row');
      if (kind === 'email' ? !normalizeEmail(value) : !/^\+[1-9]\d{6,14}$/.test(value ?? '')) {
        throw new TypeError('invalid_row');
      }
      const statements = [
        db.prepare(kind === 'email' ? SQL.linkEmailUser : SQL.linkPhoneUser)
          .bind(value, nowMs, nowMs, userId),
      ];
      if (identity) {
        // INSERT OR IGNORE is wrong here (a subject owned by someone else
        // was pre-checked; a race must surface as a conflict and roll the
        // batch back), so plain INSERT.
        statements.push(db.prepare(SQL.insertIdentity).bind(...identityBinds(identity)));
      }
      try {
        await batch(statements);
      } catch (err) {
        throw codedUnique(err);
      }
    },
    async unlinkIdentity(args) {
      const { userId, identityId, clearEmail, nowMs } = isPlainObject(args) ? args : {};
      if (!validIdArg(userId) || !validIdArg(identityId) || !isValidNowMs(nowMs)) {
        return 'not_found';
      }
      const statements = [db.prepare(SQL.unlinkIdentity).bind(identityId, userId, userId)];
      if (clearEmail === true) {
        statements.push(db.prepare(SQL.clearUserEmail).bind(nowMs, userId, identityId));
      }
      const results = await batch(statements);
      if (changesOf(results[0]) === 1) return 'unlinked';
      const remaining = await this.listIdentities(userId);
      return remaining.some((i) => sget(i, 'id') === identityId) ? 'last_method' : 'not_found';
    },
    async requestAccountDeletion(args) {
      const { userId, nowMs } = isPlainObject(args) ? args : {};
      if (!validIdArg(userId) || !isValidNowMs(nowMs)) return 0;
      const results = await batch([
        db.prepare(SQL.deleteUser).bind(nowMs, nowMs, userId),
        db.prepare(SQL.revokeAllSessions).bind(nowMs, userId),
      ]);
      return countOrZero(changesOf(results[1]));
    },
  };
}
