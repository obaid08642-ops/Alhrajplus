// Malformed-input regression tests for groupb-routes (2026-12-22 audit).
// Real SQLite + real migrations + D1 shim, same harness shape as
// groupb.test.mjs. Covers path-id, country alias/duplicate, strict query
// params, byte-capped bodies, validator gaps and garbage stored rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleGroupBRoute } from '../src/groupb-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-groupb-malformed';
const DAY = 86400_000;
const BIDI = '\u202e';
const CTRL = '\u0001';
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
  };
}
const call = (db, path, init) => handleGroupBRoute(
  new Request(`https://api.invalid${path}`, init),
  { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' },
  new URL(`https://api.invalid${path}`));
async function authInit(method, sub, body) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,' +
    'last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
    now, now, now + DAY);
  return { method,
    headers: { authorization: `Bearer ${tok}`,
      'content-type': 'application/json' },
    ...(body === undefined ? {} : {
      body: typeof body === 'string' ? body : JSON.stringify(body) }) };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql', '0012_gap_review.sql',
    '0026_locations_completeness.sql',
    '0018_phase5_coins.sql', '0031_boost_rank_scale.sql',
    '0051_referral_coins.sql',
  ]) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','Saudi','Saudi Arabia','SAR','+966',1,0,?,?)",
    now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,' +
    'attrs_schema_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', null, 'cars', 'cars', '{}', now, now);
  ins('INSERT INTO locations (id,country_code,level,slug,name_ar,' +
    'created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'city-cairo', 'EG', 'city', 'cairo', 'cairo', now, now);
  ['seller-eg', 'buyer-eg', 'other-eg'].forEach((id, i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,' +
      'created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@example.invalid`, `+20100000020${i}`,
      now - 60 * DAY, now - 60 * DAY);
  });
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
    'slug,title,description,title_norm,desc_norm,price_minor,currency_code,' +
    'price_type,status,attrs_json,view_count,boosted_until,sort_at,' +
    'published_at,expires_at,created_at,updated_at,' +
    'availability_confirmed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('eg-1', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'eg-1',
    'Toyota Corolla for sale', 'Well kept car',
    normalizeArabic('Toyota'), normalizeArabic('Well kept'),
    50000000, 'EGP', 'fixed', 'active',
    JSON.stringify({ make: 'toyota', model: 'corolla', year: 2020 }),
    10, null, now - DAY, now - DAY, now + 7 * DAY, now - DAY, now - DAY,
    now - DAY);
  currentDb = db;
  return db;
}
const L = '/api/listings/eg-1';

test('malformed path ids are indistinguishable 404s', async () => {
  const db = makeDb();
  for (const id of ['%20eg-1%20', 'a%2Fb', '..%2Fetc', 'x'.repeat(129),
      `eg${encodeURIComponent(BIDI)}1`, `eg${encodeURIComponent(CTRL)}1`,
      'javascript%3Aalert(1)']) {
    const res = await call(db, `/api/listings/${id}/price-vote?country=EG`);
    assert.equal(res.status, 404, id);
  }
  // guest + malformed id: 404 (never bound); guest + valid id: 401
  let res = await call(db, '/api/listings/%20x%20/shares', { method: 'POST' });
  assert.equal(res.status, 404);
  res = await call(db, `${L}/shares`, { method: 'POST' });
  assert.equal(res.status, 401);
});

test('country aliases, duplicates and non-strings never silently pass', async () => {
  const db = makeDb();
  let res = await call(db, '/api/listings/reconfirm-due?country_code=EG&country_code=SA',
    await authInit('GET', 'seller-eg'));
  assert.equal(res.status, 409);
  res = await call(db, '/api/listings/reconfirm-due?country=SA',
    await authInit('GET', 'seller-eg'));
  assert.equal(res.status, 409);
  res = await call(db, `${L}/shares`,
    await authInit('POST', 'buyer-eg',
      { client_share_id: 'share-12345', cc: 'SA' }));
  assert.equal(res.status, 409);
  res = await call(db, `${L}/shares`,
    await authInit('POST', 'buyer-eg',
      { client_share_id: 'share-12345', country_code: { x: 'EG' } }));
  assert.equal(res.status, 400);
  assert.ok(!(await res.text()).includes('object'));
  res = await call(db, '/api/listings/trending?country=' + 'X'.repeat(500));
  assert.equal(res.status, 400);
  assert.ok((await res.text()).length < 200);
  res = await call(db, `${L}/price-vote?country=SA`,
    await authInit('DELETE', 'buyer-eg'));
  assert.equal(res.status, 409);
});

test('strict query params: padded/empty/duplicate rejected', async () => {
  const db = makeDb();
  for (const path of ['/api/listings/reconfirm-due?limit=%205',
      '/api/listings/reconfirm-due?limit=',
      '/api/listings/reconfirm-due?limit=5&limit=6']) {
    const res = await call(db, path, await authInit('GET', 'seller-eg'));
    assert.equal(res.status, 422, path);
  }
  // Boost is owned by phase5-coins: group B passes it through
  // (malformed-input contract pinned in referral-coins suite).
  let res = await call(db, `${L}/boost/quote?product_id=p1&product_id=p2`,
    await authInit('GET', 'seller-eg'));
  assert.equal(res, null);
  res = await call(db, `${L}/boost`,
    await authInit('POST', 'seller-eg', { idempotency_key: '' }));
  assert.equal(res, null);
});

