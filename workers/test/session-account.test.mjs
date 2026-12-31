// Phase 1 sessions/profile/linking tests. The in-memory fake store
// implements the exact store contract in src/session-account.mjs; its
// mutating methods run synchronously inside the async body, which is the
// same check-and-set atomicity the D1 adapter gets from conditional
// statements + batch transactions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SQL,
  authenticate,
  createD1Store,
  handleGetMe,
  handleLinkContact,
  handleLinkSocial,
  handleListIdentities,
  handleListSessions,
  handleLogout,
  handleLogoutAll,
  handleProvidersStatus,
  handleRefresh,
  handleRequestAccountDeletion,
  handleRevokeSession,
  handleUnlinkIdentity,
  handleUpdateProfile,
  issueSession,
  REFRESH_REUSE_GRACE_MS,
} from '../src/session-account.mjs';
import { sha256Hex, signSessionJwt } from '../src/auth.mjs';

const NOW = 1_800_000_000_000;
const KEY = 'test-signing-key-not-a-real-secret';
let seq = 0;
const newId = () => `id-${++seq}`;

function makeUser(over = {}) {
  return {
    id: 'user-1',
    country_code: 'SA',
    display_name: 'Snap Buyer',
    email: 'buyer@example.com',
    phone_e164: null,
    avatar_media_id: null,
    locale: 'ar',
    role: 'user',
    status: 'active',
    email_verified_at: NOW - 1000,
    phone_verified_at: null,
    last_seen_at: NOW,
    presence_visibility: 'everyone',
    profile_json: '{}',
    created_at: NOW - 86_400_000,
    updated_at: NOW - 1000,
    deleted_at: null,
    ...over,
  };
}

function conflict() {
  const err = new Error('unique_conflict');
  err.code = 'unique_conflict';
  return err;
}

function makeStore(users = [makeUser()]) {
  const db = {
    users: new Map(users.map((u) => [u.id, { ...u }])),
    sessions: new Map(),
    identities: new Map(),
  };
  const store = {
    db,
    async getUserById(id) {
      const u = db.users.get(id);
      return u ? { ...u } : null;
    },
    async findUserByEmail(email) {
      for (const u of db.users.values()) {
        if (u.email === email && u.deleted_at == null) return { ...u };
      }
      return null;
    },
    async findUserByPhone(phone) {
      for (const u of db.users.values()) {
        if (u.phone_e164 === phone && u.deleted_at == null) return { ...u };
      }
      return null;
    },
    async updateUserProfile(userId, patch, nowMs) {
      const u = db.users.get(userId);
      if (!u || u.deleted_at != null) return null;
      Object.assign(u, patch, { updated_at: nowMs });
      return { ...u };
    },
    async getSessionById(id) {
      const s = db.sessions.get(id);
      return s ? { ...s } : null;
    },
    async getSessionByRefreshHash(hash) {
      for (const s of db.sessions.values()) {
        if (s.refresh_hash === hash) return { ...s };
      }
      return null;
    },
    async listSessionsByUser(userId) {
      return [...db.sessions.values()].filter((s) => s.user_id === userId).map((s) => ({ ...s }));
    },
    async createSession(row) {
      db.sessions.set(row.id, { ...row });
      return row;
    },
    async rotateSession({ oldSessionId, nowMs, newSession }) {
      const old = db.sessions.get(oldSessionId);
      if (!old || old.revoked_at != null) return false;
      old.revoked_at = nowMs;
      old.token_hash = `${old.token_hash}:rot:${newSession.id}`;
      db.sessions.set(newSession.id, { ...newSession });
      return true;
    },
    async revokeSessionOwned({ sessionId, userId, nowMs }) {
      const s = db.sessions.get(sessionId);
      if (!s || s.user_id !== userId) return 'not_found';
      if (s.revoked_at != null) return 'already_revoked';
      s.revoked_at = nowMs;
      return 'revoked';
    },
    async revokeAllSessions(userId, nowMs) {
      let n = 0;
      for (const s of db.sessions.values()) {
        if (s.user_id === userId && s.revoked_at == null) {
          s.revoked_at = nowMs;
          n++;
        }
      }
      return n;
    },
    async listIdentities(userId) {
      return [...db.identities.values()].filter((i) => i.user_id === userId).map((i) => ({ ...i }));
    },
    async getIdentityByProviderSubject(provider, subject) {
      for (const i of db.identities.values()) {
        if (i.provider === provider && i.provider_subject === subject) return { ...i };
      }
      return null;
    },
    async insertIdentity(row) {
      for (const i of db.identities.values()) {
        if (i.provider === row.provider && i.provider_subject === row.provider_subject) {
          throw conflict();
        }
      }
      db.identities.set(row.id, { ...row });
    },
    async linkContact({ userId, kind, value, nowMs, identity }) {
      const u = db.users.get(userId);
      for (const other of db.users.values()) {
        if (other.id !== userId && other.deleted_at == null) {
          if (kind === 'email' && other.email === value) throw conflict();
          if (kind === 'phone' && other.phone_e164 === value) throw conflict();
        }
      }
      if (identity) await store.insertIdentity(identity);
      if (kind === 'email') {
        u.email = value;
        u.email_verified_at = nowMs;
      } else {
        u.phone_e164 = value;
        u.phone_verified_at = nowMs;
      }
      u.updated_at = nowMs;
    },
    async unlinkIdentity({ userId, identityId, clearEmail, nowMs }) {
      const mine = [...db.identities.values()].filter((i) => i.user_id === userId);
      const target = mine.find((i) => i.id === identityId);
      if (!target) return 'not_found';
      if (mine.length <= 1) return 'last_method';
      db.identities.delete(identityId);
      if (clearEmail) {
        const u = db.users.get(userId);
        u.email = null;
        u.email_verified_at = null;
        u.updated_at = nowMs;
      }
      return 'unlinked';
    },
    async requestAccountDeletion({ userId, nowMs }) {
      const u = db.users.get(userId);
      if (u && u.deleted_at == null) {
        u.status = 'deleted';
        u.deleted_at = nowMs;
        u.updated_at = nowMs;
      }
      return store.revokeAllSessions(userId, nowMs);
    },
  };
  return store;
}

