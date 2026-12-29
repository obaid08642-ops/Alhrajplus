// Hide / block / mute must actually be honoured (2026-12-29 lane B,
// competitor gap #1 completion): web+mobile offered mute-seller and
// mute-saved-search and the API stored them, but notifyUser never
// checked those scopes; browse honoured hidden but not blocked
// sellers; similar, saved-search run, and saved-search alerts
// honoured neither. Real SQLite + real migrations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handleListingsRoute, dispatchSavedSearchAlerts,
} from '../src/listings-routes.ts';
import { handleEngagementRoute } from '../src/engagement-routes.ts';
import { notifyUser } from '../src/phase6-notifications.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-mute-hide-block';
const NOW = Date.now();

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
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", NOW, NOW);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', 'cars', 'عربيات', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'العاصمة', NOW, NOW);
  for (const [id, phone] of [
    ['u-buyer', '+20100000003'], ['u-seller', '+20100000001'],
    ['u-blocked', '+20100000002'], ['u-other', '+20100000004'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, phone, 'user', NOW, NOW);
  }
  return db;
}

function seed(db, id, seller = 'u-seller') {
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,price_type,status,attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', seller, 'cat-eg-cars', 'city-eg', `slug-${id}`,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'),
    normalizeArabic('وصف'), 100000, 'EGP', 'fixed', 'active',
    '{}', NOW, NOW, NOW + 86400000, NOW, NOW);
}

async function token(db, sub) {
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: NOW });
  db.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    NOW, NOW, NOW + 86_400_000);
  return tok;
}

const envFor = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});

async function get(db, handler, path, tok) {
  const req = new Request(`https://api.invalid${path}`, {
    headers: tok ? { authorization: `Bearer ${tok}` } : {},
  });
  const res = await handler(req, envFor(db), new URL(req.url));
  return { status: res.status, json: await res.json(),
    cache: res.headers.get('cache-control') };
}
const ids = (json) => (json.items || []).map((i) => i.id).sort();

function hideAndBlock(db) {
  seed(db, 'l-keep', 'u-other');
  seed(db, 'l-hidden', 'u-seller');
  seed(db, 'l-blocked', 'u-blocked');
  db.prepare('INSERT INTO hidden_listings (user_id,listing_id,country_code,created_at) VALUES (?,?,?,?)')
    .run('u-buyer', 'l-hidden', 'EG', NOW);
  db.prepare('INSERT INTO blocks (blocker_id,blocked_id,country_code,created_at) VALUES (?,?,?,?)')
    .run('u-buyer', 'u-blocked', 'EG', NOW);
}

test('browse excludes hidden and blocked-seller for the viewer only', async () => {
  const db = makeDb(); hideAndBlock(db);
  const tok = await token(db, 'u-buyer');
  let r = await get(db, handleListingsRoute,
    '/api/listings?country=EG', tok);
  assert.equal(r.status, 200);
  assert.deepEqual(ids(r.json), ['l-keep']);
  assert.match(r.cache || '', /private/);
  r = await get(db, handleListingsRoute, '/api/listings?country=EG');
  assert.deepEqual(ids(r.json), ['l-blocked', 'l-hidden', 'l-keep']);
});

test('similar excludes hidden and blocked-seller, private when signed in', async () => {
  const db = makeDb(); hideAndBlock(db);
  const tok = await token(db, 'u-buyer');
  let r = await get(db, handleListingsRoute,
    '/api/listings/l-keep/similar?country=EG', tok);
  assert.equal(r.status, 200);
  assert.deepEqual(ids(r.json), []);
  assert.match(r.cache || '', /private/);
  r = await get(db, handleListingsRoute,
    '/api/listings/l-keep/similar?country=EG');
  assert.deepEqual(ids(r.json), ['l-blocked', 'l-hidden']);
});

test('saved-search run excludes hidden and blocked-seller', async () => {
  const db = makeDb(); hideAndBlock(db);
  db.prepare(
    'INSERT INTO saved_searches (id,user_id,country_code,name,q,q_norm,signature,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run('ss-1', 'u-buyer', 'EG', 'cars', '', '', 'sig-ss-1', NOW, NOW);
  const tok = await token(db, 'u-buyer');
  const r = await get(db, handleEngagementRoute,
    '/api/search/saved/ss-1/run?country_code=EG', tok);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(ids(r.json), ['l-keep']);
});

test('saved-search alerts skip hidden listing and blocked seller', async () => {
  const db = makeDb();
  seed(db, 'l-alert', 'u-blocked');
  for (const user of ['u-buyer', 'u-other']) {
    db.prepare(
      'INSERT INTO saved_searches (id,user_id,country_code,name,q,q_norm,signature,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(`ss-${user}`, user, 'EG', 'cars', '', '', `sig-${user}`,
      NOW, NOW);
  }
  // Buyer hid this exact listing; other user blocked the seller.
  db.prepare('INSERT INTO hidden_listings (user_id,listing_id,country_code,created_at) VALUES (?,?,?,?)')
    .run('u-buyer', 'l-alert', 'EG', NOW);
  db.prepare('INSERT INTO blocks (blocker_id,blocked_id,country_code,created_at) VALUES (?,?,?,?)')
    .run('u-other', 'u-blocked', 'EG', NOW);
  const counts = await dispatchSavedSearchAlerts(envFor(db), d1Shim(db), {
    id: 'l-alert', country_code: 'EG', seller_id: 'u-blocked',
    category_id: 'cat-eg-cars', city_id: 'city-eg',
    title: 'سيارة للبيع', price_minor: 100000,
  });
  assert.equal(counts.sent, 0);
  assert.equal(counts.matched, 0);
  const n = db.prepare('SELECT COUNT(*) AS n FROM notifications').get();
  assert.equal(n.n, 0);
});

test('mute seller and mute search actually mute notifyUser', async () => {
  const db = makeDb();
  const mute = (scope, target) => db.prepare(
    'INSERT INTO notification_mutes (user_id,country_code,scope,target_id,created_at) VALUES (?,?,?,?,?)',
  ).run('u-buyer', 'EG', scope, target, NOW);
  mute('seller', 'u-seller');
  mute('search', 'ss-1');
  const env = envFor(db); const shim = d1Shim(db);
  const base = { userId: 'u-buyer', country: 'EG', category: 'offer' };
  // Seller mute via each actor param name family.
  for (const params of [
    { from_user_id: 'u-seller', listing_id: 'l-1' },
    { sender_id: 'u-seller' },
    { caller_id: 'u-seller' },
    { seller_id: 'u-seller' },
  ]) {
    const r = await notifyUser(env, shim,
      { ...base, kind: 'listing_offer', params });
    assert.equal(r.status, 'skipped_mute', JSON.stringify(params));
  }
  // Saved-search mute.
  let r = await notifyUser(env, shim, {
    ...base, kind: 'saved_search', category: 'saved_search',
    params: { listing_id: 'l-2', saved_search_id: 'ss-1' },
  });
  assert.equal(r.status, 'skipped_mute');
  // Unmuted seller / search still deliver.
  r = await notifyUser(env, shim, {
    ...base, kind: 'listing_offer',
    params: { from_user_id: 'u-other', listing_id: 'l-3' },
  });
  assert.equal(r.status, 'sent');
  r = await notifyUser(env, shim, {
    ...base, kind: 'saved_search', category: 'saved_search',
    params: { listing_id: 'l-4', saved_search_id: 'ss-2' },
  });
  assert.equal(r.status, 'sent');
});
