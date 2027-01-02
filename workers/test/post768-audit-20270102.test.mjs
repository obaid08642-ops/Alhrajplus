// Post-767 audit (2027-01-02): dead toggles.
// 1) kyc_identity_verification lost its S09 env-only legal lock in
//    Workers: an admin PUT true was served to every client.
// 2) The web+mobile 'watchlist' notification toggle was consulted
//    by no sender (legacy gate for saved-search/price-drop kinds).
// 3) /users/me/notifications/settings silently ignored the
//    canonical stale_listing_alerts key (ok:true no-op).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { handleGapRoute } from '../src/gap-routes.ts';
import { notifyUser, watchlistGateApplies, notificationPrefKey }
  from '../src/phase6-notifications.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post768-audit-20270102-x';
let currentDb = null;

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
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)")
    .run(now, now);
  db.prepare('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('admin-eg', 'EG', 'admin-eg', 'admin@eg.test', '+20100000000',
      'admin', now, now);
  db.prepare('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('user-eg', 'EG', 'user-eg', 'user@eg.test', '+20100000001',
      'user', now, now);
  return db;
}

async function tokFor(userId, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub: userId, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, userId, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}

async function call(handler, db, path,
  { method = 'GET', tok = null, body = null, envExtra = {} } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG', ...envExtra };
  const res = await handler(req, env, new URL(req.url));
  if (res === null) return { status: null, json: null };
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('KYC flag is env-only: stored admin true never reaches clients', async () => {
  const db = makeDb();
  const admin = await tokFor('admin-eg', 'admin');
  const put = await call(handlePhase5AdminRoute, db, '/api/admin/feature-flags', {
    method: 'PUT', tok: admin,
    body: { flags: { kyc_identity_verification: true, voice_search: false } },
  });
  assert.equal(put.status, 200);
  assert.equal(put.json.flags.kyc_identity_verification, false);
  // Actionable flags still work from the panel.
  assert.equal(put.json.flags.voice_search, false);
  const meta = await call(handlePhase5AdminRoute, db,
    '/api/meta/feature-flags?country=EG');
  assert.equal(meta.json.flags.kyc_identity_verification, false);
  // Only a deployment-environment decision can lift it.
  const metaEnv = await call(handlePhase5AdminRoute, db,
    '/api/meta/feature-flags?country=EG',
    { envExtra: { FEATURE_FLAG_KYC_IDENTITY_VERIFICATION: 'true' } });
  assert.equal(metaEnv.json.flags.kyc_identity_verification, true);
});

test('watchlist toggle gates saved-search and price-drop kinds', async () => {
  assert.equal(watchlistGateApplies('saved_search_match'), true);
  assert.equal(watchlistGateApplies('price_drop'), true);
  assert.equal(watchlistGateApplies('chat_message'), false);
  assert.equal(notificationPrefKey('saved_search_match', 'saved_search'),
    'category_alerts');

  const db = makeDb();
  const now = Date.now();
  db.prepare('INSERT INTO notification_preferences (user_id,country_code,categories_json,channels_json,digest_enabled,locale,updated_at) VALUES (?,?,?,?,1,?,?)')
    .run('user-eg', 'EG', JSON.stringify({ watchlist: false }), '{}', 'ar', now);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY };
  const blocked = await notifyUser(env, d1Shim(db), {
    userId: 'user-eg', country: 'EG', kind: 'saved_search_match',
    params: { query: 'iphone', title: 'iPhone', price: '100' },
    deepLink: '/search',
  });
  assert.equal(blocked.status, 'skipped_pref');
  const blockedPrice = await notifyUser(env, d1Shim(db), {
    userId: 'user-eg', country: 'EG', kind: 'price_drop',
    params: { title: 'iPhone', pct: 10 }, deepLink: '/search',
  });
  assert.equal(blockedPrice.status, 'skipped_pref');
  // Unrelated kinds are not silenced by the watchlist toggle.
  const chat = await notifyUser(env, d1Shim(db), {
    userId: 'user-eg', country: 'EG', kind: 'chat_message',
    deepLink: '/chat',
  });
  assert.equal(chat.status, 'sent');
  // Turning watchlist back on lets the same kind through.
  db.prepare('UPDATE notification_preferences SET categories_json = ? WHERE user_id = ?')
    .run(JSON.stringify({ watchlist: true }), 'user-eg');
  const allowed = await notifyUser(env, d1Shim(db), {
    userId: 'user-eg', country: 'EG', kind: 'saved_search_match',
    params: { query: 'iphone', title: 'iPhone', price: '100' },
    deepLink: '/search',
  });
  assert.equal(allowed.status, 'sent');
});

test('notifications/settings round-trips stale_listing_alerts', async () => {
  const db = makeDb();
  const tok = await tokFor('user-eg', 'user');
  const put = await call(handleGapRoute, db,
    '/api/users/me/notifications/settings',
    { method: 'PUT', tok, body: { stale_listing_alerts: false } });
  assert.equal(put.status, 200);
  assert.equal(put.json.prefs.stale_listing_alerts, false);
  const get = await call(handleGapRoute, db,
    '/api/users/me/notifications/settings', { tok });
  assert.equal(get.json.stale_listing_alerts, false);
});