function deps(store, over = {}) {
  return { store, signingKey: KEY, newId, ...over };
}

async function login(store, user = makeUser(), over = {}) {
  const issued = await issueSession(deps(store), { user, nowMs: NOW, platform: 'web', ...over });
  const auth = await authenticate(deps(store), issued.access_token, NOW);
  assert.equal(auth.ok, true);
  return { issued, auth };
}

function seedIdentity(store, over = {}) {
  const row = {
    id: newId(),
    user_id: 'user-1',
    provider: 'email_otp',
    provider_subject: 'buyer@example.com',
    email: 'buyer@example.com',
    phone_e164: null,
    linked_at: NOW - 1000,
    last_used_at: NOW,
    ...over,
  };
  store.db.identities.set(row.id, row);
  return row;
}

// ---------------------------------------------------------------------------
// Refresh rotation + reuse detection
// ---------------------------------------------------------------------------

test('refresh rotates: new tokens work, old access dies immediately', async () => {
  const store = makeStore();
  const { issued } = await login(store);
  const res = await handleRefresh(deps(store), { refresh_token: issued.refresh_token }, NOW + 1000);
  assert.equal(res.status, 200);
  assert.notEqual(res.body.refresh_token, issued.refresh_token);
  assert.notEqual(res.body.access_token, issued.access_token);
  const oldAuth = await authenticate(deps(store), issued.access_token, NOW + 1000);
  assert.equal(oldAuth.ok, false);
  assert.equal(oldAuth.body.code, 'session_revoked');
  const newAuth = await authenticate(deps(store), res.body.access_token, NOW + 1000);
  assert.equal(newAuth.ok, true);
});

