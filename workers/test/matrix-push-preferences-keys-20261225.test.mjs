// Matrix parity 2026-12-25: GET /api/push/preferences must also emit
// the 11 canonical flat pref keys (backend push_service.py
// CANONICAL_NOTIFICATION_PREFS) and PUT must accept them one toggle
// at a time (web NotificationsPanel), merging like backend
// _apply_notification_prefs instead of ignoring + resetting the row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase6Route, legacyPushPrefs } from '../src/phase6-notifications.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-push-preferences-keys';
const PREF_KEYS = [
  'messages', 'listing_status', 'deals', 'watchlist', 'broadcasts',
  'comments', 'listing_questions', 'price_alerts',
  'category_alerts', 'jobs', 'stale_listing_alerts',
];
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
  for (const [id, cc] of [['u-eg', 'EG'], ['u-sa', 'SA']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@test.invalid`, `+2010000000${seq++}`, 'user', now, now);
  }
  return db;
}

async function token(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}

async function call(db, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  const res = await handlePhase6Route(req, env, new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('resolver: defaults on, split-out fallbacks, explicit wins', () => {
  assert.deepEqual(legacyPushPrefs({}),
    Object.fromEntries(PREF_KEYS.map((k) => [k, true])));
  const inherited = legacyPushPrefs({ comments: false, broadcasts: false });
  assert.equal(inherited.listing_questions, false); // rode comments
  assert.equal(inherited.category_alerts, false); // rode broadcasts
  assert.equal(inherited.deals, false); // rode broadcasts
  assert.equal(inherited.messages, true);
  const explicit = legacyPushPrefs(
    { comments: false, listing_questions: true, broadcasts: false, deals: true });
  assert.equal(explicit.listing_questions, true);
  assert.equal(explicit.deals, true);
  assert.equal(explicit.category_alerts, false);
});

test('GET emits 11 flat keys from stored categories + honest defaults', async () => {
  const db = makeDb(); const tok = await token('u-eg', 'EG');
  let res = await call(db, '/api/push/preferences', { tok });
  assert.equal(res.status, 200);
  for (const k of PREF_KEYS) assert.equal(res.json[k], true, k);
  assert.deepEqual(res.json.categories, {});
  assert.equal(res.json.digest_enabled, true);

  db.prepare(
    'INSERT INTO notification_preferences (user_id,country_code,categories_json,channels_json,digest_enabled,quiet_start,quiet_end,locale,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run('u-eg', 'EG',
    JSON.stringify({ messages: false, comments: false, marketing: false }),
    JSON.stringify({ push: false }), 0, 22, 7, 'en', Date.now());
  res = await call(db, '/api/push/preferences', { tok });
  assert.equal(res.json.messages, false);
  assert.equal(res.json.comments, false);
  assert.equal(res.json.listing_questions, false); // fallback, not stored
  assert.equal(res.json.jobs, true);
  assert.equal(res.json.categories.marketing, false); // native shape intact
  assert.equal(res.json.channels.push, false);
  assert.equal(res.json.locale, 'en');
  assert.equal(res.json.quiet_start, 22);
});

test('PUT one flat toggle merges and preserves the rest of the row', async () => {
  const db = makeDb(); const tok = await token('u-eg', 'EG');
  let res = await call(db, '/api/push/preferences', {
    method: 'PUT', tok,
    body: { categories: { marketing: false }, channels: { push: false }, locale: 'en', digest_enabled: false, quiet_start: 22, quiet_end: 7 },
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.success, true);
  assert.deepEqual(res.json.prefs, {});

  // Exactly what NotificationsPanel sends: one flat key only.
  res = await call(db, '/api/push/preferences', {
    method: 'PUT', tok, body: { price_alerts: false },
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.success, true);
  assert.deepEqual(res.json.prefs, { price_alerts: false });

  res = await call(db, '/api/push/preferences', { tok });
  assert.equal(res.json.price_alerts, false);
  assert.equal(res.json.categories.marketing, false); // not wiped
  assert.equal(res.json.channels.push, false); // not wiped
  assert.equal(res.json.locale, 'en'); // not reset
  assert.equal(res.json.digest_enabled, false); // not reset
  assert.equal(res.json.quiet_start, 22);
  assert.equal(res.json.quiet_end, 7);

  // Bad flat values rejected, row untouched; auth required.
  res = await call(db, '/api/push/preferences', {
    method: 'PUT', tok, body: { messages: 'no' },
  });
  assert.equal(res.status, 400);
  res = await call(db, '/api/push/preferences', { tok });
  assert.equal(res.json.messages, true);
  assert.equal((await call(db, '/api/push/preferences')).status, 401);
  assert.equal((await call(db, '/api/push/preferences', {
    method: 'PUT', body: { messages: false },
  })).status, 401);
});