test('body cap is bytes; invalid bodies never default', async () => {
  const db = makeDb();
  let res = await call(db, `${L}/shares`,
    await authInit('POST', 'buyer-eg', JSON.stringify(
      { client_share_id: 'share-12345', pad: 'é'.repeat(40000) })));
  assert.equal(res.status, 422);
  res = await call(db, `${L}/reserve-request`,
    await authInit('POST', 'buyer-eg', '{nope'));
  assert.equal(res.status, 422);
  const rows = db.prepare(
    'SELECT COUNT(*) AS n FROM listing_reservations').get();
  assert.equal(rows.n, 0);
  res = await call(db, `${L}/shares`,
    await authInit('POST', 'buyer-eg',
      '{"__proto__":{"polluted":1},"client_share_id":"share-12345"}'));
  assert.equal(res.status, 422);
  assert.equal({}.polluted, undefined);
});

test('share dedupe row of another user is never echoed', async () => {
  const db = makeDb();
  db.prepare('INSERT INTO listing_shares (id,country_code,listing_id,' +
    'sharer_id,channel,client_share_id,status,created_at) ' +
    'VALUES (?,?,?,?,?,?,?,?)').run('s-other', 'EG', 'eg-1', 'other-eg',
    'system', 'share-12345', 'created', Date.now());
  // buyer-eg reuses the same client id: their own insert is independent
  // (unique key is per sharer), so this succeeds as a fresh share and
  // never surfaces other-eg's row.
  const res = await call(db, `${L}/shares`,
    await authInit('POST', 'buyer-eg', { client_share_id: 'share-12345' }));
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes('other-eg') && !text.includes('s-other'));
  // traversal client ids are rejected outright
  const bad = await call(db, `${L}/shares`,
    await authInit('POST', 'buyer-eg',
      { client_share_id: '../../etc/passwd' }));
  assert.equal(bad.status, 422);
});

test('validator gaps: dates, photo, floor, language, images', async () => {
  const db = makeDb();
  let res = await call(db, `${L}/car-timeline`,
    await authInit('PUT', 'seller-eg',
      { entries: [{ date: '2026-02-30', odometer_km: 100 }] }));
  assert.equal(res.status, 422);
  const future = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10);
  res = await call(db, `${L}/car-timeline`,
    await authInit('PUT', 'seller-eg',
      { entries: [{ date: future, odometer_km: 100 }] }));
  assert.equal(res.status, 422);
  res = await call(db, `${L}/possession-challenge/complete`,
    await authInit('POST', 'seller-eg',
      { code: 'ABC234', photo_url: 'https://' }));
  assert.equal(res.status, 422);
  res = await call(db, `${L}/price-drop-schedule`,
    await authInit('PUT', 'seller-eg',
      { pct: 5, interval_days: 7, floor_price: 0.001 }));
  assert.equal(res.status, 422);
  res = await call(db, `${L}/translate`,
    await authInit('POST', 'buyer-eg', { target_lang: 'constructor' }));
  assert.equal(res.status, 400);
  res = await call(db, '/api/listings/quality-score',
    await authInit('POST', 'seller-eg',
      { title: 'Nice car for sale', images: ['javascript:alert(1)'] }));
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/quality-score',
    await authInit('POST', 'seller-eg', { subcategory: 'sedan' }));
  assert.equal(res.status, 422);
});

test('garbage stored rows are sanitized, never echoed raw', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare('INSERT INTO car_timelines (listing_id,country_code,seller_id,' +
    'entries_json,fingerprint,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('eg-1', 'EG', 'seller-eg', JSON.stringify([
      { date: '2025-01-01', odometer_km: 50, kind: 'service',
        vin: 'FULLVIN123', user_id: 'other-eg' },
      { date: 'bad', odometer_km: 'x' },
    ]), null, now, now);
  let res = await call(db, `${L}/car-timeline`,
    await authInit('GET', 'buyer-eg'));
  assert.equal(res.status, 200);
  let text = await res.text();
  assert.ok(!text.includes('FULLVIN') && !text.includes('other-eg'));
  // huge cached translation is ignored, honest 501 without provider
  db.prepare('INSERT INTO translation_cache (cache_key,country_code,' +
    'target_lang,translated,created_at) VALUES (?,?,?,?,?)')
    .run('k1', 'EG', 'ar', 'x'.repeat(100000), now);
  // (cache key will not match the listing hash; route must still 501)
  res = await call(db, `${L}/translate`,
    await authInit('POST', 'buyer-eg', { target_lang: 'ar' }));
  assert.equal(res.status, 501);
  text = await res.text();
  assert.ok(text.length < 500);
});

test('region/district chain (#366) passes through cleanListingRow', async () => {
  const db = makeDb();
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins('INSERT INTO locations (id,country_code,level,slug,name_ar,' +
    'created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'region-eg', 'EG', 'adm1', 'region-eg', 'region', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,' +
    'name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'district-eg', 'EG', 'city-cairo', 'adm3', 'district-eg',
    'district', now, now);
  db.prepare('UPDATE listings SET region_id = ?, district_id = ? ' +
    'WHERE id = ?').run('region-eg', 'district-eg', 'eg-1');
  const res = await call(db, '/api/listings/trending?country=EG');
  assert.equal(res.status, 200);
  const body = await res.json();
  const item = body.items.find((i) => i.id === 'eg-1');
  assert.ok(item, 'trending item present');
  assert.equal(item.region_id, 'region-eg');
  assert.equal(item.district_id, 'district-eg');
});