test('concurrent refresh of one cookie: one rotates, loser 409s, successor lives', async () => {
  const store = makeStore();
  const { issued } = await login(store);
  const at = NOW + 60 * 60 * 1000; // access expiry: both tabs refresh
  const results = await Promise.all([
    handleRefresh(deps(store), { refresh_token: issued.refresh_token }, at),
    handleRefresh(deps(store), { refresh_token: issued.refresh_token }, at),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const winner = results.find((r) => r.status === 200);
  const auth = await authenticate(deps(store), winner.body.access_token, at);
  assert.equal(auth.ok, true);
  // The loser retries on the successor cookie and rotates cleanly.
  const retry = await handleRefresh(
    deps(store), { refresh_token: winner.body.refresh_token }, at + 500);
  assert.equal(retry.status, 200);
});

test('concurrent refresh loser inside grace: 409, nothing revoked', async () => {
  // Two tabs / socket+REST spend the same cookie token at the 1h
  // access expiry. The loser must NOT read as theft: the winner's
  // successor is in the shared jar and the client retries with it.
  const store = makeStore();
  const a = await login(store);
  const b = await login(store); // second device
  const rotated = await handleRefresh(deps(store),
    { refresh_token: a.issued.refresh_token }, NOW + 1000);
  assert.equal(rotated.status, 200);
  const loser = await handleRefresh(deps(store),
    { refresh_token: a.issued.refresh_token }, NOW + 2000);
  assert.equal(loser.status, 409);
  assert.equal(loser.body.code, 'refresh_concurrent');
  assert.equal(loser.body.access_token, undefined); // nothing issued
  assert.equal(loser.body.retry_after_seconds, 1);
  // Successor AND the other device both survive.
  for (const token of [rotated.body.access_token, b.issued.access_token]) {
    const auth = await authenticate(deps(store), token, NOW + 3000);
    assert.equal(auth.ok, true);
  }
});

test('reuse of a rotated refresh token after grace revokes ALL sessions (theft)', async () => {
  const store = makeStore();
  const a = await login(store);
  const b = await login(store); // second device
  const rotated = await handleRefresh(deps(store),
    { refresh_token: a.issued.refresh_token }, NOW + 1000);
  assert.equal(rotated.status, 200);
  const reuseAt = NOW + 1000 + REFRESH_REUSE_GRACE_MS + 1000;
  const reuse = await handleRefresh(deps(store),
    { refresh_token: a.issued.refresh_token }, reuseAt);
  assert.equal(reuse.status, 401);
  assert.equal(reuse.body.code, 'refresh_reuse_detected');
  // Rotated successor AND the other device are both dead now.
  for (const token of [rotated.body.access_token, b.issued.access_token]) {
    const auth = await authenticate(deps(store), token, reuseAt + 1000);
    assert.equal(auth.ok, false);
    assert.equal(auth.body.code, 'session_revoked');
  }
});

test('refresh rejects malformed, access-as-refresh, unknown and expired', async () => {
  const store = makeStore();
  const { issued } = await login(store);
  for (const input of [null, {}, { refresh_token: 42 }, { refresh_token: 'junk' }, 'x']) {
    const res = await handleRefresh(deps(store), input, NOW);
    assert.ok([400, 401].includes(res.status), JSON.stringify(input));
  }
  const wrongType = await handleRefresh(deps(store), { refresh_token: issued.access_token }, NOW);
  assert.equal(wrongType.status, 401);
  // Well-formed refresh JWT with no session row behind it.
  const orphan = await signSessionJwt(
    { sub: 'user-1', country: 'SA', sid: 'nope', type: 'refresh' },
    KEY,
    { nowMs: NOW, ttlSeconds: 3600 },
  );
  assert.equal((await handleRefresh(deps(store), { refresh_token: orphan }, NOW)).status, 401);
  // Expired refresh JWT (31 days later).
  const later = NOW + 31 * 24 * 3600 * 1000;
  const expired = await handleRefresh(deps(store), { refresh_token: issued.refresh_token }, later);
  assert.equal(expired.status, 401);
  assert.equal(expired.body.reason, 'expired');
  // Unconfigured signing key is an honest 503, not a fake success.
  const noKey = await handleRefresh({ store, newId }, { refresh_token: issued.refresh_token }, NOW);
  assert.equal(noKey.status, 503);
});

test('refresh for a suspended account revokes sessions and refuses', async () => {
  const store = makeStore([makeUser({ status: 'suspended' })]);
  const issued = await issueSession(deps(store), { user: makeUser(), nowMs: NOW });
  const res = await handleRefresh(deps(store), { refresh_token: issued.refresh_token }, NOW + 1);
  assert.equal(res.status, 403);
  assert.equal(store.db.sessions.get(issued.session.id).revoked_at, NOW + 1);
});

// ---------------------------------------------------------------------------
// Logout / list / revoke-one
// ---------------------------------------------------------------------------

test('logout revokes current session immediately; access token dies', async () => {
  const store = makeStore();
  const { issued, auth } = await login(store);
  const other = await login(store);
  const res = await handleLogout(deps(store), auth, NOW + 10);
  assert.deepEqual(res.body, { success: true, already_revoked: false });
  assert.equal((await authenticate(deps(store), issued.access_token, NOW + 10)).ok, false);
  assert.equal((await authenticate(deps(store), other.issued.access_token, NOW + 10)).ok, true);
});

test('logout-all revokes every session including current', async () => {
  const store = makeStore();
  const a = await login(store);
  const b = await login(store);
  const res = await handleLogoutAll(deps(store), a.auth, NOW + 10);
  assert.deepEqual(res.body, { success: true, revoked_count: 2 });
  assert.equal((await authenticate(deps(store), b.issued.access_token, NOW + 10)).ok, false);
});

test('list sessions: legacy shape, current flag, no hashes leaked', async () => {
  const store = makeStore();
  const a = await login(store, makeUser(), { deviceLabel: 'Chrome', ipHash: 'deadbeef' });
  await login(store);
  const res = await handleListSessions(deps(store), a.auth, NOW);
  assert.equal(res.status, 200);
  assert.equal(res.body.sessions.length, 2);
  const current = res.body.sessions.find((s) => s.current);
  assert.equal(current.id, a.issued.session.id);
  assert.equal(current.user_agent, 'Chrome');
  assert.equal(current.ip, null);
  assert.equal(current.mfa_verified, false);
  assert.equal(current.revoked_at, null);
  const serialized = JSON.stringify(res.body);
  assert.ok(!serialized.includes('token_hash'));
  assert.ok(!serialized.includes('refresh_hash'));
  assert.ok(!serialized.includes('ip_hash'));
  assert.ok(!serialized.includes('deadbeef'));
  assert.ok(!serialized.includes(await sha256Hex(a.issued.refresh_token)));
});

test('revoke one: own ok + idempotent, cross-user denied as 404', async () => {
  const store = makeStore([makeUser(), makeUser({ id: 'user-2', email: 'two@example.com' })]);
  const mine = await login(store);
  const theirs = await login(store, makeUser({ id: 'user-2', email: 'two@example.com' }));
  const cross = await handleRevokeSession(deps(store), mine.auth, theirs.issued.session.id, NOW);
  assert.equal(cross.status, 404);
  assert.equal(
    (await authenticate(deps(store), theirs.issued.access_token, NOW)).ok,
    true,
    'cross-user revoke must not touch the session',
  );
  const own = await handleRevokeSession(deps(store), mine.auth, mine.issued.session.id, NOW);
  assert.deepEqual(own.body, { success: true, current: true, already_revoked: false });
  const again = await handleRevokeSession(deps(store), mine.auth, mine.issued.session.id, NOW);
  assert.deepEqual(again.body, { success: true, current: true, already_revoked: true });
  for (const bad of ['', null, 42, 'x'.repeat(200)]) {
    assert.equal((await handleRevokeSession(deps(store), mine.auth, bad, NOW)).status, 400);
  }
});

test('authenticate rejects revoked, expired-row, and sid-less tokens', async () => {
  const store = makeStore();
  const { issued, auth } = await login(store);
  await handleLogout(deps(store), auth, NOW);
  assert.equal((await authenticate(deps(store), issued.access_token, NOW)).body.code, 'session_revoked');
  const sidLess = await signSessionJwt({ sub: 'user-1', country: 'SA' }, KEY, { nowMs: NOW });
  assert.equal((await authenticate(deps(store), sidLess, NOW)).ok, false);
  assert.equal((await authenticate(deps(store), 'garbage', NOW)).ok, false);
  assert.equal((await authenticate({ store, newId }, issued.access_token, NOW)).status, 503);
});

// ---------------------------------------------------------------------------
// GET /me + PUT profile
// ---------------------------------------------------------------------------

test('GET /me matches the legacy snapshot key set', async () => {
  const store = makeStore();
  seedIdentity(store);
  const { auth } = await login(store);
  const res = await handleGetMe(deps(store), auth);
  assert.equal(res.status, 200);
  for (const key of [
    'id', 'name', 'email', 'phone', 'phone_full', 'avatar_url', 'bio', 'city',
    'country_code', 'language', 'role', 'verified', 'email_verified', 'banned',
    'trust_score', 'admin_mfa_required',
    'mfa_session_verified', 'created_at',
  ]) {
    assert.ok(key in res.body, `missing legacy key ${key}`);
  }
  // Earned-only fields are back; no level/wallet surface.
  for (const key of ['coins_balance', 'referral_code', 'referred_by']) {
    assert.ok(key in res.body, key);
  }
  assert.equal('coins_level' in res.body, false);
  assert.equal('wallet' in res.body, false);
  assert.equal(res.body.name, 'Snap Buyer');
  assert.equal(res.body.country_code, 'SA');
  assert.equal(res.body.language, 'ar');
  assert.equal(res.body.email_verified, true);
  assert.deepEqual(res.body.linked_providers, ['email_otp']);
});

test('PUT profile: basics update, country explicit supported only', async () => {
  const store = makeStore();
  const { auth } = await login(store);
  const res = await handleUpdateProfile(
    deps(store),
    auth,
    { display_name: '  New Name ', locale: 'EN', country_code: 'eg', presence_visibility: 'nobody' },
    NOW + 5,
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.name, 'New Name');
  assert.equal(res.body.language, 'en');
  // S10: country_code is browse-only; the account country stays SA.
  assert.equal(res.body.country_code, 'SA');
  assert.equal(res.body.browse_country_code, 'EG');
  assert.equal(res.body.presence_visibility, 'nobody');
  // Unsupported country: 400, no substitution, stored value untouched.
  const auth2 = { ...auth, user: await store.getUserById('user-1') };
  const bad = await handleUpdateProfile(deps(store), auth2, { country_code: 'US' }, NOW + 6);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'unsupported_country');
  assert.equal((await store.getUserById('user-1')).country_code, 'SA');
  // Account transfer needs the explicit confirmation, then it moves.
  const unconfirmed = await handleUpdateProfile(deps(store), auth2,
    { account_country_code: 'EG' }, NOW + 7);
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.body.code, 'country_transfer_confirmation_required');
  const moved = await handleUpdateProfile(deps(store), auth2,
    { account_country_code: 'EG', confirm_country_transfer: true }, NOW + 8);
  assert.equal(moved.status, 200);
  assert.equal(moved.body.country_code, 'EG');
  for (const badCountry of [42, '', 'SAU', null]) {
    const r = await handleUpdateProfile(deps(store), auth2, { country: badCountry }, NOW);
    assert.equal(r.status, 400, String(badCountry));
  }
});

