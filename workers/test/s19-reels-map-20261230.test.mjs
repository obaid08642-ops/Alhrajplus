// S19 gate tests: Reels playable contract + report/block exclusion +
// view counting + filters + unified 60s duration; discovery map
// category_id (descendants) / bounds / price / distance / center /
// coverage / production tile config (never OSM Foundation tiles).
// Real SQLite + every real migration (incl. 0065) + D1 shim, through
// handleRequest wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  countryCenter, haversineKm, mapStyleConfig, parseNearParams,
  parsePriceRange,
} from '../src/discovery.mjs';

const KEY = 'test-signing-key-s19-reels-map-0123456789';
let currentDb = null;
async function mintSession(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY,
    { nowMs: now });
  currentDb?.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
    now, now, now + 86400000);
  return tok;
}
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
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
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'SA',
  R2_PUBLIC_BASE_URL: 'https://media.shaary.test', ...extra,
});
const call = (db, path, init, extra) =>
  handleRequest(req(path, init), envWith(db, extra));

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const migDir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  // SA: cars > sedans; locations Riyadh (coords) + Jeddah
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'cat-sa-cars', 'SA', null, 'cars', 'سيارات', now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'cat-sa-sedans', 'SA', 'cat-sa-cars', 'sedans', 'سيدان', now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'cat-sa-phones', 'SA', null, 'phones', 'جوالات', now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', null, 'cars', 'سيارات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,lat,lng,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?,?,?)",
    'region-sa', 'SA', 'riyadh-region', 'منطقة الرياض', 24.7, 46.7, now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,lat,lng,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    'city-riyadh', 'SA', 'region-sa', 'adm2', 'riyadh', 'الرياض', 24.7136, 46.6753, now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,lat,lng,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    'city-jeddah', 'SA', 'region-sa', 'adm2', 'jeddah', 'جدة', 21.4858, 39.1925, now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,lat,lng,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?,?,?)",
    'region-eg', 'EG', 'cairo-region', 'القاهرة', 30.04, 31.23, now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,lat,lng,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'adm2', 'cairo', 'القاهرة', 30.0444, 31.2357, now, now);
  for (const [id, cc] of [
    ['seller-sa', 'SA'], ['buyer-sa', 'SA'], ['other-sa', 'SA'],
    ['seller-eg', 'EG'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, id, 'user', now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'l-1', country_code: 'SA', seller_id: 'seller-sa',
    category_id: 'cat-sa-sedans', city_id: 'city-riyadh',
    title: 'سيارة سيدان نظيفة للبيع', description: 'وصف',
    price_minor: 5000000, currency_code: 'SAR', status: 'active',
    lat: 24.72, lng: 46.68, created_at: now, attrs: {},
    ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,lat,lng,' +
    'sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.region_id ?? (row.country_code === 'SA' ? 'region-sa' : 'region-eg'),
    row.slug ?? row.id, row.title, row.description,
    normalizeArabic(row.title), normalizeArabic(row.description),
    row.price_minor, row.currency_code, 'fixed', row.status,
    JSON.stringify(row.attrs), row.lat, row.lng,
    row.created_at, row.created_at, now + 86400000,
    row.created_at, row.created_at,
  );
  return row;
}

function seedVideo(db, listingId, over = {}) {
  const now = Date.now();
  const cc = (over.country_code || 'SA').toLowerCase();
  const owner = over.owner_id || 'seller-sa';
  const mediaId = over.id || `media-${listingId}`;
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,thumb_r2_key,mime_type,size_bytes,duration_ms,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    mediaId, over.country_code || 'SA', owner, listingId, 'video',
    over.r2_key || `${cc}/media/listing/${owner}/${mediaId}-main.mp4`,
    over.thumb_r2_key === undefined
      ? `${cc}/media/listing/${owner}/${mediaId}-thumb.jpg`
      : over.thumb_r2_key,
    'video/mp4', 1000, over.duration_ms ?? 30000, 'ready', now,
  );
}

