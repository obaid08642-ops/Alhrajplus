// U-100 security report regression tests (2026-12-30): social-auth +
// Telegram. Covers replay, account linking / pre-hijack, impersonation
// (login CSRF binder, group-chat identity), and forged webhook.
// Fake fetch + in-memory SQLite with real migrations; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  resolveAccountPlan, handleSocialAuthStart, handleSocialAuthCallback,
  buildAuthorizationUrl, verifyStateToken,
} from '../src/social-auth.mjs';
import {
  handleTelegramLoginStart, handleTelegramLoginStatus, handleTelegramWebhook,
} from '../src/auth-routes.ts';

const NOW = 1_800_000_000_000;
const env = {
  SESSION_SIGNING_KEY: 'test-session-signing-key-0123456789',
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  GOOGLE_REDIRECT_URI: 'https://app.example.com/api/auth/google/callback',
  APPLE_CLIENT_ID: 'com.example.app',
  APPLE_TEAM_ID: 'TEAM123456',
  APPLE_KEY_ID: 'KEY1234567',
  APPLE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----',
  APPLE_REDIRECT_URI: 'https://app.example.com/api/auth/apple/callback',
  X_CLIENT_ID: 'x-client-id',
  X_CLIENT_SECRET: 'x-secret',
  X_REDIRECT_URI: 'https://app.example.com/api/auth/x/callback',
};

const profile = (o = {}) => ({
  provider: 'google', subject: 'sub-1', email: 'victim@example.com',
  emailVerified: true, name: 'V', avatar: null, ...o,
});

test('U-100 pre-hijack: verified provider email never links to an unverified existing account', () => {
  const unverifiedExisting = { id: 'attacker-planted', country_code: 'SA', status: 'active', email_verified_at: null };
  const plan = resolveAccountPlan({ profile: profile(), emailUser: unverifiedExisting, requestedCountry: 'SA' });
  assert.equal(plan.action, 'conflict');
  assert.equal(plan.code, 'email_conflict_unverified_existing');
  // Garbage verification stamps are unverified, never a link.
  for (const stamp of ['yes', -1, Number.NaN, 0]) {
    const p = resolveAccountPlan({
      profile: profile(),
      emailUser: { ...unverifiedExisting, email_verified_at: stamp },
      requestedCountry: 'SA',
    });
    assert.equal(p.action, 'conflict', String(stamp));
  }
  // Verified existing email still links (the legitimate path).
  const ok = resolveAccountPlan({
    profile: profile(),
    emailUser: { ...unverifiedExisting, email_verified_at: 1700000000000 },
    requestedCountry: 'SA',
  });
  assert.equal(ok.action, 'link_and_login');
});

test('U-100 impersonation: browser_binder in the query string is not accepted (login CSRF link)', async () => {
  const started = await buildAuthorizationUrl({ env, provider: 'x', country: 'EG', nowMs: NOW });
  assert.equal(started.ok, true);
  // Attacker starts their own flow, learns state+binder, crafts a
  // top-level callback link for a victim. Binder via query must fail
  // closed before any code exchange.
  const startRes = await handleSocialAuthStart(
    new Request('https://app.example.com/api/auth/x/start?country=EG&format=json'),
    env, 'x', { nowMs: NOW });
  const startBody = await startRes.json();
  let exchanged = false;
  const deps = {
    nowMs: NOW,
    fetchImpl: async () => { exchanged = true; return new Response('{}', { status: 200 }); },
    findIdentityUser: async () => null,
  };
  const forged = await handleSocialAuthCallback(
    new Request('https://app.example.com/api/auth/x/callback?code=attacker-code&state=' +
      encodeURIComponent(startBody.state) + '&browser_binder=' +
      encodeURIComponent(startBody.browser_binder)),
    env, 'x', deps);
  assert.equal(forged.status, 400);
  assert.equal((await forged.json()).code, 'invalid_state');
  assert.equal(exchanged, false);
  // The same binder in a POST body (frontend sessionStorage flow)
  // passes the binder gate and reaches code exchange.
  const legit = await handleSocialAuthCallback(
    new Request('https://app.example.com/api/auth/x/callback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: 'code-1', state: startBody.state,
        browser_binder: startBody.browser_binder,
      }),
    }),
    env, 'x', deps);
  assert.notEqual((await legit.clone().json()).code, 'invalid_state');
  assert.equal(exchanged, true);
});

test('U-100 apple: state cookie is SameSite=None (form_post), others stay Lax', async () => {
  const apple = await handleSocialAuthStart(
    new Request('https://app.example.com/api/auth/apple/start?country=SA&browser_redirect=1'),
    env, 'apple', { nowMs: NOW });
  assert.equal(apple.status, 302);
  assert.match(apple.headers.get('set-cookie') ?? '', /SameSite=None/);
  assert.match(apple.headers.get('set-cookie') ?? '', /HttpOnly; Secure/);
  const google = await handleSocialAuthStart(
    new Request('https://app.example.com/api/auth/google/start?country=SA&browser_redirect=1'),
    env, 'google', { nowMs: NOW });
  assert.match(google.headers.get('set-cookie') ?? '', /SameSite=Lax/);
});