test('PUT profile rejects protected-field changes and malformed values', async () => {
  const store = makeStore();
  const { auth } = await login(store);
  for (const input of [
    { role: 'admin' },
    { status: 'active', display_name: 'X' }, // status same value is fine...
    { email: 'new@example.com' },
    { phone: '+966500000000' },
    { id: 'user-2' },
  ]) {
    const res = await handleUpdateProfile(deps(store), auth, input, NOW);
    if (input.status) assert.equal(res.status, 200, 'same-value status is a no-op');
    else {
      assert.equal(res.status, 400, JSON.stringify(input));
      assert.equal(res.body.code, 'forbidden_field');
    }
  }
  // Whole-object PUT echoing current protected values succeeds.
  const echo = await handleUpdateProfile(
    deps(store), auth,
    { role: 'user', email: 'buyer@example.com', display_name: 'Echo' },
    NOW,
  );
  assert.equal(echo.status, 200);
  for (const input of [
    null, [], 'x', {},
    { display_name: '' }, { display_name: 'x'.repeat(81) }, { display_name: 7 },
    { locale: 'arabic' }, { locale: 3 },
    { presence_visibility: 'friends' },
  ]) {
    const res = await handleUpdateProfile(deps(store), auth, input, NOW);
    assert.equal(res.status, 400, JSON.stringify(input));
  }
  assert.equal((await store.getUserById('user-1')).role, 'user');
  // S10: city/avatar/show_phone are built fields now and persist.
  const prof = await handleUpdateProfile(deps(store), auth,
    { city: 'الرياض', city_id: 'sa-ruh', show_phone: false,
      avatar_url: 'https://example.com/a.png' }, NOW);
  assert.equal(prof.status, 200);
  assert.equal(prof.body.city, 'الرياض');
  assert.equal(prof.body.city_id, 'sa-ruh');
  assert.equal(prof.body.show_phone, false);
  assert.equal(prof.body.avatar_url, 'https://example.com/a.png');
});

