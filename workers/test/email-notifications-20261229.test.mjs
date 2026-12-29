// Opt-in email notification channel (2026-12-29 lane B): email was
// login-only, so a closed app had no reachable channel while APNs/FCM
// credentials are deferred. Email must be explicit opt-in only,
// verified address only, decision-grade categories only, daily-capped,
// and partial preference PUTs must not wipe sibling settings.
// Real SQLite + real migrations; Resend fetch stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handlePhase6Route, notifyUser, emailChannelOptedIn,
  EMAIL_NOTIFICATION_DAILY_CAP,
} from '../src/phase6-notifications.ts';
import { handleGapRoute } from '../src/gap-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-email-notifications';
let currentDb = null;
const sentMail = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  if (String(url).startsWith('https://api.resend.com/')) {
    sentMail.push(JSON.parse(opts.body));
    return new Response('{}', { status: 200 });
  }
  return realFetch(url, opts);
};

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
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  sentMail.length = 0;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  let seq = 0;
  // verified+opted-in, verified+not-opted, unverified+opted-in
  for (const [id, verified] of [['u-in', now], ['u-out', now], ['u-unv', null]]) {
    ins('INSERT INTO users (id,country_code,display_name,email,email_verified_at,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, verified, `+2010000001${seq++}`, 'user', 'active', now, now);
  }
  for (const id of ['u-in', 'u-unv']) {
    ins('INSERT INTO notification_preferences (user_id,country_code,categories_json,channels_json,digest_enabled,locale,updated_at) VALUES (?,?,?,?,1,?,?)',
      id, 'EG', '{}', JSON.stringify({ email: true }), 'en', now);
  }
  return db;
}

const envFor = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  RESEND_API_KEY: 'test-resend-key', EMAIL_OTP_FROM: 'no-reply@shaary.net',
});

async function token(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}

