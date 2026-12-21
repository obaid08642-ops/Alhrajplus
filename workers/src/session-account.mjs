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
//     patch keys are column names from PROFILE_COLUMNS only.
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
//     401 refresh_reuse_detected. Consequence, accepted deliberately:
//     presenting a refresh token after an explicit logout of that
//     session also revokes the user's other sessions -- a spent refresh
//     token should never be presented again, by anyone.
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
export const SOCIAL_PROVIDERS = ['google', 'apple', 'snapchat', 'x'];
export const PRESENCE_VISIBILITIES = ['everyone', 'contacts', 'nobody'];
export const PROFILE_COLUMNS = [
  'display_name',
  'locale',
  'country_code',
  'presence_visibility',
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
function iso(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
function newId(deps) {
  return typeof deps.newId === 'function' ? deps.newId() : crypto.randomUUID();
}
function isUniqueConflict(err) {
  return !!err && (err.code === 'unique_conflict' || /UNIQUE constraint/i.test(String(err.message ?? err)));
}

// ---------------------------------------------------------------------------
// Session issuance + authentication
// ---------------------------------------------------------------------------

async function mintTokens(deps, { user, sessionId, nowMs }) {
  const accessToken = await signSessionJwt(
    { sub: user.id, country: user.country_code, role: user.role, sid: sessionId, type: 'access' },
    deps.signingKey,
    { nowMs, ttlSeconds: deps.accessTtlSeconds ?? ACCESS_TTL_SECONDS },
  );
  const refreshToken = await signSessionJwt(
    { sub: user.id, country: user.country_code, role: user.role, sid: sessionId, type: 'refresh' },
    deps.signingKey,
    { nowMs, ttlSeconds: deps.refreshTtlSeconds ?? REFRESH_TTL_SECONDS },
  );
  return { accessToken, refreshToken };
}

async function buildSessionRow(deps, { user, nowMs, deviceLabel, platform, ipHash }) {
  const sessionId = newId(deps);
  const { accessToken, refreshToken } = await mintTokens(deps, { user, sessionId, nowMs });
  const row = {
    id: sessionId,
    user_id: user.id,
    token_hash: await sha256Hex(accessToken),
    refresh_hash: await sha256Hex(refreshToken),
    device_label: typeof deviceLabel === 'string' && deviceLabel.trim() ? deviceLabel.trim().slice(0, 120) : null,
    platform: ['web', 'android', 'ios'].includes(platform) ? platform : null,
    ip_hash: typeof ipHash === 'string' && ipHash ? ipHash : null,
    created_at: nowMs,
    last_used_at: nowMs,
    expires_at: nowMs + (deps.refreshTtlSeconds ?? REFRESH_TTL_SECONDS) * 1000,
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
    expires_in: deps.accessTtlSeconds ?? ACCESS_TTL_SECONDS,
  };
}

/** Create a session for a freshly authenticated user (login slices reuse). */
export async function issueSession(deps, { user, nowMs, deviceLabel, platform, ipHash }) {
  const built = await buildSessionRow(deps, { user, nowMs, deviceLabel, platform, ipHash });
  await deps.store.createSession(built.row);
  return { session: built.row, ...tokenBody(built, deps) };
}

/**
 * Verify an access token against its session row. This row check is what
 * makes logout/revoke/deletion effective immediately.
 * -> { ok: true, user, session, claims } | { ok: false, status, body }
 */
export async function authenticate(deps, accessToken, nowMs) {
  if (!deps.signingKey) return { ok: false, ...fail(503, 'provider_not_configured') };
  const verified = await verifySessionJwt(accessToken, deps.signingKey, {
    nowMs,
    expectedType: 'access',
  });
  if (!verified.ok) return { ok: false, ...fail(401, 'invalid_token', { reason: verified.reason }) };
  const { claims } = verified;
  if (typeof claims.sid !== 'string' || !claims.sid) {
    return { ok: false, ...fail(401, 'invalid_token', { reason: 'missing_session' }) };
  }
  const session = await deps.store.getSessionById(claims.sid);
  if (!session || session.user_id !== claims.sub) {
    return { ok: false, ...fail(401, 'session_not_found') };
  }
  if (session.revoked_at != null) return { ok: false, ...fail(401, 'session_revoked') };
  if (session.expires_at <= nowMs) return { ok: false, ...fail(401, 'session_expired') };
  if (session.token_hash !== (await sha256Hex(accessToken))) {
    return { ok: false, ...fail(401, 'invalid_token', { reason: 'token_mismatch' }) };
  }
  const user = await deps.store.getUserById(claims.sub);
  if (!user || user.deleted_at != null || user.status === 'deleted') {
    return { ok: false, ...fail(401, 'account_not_active') };
  }
  if (user.status !== 'active') return { ok: false, ...fail(403, 'account_not_active') };
  return { ok: true, user, session, claims };
}

// ---------------------------------------------------------------------------
// Refresh rotation + reuse (theft) detection
// ---------------------------------------------------------------------------

export async function handleRefresh(deps, input, nowMs) {
  if (!deps.signingKey) return fail(503, 'provider_not_configured');
  const refreshToken = isPlainObject(input) ? input.refresh_token : null;
  if (typeof refreshToken !== 'string' || !refreshToken) {
    return fail(400, 'refresh_token_required');
  }
  const verified = await verifySessionJwt(refreshToken, deps.signingKey, {
    nowMs,
    expectedType: 'refresh',
  });
  if (!verified.ok) {
    return fail(401, 'invalid_refresh_token', { reason: verified.reason });
  }
  const session = await deps.store.getSessionByRefreshHash(await sha256Hex(refreshToken));
  if (!session || session.user_id !== verified.claims.sub) {
    return fail(401, 'invalid_refresh_token');
  }
  if (session.revoked_at != null) {
    // A spent (rotated or logged-out) refresh token was presented again:
    // treat as theft and revoke every session the user has.
    await deps.store.revokeAllSessions(session.user_id, nowMs);
    return fail(401, 'refresh_reuse_detected');
  }
  if (session.expires_at <= nowMs) return fail(401, 'refresh_token_expired');
  const user = await deps.store.getUserById(session.user_id);
  if (!user || user.deleted_at != null || user.status !== 'active') {
    await deps.store.revokeAllSessions(session.user_id, nowMs);
    return fail(403, 'account_not_active');
  }
  const built = await buildSessionRow(deps, {
    user,
    nowMs,
    deviceLabel: session.device_label,
    platform: session.platform,
    ipHash: session.ip_hash,
  });
  const rotated = await deps.store.rotateSession({
    oldSessionId: session.id,
    nowMs,
    newSession: built.row,
  });
  if (!rotated) {
    // Lost a concurrent rotation race: the same refresh token was spent
    // twice. Same theft response as explicit reuse.
    await deps.store.revokeAllSessions(session.user_id, nowMs);
    return fail(401, 'refresh_reuse_detected');
  }
  return ok(tokenBody(built, deps));
}

// ---------------------------------------------------------------------------
// Logout / session listing / revoke
// ---------------------------------------------------------------------------

export async function handleLogout(deps, auth, nowMs) {
  const outcome = await deps.store.revokeSessionOwned({
    sessionId: auth.session.id,
    userId: auth.user.id,
    nowMs,
  });
  // Idempotent: logging out an already-revoked current session still
  // succeeds (the desired end state holds). Legacy shape: { success }.
  return ok({ success: true, already_revoked: outcome === 'already_revoked' });
}

export async function handleLogoutAll(deps, auth, nowMs) {
  const revoked = await deps.store.revokeAllSessions(auth.user.id, nowMs);
  return ok({ success: true, revoked_count: revoked });
}

export function presentSession(row, currentSessionId) {
  // Legacy GET /api/auth/sessions item shape. ip is null because only a
  // peppered hash is stored; token/refresh/ip hashes never leave the store.
  return {
    id: row.id,
    user_id: row.user_id,
    ip: null,
    user_agent: row.device_label ?? null,
    platform: row.platform ?? null,
    created_at: iso(row.created_at),
    last_seen_at: iso(row.last_used_at ?? row.created_at),
    expires_at: iso(row.expires_at),
    revoked_at: iso(row.revoked_at),
    current: row.id === currentSessionId,
    mfa_verified: false, // MFA is gated off in Phase 1; never faked true.
  };
}

export async function handleListSessions(deps, auth, nowMs) {
  const rows = await deps.store.listSessionsByUser(auth.user.id);
  const sessions = rows
    .filter((r) => r.revoked_at == null && r.expires_at > nowMs)
    .sort((a, b) => (b.last_used_at ?? b.created_at) - (a.last_used_at ?? a.created_at))
    .map((r) => presentSession(r, auth.session.id));
  return ok({ sessions });
}

export async function handleRevokeSession(deps, auth, sessionId, nowMs) {
  if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 128) {
    return fail(400, 'invalid_session_id');
  }
  const outcome = await deps.store.revokeSessionOwned({
    sessionId: sessionId.trim(),
    userId: auth.user.id,
    nowMs,
  });
  if (outcome === 'not_found') return fail(404, 'session_not_found');
  // Legacy DELETE shape: { success, current, already_revoked }.
  return ok({
    success: true,
    current: sessionId.trim() === auth.session.id,
    already_revoked: outcome === 'already_revoked',
  });
}

// ---------------------------------------------------------------------------
// GET /me + PUT profile basics
// ---------------------------------------------------------------------------

function parseProfileJson(user) {
  if (isPlainObject(user.profile)) return user.profile;
  try {
    const parsed = JSON.parse(user.profile_json ?? '{}');
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Legacy GET /api/auth/me shape (phase1 snapshot keys, all present).
 * Fields the core schema does not own yet (coins, trust, referral, city,
 * bio, avatar URL) come from `extras` supplied by their owning slices;
 * defaults are the honest empty/legacy-default values, never invented
 * balances. Additive keys (status, display_name, locale,
 * presence_visibility, linked_providers) may be ignored by old clients.
 */
export function presentMe(user, extras = {}) {
  const profile = parseProfileJson(user);
  const emailVerified = user.email_verified_at != null;
  const phoneVerified = user.phone_verified_at != null;
  return {
    id: user.id,
    name: user.display_name ?? '',
    display_name: user.display_name ?? '',
    email: user.email ?? null,
    phone: user.phone_e164 ?? null,
    phone_full: user.phone_e164 ?? null,
    avatar_url: extras.avatar_url ?? profile.avatar_url ?? null,
    bio: extras.bio ?? profile.bio ?? '',
    city: extras.city ?? profile.city ?? null,
    country_code: user.country_code,
    language: user.locale ?? 'ar',
    locale: user.locale ?? 'ar',
    role: user.role,
    status: user.status,
    presence_visibility: user.presence_visibility ?? 'everyone',
    verified: emailVerified || phoneVerified,
    email_verified: emailVerified,
    phone_verified: phoneVerified,
    banned: user.status === 'banned',
    coins_balance: extras.coins_balance ?? 0,
    coins_level: extras.coins_level ?? 1, // legacy starting level
    coins_device_hash: null, // device fingerprinting is not carried over
    coins_network_hash: null,
    referral_code: extras.referral_code ?? profile.referral_code ?? null,
    referred_by: extras.referred_by ?? profile.referred_by ?? null,
    trust_score: extras.trust_score ?? 50, // legacy starting score
    admin_mfa_required: false,
    mfa_session_verified: false,
    linked_providers: extras.linked_providers ?? [],
    created_at: iso(user.created_at),
    updated_at: iso(user.updated_at),
  };
}

export async function handleGetMe(deps, auth) {
  const identities = await deps.store.listIdentities(auth.user.id);
  return ok(
    presentMe(auth.user, {
      linked_providers: identities.map((i) => i.provider),
    }),
  );
}

const FORBIDDEN_PROFILE_FIELDS = ['role', 'status', 'email', 'phone', 'phone_e164', 'id', 'user_id'];
const KNOWN_PROFILE_INPUTS = new Set([
  'display_name', 'name', 'locale', 'language',
  'country_code', 'country', 'presence_visibility',
  ...FORBIDDEN_PROFILE_FIELDS,
]);

export async function handleUpdateProfile(deps, auth, input, nowMs) {
  if (!isPlainObject(input)) return fail(400, 'invalid_body');
  // Re-read: the auth snapshot may predate a concurrent profile/link change.
  const user = (await deps.store.getUserById(auth.user.id)) ?? auth.user;

  // Direct change of protected fields is refused, never silently applied
  // or silently dropped. Sending back the current value (whole-object
  // PUT from legacy clients) is a no-op, not an error.
  for (const field of FORBIDDEN_PROFILE_FIELDS) {
    if (!(field in input) || input[field] === undefined) continue;
    const current =
      field === 'phone' || field === 'phone_e164' ? user.phone_e164
      : field === 'id' || field === 'user_id' ? user.id
      : user[field];
    if (input[field] !== current) {
      return fail(400, 'forbidden_field', { field });
    }
  }
  const unknown = Object.keys(input).filter((k) => !KNOWN_PROFILE_INPUTS.has(k));
  if (unknown.length > 0) {
    // Fail loud instead of pretending an unbuilt field (city, bio, ...)
    // was saved. Their owning slices extend the allowlist.
    return fail(400, 'unsupported_field', { fields: unknown });
  }

  const patch = {};
  const displayName = input.display_name ?? input.name;
  if (displayName !== undefined) {
    if (
      typeof displayName !== 'string' ||
      [...displayName.trim()].length < 1 ||
      [...displayName.trim()].length > 80 ||
      /[\u0000-\u001f\u007f]/.test(displayName)
    ) {
      return fail(400, 'invalid_display_name');
    }
    patch.display_name = displayName.trim();
  }
  const locale = input.locale ?? input.language;
  if (locale !== undefined) {
    if (typeof locale !== 'string' || !/^[a-z]{2}(-[a-z]{2})?$/i.test(locale.trim())) {
      return fail(400, 'invalid_locale');
    }
    patch.locale = locale.trim().toLowerCase();
  }
  const country = input.country_code ?? input.country;
  if (country !== undefined) {
    // Explicit country must be supported; unsupported is 400 with NO
    // substitution (country isolation). Absent country = unchanged.
    const code = typeof country === 'string' ? country.trim().toUpperCase() : '';
    if (!SUPPORTED_COUNTRIES.includes(code)) {
      return fail(400, 'unsupported_country', { supported: [...SUPPORTED_COUNTRIES] });
    }
    patch.country_code = code;
  }
  if (input.presence_visibility !== undefined) {
    if (!PRESENCE_VISIBILITIES.includes(input.presence_visibility)) {
      return fail(400, 'invalid_presence_visibility', {
        supported: [...PRESENCE_VISIBILITIES],
      });
    }
    patch.presence_visibility = input.presence_visibility;
  }
  if (Object.keys(patch).length === 0) return fail(400, 'no_changes');

  const updated = await deps.store.updateUserProfile(user.id, patch, nowMs);
  if (!updated) return fail(404, 'account_not_found');
  const identities = await deps.store.listIdentities(user.id);
  return ok(presentMe(updated, { linked_providers: identities.map((i) => i.provider) }));
}

// ---------------------------------------------------------------------------
// Account linking: email / phone via verified OTP, social identities
// ---------------------------------------------------------------------------

export async function handleLinkContact(deps, auth, input, nowMs) {
  if (!isPlainObject(input)) return fail(400, 'invalid_body');
  const kind = input.kind ?? input.channel;
  if (kind !== 'email' && kind !== 'phone') return fail(400, 'invalid_kind');
  const value =
    kind === 'email'
      ? normalizeEmail(input.email ?? input.destination ?? input.value)
      : normalizePhoneE164(
          input.phone ?? input.phone_e164 ?? input.destination ?? input.value,
          input.default_calling_code,
        );
  if (!value) return fail(400, kind === 'email' ? 'invalid_email' : 'invalid_phone');
  const user = (await deps.store.getUserById(auth.user.id)) ?? auth.user;
  const current = kind === 'email' ? user.email : user.phone_e164;
  if (current === value) {
    return ok({ success: true, kind, already_linked: true });
  }
  // Conflict check BEFORE consuming the OTP, so a doomed link does not
  // burn the user's code. The unique indexes remain the race backstop.
  const owner =
    kind === 'email'
      ? await deps.store.findUserByEmail(value)
      : await deps.store.findUserByPhone(value);
  if (owner && owner.id !== user.id) return fail(409, 'contact_already_linked');
  if (kind === 'email') {
    const identity = await deps.store.getIdentityByProviderSubject('email_otp', value);
    if (identity && identity.user_id !== user.id) return fail(409, 'contact_already_linked');
  }
  if (typeof deps.consumeOtpChallenge !== 'function') {
    return fail(503, 'provider_not_configured', { channel: kind });
  }
  if (typeof input.code !== 'string' || !input.code.trim()) {
    return fail(400, 'code_required');
  }
  const consumed = await deps.consumeOtpChallenge({
    channel: kind,
    destination: value,
    code: input.code.trim(),
    purpose: 'verify_contact',
    nowMs,
  });
  if (!consumed || !consumed.ok) {
    return fail(400, 'invalid_code', { reason: consumed?.reason ?? 'mismatch' });
  }
  const identity =
    kind === 'email'
      ? {
          id: newId(deps),
          user_id: user.id,
          provider: 'email_otp',
          provider_subject: value,
          email: value,
          phone_e164: null,
          linked_at: nowMs,
          last_used_at: nowMs,
        }
      : null; // no phone_otp provider in migration 0001 (see header)
  try {
    await deps.store.linkContact({ userId: user.id, kind, value, nowMs, identity });
  } catch (err) {
    if (isUniqueConflict(err)) return fail(409, 'contact_already_linked');
    throw err;
  }
  const updated = await deps.store.getUserById(user.id);
  return ok({ success: true, kind, already_linked: false, user: presentMe(updated ?? user) });
}

/**
 * Link a social identity. SECURITY CONTRACT: provider_subject (and email)
 * must come from a provider token the CALLER has already verified with
 * the provider (Google/Apple/Snapchat/X slice). This handler must never
 * be wired to raw client-supplied subjects.
 */
export async function handleLinkSocial(deps, auth, input, nowMs) {
  if (!isPlainObject(input)) return fail(400, 'invalid_body');
  const provider = input.provider;
  if (!SOCIAL_PROVIDERS.includes(provider)) return fail(400, 'invalid_provider');
  const subject = typeof input.provider_subject === 'string' ? input.provider_subject.trim() : '';
  if (!subject || subject.length > 255 || /[\u0000-\u001f\u007f]/.test(subject)) {
    return fail(400, 'invalid_provider_subject');
  }
  const email = input.email === undefined || input.email === null ? null : normalizeEmail(input.email);
  if (input.email != null && !email) return fail(400, 'invalid_email');
  const existing = await deps.store.getIdentityByProviderSubject(provider, subject);
  if (existing) {
    if (existing.user_id === auth.user.id) {
      return ok({ success: true, provider, already_linked: true });
    }
    return fail(409, 'identity_already_linked');
  }
  try {
    await deps.store.insertIdentity({
      id: newId(deps),
      user_id: auth.user.id,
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
  if (!isPlainObject(input)) return fail(400, 'invalid_body');
  const identities = await deps.store.listIdentities(auth.user.id);
  let target = null;
  if (typeof input.identity_id === 'string' && input.identity_id) {
    target = identities.find((i) => i.id === input.identity_id) ?? null;
  } else if (typeof input.provider === 'string' && input.provider) {
    target = identities.find((i) => i.provider === input.provider) ?? null;
  } else {
    return fail(400, 'identity_required');
  }
  if (!target) return fail(404, 'identity_not_found');
  if (identities.length <= 1) return fail(409, 'last_login_method');
  // Unlinking the email login that backs users.email clears the contact
  // too, keeping "email on profile" == "email can sign in" invariant.
  const freshUser = (await deps.store.getUserById(auth.user.id)) ?? auth.user;
  const clearEmail =
    target.provider === 'email_otp' && freshUser.email === target.provider_subject;
  const outcome = await deps.store.unlinkIdentity({
    userId: auth.user.id,
    identityId: target.id,
    clearEmail,
    nowMs,
  });
  if (outcome === 'last_method') return fail(409, 'last_login_method');
  if (outcome === 'not_found') return fail(404, 'identity_not_found');
  return ok({ success: true, provider: target.provider });
}

export async function handleListIdentities(deps, auth) {
  const identities = await deps.store.listIdentities(auth.user.id);
  return ok({
    identities: identities.map((i) => ({
      id: i.id,
      provider: i.provider,
      // Subjects are identifiers (email/telegram id/oauth sub); the owner
      // may see their own, but password material never exists here.
      provider_subject: i.provider === 'password' ? null : i.provider_subject,
      email: i.email ?? null,
      linked_at: iso(i.linked_at),
      last_used_at: iso(i.last_used_at),
    })),
    login_methods: identities.length,
  });
}

// ---------------------------------------------------------------------------
// Account deletion request + providers status
// ---------------------------------------------------------------------------

export async function handleRequestAccountDeletion(deps, auth, input, nowMs) {
  if (!isPlainObject(input) || input.confirm !== true) {
    return fail(400, 'confirmation_required');
  }
  const freshUser = (await deps.store.getUserById(auth.user.id)) ?? auth.user;
  if (freshUser.status === 'deleted' || freshUser.deleted_at != null) {
    return ok({ success: true, already_requested: true, message: 'Deletion already requested' });
  }
  const revoked = await deps.store.requestAccountDeletion({ userId: auth.user.id, nowMs });
  // Legacy shape: { success, message }.
  return ok({
    success: true,
    already_requested: false,
    revoked_count: revoked,
    message: 'Deletion request received',
  });
}

/**
 * GET /api/auth/providers: configured flags ONLY. Values are booleans
 * derived from presence of config (logic.mjs providerFlags); secret
 * values themselves never enter the response.
 */
export function handleProvidersStatus(env = {}) {
  return ok(providerFlags(isPlainObject(env) ? env : {}));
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
  'created_at, last_used_at, expires_at, revoked_at';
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
    `ip_hash, created_at, last_used_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    `ip_hash, created_at, last_used_at, expires_at, revoked_at) ` +
    `SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL ` +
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

function sessionBinds(row) {
  return [
    row.id, row.user_id, row.token_hash, row.refresh_hash,
    row.device_label ?? null, row.platform ?? null, row.ip_hash ?? null,
    row.created_at, row.last_used_at ?? null, row.expires_at, row.revoked_at ?? null,
  ];
}
function identityBinds(row) {
  return [
    row.id, row.user_id, row.provider, row.provider_subject,
    row.email ?? null, row.phone_e164 ?? null, row.linked_at, row.last_used_at ?? null,
  ];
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
  const batch = async (statements) => {
    if (typeof db.batch === 'function') return db.batch(statements);
    // Fallback for non-D1 test doubles: sequential, NOT atomic. Real D1
    // always provides batch(); route wiring must pass the real binding.
    const results = [];
    for (const s of statements) results.push(await s.run());
    return results;
  };
  return {
    async getUserById(id) {
      return (await db.prepare(SQL.getUserById).bind(id).first()) ?? null;
    },
    async findUserByEmail(email) {
      return (await db.prepare(SQL.findUserByEmail).bind(email).first()) ?? null;
    },
    async findUserByPhone(phone) {
      return (await db.prepare(SQL.findUserByPhone).bind(phone).first()) ?? null;
    },
    async updateUserProfile(userId, patch, nowMs) {
      const cols = PROFILE_COLUMNS.filter((c) => c in patch);
      if (cols.length === 0) return this.getUserById(userId);
      const sql =
        `UPDATE users SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? ` +
        `WHERE id = ? AND deleted_at IS NULL`;
      const res = await db.prepare(sql).bind(...cols.map((c) => patch[c]), nowMs, userId).run();
      if (res.meta.changes !== 1) return null;
      return this.getUserById(userId);
    },
    async getSessionById(id) {
      return (await db.prepare(SQL.getSessionById).bind(id).first()) ?? null;
    },
    async getSessionByRefreshHash(hash) {
      return (await db.prepare(SQL.getSessionByRefreshHash).bind(hash).first()) ?? null;
    },
    async listSessionsByUser(userId) {
      const res = await db.prepare(SQL.listSessionsByUser).bind(userId).all();
      return res.results ?? [];
    },
    async createSession(row) {
      await db.prepare(SQL.insertSession).bind(...sessionBinds(row)).run();
      return row;
    },
    async rotateSession({ oldSessionId, nowMs, newSession }) {
      const results = await batch([
        db.prepare(SQL.rotateRevokeOld).bind(nowMs, newSession.id, oldSessionId),
        db.prepare(SQL.rotateInsertNew).bind(
          newSession.id, newSession.user_id, newSession.token_hash, newSession.refresh_hash,
          newSession.device_label ?? null, newSession.platform ?? null, newSession.ip_hash ?? null,
          newSession.created_at, newSession.last_used_at ?? null, newSession.expires_at,
          oldSessionId, newSession.id,
        ),
      ]);
      return results[1]?.meta?.changes === 1;
    },
    async revokeSessionOwned({ sessionId, userId, nowMs }) {
      const res = await db.prepare(SQL.revokeSessionOwned).bind(nowMs, sessionId, userId).run();
      if (res.meta.changes === 1) return 'revoked';
      const existing = await db.prepare(SQL.getSessionOwned).bind(sessionId, userId).first();
      return existing ? 'already_revoked' : 'not_found';
    },
    async revokeAllSessions(userId, nowMs) {
      const res = await db.prepare(SQL.revokeAllSessions).bind(nowMs, userId).run();
      return res.meta.changes ?? 0;
    },
    async listIdentities(userId) {
      const res = await db.prepare(SQL.listIdentities).bind(userId).all();
      return res.results ?? [];
    },
    async getIdentityByProviderSubject(provider, subject) {
      return (await db.prepare(SQL.getIdentityByProviderSubject).bind(provider, subject).first()) ?? null;
    },
    async insertIdentity(row) {
      try {
        await db.prepare(SQL.insertIdentity).bind(...identityBinds(row)).run();
      } catch (err) {
        throw codedUnique(err);
      }
    },
    async linkContact({ userId, kind, value, nowMs, identity }) {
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
    async unlinkIdentity({ userId, identityId, clearEmail, nowMs }) {
      const statements = [db.prepare(SQL.unlinkIdentity).bind(identityId, userId, userId)];
      if (clearEmail) {
        statements.push(db.prepare(SQL.clearUserEmail).bind(nowMs, userId, identityId));
      }
      const results = await batch(statements);
      if (results[0]?.meta?.changes === 1) return 'unlinked';
      const remaining = await this.listIdentities(userId);
      return remaining.some((i) => i.id === identityId) ? 'last_method' : 'not_found';
    },
    async requestAccountDeletion({ userId, nowMs }) {
      const results = await batch([
        db.prepare(SQL.deleteUser).bind(nowMs, nowMs, userId),
        db.prepare(SQL.revokeAllSessions).bind(nowMs, userId),
      ]);
      return results[1]?.meta?.changes ?? 0;
    },
  };
}