// ---------------------------------------------------------------------------
// Linking: email/phone via OTP abstraction, social link/unlink
// ---------------------------------------------------------------------------

const okOtp = async () => ({ ok: true });
const badOtp = async () => ({ ok: false, reason: 'mismatch' });

test('link email via verified OTP creates identity and updates profile', async () => {
  const store = makeStore([makeUser({ email: null, email_verified_at: null })]);
  seedIdentity(store, { provider: 'google', provider_subject: 'g-1', email: null });
  const { auth } = await login(store, makeUser({ email: null, email_verified_at: null }));
  let seen = null;
  const d = deps(store, {
    consumeOtpChallenge: async (input) => {
      seen = input;
      return { ok: true };
    },
  });
  const res = await handleLinkContact(
    d, auth, { kind: 'email', email: '  New@Example.com ', code: '123456' }, NOW,
  );
  assert.equal(res.status, 200);
  assert.equal(seen.destination, 'new@example.com');
  assert.equal(seen.purpose, 'verify_contact');
  const user = await store.getUserById('user-1');
  assert.equal(user.email, 'new@example.com');
  assert.equal(user.email_verified_at, NOW);
  const identity = await store.getIdentityByProviderSubject('email_otp', 'new@example.com');
  assert.equal(identity.user_id, 'user-1');
});

