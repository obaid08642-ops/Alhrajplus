// Social-auth server defect fixes (2026-12-31): per-provider state
// cookie, persistence fail-fast before nonce/code burn, in-band
// session failure never 200, banned status, atomic create+avatar,
// last_used_at stamp, nonce single-use, country_required, and
// start-without-DB honesty. Fake fetch + fake D1 only; no secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  handleSocialAuthRequest,
  handleSocialAuthCallback,
} from '../src/social-auth.mjs';
import * as Phase1 from '../src/phase1-routes.ts';

const NOW = 1_800_000_000_000;
const KEY = 'test-session-signing-key-0123456789';
const env = {
  SESSION_SIGNING_KEY: KEY,
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  GOOGLE_REDIRECT_URI: 'https://app.example.com/api/auth/google/callback',
  X_CLIENT_ID: 'x-client-id',
  X_CLIENT_SECRET: 'x-secret',
  X_REDIRECT_URI: 'https://app.example.com/api/auth/x/callback',
  SNAPCHAT_CLIENT_ID: 'snap-client-id',
  SNAPCHAT_CLIENT_SECRET: 'snap-secret',
  SNAPCHAT_REDIRECT_URI: 'https://app.example.com/api/auth/snapchat/callback',
  PUBLIC_SITE_URL: 'https://app.example.com',
};
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});
function providerFetch(calls = []) {
  return async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/token')) return jsonRes({ access_token: 'provider-at' });
    if (u.includes('api.twitter.com/2/users/me')) {
      return jsonRes({ data: { id: 'x-1', name: 'X User', username: 'xuser',
        profile_image_url: 'https://example.com/x.png' } });
    }
    if (u.includes('kit.snapchat.com')) {
      return jsonRes({ data: { me: { externalId: 'snap-1', displayName: 'Snap User',
        bitmoji: { avatar: 'https://example.com/s.png' } } } });
    }
    return jsonRes({ error: 'unexpected' }, 404);
  };
}
async function startState(provider, query = 'country=EG') {
  const res = await handleSocialAuthRequest(
    new Request(`https://api.example.com/api/auth/${provider}/start?${query}`,
      { headers: { accept: 'application/json' } }),
    env, { nowMs: NOW });
  assert.equal(res.status, 200, provider);
  return { body: await res.json(), cookie: res.headers.get('set-cookie') ?? '' };
}
const okDeps = (extra = {}) => ({
  nowMs: NOW,
  fetchImpl: providerFetch(),
  consumeStateNonce: async () => true,
  findIdentityUser: async () => null,
  findUserByEmail: async () => null,
  createUser: async (plan) => ({ id: 'u-new', country_code: plan.homeCountry, status: 'active' }),
  issueSession: async () => ({ access_token: 'at', refresh_token: 'rt' }),
  ...extra,
});

test('cookie: per-provider name; two-provider tabs do not clobber; legacy accepted', async () => {
  const g = await startState('google');
  const x = await startState('x');
  assert.ok(g.cookie.startsWith('oauth_state_google=' + g.body.state));
  assert.ok(x.cookie.startsWith('oauth_state_x=' + x.body.state));
  // Both cookies present (two tabs): x callback binds to its own.
  const res = await handleSocialAuthCallback(
    new Request(`https://api.example.com/api/auth/x/callback?code=c1&state=${encodeURIComponent(x.body.state)}`,
      { headers: { cookie: `oauth_state_google=${g.body.state}; oauth_state_x=${x.body.state}` } }),
    env, 'x', okDeps());
  assert.equal(res.status, 200);
  // Legacy shared cookie (flow started before the rename) still binds.
  const x2 = await startState('x');
  const res2 = await handleSocialAuthCallback(
    new Request(`https://api.example.com/api/auth/x/callback?code=c1&state=${encodeURIComponent(x2.body.state)}`,
      { headers: { cookie: 'oauth_state=' + x2.body.state } }),
    env, 'x', okDeps());
  assert.equal(res2.status, 200);
  // Another provider's cookie alone never binds this callback.
  const x3 = await startState('x');
  const res3 = await handleSocialAuthCallback(
    new Request(`https://api.example.com/api/auth/x/callback?code=c1&state=${encodeURIComponent(x3.body.state)}`,
      { headers: { cookie: 'oauth_state_google=' + x3.body.state } }),
    env, 'x', okDeps());
  assert.equal(res3.status, 400);
});

