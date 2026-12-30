// Malformed-input hardening tests for session-account.mjs (2026-12-22 audit).
// Every case here was proven against the pre-patch module first: throws,
// never-expiring sessions, truthy-string gates and object passthroughs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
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
  presentMe,
  presentSession,
} from '../src/session-account.mjs';

const NOW = 1_800_000_000_000;
const KEY = 'test-signing-key-not-a-real-secret';
let seq = 0;
const user = (over = {}) => ({
  id: 'user-1', country_code: 'SA', display_name: 'Snap Buyer',
  email: 'buyer@example.com', phone_e164: null, locale: 'ar', role: 'user',
  status: 'active', email_verified_at: NOW - 1000, phone_verified_at: null,
  presence_visibility: 'everyone', profile_json: '{}',
  created_at: NOW - 86_400_000, updated_at: NOW, deleted_at: null, ...over,
});
const sessionRow = (over = {}) => ({
  id: 's1', user_id: 'user-1', token_hash: 'h', refresh_hash: 'rh',
  device_label: 'Pixel', platform: 'android', ip_hash: 'iph',
  created_at: NOW - 1000, last_used_at: NOW, expires_at: NOW + 86_400_000,
  revoked_at: null, ...over,
});
function makeStore() {
  const s = { users: [user()], sessions: [], identities: [] };
  return {
    _s: s,
    async getUserById(id) { return s.users.find((u) => u.id === id) ?? null; },
    async findUserByEmail(e) { return s.users.find((u) => u.email === e && !u.deleted_at) ?? null; },
    async findUserByPhone(p) { return s.users.find((u) => u.phone_e164 === p && !u.deleted_at) ?? null; },
    async updateUserProfile(id, patch) { const u = s.users.find((x) => x.id === id); if (!u) return null; Object.assign(u, patch); return u; },
    async getSessionById(id) { return s.sessions.find((x) => x.id === id) ?? null; },
    async getSessionByRefreshHash(h) { return s.sessions.find((x) => x.refresh_hash === h) ?? null; },
    async listSessionsByUser(uid) { return s.sessions.filter((x) => x.user_id === uid); },
    async createSession(row) { s.sessions.push(row); return row; },
    async rotateSession({ oldSessionId, nowMs, newSession }) {
      const o = s.sessions.find((x) => x.id === oldSessionId);
      if (!o || o.revoked_at != null) return false;
      o.revoked_at = nowMs; s.sessions.push(newSession); return true;
    },
    async revokeSessionOwned({ sessionId, userId, nowMs }) {
      const o = s.sessions.find((x) => x.id === sessionId && x.user_id === userId);
      if (!o) return 'not_found';
      if (o.revoked_at != null) return 'already_revoked';
      o.revoked_at = nowMs; return 'revoked';
    },
    async revokeAllSessions(uid, nowMs) {
      let n = 0;
      for (const x of s.sessions) if (x.user_id === uid && x.revoked_at == null) { x.revoked_at = nowMs; n++; }
      return n;
    },
    async listIdentities(uid) { return s.identities.filter((i) => i.user_id === uid); },
    async getIdentityByProviderSubject(p, sub) {
      return s.identities.find((i) => i.provider === p && i.provider_subject === sub) ?? null;
    },
    async insertIdentity(row) { s.identities.push(row); },
    async linkContact({ userId, kind, value, identity }) {
      const u = s.users.find((x) => x.id === userId);
      if (kind === 'email') { u.email = value; u.email_verified_at = NOW; }
      else { u.phone_e164 = value; u.phone_verified_at = NOW; }
      if (identity) s.identities.push(identity);
    },
    async unlinkIdentity({ identityId }) {
      const i = s.identities.findIndex((x) => x.id === identityId);
      if (i < 0) return 'not_found';
      s.identities.splice(i, 1); return 'unlinked';
    },
    async requestAccountDeletion() { return 1; },
  };
}
const deps = (over = {}) => ({
  store: makeStore(), signingKey: KEY, newId: () => `id-${++seq}`,
  consumeOtpChallenge: async () => ({ ok: true }), ...over,
});
const authCtx = () => ({ user: user(), session: sessionRow() });
const getter = (obj, key) => {
  Object.defineProperty(obj, key, { enumerable: true, get() { throw new Error('boom'); } });
  return obj;
};
async function issued(depOver = {}) {
  const d = deps(depOver);
  const r = await issueSession(d, { user: user(), nowMs: NOW, deviceLabel: 'Pixel', platform: 'android', ipHash: 'h' });
  return { d, r };
}