test('U-100 replay: expired/tampered state and cross-provider state fail closed', async () => {
  const started = await buildAuthorizationUrl({ env, provider: 'google', country: 'EG', nowMs: NOW });
  const expired = await verifyStateToken(started.state, {
    signingKey: env.SESSION_SIGNING_KEY, nowMs: NOW + 11 * 60 * 1000, expectedProvider: 'google',
  });
  assert.equal(expired.ok, false);
  const cross = await verifyStateToken(started.state, {
    signingKey: env.SESSION_SIGNING_KEY, nowMs: NOW, expectedProvider: 'x',
  });
  assert.equal(cross.ok, false);
  const tampered = started.state.slice(0, -2) + 'AA';
  const bad = await verifyStateToken(tampered, {
    signingKey: env.SESSION_SIGNING_KEY, nowMs: NOW, expectedProvider: 'google',
  });
  assert.equal(bad.ok, false);
});

// --- Telegram -------------------------------------------------------------
function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
        async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = []; for (const s of stmts) out.push(await s.run()); db.exec('COMMIT'); return out; }
      catch (err) { db.exec('ROLLBACK'); throw err; }
    },
  };
}
function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  db.prepare("INSERT OR IGNORE INTO countries (code, name_ar, name_en, currency_code, is_active) VALUES ('EG','مصر','Egypt','EGP',1)").run();
  return {
    db,
    env: {
      DB: d1Shim(db),
      SESSION_SIGNING_KEY: 'test-signing-key-at-least-32-chars-long!!',
      TELEGRAM_BOT_TOKEN: '123456:test-bot-token',
      TELEGRAM_WEBHOOK_SECRET: 'webhook-secret-at-least-16',
      TELEGRAM_BOT_USERNAME: 'ShaaryTestBot',
    },
  };
}
const post = (path, body, headers = {}) => new Request('https://api.shaary.net' + path, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});
function stubFetch() {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/getMe')) return Response.json({ ok: true, result: { username: 'ShaaryTestBot' } });
    if (u.includes('/sendMessage')) return Response.json({ ok: true });
    throw new Error('unexpected fetch ' + u);
  };
  return () => { globalThis.fetch = real; };
}
async function startTelegram(env) {
  const res = await handleTelegramLoginStart(
    post('/api/auth/telegram/start', { country: 'EG' }, { 'cf-connecting-ip': '203.0.113.7' }), env);
  assert.equal(res.status, 200);
  return res.json();
}
const hook = (env, message, secret = 'webhook-secret-at-least-16') =>
  handleTelegramWebhook(post('/api/telegram/webhook', { message },
    { 'x-telegram-bot-api-secret-token': secret }), env);

test('U-100 telegram: forged webhook secret cannot approve a nonce', async () => {
  const restore = stubFetch();
  try {
    const { env: tgEnv, db } = makeEnv();
    const started = await startTelegram(tgEnv);
    const forged = await hook(tgEnv, {
      chat: { id: 555001, type: 'private' }, from: { id: 555001 },
      text: '/start ' + started.nonce,
    }, 'forged-secret-forged-secret');
    assert.equal(forged.status, 401);
    const row = db.prepare('SELECT status FROM telegram_login_nonces').get();
    assert.equal(row.status, 'pending');
    const status = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started.nonce, poll_token: started.poll_token }), tgEnv);
    assert.deepEqual(await status.json(), { ok: true, status: 'pending' });
  } finally { restore(); }
});

test('U-100 telegram impersonation: group chat / mismatched sender cannot approve (shared identity)', async () => {
  const restore = stubFetch();
  try {
    const { env: tgEnv, db } = makeEnv();
    const started = await startTelegram(tgEnv);
    // Group chat: chat.id is the shared group, not a person.
    await hook(tgEnv, {
      chat: { id: -100123456, type: 'supergroup' }, from: { id: 555001 },
      text: '/start ' + started.nonce,
    });
    assert.equal(db.prepare('SELECT status FROM telegram_login_nonces').get().status, 'pending');
    // Private chat but sender is not the chat owner (spoofed shape).
    await hook(tgEnv, {
      chat: { id: 555001, type: 'private' }, from: { id: 999999 },
      text: '/start ' + started.nonce,
    });
    assert.equal(db.prepare('SELECT status FROM telegram_login_nonces').get().status, 'pending');
    // Missing chat.type/from fails closed too.
    await hook(tgEnv, { chat: { id: 555001 }, text: '/start ' + started.nonce });
    assert.equal(db.prepare('SELECT status FROM telegram_login_nonces').get().status, 'pending');
    // The real private sender approves exactly once; webhook replay
    // of the same update cannot re-approve or change the chat.
    await hook(tgEnv, {
      chat: { id: 555001, type: 'private' }, from: { id: 555001 },
      text: '/start ' + started.nonce,
    });
    let row = db.prepare('SELECT status, chat_id FROM telegram_login_nonces').get();
    assert.equal(row.status, 'approved');
    assert.equal(row.chat_id, '555001');
    await hook(tgEnv, {
      chat: { id: 777002, type: 'private' }, from: { id: 777002 },
      text: '/start ' + started.nonce,
    });
    row = db.prepare('SELECT status, chat_id FROM telegram_login_nonces').get();
    assert.equal(row.chat_id, '555001');
  } finally { restore(); }
});

test('U-100 telegram replay: consumed nonce cannot issue a second session', async () => {
  const restore = stubFetch();
  try {
    const { env: tgEnv } = makeEnv();
    const started = await startTelegram(tgEnv);
    await hook(tgEnv, {
      chat: { id: 555001, type: 'private' }, from: { id: 555001 },
      text: '/start ' + started.nonce,
    });
    const first = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started.nonce, poll_token: started.poll_token }), tgEnv);
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.ok(firstBody.access_token);
    const replay = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started.nonce, poll_token: started.poll_token }), tgEnv);
    assert.equal(replay.status, 400);
    assert.equal((await replay.json()).code, 'invalid_nonce');
  } finally { restore(); }
});