test('pure: tile config rejects OSM tiles, centers, near/price parsing', () => {
  assert.equal(mapStyleConfig({}).style_url,
    'https://tiles.openfreemap.org/styles/liberty');
  assert.equal(mapStyleConfig({}).configured, true);
  const osm = mapStyleConfig({
    MAP_STYLE_URL: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  });
  assert.equal(osm.configured, false);
  assert.equal(osm.style_url, null);
  assert.equal(mapStyleConfig({
    MAP_STYLE_URL: 'https://tiles.example.com/styles/liberty',
  }).configured, true);
  assert.equal(countryCenter('EG').city_ar, 'القاهرة');
  assert.equal(countryCenter('US'), null);
  assert.ok(haversineKm(24.7136, 46.6753, 21.4858, 39.1925) > 800);
  assert.equal(parseNearParams(() => null).near, null);
  assert.ok(parseNearParams((n) => (n === 'lat' ? '24' : null)).error);
  assert.ok(parsePriceRange((n) => (n === 'min_price_minor' ? '9' : '1')).error);
});

test('reels: playable URL + poster, 60s law, category/city filters', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, { id: 'reel-1', created_at: now - 1000 });
  seedVideo(db, 'reel-1');
  seedListing(db, {
    id: 'reel-long', created_at: now - 500,
    attrs: { short_video: { enabled: true, duration_seconds: 90 } },
  });
  seedVideo(db, 'reel-long', { duration_ms: 90000 });
  seedListing(db, {
    id: 'reel-phone', category_id: 'cat-sa-phones',
    city_id: 'city-jeddah', lat: 21.49, lng: 39.19, created_at: now - 2000,
  });
  seedVideo(db, 'reel-phone');
  seedListing(db, {
    id: 'reel-eg', country_code: 'EG', seller_id: 'seller-eg',
    category_id: 'cat-eg-cars', city_id: 'city-cairo',
    currency_code: 'EGP', lat: 30.05, lng: 31.24, created_at: now - 100,
  });
  seedVideo(db, 'reel-eg', { country_code: 'EG', owner_id: 'seller-eg' });

  let res = await call(db, '/api/listings/short-videos?country_code=SA');
  assert.equal(res.status, 200);
  let body = await res.json();
  const ids = body.items.map((i) => i.id);
  assert.deepEqual(ids.sort(), ['reel-1', 'reel-phone']); // 90s + EG excluded
  const first = body.items.find((i) => i.id === 'reel-1');
  assert.equal(first.videos[0],
    'https://media.shaary.test/sa/media/listing/seller-sa/media-reel-1-main.mp4');
  assert.equal(first.video_url, first.videos[0]);
  assert.equal(first.video.url, first.videos[0]);
  assert.equal(first.poster_url,
    'https://media.shaary.test/sa/media/listing/seller-sa/media-reel-1-thumb.jpg');
  assert.equal(first.reel_view_count, 0);
  assert.equal(body.max_duration_ms, 60000);

  // Parent category includes descendant listings.
  res = await call(db,
    '/api/listings/short-videos?country_code=SA&category_id=cat-sa-cars');
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['reel-1']);
  // Legacy slug resolves honestly; foreign category is 400.
  res = await call(db, '/api/listings/short-videos?country_code=SA&category=phones');
  assert.deepEqual((await res.json()).items.map((i) => i.id), ['reel-phone']);
  res = await call(db,
    '/api/listings/short-videos?country_code=SA&category_id=cat-eg-cars');
  assert.equal(res.status, 400);
  res = await call(db,
    '/api/listings/short-videos?country_code=SA&city_id=city-jeddah');
  assert.deepEqual((await res.json()).items.map((i) => i.id), ['reel-phone']);
  res = await call(db,
    '/api/listings/short-videos?country_code=SA&city_id=city-cairo');
  assert.equal(res.status, 400);
});