test('presentSession/presentMe never throw and sanitize malformed rows', () => {
  assert.equal(presentSession(null, 's1'), null);
  assert.equal(presentSession(123, 's1'), null);
  assert.equal(presentSession(sessionRow({ expires_at: 1e20 }), 's1').expires_at, null);
  assert.equal(presentSession(sessionRow({ created_at: -1e20 }), 's1').created_at, null);
  const obj = presentSession(sessionRow({ id: { x: 1 }, device_label: { e: 1 }, platform: ['web'], user_id: 42 }), 's1');
  assert.deepEqual([obj.id, obj.user_id, obj.user_agent, obj.platform], [null, null, null, null]);
  assert.equal(presentSession(getter(sessionRow(), 'device_label'), 's1').user_agent, null);

  const empty = presentMe(null);
  assert.equal(empty.id, null);
  assert.equal(empty.verified, false);
  assert.equal(presentMe(user(), null).id, 'user-1');
  const unverified = presentMe(user({ email_verified_at: 'false', phone_verified_at: 0 }));
  assert.deepEqual([unverified.verified, unverified.email_verified, unverified.phone_verified], [false, false, false]);
  const junk = presentMe(
    user({ profile_json: JSON.stringify({ avatar_url: 'javascript:alert(1)', bio: { x: 1 }, city: ['SA'] }) }),
    { coins_balance: Infinity, coins_level: -5, trust_score: 1e9, linked_providers: 'google' },
  );
  assert.deepEqual(
    [junk.avatar_url, junk.bio, junk.city, junk.trust_score, junk.linked_providers],
    [null, '', null, 100, []],
  );
  // Earned-only fields sanitized; level/device/network hashes gone.
  assert.equal(junk.coins_balance, 0, 'Infinity balance sanitized');
  assert.equal(junk.referral_code, null);
  assert.equal(junk.referred_by, null);
  for (const k of ['coins_level', 'coins_device_hash',
    'coins_network_hash']) {
    assert.equal(k in junk, false, k);
  }
  assert.equal(presentMe(user({ created_at: 1e20 })).created_at, null);
  assert.equal(presentMe(getter(user(), 'email')).email, null);
  assert.equal(presentMe(user(), getter({}, 'coins_balance')).coins_balance, 0);
  const badCountry = presentMe(user({ country_code: 'XX', role: 'superadmin', locale: 42 }));
  assert.deepEqual([badCountry.country_code, badCountry.role, badCountry.language], [null, 'user', 'ar']);
});

test('issueSession rejects malformed deps/user/now and sanitizes TTL/labels', async () => {
  await assert.rejects(() => issueSession(null, { user: user(), nowMs: NOW }), /provider_not_configured/);
  await assert.rejects(() => issueSession(deps(), null), /invalid_now_ms/);
  await assert.rejects(() => issueSession(deps(), { user: user(), nowMs: NaN }), /invalid_now_ms/);
  await assert.rejects(() => issueSession(deps(), { user: user({ id: { x: 1 } }), nowMs: NOW }), /invalid_user/);
  await assert.rejects(() => issueSession(deps(), { user: user({ country_code: 'XX' }), nowMs: NOW }), /invalid_user_country/);
  // Missing/short signing key must not mint tokens signed with "undefined".
  await assert.rejects(
    () => issueSession(deps({ signingKey: undefined }), { user: user(), nowMs: NOW }),
    /provider_not_configured/,
  );
  await assert.rejects(
    () => issueSession(deps({ signingKey: 'short' }), { user: user(), nowMs: NOW }),
    /provider_not_configured/,
  );
  for (const ttl of [NaN, Infinity, -100, 0, '3600', 1e12]) {
    const { r } = await issued({ accessTtlSeconds: ttl, refreshTtlSeconds: ttl });
    assert.equal(r.expires_in, 3600, String(ttl));
    assert.equal(r.session.expires_at, NOW + 30 * 24 * 3600 * 1000, String(ttl));
  }
  const d = deps({ newId: () => ({ evil: 1 }) });
  const r = await issueSession(d, {
    user: user(), nowMs: NOW, deviceLabel: '\u200b\u200b\nEvil\u202e', ipHash: 'x'.repeat(100000),
  });
  assert.equal(typeof r.session.id, 'string');
  assert.equal(r.session.device_label, 'Evil');
  assert.equal(r.session.ip_hash, null);
  // Issuance response must never carry stored token hashes to clients.
  assert.equal('token_hash' in r.session, false);
  assert.equal('refresh_hash' in r.session, false);
});

