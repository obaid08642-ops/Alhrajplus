// Lane A audit fixes (2026-12-29): Telegram one-tap sign-in (no code
// typed), Expo dead-token revocation, cron retention. Real SQLite,
// all real migrations, real handlers; only provider fetch is stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handleTelegramLoginStart, handleTelegramLoginStatus,
  handleTelegramWebhook,
} from '../src/auth-routes.ts';
import { pushToUser } from '../src/phase6-notifications.ts';
import { handleScheduled } from '../src/index.ts';

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })) };
        },
        async first() {
          const row = stmt.get(...values.map((v) => v ?? null));
          return row ? { ...row } : null;
        },
        async run() {
          const info = stmt.run(...values.map((v) => v ?? null));
          return { meta: { changes: Number(info.changes) } };
        },
      });
      return wrap([]);
    },
    async batch(stmts) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  return db;
}

const envFor = (db) => ({
  DB: d1Shim(db),
  SESSION_SIGNING_KEY: 'test-signing-key-at-least-32-chars-long!!',
  TELEGRAM_BOT_TOKEN: '123456:test-token-value',
  TELEGRAM_WEBHOOK_SECRET: 'webhook-secret-at-least-16',
  TELEGRAM_BOT_USERNAME: 'TELE_BOT_TOKENOTP_BOT',
});

const post = (path, body, headers = {}) => new Request(
  'https://api.shaary.net' + path,
  { method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body) });

function stubTelegramFetch() {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/getMe')) {
      return Response.json({ ok: true, result: { username: 'TELE_BOT_TOKENOTP_BOT' } });
    }
    if (u.includes('/sendMessage')) return Response.json({ ok: true });
    throw new Error('unexpected fetch ' + u);
  };
  return () => { globalThis.fetch = real; };
}

test('telegram one-tap: start -> webhook approve -> status issues session once', async () => {
  const restore = stubTelegramFetch();
  try {
    const db = makeDb();
    const env = envFor(db);
    const start = await handleTelegramLoginStart(
      post('/api/auth/telegram/start', { country: 'EG' },
        { 'cf-connecting-ip': '203.0.113.7' }), env);
    assert.equal(start.status, 200);
    const started = await start.json();
    assert.match(started.bot_url,
      /^https:\/\/t\.me\/TELE_BOT_TOKENOTP_BOT\?start=[A-Za-z0-9_-]{32,64}$/);
    assert.equal(started.nonce.length >= 32, true);
    // Only the hash is stored.
    const stored = db.prepare(
      'SELECT nonce_hash, status FROM telegram_login_nonces').get();
    assert.notEqual(stored.nonce_hash, started.nonce);
    assert.equal(stored.status, 'pending');

    // Polling before approval: pending, no session.
    const pending = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started.nonce },
        { 'cf-connecting-ip': '203.0.113.7' }), env);
    assert.deepEqual(await pending.json(), { ok: true, status: 'pending' });

    // Wrong IP cannot claim the nonce even after approval.
    const hook = await handleTelegramWebhook(post('/api/telegram/webhook', {
      message: { chat: { id: 555001 }, text: '/start ' + started.nonce },
    }, { 'x-telegram-bot-api-secret-token': 'webhook-secret-at-least-16' }), env);
    assert.equal(hook.status, 200);
    const wrongIp = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started.nonce },
        { 'cf-connecting-ip': '198.51.100.9' }), env);
    assert.equal(wrongIp.status, 400);

    const done = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started.nonce },
        { 'cf-connecting-ip': '203.0.113.7' }), env);
    assert.equal(done.status, 200);
    const session = await done.json();
    assert.equal(session.user.country_code, 'EG');
    assert.equal(typeof session.access_token, 'string');
    assert.equal(db.prepare(
      "SELECT COUNT(*) n FROM identities WHERE provider='telegram_otp' AND provider_subject='555001'",
    ).get().n, 1);

    // Single-use: replaying the nonce never mints a second session.
    const replay = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started.nonce },
        { 'cf-connecting-ip': '203.0.113.7' }), env);
    assert.equal(replay.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 1);
  } finally { restore(); }
});