test('callback: persistence unwired fails 501 before nonce claim and code exchange', async () => {
  const x = await startState('x');
  const calls = [];
  let consumed = 0;
  const res = await handleSocialAuthCallback(
    new Request(`https://api.example.com/api/auth/x/callback?code=c1&state=${encodeURIComponent(x.body.state)}`,
      { headers: { cookie: 'oauth_state_x=' + x.body.state } }),
    env, 'x', {
      nowMs: NOW,
      fetchImpl: providerFetch(calls),
      consumeStateNonce: async () => { consumed++; return true; },
      // findIdentityUser deliberately absent
    });
  assert.equal(res.status, 501);
  assert.equal((await res.json()).code, 'persistence_not_wired');
  assert.equal(consumed, 0);
  assert.equal(calls.length, 0);
});

test('callback: in-band session failure (MFA gate 503) is never 200 ok', async () => {
  const x = await startState('x');
  const res = await handleSocialAuthCallback(
    new Request(`https://api.example.com/api/auth/x/callback?code=c1&state=${encodeURIComponent(x.body.state)}`,
      { headers: { cookie: 'oauth_state_x=' + x.body.state } }),
    env, 'x', okDeps({
      findIdentityUser: async () => ({ id: 'u-1', country_code: 'EG', status: 'active' }),
      issueSession: async () => ({ ok: false, mfa_required: false,
        code: 'mfa_not_configured', status: 503 }),
    }));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'mfa_not_configured');
});