test('authenticate fails closed on malformed now/expiry/key', async () => {
  const { d, r } = await issued();
  assert.equal((await authenticate(d, r.access_token, NOW + 1000)).ok, true);
  // Expired token + NaN clock previously verified ok:true.
  assert.equal((await authenticate(d, r.access_token, NaN)).ok, false);
  assert.equal((await authenticate(d, r.access_token, '99999999999999')).ok, false);
  for (const exp of [NaN, Infinity, '2999-01-01', null, undefined]) {
    const x = await issued();
    x.d.store._s.sessions[0].expires_at = exp;
    const a = await authenticate(x.d, x.r.access_token, NOW + 1000);
    assert.equal(a.ok, false, String(exp));
    assert.equal(a.body.code, 'session_expired', String(exp));
  }
  assert.equal((await authenticate(null, 'x.y.z', NOW)).status, 503);
  assert.equal((await authenticate(deps({ signingKey: 12345 }), r.access_token, NOW)).status, 503);
  for (const tok of [Symbol('x'), 10n, {}, [], null]) {
    assert.equal((await authenticate(d, tok, NOW)).ok, false);
  }
});

test('refresh fails closed on malformed now/expiry/input', async () => {
  const { d, r } = await issued();
  assert.equal((await handleRefresh(d, { refresh_token: r.refresh_token }, NaN)).status, 500);
  const x = await issued();
  x.d.store._s.sessions[0].expires_at = NaN;
  assert.equal((await handleRefresh(x.d, { refresh_token: x.r.refresh_token }, NOW + 1000)).status, 401);
  assert.equal((await handleRefresh(d, getter({}, 'refresh_token'), NOW)).status, 400);
  assert.equal((await handleRefresh(d, { refresh_token: 'a'.repeat(100000) }, NOW)).status, 400);
  const ok = await issued();
  assert.equal((await handleRefresh(ok.d, { refresh_token: ok.r.refresh_token }, NOW + 1000)).status, 200);
});

test('logout/list/revoke validate auth, rows and ids', async () => {
  assert.equal((await handleLogout(deps(), null, NOW)).status, 401);
  assert.equal((await handleLogoutAll(deps(), {}, NOW)).status, 401);
  assert.equal((await handleRevokeSession(deps(), null, 's1', NOW)).status, 401);
  const d = deps();
  d.store._s.sessions = [
    null,
    sessionRow({ id: 'a', expires_at: NaN }),
    sessionRow({ id: 'b', expires_at: Infinity }),
    sessionRow({ id: 'c', expires_at: '2999-01-01' }),
    sessionRow({ id: 'ok' }),
  ];
  d.store.listSessionsByUser = async () => d.store._s.sessions;
  const listed = await handleListSessions(d, authCtx(), NOW);
  assert.deepEqual(listed.body.sessions.map((s) => s.id), ['ok']);
  assert.equal((await handleListSessions(d, authCtx(), NaN)).status, 500);
  const nonArray = deps();
  nonArray.store.listSessionsByUser = async () => ({ evil: 1 });
  assert.equal((await handleListSessions(nonArray, authCtx(), NOW)).status, 500);
  assert.equal((await handleRevokeSession(deps(), authCtx(), '\u200b', NOW)).status, 400);
  assert.equal((await handleGetMe(deps(), null)).status, 401);
});