test('link contact: bad code, conflict before consume, no provider, malformed', async () => {
  const store = makeStore([
    makeUser({ email: null, email_verified_at: null }),
    makeUser({ id: 'user-2', email: 'taken@example.com' }),
  ]);
  const { auth } = await login(store, makeUser({ email: null, email_verified_at: null }));
  let consumeCalls = 0;
  const counting = deps(store, {
    consumeOtpChallenge: async () => {
      consumeCalls++;
      return { ok: false, reason: 'mismatch' };
    },
  });
  const bad = await handleLinkContact(counting, auth, { kind: 'email', email: 'a@b.co', code: '000000' }, NOW);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'invalid_code');
  const conflictRes = await handleLinkContact(
    counting, auth, { kind: 'email', email: 'taken@example.com', code: '123456' }, NOW,
  );
  assert.equal(conflictRes.status, 409);
  assert.equal(consumeCalls, 1, 'conflict must be detected before burning the OTP');
  const noProvider = await handleLinkContact(
    deps(store), auth, { kind: 'phone', phone: '+966500000001', code: '123456' }, NOW,
  );
  assert.equal(noProvider.status, 503);
  for (const input of [
    null, {}, { kind: 'telegram' }, { kind: 'email', email: 'nope', code: '1' },
    { kind: 'phone', phone: '0500000001', code: '1' }, // no calling code: no guessing
    { kind: 'email', email: 'a@b.co' }, // missing code
  ]) {
    const res = await handleLinkContact(deps(store, { consumeOtpChallenge: okOtp }), auth, input, NOW);
    assert.equal(res.status, 400, JSON.stringify(input));
  }
});