async function call(handler, db, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handler(req, envFor(db), new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

const deliveries = (db, userId) => db.prepare(
  "SELECT channel,status,error FROM notification_deliveries WHERE user_id=? AND channel='email' ORDER BY created_at",
).all(userId).map((r) => ({ ...r }));

test('opt-in resolver: only explicit channels.email=true', () => {
  assert.equal(emailChannelOptedIn(null), false);
  assert.equal(emailChannelOptedIn({ channels_json: '{}' }), false);
  assert.equal(emailChannelOptedIn({ channels_json: '{"email":false}' }), false);
  assert.equal(emailChannelOptedIn({ channels_json: '{"email":"true"}' }), false);
  assert.equal(emailChannelOptedIn({ channels_json: '{"email":true}' }), true);
});

test('email sent only to opted-in verified user, eligible category', async () => {
  const db = makeDb(); const env = envFor(db);
  const r = await notifyUser(env, env.DB, {
    userId: 'u-in', country: 'EG', kind: 'offer_received', category: 'offer',
    params: { listing_id: 'lst-1', amount: 500 }, deepLink: '/listing/lst-1',
    dedupeKey: 'email-test-1', push: false,
  });
  assert.equal(r.status, 'sent');
  assert.equal(sentMail.length, 1);
  assert.deepEqual(sentMail[0].to, ['u-in@test.invalid']);
  assert.ok(sentMail[0].subject.length > 0);
  assert.match(sentMail[0].text, /https:\/\/www\.shaary\.net\/listing\/lst-1/);
  assert.match(sentMail[0].text, /email notifications on Shaary/);
  assert.deepEqual(deliveries(db, 'u-in').map((d) => d.status), ['sent']);

  // Not opted in: inbox lands, no mail, no email delivery row.
  await notifyUser(env, env.DB, {
    userId: 'u-out', country: 'EG', kind: 'offer_received', category: 'offer',
    params: {}, dedupeKey: 'email-test-2', push: false,
  });
  assert.equal(sentMail.length, 1);
  assert.equal(deliveries(db, 'u-out').length, 0);

  // Opted in but unverified address: never mailed, honest skip row.
  await notifyUser(env, env.DB, {
    userId: 'u-unv', country: 'EG', kind: 'offer_received', category: 'offer',
    params: {}, dedupeKey: 'email-test-3', push: false,
  });
  assert.equal(sentMail.length, 1);
  assert.deepEqual(deliveries(db, 'u-unv').map((d) => [d.status, d.error]),
    [['skipped_pref', 'email_unverified']]);

  // Chat category never emails even when opted in.
  await notifyUser(env, env.DB, {
    userId: 'u-in', country: 'EG', kind: 'chat_message', category: 'chat',
    params: {}, dedupeKey: 'email-test-4', push: false,
  });
  assert.equal(sentMail.length, 1);
});

test('daily cap stops email after the cap, inbox unaffected', async () => {
  const db = makeDb(); const env = envFor(db);
  const now = Date.now();
  for (let i = 0; i < EMAIL_NOTIFICATION_DAILY_CAP; i++) {
    db.prepare('INSERT INTO notification_deliveries (id,notification_id,user_id,country_code,channel,status,provider,error,attempts,created_at,sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(`cap-${i}`, null, 'u-in', 'EG', 'email', 'sent', 'resend', '', 1, now - 1000, now - 1000);
  }
  const r = await notifyUser(env, env.DB, {
    userId: 'u-in', country: 'EG', kind: 'listing_approved', category: 'transactional',
    params: {}, dedupeKey: 'email-cap-1', push: false,
  });
  assert.equal(r.status, 'sent'); // inbox still lands
  assert.equal(sentMail.length, 0);
  assert.equal(deliveries(db, 'u-in').at(-1).status, 'skipped_cap');
});

test('channels-only PUT merges: categories/locale/quiet preserved', async () => {
  const db = makeDb(); const tok = await token('u-out');
  let res = await call(handlePhase6Route, db, '/api/push/preferences', {
    method: 'PUT', tok,
    body: { categories: { marketing: false }, locale: 'en', quiet_start: 22, quiet_end: 7, digest_enabled: false },
  });
  assert.equal(res.status, 200);
  res = await call(handlePhase6Route, db, '/api/push/preferences', {
    method: 'PUT', tok, body: { channels: { email: true } },
  });
  assert.equal(res.status, 200);
  res = await call(handlePhase6Route, db, '/api/push/preferences', { tok });
  assert.equal(res.json.email_notifications, true);
  assert.equal(res.json.email_configured, true);
  assert.equal(res.json.channels.email, true);
  assert.equal(res.json.categories.marketing, false); // not wiped
  assert.equal(res.json.locale, 'en'); // not reset
  assert.equal(res.json.quiet_start, 22);
  assert.equal(res.json.digest_enabled, false);
});

test('mobile settings endpoint: email default off, toggle round-trips', async () => {
  const db = makeDb(); const tok = await token('u-out');
  let res = await call(handleGapRoute, db, '/api/users/me/notifications/settings', { tok });
  assert.equal(res.status, 200);
  assert.equal(res.json.email_notifications, false);
  assert.equal(res.json.messages, true);
  res = await call(handleGapRoute, db, '/api/users/me/notifications/settings', {
    method: 'PUT', tok, body: { email_notifications: true },
  });
  assert.equal(res.status, 200);
  res = await call(handleGapRoute, db, '/api/users/me/notifications/settings', { tok });
  assert.equal(res.json.email_notifications, true);
  // Category toggle afterwards must not wipe the email opt-in.
  res = await call(handleGapRoute, db, '/api/users/me/notifications/settings', {
    method: 'PUT', tok, body: { messages: false },
  });
  assert.equal(res.status, 200);
  res = await call(handleGapRoute, db, '/api/users/me/notifications/settings', { tok });
  assert.equal(res.json.messages, false);
  assert.equal(res.json.email_notifications, true);
  res = await call(handleGapRoute, db, '/api/users/me/notifications/settings', {
    method: 'PUT', tok, body: { email_notifications: 'yes' },
  });
  assert.equal(res.status, 422);
});