test('updateProfile rejects invisible names, getter bodies, caps field echo', async () => {
  assert.equal((await handleUpdateProfile(deps(), authCtx(), { display_name: '\u200b\u200b\u200b' }, NOW)).status, 400);
  assert.equal((await handleUpdateProfile(deps(), authCtx(), { display_name: 'abc\u202edef' }, NOW)).status, 400);
  assert.equal((await handleUpdateProfile(deps(), authCtx(), getter({}, 'display_name'), NOW)).status, 400);
  assert.equal((await handleUpdateProfile(deps(), null, { display_name: 'Ok' }, NOW)).status, 401);
  const inp = {};
  for (let i = 0; i < 5000; i++) inp['k' + i] = 1;
  const huge = await handleUpdateProfile(deps(), authCtx(), inp, NOW);
  assert.equal(huge.body.fields.length, 20);
  const proto = JSON.parse('{"__proto__":{"polluted":1},"display_name":"Ok"}');
  assert.equal((await handleUpdateProfile(deps(), authCtx(), proto, NOW)).status, 400);
  assert.equal({}.polluted, undefined);
  // Explicit null alias no longer falls through to the legacy alias.
  assert.equal(
    (await handleUpdateProfile(deps(), authCtx(), { display_name: null, name: 'Fallback' }, NOW)).status,
    400,
  );
  assert.equal((await handleUpdateProfile(deps(), authCtx(), { display_name: 'Ok Name' }, NOW)).status, 200);
});

test('linkContact requires strict OTP ok, digit code, verified short-circuit', async () => {
  for (const ok of ['false', 1, 'true']) {
    const d = deps({ consumeOtpChallenge: async () => ({ ok }) });
    const x = await handleLinkContact(d, authCtx(), { kind: 'email', email: 'new@example.com', code: '123456' }, NOW);
    assert.equal(x.status, 400, String(ok));
    assert.equal(d.store._s.users[0].email, 'buyer@example.com');
  }
  let seen = null;
  const d = deps({ consumeOtpChallenge: async (a) => { seen = a.code; return { ok: false }; } });
  assert.equal((await handleLinkContact(d, authCtx(), { kind: 'email', email: 'new@example.com', code: '\u200b\u200b\u200b' }, NOW)).status, 400);
  assert.equal(seen, null);
  assert.equal((await handleLinkContact(d, authCtx(), { kind: 'email', email: 'new@example.com', code: '1'.repeat(100000) }, NOW)).status, 400);
  assert.equal(seen, null);
  // Arabic-Indic digits fold to ASCII before consumption.
  const fold = deps({ consumeOtpChallenge: async (a) => ({ ok: a.code === '123456' }) });
  assert.equal(
    (await handleLinkContact(fold, authCtx(), { kind: 'email', email: 'new@example.com', code: '١٢٣٤٥٦' }, NOW)).status,
    200,
  );
  assert.equal((await handleLinkContact(deps(), authCtx(), getter({}, 'kind'), NOW)).status, 400);
  const getterConsumed = deps({ consumeOtpChallenge: async () => getter({}, 'ok') });
  assert.equal(
    (await handleLinkContact(getterConsumed, authCtx(), { kind: 'email', email: 'new@example.com', code: '123456' }, NOW)).status,
    400,
  );
  // Unverified contact already on the profile still has to prove the OTP.
  const unverified = deps({ consumeOtpChallenge: async () => ({ ok: false }) });
  unverified.store._s.users[0].email_verified_at = null;
  assert.equal(
    (await handleLinkContact(unverified, authCtx(), { kind: 'email', email: 'buyer@example.com', code: '000000' }, NOW)).status,
    400,
  );
});