test('link phone via OTP abstraction; already-linked is idempotent', async () => {
  const store = makeStore();
  const { auth } = await login(store);
  const d = deps(store, { consumeOtpChallenge: okOtp });
  const res = await handleLinkContact(
    d, auth, { kind: 'phone', phone: '00966 50 000 0001', code: '123456' }, NOW,
  );
  assert.equal(res.status, 200);
  assert.equal((await store.getUserById('user-1')).phone_e164, '+966500000001');
  const again = await handleLinkContact(
    deps(store, { consumeOtpChallenge: badOtp }), auth,
    { kind: 'phone', phone: '+966500000001', code: '000000' }, NOW,
  );
  assert.equal(again.status, 200);
  assert.equal(again.body.already_linked, true);
});

test('social link/unlink; last login method cannot be unlinked', async () => {
  const store = makeStore();
  seedIdentity(store); // email_otp, the only method
  const { auth } = await login(store);
  const lastOnly = await handleUnlinkIdentity(deps(store), auth, { provider: 'email_otp' }, NOW);
  assert.equal(lastOnly.status, 409);
  assert.equal(lastOnly.body.code, 'last_login_method');

  const linked = await handleLinkSocial(
    deps(store), auth, { provider: 'google', provider_subject: 'g-123', email: 'g@example.com' }, NOW,
  );
  assert.equal(linked.status, 200);
  const dupe = await handleLinkSocial(
    deps(store), auth, { provider: 'google', provider_subject: 'g-123' }, NOW,
  );
  assert.equal(dupe.body.already_linked, true);

  const unlinked = await handleUnlinkIdentity(deps(store), auth, { provider: 'email_otp' }, NOW);
  assert.equal(unlinked.status, 200);
  const user = await store.getUserById('user-1');
  assert.equal(user.email, null, 'unlinking backing email identity clears the contact');
  assert.equal(user.email_verified_at, null);
  // Now google is the last method.
  assert.equal(
    (await handleUnlinkIdentity(deps(store), auth, { provider: 'google' }, NOW)).status,
    409,
  );
  assert.equal(
    (await handleUnlinkIdentity(deps(store), auth, { provider: 'apple' }, NOW)).status,
    404,
  );
  for (const input of [null, {}, { provider: 'facebook', provider_subject: 'x' },
    { provider: 'google', provider_subject: '' }, { provider: 'google', provider_subject: 9 }]) {
    assert.equal((await handleLinkSocial(deps(store), auth, input, NOW)).status, 400);
  }
});

test('social identity owned by another user conflicts; identities list is safe', async () => {
  const store = makeStore([makeUser(), makeUser({ id: 'user-2', email: 'two@example.com' })]);
  seedIdentity(store, { user_id: 'user-2', provider: 'apple', provider_subject: 'a-1', email: null });
  seedIdentity(store);
  const { auth } = await login(store);
  const res = await handleLinkSocial(
    deps(store), auth, { provider: 'apple', provider_subject: 'a-1' }, NOW,
  );
  assert.equal(res.status, 409);
  const list = await handleListIdentities(deps(store), auth);
  assert.equal(list.body.login_methods, 1);
  assert.equal(list.body.identities[0].provider, 'email_otp');
  assert.ok(!JSON.stringify(list.body).includes('password_hash'));
});

// ---------------------------------------------------------------------------
// Deletion + providers
// ---------------------------------------------------------------------------

test('deletion: confirm + re-auth required, soft-deletes, revokes all, keeps identities', async () => {
  const store = makeStore();
  seedIdentity(store);
  const a = await login(store);
  await login(store);
  assert.equal(
    (await handleRequestAccountDeletion(deps(store), a.auth, {}, NOW)).status,
    400,
  );
  assert.equal(
    (await handleRequestAccountDeletion(deps(store), a.auth, { confirm: 'yes' }, NOW)).status,
    400,
  );
  // Confirm alone (stolen session) never deletes.
  assert.equal(
    (await handleRequestAccountDeletion(deps(store), a.auth, { confirm: true }, NOW + 1)).status,
    403,
  );
  const res = await handleRequestAccountDeletion(
    deps(store, { verifyDeletionReauth: async ({ body }) => body.code === '123456' }),
    a.auth, { confirm: true, code: '123456' }, NOW + 1);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.revoked_count, 2);
  const user = await store.getUserById('user-1');
  assert.equal(user.status, 'deleted');
  assert.equal(user.deleted_at, NOW + 1);
  assert.equal((await authenticate(deps(store), a.issued.access_token, NOW + 1)).ok, false);
  // Identities retained by design (see module header).
  assert.equal((await store.listIdentities('user-1')).length, 1);
});

