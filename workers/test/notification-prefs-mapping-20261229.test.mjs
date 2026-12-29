// Lane D contract audit (2026-12-29): canonical preference toggles
// (messages/listing_status/broadcasts/...) never matched the internal
// delivery categories (chat/transactional/broadcast/...), so every
// switch in the web/mobile notification settings was a no-op. Also:
// Expo pushes never set the iOS badge, email ignored family toggles,
// and quiet hours were unreachable from the mobile settings endpoint.
// Real SQLite + real migrations; Expo/Resend fetch stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  notifyUser, notificationPrefKey, pushToUser,
} from '../src/phase6-notifications.ts';
import { handleGapRoute } from '../src/gap-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-prefs-mapping-20261229';
let currentDb = null;
const expoPushes = [];
const sentMail = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://exp.host/')) {
    expoPushes.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ data: [{ status: 'ok' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (u.startsWith('https://api.resend.com/')) {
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
  expoPushes.length = 0;
  sentMail.length = 0;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,email_verified_at,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'u-eg', 'EG', 'u-eg', 'u-eg@test.invalid', now, '+201000000199', 'user', 'active', now, now);
  return db;
}

function setPrefs(db, categories, channels = {}) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO notification_preferences (user_id,country_code,categories_json,channels_json,digest_enabled,locale,updated_at) VALUES (?,?,?,?,1,?,?) ' +
    'ON CONFLICT(user_id) DO UPDATE SET categories_json = excluded.categories_json, channels_json = excluded.channels_json, updated_at = excluded.updated_at',
  ).run('u-eg', 'EG', JSON.stringify(categories), JSON.stringify(channels), 'en', now);
}

const envFor = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  RESEND_API_KEY: 'test-resend-key', EMAIL_OTP_FROM: 'no-reply@shaary.net',
});

test('pref key mapping: kind wins, safety kinds exempt', () => {
  assert.equal(notificationPrefKey('chat_message', 'chat'), 'messages');
  assert.equal(notificationPrefKey('listing_rejected', 'transactional'), 'listing_status');
  assert.equal(notificationPrefKey('broadcast', 'broadcast'), 'broadcasts');
  assert.equal(notificationPrefKey('price_drop', 'transactional'), 'price_alerts');
  assert.equal(notificationPrefKey('saved_search', 'saved_search'), 'category_alerts');
  assert.equal(notificationPrefKey('job_application', 'transactional'), 'jobs');
  assert.equal(notificationPrefKey('incoming_call', 'call'), null);
  assert.equal(notificationPrefKey('missed_call', 'call'), null);
  assert.equal(notificationPrefKey('moderation_flagged', 'system'), null);
  assert.equal(notificationPrefKey('delivery_pin', 'transactional'), null);
});

test('canonical toggles actually silence their families', async () => {
  const db = makeDb();
  const env = envFor(db);
  const shim = d1Shim(db);
  setPrefs(db, { messages: false, listing_status: false, broadcasts: false, comments: false });
  const off = [
    ['chat_message', 'chat'], ['listing_rejected', 'transactional'],
    ['listing_expiring', 'transactional'], ['broadcast', 'broadcast'],
    // listing_questions has no stored value: comments=false fallback.
    ['listing_question', 'transactional'],
  ];
  for (const [kind, category] of off) {
    const r = await notifyUser(env, shim, {
      userId: 'u-eg', country: 'EG', kind, category, dedupeKey: `off:${kind}`,
    });
    assert.equal(r.status, 'skipped_pref', `${kind} must be silenced`);
  }
  // Exempt families still land with every toggle above off.
  for (const [kind, category] of [
    ['missed_call', 'call'], ['moderation_flagged', 'system'],
    ['delivery_pin', 'transactional'], ['job_application', 'transactional'],
  ]) {
    const r = await notifyUser(env, shim, {
      userId: 'u-eg', country: 'EG', kind, category, dedupeKey: `on:${kind}`,
    });
    assert.equal(r.status, 'sent', `${kind} must stay exempt/on`);
  }
  // Explicit listing_questions=true overrides the comments fallback.
  setPrefs(db, { comments: false, listing_questions: true });
  const r = await notifyUser(env, shim, {
    userId: 'u-eg', country: 'EG', kind: 'listing_question',
    category: 'transactional', dedupeKey: 'on:question-explicit',
  });
  assert.equal(r.status, 'sent');
});