test('reels: view counting dedupes per viewer/day, owner excluded', async () => {
  const db = makeDb();
  seedListing(db, { id: 'reel-v' });
  seedVideo(db, 'reel-v');
  const post = (init) => call(db,
    '/api/listings/reel-v/reel-view?country_code=SA',
    { method: 'POST', ...init });
  // Guest without device id: explicit 400, nothing counted.
  let res = await post({
    headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(res.status, 400);
  const guest = {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ device_id: 'device-abc-123' }),
  };
  res = await post(guest);
  assert.deepEqual(await res.json(), { counted: true, reel_view_count: 1 });
  res = await post(guest);
  assert.deepEqual(await res.json(), { counted: false, reel_view_count: 1 });
  // Signed-in buyer counts once; owner never counts.
  const buyer = await auth('buyer-sa', 'SA');
  res = await post({ headers: buyer, body: '{}' });
  assert.deepEqual(await res.json(), { counted: true, reel_view_count: 2 });
  const owner = await auth('seller-sa', 'SA');
  res = await post({ headers: owner, body: '{}' });
  const ownerBody = await res.json();
  assert.equal(ownerBody.counted, false);
  assert.equal(ownerBody.reel_view_count, 2);
  // Raw device id never stored.
  const stored = db.prepare(
    'SELECT viewer_key_hash FROM reel_views').all();
  assert.equal(stored.length, 2);
  assert.ok(stored.every((r) => /^[0-9a-f]{64}$/.test(r.viewer_key_hash)));
  // Feed reflects the count.
  res = await call(db, '/api/listings/short-videos?country_code=SA');
  assert.equal((await res.json()).items[0].reel_view_count, 2);
  // Foreign-country view is a 404, not a count.
  res = await call(db, '/api/listings/reel-v/reel-view?country_code=EG', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ device_id: 'device-xyz-999' }),
  });
  assert.equal(res.status, 404);
});

test('reels: report creates a case; block removes seller from feed', async () => {
  const db = makeDb();
  seedListing(db, { id: 'reel-r' });
  seedVideo(db, 'reel-r');
  const buyer = await auth('buyer-sa', 'SA');
  let res = await call(db, '/api/reports', {
    method: 'POST', headers: buyer,
    body: JSON.stringify({
      target_type: 'listing', target_id: 'reel-r',
      reason: 'scam', details: 'reel',
    }),
  });
  assert.equal(res.status, 200);
  const report = db.prepare(
    "SELECT target_id, reason FROM reports WHERE target_id = 'reel-r'").get();
  assert.equal(report.reason, 'scam');
  // Block: seller disappears from this viewer's feed only.
  res = await call(db, '/api/blocks/seller-sa', { method: 'POST', headers: buyer });
  assert.equal(res.status, 200);
  res = await call(db, '/api/listings/short-videos?country_code=SA',
    { headers: buyer });
  assert.deepEqual((await res.json()).items, []);
  res = await call(db, '/api/listings/short-videos?country_code=SA');
  assert.equal((await res.json()).items.length, 1);
});

