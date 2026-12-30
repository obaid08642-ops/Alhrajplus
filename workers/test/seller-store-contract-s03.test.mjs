// S03 contract: full store + 3 followers + 2 ratings + 25 listings.
// GET /api/sellers/{id} must round-trip saved store data and real
// aggregates; listings pagination via skip must not repeat page 1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';

const migDir = new URL('../migrations/', import.meta.url);
const migFiles = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const r = stmt.get(...values.map((v) => v ?? null)); return r ? { ...r } : null; },
        async run() { const i = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
    async exec(sql) { db.exec(sql); return { count: 0, duration: 0 }; },
  };
}

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of migFiles) db.exec(readFileSync(new URL(f, migDir), 'utf8'));
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'vehicles-ar', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?,?)",
    'region-eg', 'EG', 'cairo-region', 'region-ar', 'Cairo Region', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'cairo', 'city-ar', 'Cairo', now, now);
  ins('INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'seller-eg', 'EG', 'Seller EG', 'user', 'active', now - 86400000, now);
  for (const b of ['fan-1', 'fan-2', 'fan-3']) {
    ins('INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      b, 'EG', b, 'user', 'active', now, now);
    ins("INSERT INTO follows (follower_id,target_type,target_id,country_code,created_at) VALUES (?,'seller','seller-eg','EG',?)",
      b, now);
  }
  for (let i = 1; i <= 25; i += 1) {
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,view_count,favorite_count,contact_hidden,show_phone,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `l-${i}`, 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'region-eg', `l-${i}`,
      `car ${i}`, 'desc', normalizeArabic('car'), normalizeArabic('desc'),
      100000, 'EGP', 'fixed', 'active', '{}', 0, 0, 0, 1,
      now + i, now, now + 86400000, now, now);
  }
  for (const [dealId, listingId, buyerId, stars] of [
    ['deal-1', 'l-1', 'fan-1', 5], ['deal-2', 'l-2', 'fan-2', 3],
  ]) {
    ins(`INSERT INTO deal_confirmations (id,country_code,listing_id,seller_id,buyer_id,initiator_id,final_price_minor,status,confirmed_at,created_at,updated_at) VALUES (?,'EG',?,'seller-eg',?,'seller-eg',100000,'confirmed',?,?,?)`,
      dealId, listingId, buyerId, now, now, now);
    ins(`INSERT INTO deal_ratings (id,country_code,deal_id,listing_id,author_id,subject_id,role,stars,status,window_closes_at,created_at,updated_at) VALUES (?,'EG',?,?,?,'seller-eg','buyer',?,'revealed',?,?,?)`,
      `dr-${dealId}`, dealId, listingId, buyerId, stars, now + 86400000, now, now);
  }
  ins('INSERT INTO user_storefronts (user_id,country_code,store_name,store_slug,store_description,store_logo,store_cover,business_hours_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'seller-eg', 'EG', 'My Store', 'my-store', 'best cars',
    'https://cdn.example.com/logo.png', 'https://cdn.example.com/cover.jpg',
    JSON.stringify({ text: '9-21 daily', sat: { open: '09:00', close: '21:00' } }),
    now, now);
  return { db, env: { DB: d1Shim(db), DEFAULT_COUNTRY: 'EG', ENVIRONMENT: 'test' } };
}

async function get(env, path) {
  const res = await handleRequest(new Request(`https://api.invalid${path}`), env);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text };
}

test('S03 seller profile round-trips store, followers, rating, hours', async () => {
  const { env } = makeEnv();
  const r = await get(env, '/api/sellers/seller-eg?country=EG');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.store_name, 'My Store');
  assert.equal(r.json.store_slug, 'my-store');
  assert.equal(r.json.store_description, 'best cars');
  assert.equal(r.json.store_logo, 'https://cdn.example.com/logo.png');
  assert.equal(r.json.store_cover, 'https://cdn.example.com/cover.jpg');
  assert.equal(r.json.followers, 3);
  assert.equal(r.json.rating_avg, 4);
  assert.equal(r.json.rating_count, 2);
  // U-005: legacy {text} unified to note; days gain explicit closed.
  assert.equal(r.json.business_hours.note, '9-21 daily');
  assert.deepEqual(r.json.business_hours.sat,
    { closed: false, open: '09:00', close: '21:00' });
  assert.equal(r.json.active_listings, 25);
});

test('S03 seller listings skip pagination does not repeat page 1', async () => {
  const { env } = makeEnv();
  const p1 = await get(env, '/api/sellers/seller-eg/listings?country=EG&limit=20');
  assert.equal(p1.status, 200, p1.text);
  assert.equal(p1.json.items.length, 20);
  assert.equal(p1.json.total, 25);
  assert.equal(p1.json.has_more, true);
  const p2 = await get(env, '/api/sellers/seller-eg/listings?country=EG&limit=20&skip=20');
  assert.equal(p2.status, 200, p2.text);
  assert.equal(p2.json.items.length, 5);
  assert.equal(p2.json.skip, 20);
  assert.equal(p2.json.has_more, false);
  const ids1 = new Set(p1.json.items.map((i) => i.id));
  for (const it of p2.json.items) assert.ok(!ids1.has(it.id), `repeat ${it.id}`);
  const bad = await get(env, '/api/sellers/seller-eg/listings?country=EG&skip=-1');
  assert.equal(bad.status, 400);
});
