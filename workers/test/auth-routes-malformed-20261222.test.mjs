// Malformed-input hardening for src/auth-routes.ts (2026-12-22):
// garbage bodies/params/DB rows/write results must fail closed with
// containment -- never a session, a fake success, or a thrown leak.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleOtpRequest, handleOtpVerify, authenticateRequest } from '../src/auth-routes.ts';
import { createOtpChallenge, signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-not-a-real-secret-0123456789';
const userRow = (patch = {}) => ({
  id: 'user-1', country_code: 'EG', display_name: 'User One',
  email: 'a@b.com', phone_e164: null, role: 'user', status: 'active',
  deleted_at: null, email_verified_at: Date.now() - 1000, ...patch,
});

function fakeDb(state) {
  return {
    prepare(sql) {
      const s = { a: [],
        bind(...a) { s.a = a; state.binds.push([sql, a]); return s; },
        async run() {
          for (const frag of Object.keys(state.runOverrides ?? {})) {
            if (sql.includes(frag)) {
              const out = state.runOverrides[frag];
              if (out instanceof Error) throw out;
              return out;
            }
          }
          return { meta: { changes: 1 } };
        },
        async first() {
          if (state.firstThrow && sql.includes(state.firstThrow)) throw new Error('db-secret');
          if (sql.includes('SELECT created_at FROM otp_challenges')) return state.last ?? null;
          if (sql.includes('COUNT(*) AS n FROM otp_challenges WHERE channel')) return state.countId ?? { n: 0 };
          if (sql.includes('COUNT(*) AS n FROM otp_challenges WHERE ip_hash')) return state.countIp ?? { n: 0 };
          if (sql.includes('code_hash') && sql.includes('FROM otp_challenges')) return state.challenge ?? null;
          if (sql.includes('FROM identities WHERE provider')) return state.identity ?? null;
          if (sql.includes('FROM users WHERE id')) return state.userById ?? null;
          if (sql.includes('FROM users WHERE email')) return state.userByEmail ?? null;
          if (sql.includes('FROM countries')) return state.country !== undefined ? state.country : { code: s.a[0] };
          if (sql.includes('FROM user_mfa')) return null;
          if (sql.includes('FROM sessions WHERE id')) return state.session ?? null;
          return null;
        },
        async all() { return { results: [] }; },
      };
      return s;
    },
  };
}
const envFor = (state, patch = {}) => ({
  DB: fakeDb(state), RESEND_API_KEY: 're_test_key',
  EMAIL_OTP_FROM: 'no-reply@example.invalid',
  TELEGRAM_BOT_TOKEN: '123456:ABC-DEF_test',
  SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...patch,
});
const req = (path, body) => new Request('https://api.invalid' + path, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
async function withFetch(fn) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return new Response('{}', { status: 200 }); };
  try { return await fn(calls); } finally { globalThis.fetch = orig; }
}
async function verifyState(patch = {}, destination = 'a@b.com') {
  const now = Date.now();
  const c = await createOtpChallenge({ channel: 'email', destination, nowMs: now, purpose: 'login' });
  return {
    code: c.code,
    state: {
      binds: [], identity: { user_id: 'user-1' }, userById: userRow(),
      challenge: { id: c.id, channel: 'email', destination, purpose: 'login',
        code_hash: c.codeHash, attempts: 0, max_attempts: 5,
        expires_at: now + 600_000, consumed_at: null, ...patch },
    },
  };
}
const noSessionInsert = (state) =>
  !state.binds.some(([sql]) => sql.includes('INSERT INTO sessions'));

test('otp request: byte cap, duplicate keys, country conflicts, control email', async () => {
  await withFetch(async (calls) => {
    const state = { binds: [] };
    const big = JSON.stringify({ channel: 'email', identifier: 'a@b.com', pad: '\u00e9'.repeat(40000) });
    assert.equal((await handleOtpRequest(req('/api/auth/otp/request', big), envFor(state))).status, 400);
    const dup = '{"channel":"email","identifier":"a@b.com","identifier":"a@b.com"}';
    assert.equal((await handleOtpRequest(req('/api/auth/otp/request', dup), envFor(state))).status, 400);
    const conflict = { channel: 'email', identifier: 'a@b.com', country: 'EG', country_code: 'SA' };
    assert.equal((await handleOtpRequest(req('/api/auth/otp/request', conflict), envFor(state))).status, 400);
    const bidi = { channel: 'email', identifier: 'a\u202eb@c.com' };
    assert.equal((await handleOtpRequest(req('/api/auth/otp/request', bidi), envFor(state))).status, 400);
    assert.equal(calls.length, 0);
    assert.equal(state.binds.length, 0);
  });
});