test('social link/unlink/list reject invisible subjects and malformed rows', async () => {
  assert.equal((await handleLinkSocial(deps(), authCtx(), { provider: 'google', provider_subject: '\u200b\u200b' }, NOW)).status, 400);
  assert.equal((await handleLinkSocial(deps(), authCtx(), { provider: 'x', provider_subject: 'a\u202eb' }, NOW)).status, 400);
  const d = deps();
  assert.equal((await handleLinkSocial(d, authCtx(), { provider: 'google', provider_subject: 'abc' }, NOW)).status, 200);
  assert.equal((await handleLinkSocial(d, authCtx(), { provider: 'google', provider_subject: 'abc\u200b' }, NOW)).status, 400);
  assert.equal(d.store._s.identities.length, 1);
  assert.equal((await handleLinkSocial(deps(), authCtx(), getter({}, 'provider'), NOW)).status, 400);

  const unlink = deps();
  unlink.store.listIdentities = async () => [null, { id: 'i2', provider: 'google' }];
  assert.equal((await handleUnlinkIdentity(unlink, authCtx(), { identity_id: 'i2' }, NOW)).status, 409);
  const list = deps();
  list.store.listIdentities = async () => [
    null,
    { id: { x: 1 }, provider: 'google', provider_subject: { y: 2 }, email: ['e'], linked_at: 1e20, last_used_at: 'x' },
  ];
  const listed = await handleListIdentities(list, authCtx());
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.identities, [
    { id: null, provider: 'google', provider_subject: null, email: null, linked_at: null, last_used_at: null },
  ]);
});

test('deletion/providers fail closed on getters', async () => {
  assert.equal((await handleRequestAccountDeletion(deps(), authCtx(), getter({}, 'confirm'), NOW)).status, 400);
  assert.equal((await handleRequestAccountDeletion(deps(), null, { confirm: true }, NOW)).status, 401);
  const flags = handleProvidersStatus(getter({}, 'GOOGLE_CLIENT_ID'));
  assert.equal(flags.status, 200);
  assert.equal(flags.body.google, false);
  assert.equal(handleProvidersStatus('junk').status, 200);
});

test('D1 store validates args, binds and result shapes', async () => {
  const fakeDb = (over = {}) => ({
    prepare(sql) {
      const st = {
        sql, binds: null,
        bind(...a) { st.binds = a; return st; },
        async first() { return over.first ?? null; },
        async all() { return over.all ?? { results: [] }; },
        async run() { return over.run ?? { meta: { changes: 1 } }; },
      };
      return st;
    },
    async batch(sts) { return sts.map(() => ({ meta: { changes: 1 } })); },
  });
  assert.throws(() => createD1Store(null), /invalid_db/);
  const store = createD1Store(fakeDb());
  await assert.rejects(() => store.updateUserProfile('u1', null, NOW), /invalid_patch/);
  await assert.rejects(() => store.updateUserProfile('u1', getter({}, 'display_name'), NOW), /invalid_patch/);
  await assert.rejects(() => store.updateUserProfile('u1', { display_name: { x: 1 } }, NOW), /invalid_patch/);
  assert.equal(await createD1Store(fakeDb({ run: {} })).updateUserProfile('u1', { display_name: 'Ok' }, NOW), null);
  assert.equal(
    await createD1Store(fakeDb({ run: {} })).revokeSessionOwned({ sessionId: 's', userId: 'u', nowMs: NOW }),
    'not_found',
  );
  assert.deepEqual(await createD1Store(fakeDb({ all: { results: { evil: 1 } } })).listSessionsByUser('u'), []);
  assert.equal(await store.rotateSession(null), false);
  await assert.rejects(() => store.createSession(null), /invalid_row/);
  await assert.rejects(
    () => store.linkContact({ userId: 'u', kind: 'fax', value: 'v', nowMs: NOW, identity: null }),
    /invalid_kind/,
  );
  assert.equal(await store.getUserById({ x: 1 }), null);
  assert.equal(await store.getSessionByRefreshHash('not-a-hash'), null);
  assert.equal(await store.revokeAllSessions('u', NaN), 0);
});