// --- Phase 1 wiring with fake D1 + stubbed global fetch -------------------
function fakeDb({ identity = null, user = null } = {}) {
  const state = { binds: [], runs: [], batches: [], nonces: new Set(),
    users: new Map(), identity, user };
  if (user) state.users.set(user.id, user);
  const db = {
    prepare(sql) {
      const stmt = { sql, a: [],
        bind(...a) { stmt.a = a; state.binds.push([sql, a]); return stmt; },
        async run() {
          state.runs.push(sql);
          if (sql.includes('INSERT INTO oauth_state_nonces')) {
            if (state.nonces.has(stmt.a[0])) {
              throw new Error('UNIQUE constraint failed: oauth_state_nonces.nonce_hash');
            }
            state.nonces.add(stmt.a[0]);
          }
          if (sql.includes('INSERT INTO users')) {
            const now = Date.now();
            state.users.set(stmt.a[0], { id: stmt.a[0], country_code: stmt.a[1],
              display_name: stmt.a[2], email: stmt.a[3], phone_e164: null,
              avatar_media_id: null, locale: 'ar', role: 'user', status: 'active',
              email_verified_at: stmt.a[4], phone_verified_at: null,
              last_seen_at: now, presence_visibility: 'everyone',
              profile_json: stmt.a[5], created_at: now, updated_at: now,
              deleted_at: null });
          }
          return { meta: { changes: 1 } };
        },
        async first() {
          if (sql.includes('FROM identities WHERE provider')) return state.identity;
          if (sql.includes('FROM users WHERE id')) return state.users.get(stmt.a[0]) ?? null;
          if (sql.includes('FROM users WHERE email')) return null;
          if (sql.includes('FROM countries')) return { code: stmt.a[0] };
          if (sql.includes('FROM user_mfa')) return null;
          return null;
        },
        async all() { return { results: [] }; },
      };
      return stmt;
    },
    async batch(stmts) {
      state.batches.push(stmts.map((s) => s.sql));
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
  return { db, state };
}
const wiringEnv = (db) => ({ DB: db, ...env,
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') });
async function wiringFlow(db, provider, query) {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = providerFetch(calls);
  try {
    const start = await Phase1.handlePhase1Request(
      new Request(`https://api.example.com/api/auth/${provider}/start?${query}`,
        { headers: { accept: 'application/json' } }), wiringEnv(db));
    assert.equal(start.status, 200, 'start ' + provider);
    const started = await start.json();
    const cookie = (start.headers.get('set-cookie') ?? '').split(';')[0];
    const callback = () => Phase1.handlePhase1Request(
      new Request(`https://api.example.com/api/auth/${provider}/callback?code=c1&state=${encodeURIComponent(started.state)}`,
        { headers: { cookie } }), wiringEnv(db));
    return { started, callback, calls };
  } finally {
    // Keep the stub installed for callback(); caller restores via done().
    globalThis.__restoreFetch = () => { globalThis.fetch = realFetch; };
  }
}
const done = () => globalThis.__restoreFetch?.();

test('wiring x: new user created atomically with avatar, session issued, nonce single-use', async () => {
  const { db, state } = fakeDb();
  const { callback, calls } = await wiringFlow(db, 'x', 'country=EG');
  try {
    const res = await callback();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.action, 'create_user');
    assert.equal(body.home_country, 'EG');
    assert.ok(body.access_token && body.refresh_token);
    // One transactional batch: user + identity together.
    assert.equal(state.batches.length, 1);
    assert.equal(state.batches[0].length, 2);
    assert.ok(state.batches[0][0].includes('INSERT INTO users'));
    assert.ok(state.batches[0][1].includes('INSERT INTO identities'));
    const created = [...state.users.values()][0];
    assert.equal(JSON.parse(created.profile_json).avatar_url, 'https://example.com/x.png');
    assert.equal(created.display_name, 'X User');
    // last_used_at stamp ran.
    assert.ok(state.runs.some((s) => s.includes('UPDATE identities SET last_used_at')));
    // Replay of the same state: burned nonce, no second exchange/session.
    const tokenCalls = calls.filter((u) => u.includes('/token')).length;
    const replay = await callback();
    assert.equal(replay.status, 400);
    assert.equal((await replay.json()).reason, 'state_replayed');
    assert.equal(calls.filter((u) => u.includes('/token')).length, tokenCalls);
  } finally { done(); }
});

test('wiring snapchat: userinfo profile creates user with bitmoji avatar', async () => {
  const { db, state } = fakeDb();
  const { callback } = await wiringFlow(db, 'snapchat', 'country=SA');
  try {
    const res = await callback();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.home_country, 'SA');
    assert.equal(body.profile.name, 'Snap User');
    assert.equal(body.profile.email, null);
    const created = [...state.users.values()][0];
    assert.equal(JSON.parse(created.profile_json).avatar_url, 'https://example.com/s.png');
  } finally { done(); }
});

test('wiring x: banned identity user gets 403 account_not_active, not country/conflict', async () => {
  const now = Date.now();
  const { db } = fakeDb({
    identity: { id: 'i1', user_id: 'u-banned', provider: 'x', provider_subject: 'x-1',
      email: null, phone_e164: null, linked_at: now, last_used_at: now },
    user: { id: 'u-banned', country_code: 'EG', display_name: 'B', email: null,
      phone_e164: null, avatar_media_id: null, locale: 'ar', role: 'user',
      status: 'banned', email_verified_at: null, phone_verified_at: null,
      last_seen_at: now, presence_visibility: 'everyone', profile_json: '{}',
      created_at: now, updated_at: now, deleted_at: null },
  });
  const { callback } = await wiringFlow(db, 'x', 'country=EG');
  try {
    const res = await callback();
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'account_not_active');
  } finally { done(); }
});

test('wiring x: new user without country -> 400 country_required, nothing created', async () => {
  const { db, state } = fakeDb();
  const { callback } = await wiringFlow(db, 'x', 'format=json');
  try {
    const res = await callback();
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, 'country_required');
    assert.ok(body.supported_countries.includes('EG'));
    assert.equal(state.users.size, 0);
    assert.equal(state.batches.length, 0);
  } finally { done(); }
});

test('wiring: start without DB answers 503 instead of 302 to the provider', async () => {
  const res = await Phase1.handlePhase1Request(
    new Request('https://api.example.com/api/auth/x/start?country=EG&browser_redirect=1',
      { headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' } }),
    { ...env }); // provider + signing configured, DB absent
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('location'), null);
});