test('otp request: garbage rate rows and DB throws fail closed, no send', async () => {
  await withFetch(async (calls) => {
    for (const patch of [{ countId: { n: 'x' } }, { countId: { n: 0n } },
      { last: { created_at: 'x' } }, { firstThrow: 'SELECT created_at' }]) {
      const state = { binds: [], ...patch };
      const res = await handleOtpRequest(
        req('/api/auth/otp/request', { channel: 'email', identifier: 'a@b.com' }), envFor(state));
      assert.ok(res.status >= 400);
      assert.ok(!JSON.stringify(await res.json()).includes('db-secret'));
    }
    assert.equal(calls.length, 0);
  });
});

test('otp request: short signing key / injected telegram token -> 503', async () => {
  await withFetch(async (calls) => {
    const state = { binds: [] };
    assert.equal((await handleOtpRequest(req('/api/auth/otp/request',
      { channel: 'email', identifier: 'a@b.com' }),
      envFor(state, { SESSION_SIGNING_KEY: 'short' }))).status, 503);
    assert.equal((await handleOtpRequest(req('/api/auth/otp/request',
      { channel: 'telegram', identifier: '123456789' }),
      envFor(state, { TELEGRAM_BOT_TOKEN: 'x/../../getMe?y=' }))).status, 503);
    assert.equal(calls.length, 0);
  });
});

test('otp verify: mismatched/garbage challenge row never mints a session', async () => {
  for (const [patch, dest] of [
    [{}, 'other@b.com'], [{ attempts: 'x' }], [{ attempts: -100 }],
    [{ max_attempts: 999999 }], [{ expires_at: Infinity }],
    [{ id: { x: 1 } }], [{ purpose: 'delete_account' }],
  ]) {
    const { code, state } = await verifyState(patch, dest);
    const res = await handleOtpVerify(req('/api/auth/otp/verify',
      { channel: 'email', identifier: 'a@b.com', code }), envFor(state));
    assert.ok(res.status >= 400);
    assert.ok(noSessionInsert(state));
    assert.equal((await res.json()).access_token, undefined);
  }
});

test('otp verify: garbage user row / identity fails closed', async () => {
  for (const patch of [{ country_code: 'US' }, { role: 'superadmin' },
    { display_name: 5n }, { email: { x: 1 } }, { id: 'user-2' }]) {
    const { code, state } = await verifyState();
    state.userById = userRow(patch);
    const res = await handleOtpVerify(req('/api/auth/otp/verify',
      { channel: 'email', identifier: 'a@b.com', code }), envFor(state));
    assert.ok(res.status >= 400, JSON.stringify(Object.keys(patch)));
    assert.ok(noSessionInsert(state));
  }
  const { code, state } = await verifyState();
  state.identity = { user_id: { x: 1 } };
  const res = await handleOtpVerify(req('/api/auth/otp/verify',
    { channel: 'email', identifier: 'a@b.com', code }), envFor(state));
  assert.ok(res.status >= 400);
  assert.ok(noSessionInsert(state));
});

test('otp verify: write meta strictness -- no fake user/identity/session', async () => {
  const cases = [
    [{ 'INSERT INTO sessions': { meta: { changes: 0 } } }, {}],
    [{ 'INSERT INTO sessions': { meta: { changes: '1' } } }, {}],
    [{ 'UPDATE identities SET last_used_at': { meta: { changes: 0 } } }, {}],
    [{ 'INSERT INTO users': { meta: { changes: 0 } } }, { identity: null }],
  ];
  for (const [runOverrides, statePatch] of cases) {
    const { code, state } = await verifyState();
    Object.assign(state, statePatch, { runOverrides });
    const res = await handleOtpVerify(req('/api/auth/otp/verify',
      { channel: 'email', identifier: 'a@b.com', code }), envFor(state));
    assert.ok(res.status >= 400, JSON.stringify(Object.keys(runOverrides)));
    assert.equal((await res.json()).access_token, undefined);
  }
});

test('otp verify: valid flow still issues a session', async () => {
  const { code, state } = await verifyState();
  const res = await handleOtpVerify(req('/api/auth/otp/verify',
    { channel: 'email', identifier: 'a@b.com', code, platform: 'web' }), envFor(state));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.access_token && body.refresh_token);
  assert.equal(body.user.id, 'user-1');
});

test('authenticateRequest: garbage session row / DB throw invalid, valid stays valid', async () => {
  const now = Date.now();
  const token = await signSessionJwt(
    { sub: 'user-1', country: 'EG', role: 'user', sid: 'sess-1', type: 'access' },
    KEY, { nowMs: now, ttlSeconds: 3600 });
  const session = { user_id: 'user-1', token_hash: await sha256Hex(token),
    expires_at: now + 3600_000, revoked_at: null };
  const authReq = () => new Request('https://api.invalid/api/listings',
    { headers: { authorization: 'Bearer ' + token } });
  assert.equal((await authenticateRequest(authReq(), envFor({ binds: [], session }))).state, 'valid');
  assert.equal((await authenticateRequest(authReq(),
    envFor({ binds: [], session: { ...session, expires_at: '99999999999999' } }))).state, 'invalid');
  assert.equal((await authenticateRequest(authReq(),
    envFor({ binds: [], session, firstThrow: 'FROM sessions' }))).state, 'invalid');
});
