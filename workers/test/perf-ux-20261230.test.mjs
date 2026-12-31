// Perf/UX audit slice (2026-12-30): conditional revalidation
// (ETag/304) for public JSON, slim card payload, browse full cards,
// and the price-sort expression indexes. Local only; no production.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleRequest } from '../src/index.ts';
import { etagMatches } from '../src/public-cache.mjs';
import { publicListing, slimCardListing } from '../src/listings.mjs';

const req = (path, init) => new Request(`https://api.invalid${path}`, init);

// Empty-but-wired D1: public browse/cache behavior must be proven
// against a real (empty) database answer, not the retired Phase 0
// no-DB stub (browse without a binding is 503 since 2026-12-31).
const emptyDbEnv = { DB: { prepare: () => ({ bind: () => ({
  all: async () => ({ results: [] }),
  first: async () => null,
  run: async () => ({ meta: { changes: 0 } }),
}) }) } };

test('etagMatches: exact, weak, list and star match; garbage never does', () => {
  const etag = '"sha256-abc123"';
  assert.equal(etagMatches(etag, etag), true);
  assert.equal(etagMatches(`W/${etag}`, etag), true);
  assert.equal(etagMatches(`"other", ${etag}`, etag), true);
  assert.equal(etagMatches('*', etag), true);
  assert.equal(etagMatches('"other"', etag), false);
  assert.equal(etagMatches('', etag), false);
  assert.equal(etagMatches(null, etag), false);
  assert.equal(etagMatches(etag, 'not-an-etag'), false);
  assert.equal(etagMatches('x'.repeat(5000), etag), false);
});

test('router: public GET carries ETag and revalidates to a bodyless 304', async () => {
  const first = await handleRequest(
    req('/api/listings?country_code=EG&limit=5'), emptyDbEnv);
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.match(etag, /^"sha256-[0-9a-f]{32}"$/);
  const body = await first.text();
  assert.ok(body.length > 0);

  for (const inm of [etag, `W/${etag}`, `"stale", ${etag}`, '*']) {
    const res = await handleRequest(
      req('/api/listings?country_code=EG&limit=5', {
        headers: { 'if-none-match': inm },
      }), emptyDbEnv);
    assert.equal(res.status, 304, inm);
    assert.equal(res.headers.get('etag'), etag);
    assert.match(res.headers.get('cache-control'), /^public, /);
    assert.equal(await res.text(), '');
  }

  const miss = await handleRequest(
    req('/api/listings?country_code=EG&limit=5', {
      headers: { 'if-none-match': '"sha256-00000000000000000000000000000000"' },
    }), emptyDbEnv);
  assert.equal(miss.status, 200);
  assert.equal(await miss.text(), body);
});

test('router: credentialed and no-store responses never get an ETag/304', async () => {
  const authed = await handleRequest(
    req('/api/listings?country_code=EG&limit=5', {
      headers: {
        authorization: 'Bearer test-token',
        'if-none-match': '*',
      },
    }), emptyDbEnv);
  assert.notEqual(authed.status, 304);
  assert.equal(authed.headers.get('etag'), null);

  const health = await handleRequest(
    req('/api/health', { headers: { 'if-none-match': '*' } }), {});
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('etag'), null);
});

const ROW = {
  id: 'lst_1', country_code: 'EG', seller_id: 'u1', category_id: 'c1',
  city_id: 'city1', region_id: 'r1', district_id: null,
  slug: 'iphone-15', title: 'iPhone 15 Pro Max 256GB',
  description: 'x'.repeat(1200), price_minor: 4500000,
  currency_code: 'EGP', price_type: 'fixed', condition: 'used',
  status: 'active',
  attrs_json: JSON.stringify({
    brand: 'Apple', model: 'iPhone 15', post_type: 'offer',
    images: Array.from({ length: 10 },
      (_, i) => `https://media.example/EG/lst_1/img${i}.jpg`),
    videos: ['https://media.example/EG/lst_1/v.mp4'],
  }),
  lat: 30.044, lng: 31.236, view_count: 120, favorite_count: 9,
  comment_count: 2, click_count: 30, contact_hidden: 0, show_phone: 1,
  seller_has_phone: 1, sort_at: 1, published_at: 1, renewed_at: null,
  expires_at: 9999999999999, created_at: 1, updated_at: 1,
  deleted_at: null, version: 1, availability_confirmed_at: null,
  boosted_until: null, boost_kind: null,
};

test('slimCardListing: drops duplicated/heavy bytes, keeps card contract', () => {
  const full = {
    ...publicListing(ROW),
    images: Array.from({ length: 10 },
      (_, i) => `https://media.example/EG/lst_1/img${i}.jpg`),
    image_count: 10, category: 'phones', city: 'Cairo',
  };
  const slim = slimCardListing(full);
  assert.equal('attrs' in slim, false);
  assert.equal(slim.description.length, 280);
  assert.equal(slim.description_truncated, true);
  assert.equal(slim.images.length, 1);
  assert.equal(slim.image_count, 10);
  assert.equal(slim.custom_fields.brand, 'Apple');
  assert.equal('images' in slim.custom_fields, false);
  assert.equal('videos' in slim.custom_fields, false);
  // Every scalar/alias key a card reads survives.
  for (const key of ['id', 'title', 'price', 'price_minor', 'currency',
    'category', 'city', 'country_code', 'status', 'created_at',
    'views', 'favorites', 'seller_id', 'user_id', 'lat', 'lng']) {
    assert.deepEqual(slim[key], full[key], key);
  }
  const fullBytes = Buffer.byteLength(JSON.stringify(full));
  const slimBytes = Buffer.byteLength(JSON.stringify(slim));
  assert.ok(slimBytes < fullBytes * 0.55,
    `slim ${slimBytes} vs full ${fullBytes}`);
  // Malformed input passes through untouched, never throws.
  assert.equal(slimCardListing(null), null);
  assert.equal(slimCardListing('x'), 'x');
});