test('providers status: flags only, secrets never in the body', async () => {
  const res = handleProvidersStatus({
    GOOGLE_CLIENT_ID: 'id-value',
    GOOGLE_CLIENT_SECRET: 'super-secret-value',
    GOOGLE_REDIRECT_URI: 'https://example.com/api/auth/google/callback',
    TELEGRAM_BOT_TOKEN: 'bot-secret-value',
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.google, true);
  assert.equal(res.body.apple, false);
  assert.equal(res.body.snapchat, false);
  assert.equal(res.body.x, false);
  // #612: token alone is not ready (webhook secret + username required).
  assert.equal(res.body.telegram_otp, false);
  assert.equal(res.body.telegram_bot_username, null);
  const full = handleProvidersStatus({
    TELEGRAM_BOT_TOKEN: 'bot-secret-value',
    TELEGRAM_WEBHOOK_SECRET: 'w'.repeat(16),
    TELEGRAM_BOT_USERNAME: 'ShaaryTestBot',
  });
  assert.equal(full.body.telegram_otp, true);
  assert.equal(full.body.telegram_bot_username, 'ShaaryTestBot');
  const serialized = JSON.stringify(res.body);
  assert.ok(!serialized.includes('super-secret-value'));
  assert.ok(!serialized.includes('bot-secret-value'));
  assert.ok(Object.entries(res.body).every(([k, v]) => k === 'telegram_bot_username' ? (v === null || typeof v === 'string') : typeof v === 'boolean'));
  assert.equal(handleProvidersStatus().body.google, false);
  assert.equal(handleProvidersStatus(null).status, 200);
});

// ---------------------------------------------------------------------------
// D1 adapter: SQL guards + batch wiring
// ---------------------------------------------------------------------------

test('exported SQL carries the atomicity guards', () => {
  assert.match(SQL.rotateRevokeOld, /revoked_at IS NULL/);
  assert.match(SQL.rotateInsertNew, /WHERE EXISTS/);
  assert.match(SQL.revokeSessionOwned, /user_id = \?/);
  assert.match(SQL.unlinkIdentity, /COUNT\(\*\)/);
  assert.match(SQL.clearUserEmail, /NOT EXISTS/);
  assert.match(SQL.findUserByEmail, /deleted_at IS NULL/);
  for (const sql of Object.values(SQL)) {
    assert.ok(!sql.includes('password_hash'), 'identity selects never fetch password material');
  }
});

test('createD1Store rotate uses one batch and reports the insert outcome', async () => {
  const calls = [];
  const stmt = (sql) => ({
    sql,
    binds: null,
    bind(...values) {
      this.binds = values;
      return this;
    },
    async first() { return null; },
    async all() { return { results: [] }; },
    async run() { return { meta: { changes: 1 } }; },
  });
  const db = {
    prepare: (sql) => stmt(sql),
    async batch(statements) {
      calls.push(statements);
      return statements.map(() => ({ meta: { changes: 1 } }));
    },
  };
  const store = createD1Store(db);
  const rotated = await store.rotateSession({
    oldSessionId: 'old-1',
    nowMs: NOW,
    newSession: {
      id: 'new-1', user_id: 'user-1', token_hash: 't', refresh_hash: 'r',
      device_label: null, platform: 'web', ip_hash: null,
      created_at: NOW, last_used_at: NOW, expires_at: NOW + 1000, revoked_at: null,
    },
  });
  assert.equal(rotated, true);
  assert.equal(calls.length, 1, 'rotation is a single batch transaction');
  assert.equal(calls[0].length, 2);
  assert.equal(calls[0][0].sql, SQL.rotateRevokeOld);
  assert.equal(calls[0][1].sql, SQL.rotateInsertNew);
});
