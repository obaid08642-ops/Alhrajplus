// Matrix parity 2026-12-25 (watch-1429-next): 19 keys / 9 routes in
// phase6-notifications.ts traced to backend/server.py
// (admin_audience_preview, admin_notification_test, admin_test_digest,
// ai_suggest_notifications, list_notification_templates, mark_all_read,
// list/delete_notification_mute, inbox_intents) and
// notification_engine.opted_out. Native keys stay alongside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase6Route } from '../src/phase6-notifications.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-notifications-admin-keys';
let currentDb = null;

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
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','Saudi','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  let seq = 0;
  for (const [id, cc, role] of [
    ['admin-eg', 'EG', 'admin'], ['u1', 'EG', 'user'], ['u2', 'EG', 'user'],
    ['u3', 'EG', 'user'], ['u-sa', 'SA', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@test.invalid`, `+2010000000${seq++}`, role, now, now);
  }
  return db;
}

async function token(sub, country, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}

async function call(db, path, { method = 'GET', tok = null, body = null, envExtra = {} } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...envExtra };
  const res = await handlePhase6Route(req, env, new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('read-all success/matched/modified + intents basis + mutes total/deleted', async () => {
  const db = makeDb(); const tok = await token('u1', 'EG', 'user');
  const now = Date.now();
  for (const [id, read] of [['n1', null], ['n2', null], ['n3', now]]) {
    db.prepare('INSERT INTO notifications (id,user_id,country_code,kind,title_key,created_at,read_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, 'u1', 'EG', 'test', 'notifications.test.title', now, read);
  }
  let res = await call(db, '/api/notifications/read-all', { method: 'POST', tok, body: {} });
  assert.equal(res.status, 200);
  assert.equal(res.json.success, true);
  assert.equal(res.json.matched, 2);
  assert.equal(res.json.modified, 2);
  assert.equal(res.json.updated, 2); // native key intact
  res = await call(db, '/api/notifications/read-all', { method: 'POST', tok, body: {} });
  assert.equal(res.json.matched, 0);
  assert.equal(res.json.modified, 0);

  db.prepare('INSERT INTO inbox_intents (id,user_id,country_code,kind,title_key,created_at) VALUES (?,?,?,?,?,?)')
    .run('i1', 'u1', 'EG', 'buy', 'intents.buy', now);
  res = await call(db, '/api/inbox/intents', { tok });
  assert.equal(res.json.basis, 'stored_intents');
  assert.equal(res.json.count, 1);

  db.prepare('INSERT INTO notification_mutes (user_id,country_code,scope,target_id,created_at) VALUES (?,?,?,?,?)')
    .run('u1', 'EG', 'listing', 'l1', now);
  res = await call(db, '/api/notification-mutes', { tok });
  assert.equal(res.json.total, 1);
  assert.equal(res.json.country_code, 'EG');
  assert.equal(res.json.items.length, 1);
  res = await call(db, '/api/notification-mutes/listing/l1', { method: 'DELETE', tok });
  assert.equal(res.json.deleted, true);
  assert.equal(res.json.scope, 'listing');
  assert.equal(res.json.target_id, 'l1');
  assert.equal(res.json.muted, false);
  res = await call(db, '/api/notification-mutes/listing/l1', { method: 'DELETE', tok });
  assert.equal(res.json.deleted, false); // idempotent, honest
});

test('audience-preview will_receive/skipped_optout/by_country/push_devices', async () => {
  const db = makeDb(); const tok = await token('admin-eg', 'EG', 'admin');
  const now = Date.now();
  // u2 opted out of broadcasts; u1/u3 kept (u3 has no prefs row).
  db.prepare('INSERT INTO notification_preferences (user_id,country_code,categories_json,channels_json,digest_enabled,locale,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('u2', 'EG', JSON.stringify({ broadcasts: false }), '{}', 1, 'ar', now);
  const sub = (id, uid, cc, revoked) => db.prepare(
    'INSERT INTO push_subscriptions (id,user_id,country_code,platform,endpoint,created_at,last_seen_at,revoked_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(id, uid, cc, 'android', `https://push.invalid/${id}`, now, now, revoked);
  sub('s1', 'u1', 'EG', null);
  sub('s2', 'u3', 'EG', null);
  sub('s3', 'u2', 'EG', null); // opted out: excluded
  sub('s4', 'u1', 'EG', now); // revoked: excluded
  sub('s5', 'u-sa', 'SA', null); // other country: excluded
  const res = await call(db, '/api/admin/notifications/audience-preview',
    { method: 'POST', tok, body: { segment: {} } });
  assert.equal(res.status, 200);
  assert.equal(res.json.audience, 3); // native, role=user EG only
  assert.equal(res.json.skipped_optout, 1);
  assert.equal(res.json.will_receive, 2);
  assert.deepEqual(res.json.by_country, { EG: 2 });
  assert.equal(res.json.push_devices, 2);
});

test('admin test/digest sent/notification_id/push, ai-suggest status, templates', async () => {
  const db = makeDb(); const tok = await token('admin-eg', 'EG', 'admin');
  let res = await call(db, '/api/admin/notifications/test',
    { method: 'POST', tok, body: { user_id: 'u1', title: 't', body: 'b' } });
  assert.equal(res.status, 200);
  assert.equal(res.json.sent, true);
  assert.equal(typeof res.json.notification_id, 'string');
  assert.equal(res.json.notification_id, res.json.id);
  assert.ok(Array.isArray(res.json.push.deliveries));

  res = await call(db, '/api/admin/digest/test',
    { method: 'POST', tok, body: { user_id: 'u1', title: 't', body: 'b' } });
  assert.equal(res.status, 200);
  assert.equal(res.json.sent, true);
  assert.equal(typeof res.json.notification_id, 'string');

  res = await call(db, '/api/admin/notifications/ai-suggest', { tok });
  assert.equal(res.json.configured, false);
  assert.equal(res.json.status, 'not_configured');
  res = await call(db, '/api/admin/notifications/ai-suggest',
    { tok, envExtra: { EMERGENT_LLM_KEY: 'x' } });
  assert.equal(res.json.configured, true);
  assert.equal(res.json.status, 'configured_not_run'); // never a fake ok

  const now = Date.now();
  db.prepare('INSERT INTO notification_templates (id,country_code,key,locale,category,title,body,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run('tpl1', 'EG', 'promo', 'en', 'broadcast', 'Sale', 'Now', 1, now, now);
  res = await call(db, '/api/admin/notifications/templates', { tok });
  assert.equal(res.status, 200);
  assert.equal(res.json.items.length, 1); // native intact
  const builtin = res.json.templates.filter((t) => t.builtin === true);
  assert.ok(builtin.length >= 1);
  assert.ok(builtin.every((t) => typeof t.key === 'string' && t.locales));
  assert.ok(res.json.templates.some((t) => t.id === 'tpl1'));
});
