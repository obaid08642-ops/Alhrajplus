// Matrix parity slice watch-1642-next: discovery valuation/share-pack
// 11 keys / 3 routes. Real SQLite + real migrations + D1 shim, same
// harness shape as discovery.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';

const req = (path, init) => new Request(`https://api.invalid${path}`, init);

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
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
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0004_phase2_listings.sql', '0005_phase2_engagement.sql',
    '0006_phase2_discovery.sql', '0012_gap_review.sql',
    '0026_locations_completeness.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT INTO countries VALUES ('SA','Saudi','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, parent, slug] of [
    ['cat-eg-vehicles', 'EG', null, 'vehicles'],
    ['cat-eg-bicycles', 'EG', 'cat-eg-vehicles', 'bicycles'],
    ['cat-eg-home', 'EG', null, 'home'],
    ['cat-eg-sofas', 'EG', 'cat-eg-home', 'sofas'],
    ['cat-sa-bicycles', 'SA', null, 'bicycles'],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, parent, slug, slug, now, now);
  }
  for (const [id, cc, slug] of [
    ['city-cairo', 'EG', 'cairo'], ['city-giza', 'EG', 'giza'],
    ['city-riyadh', 'SA', 'riyadh'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  for (const [id, cc, phone] of [
    ['u-eg1', 'EG', '+201000000001'], ['u-eg2', 'EG', '+201000000002'],
    ['u-eg3', 'EG', '+201000000003'], ['u-sa', 'SA', '+966500000001'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`, phone, now, now);
  }
  return db;
}

function seed(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'l-subject', country_code: 'EG', seller_id: 'u-eg1',
    category_id: 'cat-eg-bicycles', city_id: 'city-cairo',
    title: 'Bike for sale', description: 'desc',
    price_minor: 500000, currency_code: 'EGP', price_type: 'fixed',
    status: 'active', sort_at: now, expires_at: now + 3600000,
    created_at: now, sold_at: null, renewed_at: null, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,lat,lng,' +
    'sort_at,published_at,expires_at,sold_at,renewed_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.id, row.title, row.description,
    normalizeArabic(row.title), normalizeArabic(row.description),
    row.price_minor, row.currency_code, row.price_type, row.status,
    30.0444, 31.2357, row.sort_at, row.created_at, row.expires_at,
    row.sold_at, row.renewed_at, row.created_at, row.created_at,
  );
  return row;
}

const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-1642',
  DEFAULT_COUNTRY: 'EG', PUBLIC_SITE_URL: 'https://example.invalid',
});
const post = (env, path, body) => handleRequest(req(path, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}), env);

// 9 active comparables (1000..9000 EGP, 3 sellers x 3 = per-seller cap
// exactly met) + 8 sold comparables (10..80 days) in city+subcategory,
// plus polluters that must never enter the sample.
function seedMarket(db) {
  const now = Date.now();
  seed(db);
  const sellers = ['u-eg1', 'u-eg2', 'u-eg3'];
  for (let i = 1; i <= 9; i++) {
    seed(db, {
      id: `l-comp-${i}`, seller_id: sellers[(i - 1) % 3],
      price_minor: i * 100000, created_at: now - i * 1000,
      sort_at: now - i * 1000,
    });
  }
  for (let i = 1; i <= 8; i++) {
    const soldAt = now - i * 1000;
    seed(db, {
      id: `l-sold-${i}`, seller_id: sellers[(i - 1) % 3],
      price_minor: 400000, status: 'sold', expires_at: null,
      sold_at: soldAt, created_at: soldAt - i * 10 * 86400000,
      sort_at: soldAt,
    });
  }
  seed(db, { id: 'l-free', price_type: 'free', price_minor: 99999900 });
  seed(db, { id: 'l-auction', price_type: 'auction', price_minor: 99999900 });
  seed(db, { id: 'l-foreign-cur', currency_code: 'SAR', price_minor: 99999900 });
  seed(db, { id: 'l-symbolic', price_minor: 100 });
  seed(db, { id: 'l-expired', price_minor: 99999900, expires_at: now - 1000 });
  seed(db, { id: 'l-giza', city_id: 'city-giza', price_minor: 99999900 });
  seed(db, {
    id: 'l-sold-renewed', status: 'sold', expires_at: null,
    sold_at: now - 500, created_at: now - 500 - 86400000,
    renewed_at: now - 600,
  });
}

test('share-pack: links/poster/qr_payload backend shape', async () => {
  const db = makeDb(); const env = envWith(db);
  seed(db, { title: 'Bike  (red)   for sale' });
  const res = await handleRequest(
    req('/api/listings/l-subject/share-pack?country=EG'), env);
  assert.equal(res.status, 200);
  const pack = await res.json();
  const url = 'https://example.invalid/eg/listings/l-subject';
  assert.equal(pack.url, url);
  assert.equal(pack.qr_payload, url);
  assert.deepEqual(pack.poster, {
    title: 'Bike (red) for sale', price_text: '5000 EGP', url,
  });
  const text = encodeURIComponent('Bike (red) for sale 5000 EGP')
    .replace(/\(/g, '%28').replace(/\)/g, '%29');
  const encodedUrl = encodeURIComponent(url);
  assert.equal(pack.links.whatsapp, `https://wa.me/?text=${text}%20${encodedUrl}`);
  assert.equal(pack.links.telegram,
    `https://t.me/share/url?url=${encodedUrl}&text=${text}`);
  assert.equal(pack.links.facebook,
    `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`);
  assert.equal(pack.links.x,
    `https://twitter.com/intent/tweet?text=${text}&url=${encodedUrl}`);
  assert.equal((await handleRequest(
    req('/api/listings/l-subject/share-pack?country=SA'), env)).status, 404);
});

test('listing valuation: real estimate/days/position + sample keys', async () => {
  const db = makeDb(); const env = envWith(db);
  seedMarket(db);
  const res = await handleRequest(
    req('/api/listings/l-subject/valuation?country=EG'), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.listing_id, 'l-subject');
  assert.equal(body.country_code, 'EG');
  assert.equal(body.currency_code, 'EGP');
  assert.deepEqual(body.estimate, {
    median: 5000, p25: 3000, p75: 7000, samples: 9,
    scope: 'city_subcategory', confidence: 'low',
    filters_applied: [], price_basis: 'asking_prices',
  });
  assert.equal(body.estimate_reason, null);
  assert.equal(body.estimate_samples, 9);
  assert.deepEqual(body.expected_days_to_sell, {
    median_days: 50, p25_days: 30, p75_days: 60, samples: 8,
    scope: 'city_subcategory', band: 'slow', filters_applied: [],
  });
  assert.equal(body.expected_days_reason, null);
  assert.equal(body.expected_days_samples, 8);
  assert.equal(body.position.percentile, 50);
  assert.equal(body.position.band, 'fair');
  assert.equal(body.position.samples, 9);
  assert.equal((await handleRequest(
    req('/api/listings/l-subject/valuation?country=SA'), env)).status, 404);
});

test('POST valuation: category/city/subcategory echo + real samples', async () => {
  const db = makeDb(); const env = envWith(db);
  seedMarket(db);
  let res = await post(env, '/api/valuation', {
    country_code: 'EG', category: 'vehicles', subcategory: 'bicycles',
    city: 'cairo', price: 5000,
  });
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.category, 'vehicles');
  assert.equal(body.subcategory, 'bicycles');
  assert.equal(body.city, 'cairo');
  assert.equal(body.estimate.median, 5000);
  assert.equal(body.estimate_samples, 9);
  assert.equal(body.expected_days_samples, 8);
  assert.equal(body.position.percentile, 55.6);

  // Id inputs echo as slugs; no city widens to country_subcategory.
  res = await post(env, '/api/valuation', {
    country_code: 'EG', category_id: 'cat-eg-vehicles',
    subcategory_id: 'cat-eg-bicycles',
  });
  body = await res.json();
  assert.equal(body.category, 'vehicles');
  assert.equal(body.subcategory, 'bicycles');
  assert.equal(body.city, null);
  assert.equal(body.estimate.scope, 'country_subcategory');
});

test('POST valuation: insufficient samples honest nulls + mismatch 400', async () => {
  const db = makeDb(); const env = envWith(db);
  seedMarket(db);
  let res = await post(env, '/api/valuation', {
    country_code: 'EG', category: 'home',
  });
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.category, 'home');
  assert.equal(body.subcategory, null);
  assert.equal(body.city, null);
  assert.equal(body.estimate, null);
  assert.equal(body.estimate_reason, 'insufficient_samples');
  assert.equal(body.estimate_samples, 0);
  assert.equal(body.expected_days_to_sell, null);
  assert.equal(body.expected_days_reason, 'insufficient_samples');
  assert.equal(body.expected_days_samples, 0);

  // Subcategory of another category is rejected, never widened.
  res = await post(env, '/api/valuation', {
    country_code: 'EG', category: 'vehicles', subcategory: 'sofas',
  });
  assert.equal(res.status, 400);

  // Malformed inputs keep the existing strictness.
  res = await post(env, '/api/valuation', {
    country_code: 'EG', category: ' vehicles ',
  });
  assert.equal(res.status, 400);
  res = await post(env, '/api/valuation', {
    country_code: 'EG', category: 'vehicles', price: '5000',
  });
  assert.equal(res.status, 400);
});