test('email opt-in still respects the family toggle', async () => {
  const db = makeDb();
  const env = envFor(db);
  setPrefs(db, { listing_status: false }, { email: true });
  const r = await notifyUser(env, d1Shim(db), {
    userId: 'u-eg', country: 'EG', kind: 'listing_approved',
    category: 'transactional', dedupeKey: 'email:listing-off',
    deepLink: '/listing/l1',
  });
  assert.equal(r.status, 'skipped_pref');
  assert.equal(sentMail.length, 0);
  setPrefs(db, { listing_status: true }, { email: true });
  const r2 = await notifyUser(env, d1Shim(db), {
    userId: 'u-eg', country: 'EG', kind: 'listing_approved',
    category: 'transactional', dedupeKey: 'email:listing-on',
    deepLink: '/listing/l1',
  });
  assert.equal(r2.status, 'sent');
  assert.equal(sentMail.length, 1);
});

test('expo push carries the real unread badge; calls omit it', async () => {
  const db = makeDb();
  const env = envFor(db);
  const now = Date.now();
  db.prepare(
    'INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,keys_json,user_agent,created_at,last_seen_at,revoked_at) VALUES (?,?,?,?,?,?,?,?,?,NULL)',
  ).run('sub1', 'u-eg', 'EG', 'ios', 'ExponentPushToken[test-token-1]', '{}', '', now, now);
  for (let i = 0; i < 3; i++) {
    db.prepare(
      'INSERT INTO notifications (id,user_id,country_code,kind,title_key,body_key,params_json,deep_link,dedupe_key,category,priority,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`n${i}`, 'u-eg', 'EG', 'listing_offer', 'notifications.listing_offer.title',
      'notifications.listing_offer.body', '{}', '/listing/l1', `badge:${i}`,
      'offer', 'normal', now);
  }
  const r = await pushToUser(env, d1Shim(db), 'u-eg', 'EG', 'n0', {
    userId: 'u-eg', country: 'EG', kind: 'listing_offer', category: 'offer',
    deepLink: '/listing/l1', params: {},
  });
  assert.equal(r.sent, 1);
  assert.equal(expoPushes.length, 1);
  assert.equal(expoPushes[0].badge, 3);
  assert.equal(expoPushes[0].sound, 'default');
  const call = await pushToUser(env, d1Shim(db), 'u-eg', 'EG', null, {
    userId: 'u-eg', country: 'EG', kind: 'incoming_call', category: 'call',
    priority: 'high', deepLink: '/chat/c1', params: { call_id: 'call1' },
  }, { bypassQuiet: true });
  assert.equal(call.sent, 1);
  assert.equal('badge' in expoPushes[1], false);
  assert.equal(expoPushes[1].channelId, 'shaary_calls');
});

test('mobile settings endpoint round-trips quiet hours', async () => {
  const db = makeDb();
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub: 'u-eg', country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, 'u-eg', await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  const call = async (method, body = null) => {
    const req = new Request('https://api.invalid/api/users/me/notifications/settings', {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    const res = await handleGapRoute(req, envFor(db), new URL(req.url));
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  let res = await call('GET');
  assert.equal(res.status, 200);
  assert.equal(res.json.quiet_start, null);
  assert.equal(res.json.quiet_end, null);
  res = await call('PUT', { quiet_start: 23, quiet_end: 7 });
  assert.equal(res.status, 200);
  res = await call('GET');
  assert.equal(res.json.quiet_start, 23);
  assert.equal(res.json.quiet_end, 7);
  // A toggle-only PUT must not wipe quiet hours.
  res = await call('PUT', { messages: false });
  assert.equal(res.status, 200);
  res = await call('GET');
  assert.equal(res.json.messages, false);
  assert.equal(res.json.quiet_start, 23);
  // Clearing is explicit null; garbage is rejected, never stored.
  res = await call('PUT', { quiet_start: 24 });
  assert.equal(res.status, 422);
  res = await call('PUT', { quiet_start: null, quiet_end: null });
  assert.equal(res.status, 200);
  res = await call('GET');
  assert.equal(res.json.quiet_start, null);
});