test('map: category_id descendants, bounds, price, distance, center, coverage, tiles', async () => {
  const db = makeDb();
  seedListing(db, { id: 'pin-riyadh', price_minor: 5000000 });
  seedListing(db, {
    id: 'pin-jeddah', city_id: 'city-jeddah', lat: 21.49, lng: 39.19,
    price_minor: 9000000,
  });
  seedListing(db, {
    id: 'pin-phone', category_id: 'cat-sa-phones', price_minor: 100000,
  });
  seedListing(db, { id: 'pin-nocoords', lat: null, lng: null });
  seedListing(db, {
    id: 'pin-eg', country_code: 'EG', seller_id: 'seller-eg',
    category_id: 'cat-eg-cars', city_id: 'city-cairo',
    currency_code: 'EGP', lat: 30.05, lng: 31.24,
  });

  let res = await call(db, '/api/listings/map/nearby?country_code=SA');
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id).sort(),
    ['pin-jeddah', 'pin-phone', 'pin-riyadh']);
  const pin = body.items.find((i) => i.id === 'pin-riyadh');
  assert.equal(pin.price_minor, 5000000);
  assert.equal(pin.price, 50000);
  assert.equal(pin.currency_code, 'SAR');
  assert.equal(pin.category, 'sedans');
  assert.equal(pin.city, 'الرياض');
  assert.equal(pin.distance_km, null);
  assert.equal(body.center.source, 'country');
  assert.equal(body.center.lat, 24.7136);
  assert.equal(body.tiles.provider, 'OpenFreeMap');
  assert.equal(body.tiles.configured, true);
  assert.ok(!body.tiles.style_url.includes('tile.openstreetmap.org'));
  assert.deepEqual(body.coverage, {
    country_code: 'SA', active_listings: 4, with_coordinates: 3,
    without_coordinates: 1, coverage_pct: 75,
  });

  // Parent category_id includes sedans, excludes phones.
  res = await call(db,
    '/api/listings/map/nearby?country_code=SA&category_id=cat-sa-cars');
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id).sort(),
    ['pin-jeddah', 'pin-riyadh']);
  // Legacy category slug now resolves instead of being ignored.
  res = await call(db, '/api/listings/map/nearby?country_code=SA&category=phones');
  assert.deepEqual((await res.json()).items.map((i) => i.id), ['pin-phone']);
  // Bounds refetch: Riyadh box only.
  res = await call(db,
    '/api/listings/map/nearby?country_code=SA&min_lat=24&max_lat=25&min_lng=46&max_lng=47');
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id).sort(),
    ['pin-phone', 'pin-riyadh']);
  // Price range in minor units.
  res = await call(db,
    '/api/listings/map/nearby?country_code=SA&min_price_minor=4000000&max_price_minor=6000000');
  assert.deepEqual((await res.json()).items.map((i) => i.id), ['pin-riyadh']);
  res = await call(db,
    '/api/listings/map/nearby?country_code=SA&min_price_minor=9&max_price_minor=1');
  assert.equal(res.status, 400);
  // Near + radius: distance present, sorted, Jeddah excluded at 50km.
  res = await call(db,
    '/api/listings/map/nearby?country_code=SA&lat=24.7136&lng=46.6753&radius_km=50');
  body = await res.json();
  assert.ok(body.items.length >= 2);
  assert.ok(body.items.every((i) => i.distance_km !== null && i.distance_km <= 50));
  assert.ok(body.items[0].distance_km <= body.items[1].distance_km);
  assert.ok(!body.items.some((i) => i.id === 'pin-jeddah'));
  // Partial near trio is an explicit 400.
  res = await call(db, '/api/listings/map/nearby?country_code=SA&lat=24.7');
  assert.equal(res.status, 400);
  // City center from the selected city.
  res = await call(db,
    '/api/listings/map/nearby?country_code=SA&city_id=city-jeddah');
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['pin-jeddah']);
  assert.equal(body.center.source, 'city');
  assert.equal(body.center.lat, 21.486);
  // EG center is Cairo, never Riyadh.
  res = await call(db, '/api/listings/map/nearby?country_code=EG');
  body = await res.json();
  assert.equal(body.center.lat, 30.0444);
  assert.deepEqual(body.items.map((i) => i.id), ['pin-eg']);
  // Invalid tile provider env: explicit unconfigured, pins still serve.
  res = await call(db, '/api/listings/map/nearby?country_code=SA', undefined, {
    MAP_STYLE_URL: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  });
  body = await res.json();
  assert.equal(body.tiles.configured, false);
  assert.equal(body.tiles.style_url, null);
  assert.ok(body.items.length > 0);
});