test('telegram nonce survives host-part IP rotation, not a new network', async () => {
  const restore = stubTelegramFetch();
  try {
    const db = makeDb();
    const env = envFor(db);
    // IPv4: same /24, different host (CGNAT pool rotation) still polls.
    const started = await (await handleTelegramLoginStart(
      post('/api/auth/telegram/start', { country: 'EG' },
        { 'cf-connecting-ip': '203.0.113.7' }), env)).json();
    const rotated = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started.nonce },
        { 'cf-connecting-ip': '203.0.113.200' }), env);
    assert.equal(rotated.status, 200);
    assert.deepEqual(await rotated.json(), { ok: true, status: 'pending' });
    const otherNet = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started.nonce },
        { 'cf-connecting-ip': '203.0.114.7' }), env);
    assert.equal(otherNet.status, 400);
    // IPv6: same /64, rotated temporary address still polls.
    const started6 = await (await handleTelegramLoginStart(
      post('/api/auth/telegram/start', { country: 'EG' },
        { 'cf-connecting-ip': '2001:db8:1:2:aaaa::1' }), env)).json();
    const rotated6 = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started6.nonce },
        { 'cf-connecting-ip': '2001:db8:1:2:bbbb::99' }), env);
    assert.equal(rotated6.status, 200);
    const otherNet6 = await handleTelegramLoginStatus(
      post('/api/auth/telegram/status', { nonce: started6.nonce },
        { 'cf-connecting-ip': '2001:db8:1:3:aaaa::1' }), env);
    assert.equal(otherNet6.status, 400);
  } finally { restore(); }
});

test('telegram webhook without secret approves nothing', async () => {
  const restore = stubTelegramFetch();
  try {
    const db = makeDb();
    const env = envFor(db);
    const started = await (await handleTelegramLoginStart(
      post('/api/auth/telegram/start', { country: 'SA' }), env)).json();
    const hook = await handleTelegramWebhook(post('/api/telegram/webhook', {
      message: { chat: { id: 777 }, text: '/start ' + started.nonce },
    }, { 'x-telegram-bot-api-secret-token': 'wrong-secret-value-1234' }), env);
    assert.equal(hook.status, 401);
    assert.equal(db.prepare(
      'SELECT status FROM telegram_login_nonces').get().status, 'pending');
  } finally { restore(); }
});

test('expo DeviceNotRegistered ticket revokes token and records failed', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)")
    .run(now, now);
  db.prepare(`INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at)
    VALUES ('u1','EG','U','user','active',?,?)`).run(now, now);
  db.prepare(`INSERT INTO push_subscriptions
    (id,user_id,country_code,platform,endpoint,created_at,last_seen_at)
    VALUES ('s1','u1','EG','android','ExponentPushToken[dead]',?,?)`).run(now, now);
  const real = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    data: [{ status: 'error', message: 'gone',
      details: { error: 'DeviceNotRegistered' } }],
  });
  try {
    const r = await pushToUser({}, d1Shim(db), 'u1', 'EG', null,
      { kind: 'chat_message', params: {} });
    assert.deepEqual([r.sent, r.failed], [0, 1]);
  } finally { globalThis.fetch = real; }
  assert.notEqual(db.prepare(
    'SELECT revoked_at FROM push_subscriptions WHERE id=?').get('s1').revoked_at, null);
  const delivery = db.prepare(
    'SELECT status, error FROM notification_deliveries').get();
  assert.deepEqual([delivery.status, delivery.error],
    ['failed', 'device_not_registered']);
});

test('hourly cron retention clears old auth tokens, revoked push, deliveries', async () => {
  const db = makeDb();
  const now = Date.now();
  const day = 86400000;
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)")
    .run(now, now);
  db.prepare(`INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at)
    VALUES ('u1','EG','U','user','active',?,?)`).run(now, now);
  db.prepare(`INSERT INTO auth_tokens (id,user_id,purpose,token_hash,expires_at,consumed_at,created_at)
    VALUES ('t-old','u1','reset_password','h1',?,?,?),('t-live','u1','reset_password','h2',?,NULL,?)`)
    .run(now - 40 * day, now - 40 * day, now - 40 * day, now + day, now);
  db.prepare(`INSERT INTO push_subscriptions
    (id,user_id,country_code,platform,endpoint,created_at,last_seen_at,revoked_at)
    VALUES ('s-old','u1','EG','web','https://push.example/x',?,?,?),
           ('s-live','u1','EG','web','https://push.example/y',?,?,NULL)`)
    .run(now - 100 * day, now - 100 * day, now - 100 * day, now, now);
  db.prepare(`INSERT INTO notification_deliveries
    (id,user_id,country_code,channel,status,created_at)
    VALUES ('d-old','u1','EG','push','sent',?),('d-new','u1','EG','push','sent',?)`)
    .run(now - 200 * day, now);
  await handleScheduled(envFor(db), '0 * * * *');
  assert.deepEqual(db.prepare('SELECT id FROM auth_tokens').all().map((r) => r.id),
    ['t-live']);
  assert.deepEqual(db.prepare('SELECT id FROM push_subscriptions').all().map((r) => r.id),
    ['s-live']);
  assert.deepEqual(db.prepare('SELECT id FROM notification_deliveries').all().map((r) => r.id),
    ['d-new']);
});