test('browse attaches full cards and honours view=card (source contract)', () => {
  const src = readFileSync(
    new URL('../src/listings-routes.ts', import.meta.url), 'utf8');
  const browse = src.slice(src.indexOf('async function browseListings'),
    src.indexOf('async function listingDetail'));
  assert.match(browse, /attachFullCards\(env, db, country, items\)/);
  assert.match(browse, /searchParams\.get\('view'\) === 'card'/);
  assert.match(browse, /slimCardListing\(item\)/);
});

test('migration 0069: expression indexes match the route ORDER BY text', () => {
  const sql = readFileSync(new URL(
    '../migrations/0069_perf_price_card_indexes.sql', import.meta.url),
  'utf8');
  const routes = readFileSync(
    new URL('../src/listings-routes.ts', import.meta.url), 'utf8');
  // The planner only uses an expression index when the expression
  // text matches; pin both sides together.
  assert.match(routes, /COALESCE\(l\.price_minor, 9007199254740991\)/);
  assert.match(routes, /COALESCE\(l\.price_minor, -1\)/);
  assert.match(sql, /\(COALESCE\(price_minor, 9007199254740991\)\) ASC/);
  assert.match(sql, /\(COALESCE\(price_minor, -1\)\) DESC/);
  assert.match(sql, /idx_media_card_batch/);
  assert.match(sql, /WHERE status = 'active' AND deleted_at IS NULL/);
});

test('integration: browse cards carry photos/names; view=card slims; price sort uses 0069 index', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readdirSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES ('cat-eg','EG',NULL,'phones','هواتف',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('region-eg','EG',NULL,'adm1','cairo-region','القاهرة',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('city-cairo','EG','region-eg','adm2','cairo','القاهرة',?,?)", now, now);
  ins("INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES ('u-eg','EG','بائع','+201000000001','user',?,?)", now, now);
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,'
    + 'title_norm,desc_norm,price_minor,currency_code,price_type,status,contact_hidden,show_phone,'
    + 'sort_at,published_at,expires_at,created_at,updated_at,attrs_json) '
    + 'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  'l-eg-1', 'EG', 'u-eg', 'cat-eg', 'city-cairo', 'iphone-15',
  'iPhone 15', 'x'.repeat(1200), 'iphone 15', 'x', 4500000, 'EGP',
  'fixed', 'active', 0, 1, now, now, now + 3600_000, now, now,
  JSON.stringify({ brand: 'Apple', post_type: 'offer' }));
  for (let i = 0; i < 3; i += 1) {
    ins('INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,sort_order,status,scope,created_at) '
      + 'VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    `m${i}`, 'EG', 'u-eg', 'l-eg-1', 'image',
    `eg/media/listing/u-eg/photo${i}-main.jpg`, 'image/jpeg', 1234, i,
    'ready', 'listing', now + i);
  }
  const shim = { prepare(sql) { const stmt = db.prepare(sql);
    const wrap = (v) => ({ bind: (...m) => wrap([...v, ...m]),
      async all() { return { results: stmt.all(...v.map((x) => x ?? null)).map((r) => ({ ...r })) }; },
      async first() { const r = stmt.get(...v.map((x) => x ?? null)); return r ? { ...r } : null; },
      async run() { const i = stmt.run(...v.map((x) => x ?? null)); return { meta: { changes: Number(i.changes) } }; } });
    return wrap([]); },
    async batch(s) { const o = []; for (const x of s) o.push(await x.run()); return o; } };
  const env = { DB: shim, DEFAULT_COUNTRY: 'EG',
    R2_PUBLIC_BASE_URL: 'https://media.shaary.test' };

  const full = await (await handleRequest(
    req('/api/listings?country_code=EG&limit=5'), env)).json();
  assert.equal(full.items.length, 1);
  assert.equal(full.items[0].images.length, 3);
  assert.equal(full.items[0].image_count, 3);
  assert.equal(full.items[0].category, 'phones');
  assert.equal(full.items[0].city, 'القاهرة');
  assert.ok('attrs' in full.items[0]);

  const card = await (await handleRequest(
    req('/api/listings?country_code=EG&limit=5&view=card'), env)).json();
  assert.equal(card.items[0].images.length, 1);
  assert.equal(card.items[0].image_count, 3);
  assert.equal('attrs' in card.items[0], false);
  assert.equal(card.items[0].description.length, 280);
  assert.ok(Buffer.byteLength(JSON.stringify(card))
    < Buffer.byteLength(JSON.stringify(full)));

  const plan = db.prepare(
    'EXPLAIN QUERY PLAN SELECT id FROM listings WHERE country_code = ? '
    + "AND status = 'active' AND deleted_at IS NULL "
    + 'ORDER BY COALESCE(price_minor, 9007199254740991) ASC, '
    + 'sort_at DESC, id DESC LIMIT 25').all('EG')
    .map((r) => r.detail).join(' ');
  assert.match(plan, /idx_listings_public_price_asc_expr/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});
