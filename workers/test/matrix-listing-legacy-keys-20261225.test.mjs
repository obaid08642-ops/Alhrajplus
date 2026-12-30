// Matrix 2026-12-25 remaining 111: listing detail/by-slug missed 45
// FastAPI snapshot keys; web/mobile read price/custom_fields/category/
// city/images/views/favorites/user_id. Additive legacy aliases only --
// Workers-native keys (price_minor/attrs/category_id) must survive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { publicListing } from '../src/listings.mjs';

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
    'seller-eg', 'EG', 'seller-eg', 'user', 'active', now, now);
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,view_count,favorite_count,contact_hidden,show_phone,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-eg', 'EG', 'seller-eg', 'cat-eg', 'city-eg', 'region-eg', 'l-eg',
    'car eg', 'desc', normalizeArabic('car'), normalizeArabic('desc'),
    7500000, 'EGP', 'fixed', 'active',
    JSON.stringify({ brand: 'Toyota', year: 2020, seller_type: 'individual', subcategory: 'cars' }),
    42, 7, 0, 1, now, now, now + 86400000, now, now);
  const media = (id, kind, key, sort) => ins(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,r2_key,mime_type,size_bytes,sort_order,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'seller-eg', 'l-eg', kind, 'listing', key,
    kind === 'image' ? 'image/jpeg' : 'video/mp4', 100, sort, 'ready', now);
  media('m1', 'image', 'eg/media/listing/seller-eg/m1-main.jpg', 0);
  media('m2', 'video', 'eg/media/listing/seller-eg/m2-main.mp4', 1);
  // (A foreign-country r2_key cannot even be seeded: DB trigger
  // media_key_country_mismatch fences it; route also re-checks country.)
  const env = {
    DB: d1Shim(db), DEFAULT_COUNTRY: 'EG', ENVIRONMENT: 'test',
    R2_PUBLIC_BASE_URL: 'https://cdn.example.com',
  };
  return { db, env };
}

async function get(env, path) {
  const res = await handleRequest(new Request(`https://api.invalid${path}`), env);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text };
}

test('listing detail carries legacy snapshot keys with real values', async () => {
  const { env } = makeEnv();
  for (const path of ['/api/listings/l-eg?country=EG',
    '/api/listings/by-slug/l-eg?country=EG']) {
    const r = await get(env, path);
    assert.equal(r.status, 200, r.text);
    const l = r.json;
    assert.equal(l.price, 75000);
    assert.equal(l.price_minor, 7500000); // native key kept
    assert.equal(l.currency, 'EGP');
    assert.equal(l.user_id, 'seller-eg');
    assert.equal(l.category, 'vehicles');
    assert.equal(l.subcategory, 'cars');
    assert.equal(l.city, 'city-ar');
    assert.equal(l.region, 'region-ar');
    assert.equal(l.district, null);
    assert.equal(l.views, 42);
    assert.equal(l.favorites, 7);
    assert.deepEqual(l.custom_fields.brand, 'Toyota');
    assert.deepEqual(l.attrs.brand, 'Toyota');
    assert.equal(l.location_id, 'city-eg');
    assert.deepEqual(l.location_path_ids, ['region-eg', 'city-eg']);
    assert.equal(l.location_path.length, 2);
    assert.equal(l.location_path[1].name_en, 'Cairo');
    assert.equal(l.seller_type, 'individual');
    assert.equal(l.listing_format, 'standard');
    assert.equal(l.listing_mode, 'standard');
    assert.deepEqual(l.images, ['https://cdn.example.com/eg/media/listing/seller-eg/m1-main.jpg']);
    assert.deepEqual(l.videos, ['https://cdn.example.com/eg/media/listing/seller-eg/m2-main.mp4']);
    assert.equal(l.image_count, 1);
  }
});

test('browse items carry aliases and joined taxonomy', async () => {
  const { env } = makeEnv();
  const r = await get(env, '/api/listings?country=EG');
  assert.equal(r.status, 200, r.text);
  const item = r.json.items.find((x) => x.id === 'l-eg');
  assert.ok(item, r.text);
  assert.equal(item.price, 75000);
  assert.equal(item.views, 42);
  assert.equal(item.user_id, 'seller-eg');
  assert.equal(item.custom_fields.brand, 'Toyota');
  // Browse cards join category/city names since the perf/UX slice
  // (2983315f); the old honest-null expectation is superseded.
  assert.equal(item.category, 'vehicles');
});

test('publicListing aliases are malformed-safe', () => {
  const out = publicListing({
    id: 'x', country_code: 'EG', seller_id: 's', category_id: 'c',
    city_id: 'ci', price_minor: 'nope', currency_code: 'EGP',
    price_type: 'auction', attrs_json: '{"listing_mode":"barter","post_type":"offer"}',
    view_count: -3, favorite_count: 2.9,
  });
  assert.equal(out.price, null);
  assert.equal(out.views, 0);
  assert.equal(out.favorites, 2);
  assert.equal(out.listing_format, 'auction');
  assert.equal(out.listing_mode, 'barter');
  assert.equal(out.post_type, 'offer');
  assert.deepEqual(out.location_path, []);
});
