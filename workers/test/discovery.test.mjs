// Phase 2 slice B gate tests: map/nearby bounds + border-crossing
// isolation, seller public profile/listings (phone never public),
// collections, share-pack, neighbors/related-by-city, honest AI/geo,
// seed-pack validation. Real SQLite + real migrations + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  geoDetectBody, parseMapBounds, sharePack, validateSeedPack,
} from '../src/discovery.mjs';

const KEY = 'test-signing-key-phase2-sliceB-discovery';

let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user: no session row, auth must fail closed */ }
  return tok;
}
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const cfReq = (path, country, init) => {
  const r = req(path, init);
  Object.defineProperty(r, 'cf', { value: { country } });
  return r;
};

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
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0004_phase2_listings.sql', '0005_phase2_engagement.sql', '0006_phase2_discovery.sql', '0012_gap_review.sql', '0026_locations_completeness.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  // S15 (0058) collections privacy column; the rest of 0058 needs
  // tables this subset fixture does not build.
  db.exec('ALTER TABLE shared_collections ADD COLUMN invite_token_hash TEXT');
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, slug, name] of [
    ['cat-eg-bicycles', 'EG', 'bicycles', 'دراجة (عجلة)'],
    ['cat-sa-bicycles', 'SA', 'bicycles', 'سياكل'],
    ['cat-eg-home', 'EG', 'home', 'منزل'],
    ['cat-sa-home', 'SA', 'home', 'منزل'],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
      id, cc, slug, name, now, now);
  }
  for (const [id, cc, slug, name] of [
    ['city-cairo', 'EG', 'cairo', 'القاهرة'],
    ['city-giza', 'EG', 'giza', 'الجيزة'],
    ['city-riyadh', 'SA', 'riyadh', 'الرياض'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, name, now, now);
  }
  for (const [id, cc, name, phone] of [
    ['u-eg', 'EG', 'بائع مصري', '+201000000001'],
    ['u-eg2', 'EG', 'عضو مصري', '+201000000002'],
    ['u-sa', 'SA', 'بائع سعودي', '+966500000001'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, name, `${id}@example.invalid`, phone, now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'l-eg-1', country_code: 'EG', seller_id: 'u-eg',
    category_id: 'cat-eg-bicycles', city_id: 'city-cairo',
    title: 'دراجة هوائية بحالة ممتازة', description: 'عجلة للبيع',
    price_minor: 500000, currency_code: 'EGP', status: 'active',
    lat: 30.0444, lng: 31.2357,
    sort_at: now, expires_at: now + 3600_000, created_at: now, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,lat,lng,' +
    'sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.slug ?? row.id, row.title, row.description,
    normalizeArabic(row.title), normalizeArabic(row.description),
    row.price_minor, row.currency_code, 'fixed', row.status, row.lat, row.lng,
    row.sort_at, row.created_at, row.expires_at, row.created_at, row.created_at,
  );
  return row;
}

const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  PUBLIC_SITE_URL: 'https://example.invalid',
});
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country, 'user')}`,
  'content-type': 'application/json',
});

// --- pure logic ---------------------------------------------------------

test('map bounds: half pair / NaN / swapped / out-of-range rejected whole', () => {
  const p = (s) => new URLSearchParams(s);
  assert.ok(parseMapBounds(p('min_lat=29')).error);
  assert.ok(parseMapBounds(p('min_lat=abc&max_lat=31')).error);
  assert.ok(parseMapBounds(p('min_lat=31&max_lat=29')).error);
  assert.ok(parseMapBounds(p('min_lat=-91&max_lat=0')).error);
  assert.ok(parseMapBounds(p('min_lng=0&max_lng=181')).error);
  assert.deepEqual(parseMapBounds(p('')).bounds,
    { min_lat: null, max_lat: null, min_lng: null, max_lng: null });
  // Border-crossing box is valid input; isolation is the SQL predicate.
  assert.equal(parseMapBounds(p('min_lat=22&max_lat=32&min_lng=25&max_lng=55')).bounds.max_lng, 55);
});

test('geo detect: cf only, unsupported/absent never substituted', () => {
  assert.deepEqual(geoDetectBody('SA').country, 'SA');
  assert.equal(geoDetectBody('sa').detected, true);
  assert.equal(geoDetectBody('US').country, null);
  assert.equal(geoDetectBody('US').reason, 'outside_supported_area');
  assert.equal(geoDetectBody(undefined).country, null);
  assert.equal(geoDetectBody('').reason, 'cf_country_unavailable');
});

test('share-pack canonical carries country; og image honest null', () => {
  const pack = sharePack({
    siteUrl: 'https://example.invalid/',
    listing: {
      id: 'l1', slug: 'bike-1', title: 'سياكل', country_code: 'SA',
      price_minor: 150050, currency_code: 'SAR',
      city_name_ar: 'الرياض', category_name_ar: 'سياكل',
    },
  });
  assert.equal(pack.canonical_url, 'https://example.invalid/sa/listings/bike-1');
  assert.equal(pack.og['og:url'], pack.canonical_url);
  assert.equal(pack.og['og:image'], null);
  assert.equal(pack.og['product:price:amount'], '1500.50');
});

test('seed pack validation: dialect labels, parents, cycles, coords', () => {
  const loc = (over) => ({
    parent_id: null, level: 'adm1', name_ar: 'مكان', name_en: 'Place',
    lat: null, lng: null, sort_order: 0, is_active: 1, needs_parent: 0,
    merged_into_id: null, former_parent_id: null, former_grandparent_id: null,
    ...over,
  });
  const pack = {
    schema_version: 1, country: 'SA',
    categories: [
      { id: 'sa-cat-sports', parent_id: null, slug: 'sports', name_ar: 'رياضة' },
      { id: 'sa-cat-bicycles', parent_id: 'sa-cat-sports', slug: 'bicycles', name_ar: 'سياكل' },
    ],
    locations: [
      loc({ id: 'sa-central', slug: 'sa-central', name_ar: 'الوسطى' }),
      loc({ id: 'sa-ruh', slug: 'sa-ruh', parent_id: 'sa-central', level: 'adm2',
        name_ar: 'الرياض', name_en: 'Riyadh', lat: 24.7, lng: 46.7 }),
    ],
    synonyms: [{ term: 'سياكل', expansions: ['دراجة هوائية'] }],
  };
  assert.deepEqual(validateSeedPack(pack), []);
  const eg = structuredClone(pack);
  eg.country = 'EG';
  eg.categories = eg.categories.map((c) => ({
    ...c, id: c.id.replace('sa-', 'eg-'),
    parent_id: c.parent_id ? c.parent_id.replace('sa-', 'eg-') : null,
  }));
  eg.categories[1].name_ar = 'دراجة (عجلة)';
  eg.locations = [
    loc({ id: 'eg-c', slug: 'eg-c', name_ar: 'القاهرة' }),
    loc({ id: 'eg-c-01', slug: 'eg-c-01', parent_id: 'eg-c', level: 'adm2',
      name_ar: 'القاهرة', name_en: 'Cairo', lat: 30.05, lng: 31.25 }),
  ];
  assert.deepEqual(validateSeedPack(eg), []);
  const bad = structuredClone(pack);
  bad.categories[1].parent_id = 'eg-cat-sports';
  bad.locations[1].lat = 91;
  bad.locations.push(loc({ id: 'sa-x', slug: 'sa-x', parent_id: 'sa-x', level: 'adm2', name_ar: 'س' }));
  const errors = validateSeedPack(bad);
  assert.ok(errors.some((e) => e.startsWith('category_parent_missing')));
  assert.ok(errors.some((e) => e.startsWith('location_lat_invalid')));
  assert.ok(errors.some((e) => e.startsWith('location_cycle')));
  assert.ok(validateSeedPack({ ...pack, country: 'US' }).includes('country_unsupported'));
});

// --- map / nearby ---------------------------------------------------------

test('map: border-crossing bounds never leak the other country', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  seedListing(db, {
    id: 'l-sa-1', country_code: 'SA', seller_id: 'u-sa',
    category_id: 'cat-sa-bicycles', city_id: 'city-riyadh',
    title: 'سياكل للبيع', currency_code: 'SAR', lat: 24.7136, lng: 46.6753,
  });
  // Box covering both Cairo and Riyadh.
  const box = 'min_lat=20&max_lat=32&min_lng=25&max_lng=55';
  let res = await handleRequest(req(`/api/listings/map/nearby?country=EG&${box}`), env);
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['l-eg-1']);
  assert.equal(body.items[0].lat, 30.044); // rounded pin, not exact
  res = await handleRequest(req(`/api/listings/map/nearby?country=SA&${box}`), env);
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['l-sa-1']);
  // Arabic golden: سياكل finds the Saudi listing, دراجة the Egyptian.
  res = await handleRequest(req(`/api/listings/map/nearby?country=SA&q=${encodeURIComponent('سياكل')}`), env);
  assert.deepEqual((await res.json()).items.map((i) => i.id), ['l-sa-1']);
  res = await handleRequest(req(`/api/listings/map/nearby?country=EG&q=${encodeURIComponent('دراجة')}`), env);
  assert.deepEqual((await res.json()).items.map((i) => i.id), ['l-eg-1']);
});

test('map: invalid bounds/limit/country/foreign category are 400', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  for (const path of [
    '/api/listings/map/nearby?country=EG&min_lat=29',
    '/api/listings/map/nearby?country=EG&min_lat=31&max_lat=29',
    '/api/listings/map/nearby?country=EG&min_lat=NaN&max_lat=31',
    '/api/listings/map/nearby?country=EG&limit=0',
    '/api/listings/map/nearby?country=EG&limit=abc',
    '/api/listings/map/nearby?country=US',
    '/api/listings/map/nearby?country=EG&country_code=SA',
    '/api/listings/map/nearby?country=EG&category_id=cat-sa-bicycles',
    '/api/listings/map/nearby?country=EG&city_id=city-riyadh',
  ]) {
    const res = await handleRequest(req(path), env);
    assert.equal(res.status, 400, path);
  }
});

// --- seller ---------------------------------------------------------------

test('seller profile/listings country-scoped, phone+email never public', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  seedListing(db, { id: 'l-eg-hidden', status: 'pending_review' });
  let res = await handleRequest(req('/api/sellers/u-eg?country=EG'), env);
  assert.equal(res.status, 200);
  const profile = await res.json();
  assert.equal(profile.active_listings, 1);
  assert.equal(profile.rating_avg, null);
  assert.equal(profile.rating_count, 0);
  assert.equal(profile.followers, 0);
  assert.equal(profile.store_name, null);
  const raw = JSON.stringify(profile);
  assert.ok(!raw.includes('+201000000001') && !raw.includes('example.invalid'));
  // Foreign-country view is indistinguishable 404.
  res = await handleRequest(req('/api/sellers/u-eg?country=SA'), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req('/api/sellers/u-eg/listings?country=EG'), env);
  const body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['l-eg-1']);
  assert.ok(!JSON.stringify(body).includes('+201000000001'));
  res = await handleRequest(req('/api/sellers/u-eg/listings?country=SA'), env);
  assert.equal(res.status, 404);
});

// --- collections ------------------------------------------------------------

test('collections: create/join/items with country isolation + DB trigger', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  seedListing(db, {
    id: 'l-sa-1', country_code: 'SA', seller_id: 'u-sa',
    category_id: 'cat-sa-bicycles', city_id: 'city-riyadh',
    title: 'سياكل', currency_code: 'SAR', lat: 24.7, lng: 46.7,
  });
  const post = async (path, sub, cc, body) => handleRequest(req(path, {
    method: 'POST', headers: await auth(sub, cc), body: JSON.stringify(body ?? {}),
  }), env);

  // Guest cannot create.
  let res = await handleRequest(req('/api/collections', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'مجموعة' }),
  }), env);
  assert.equal(res.status, 401);
  // Foreign listing in initial set rejects the whole create.
  res = await post('/api/collections', 'u-eg', 'EG',
    { title: 'عجل القاهرة', listing_ids: ['l-eg-1', 'l-sa-1'] });
  assert.equal(res.status, 400);
  // Country switch attempt.
  res = await post('/api/collections', 'u-eg', 'EG',
    { title: 'عجل القاهرة', country_code: 'SA' });
  assert.equal(res.status, 409);

  res = await post('/api/collections', 'u-eg', 'EG',
    { title: 'عجل القاهرة', listing_ids: ['l-eg-1'] });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.country_code, 'EG');
  assert.deepEqual(created.listings.map((l) => l.id), ['l-eg-1']);
  assert.ok(!JSON.stringify(created).includes('+201000000001'));

  // Saudi user cannot see/join an Egyptian collection.
  res = await post(`/api/collections/${created.id}/join`, 'u-sa', 'SA');
  assert.equal(res.status, 404);
  // S15 privacy: bare-id join is closed; owner invite token joins.
  res = await post(`/api/collections/${created.id}/join`, 'u-eg2', 'EG');
  assert.equal(res.status, 403);
  res = await post(`/api/collections/${created.id}/invite`, 'u-eg', 'EG');
  assert.equal(res.status, 200);
  const invite = await res.json();
  res = await post(`/api/collections/${created.id}/join`, 'u-eg2', 'EG',
    { invite_token: invite.invite_token });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).member_count, 2);
  res = await post(`/api/collections/${created.id}/items`, 'u-eg2', 'EG',
    { listing_id: 'l-sa-1' });
  assert.equal(res.status, 404);
  // Non-member cannot add.
  res = await post('/api/collections', 'u-eg2', 'EG', { title: 'مجموعة تانية' });
  const other = await res.json();
  res = await post(`/api/collections/${other.id}/items`, 'u-eg', 'EG',
    { listing_id: 'l-eg-1' });
  assert.equal(res.status, 404);
  // Mine is country-scoped.
  res = await handleRequest(req('/api/collections/mine', {
    headers: await auth('u-sa', 'SA'),
  }), env);
  assert.deepEqual((await res.json()).items, []);
  // DB trigger refuses a cross-country item row directly.
  assert.throws(() => db.prepare(
    'INSERT INTO collection_items (collection_id,country_code,listing_id,added_by,added_at) VALUES (?,?,?,?,?)',
  ).run(created.id, 'EG', 'l-sa-1', 'u-eg', Date.now()), /country_isolation/);
});

// --- share-pack / neighbors -------------------------------------------------

test('share-pack + neighbors same city/category/country only', async () => {
  const db = makeDb(); const env = envWith(db);
  const now = Date.now();
  seedListing(db, { id: 'l-eg-old', sort_at: now - 2000, created_at: now - 2000 });
  seedListing(db, { id: 'l-eg-mid', sort_at: now - 1000, created_at: now - 1000 });
  seedListing(db, { id: 'l-eg-new', sort_at: now, created_at: now });
  // Same category, different city; same city, different category; foreign.
  seedListing(db, { id: 'l-eg-giza', city_id: 'city-giza', sort_at: now + 1000 });
  seedListing(db, { id: 'l-eg-home', category_id: 'cat-eg-home', sort_at: now + 2000 });
  seedListing(db, {
    id: 'l-sa-1', country_code: 'SA', seller_id: 'u-sa',
    category_id: 'cat-sa-bicycles', city_id: 'city-riyadh',
    title: 'سياكل', currency_code: 'SAR', sort_at: now + 3000,
  });
  let res = await handleRequest(req('/api/listings/l-eg-mid/share-pack?country=EG'), env);
  assert.equal(res.status, 200);
  const pack = await res.json();
  assert.equal(pack.canonical_url, 'https://example.invalid/eg/listings/l-eg-mid');
  assert.equal(pack.og['og:description'].includes('القاهرة'), true);
  res = await handleRequest(req('/api/listings/l-eg-mid/share-pack?country=SA'), env);
  assert.equal(res.status, 404);

  res = await handleRequest(req('/api/listings/l-eg-mid/neighbors?country=EG'), env);
  const body = await res.json();
  assert.equal(body.next.id, 'l-eg-new');
  assert.equal(body.previous.id, 'l-eg-old');
  assert.deepEqual(body.related.map((r) => r.id).sort(), ['l-eg-new', 'l-eg-old']);
  res = await handleRequest(req('/api/listings/l-eg-mid/neighbors?country=SA'), env);
  assert.equal(res.status, 404);
});

// --- honest AI / geo ----------------------------------------------------------

test('AI helpers honest-null; unsupported country 400; autofill gated', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  const post = (path, body, headers = { 'content-type': 'application/json' }) =>
    handleRequest(req(path, { method: 'POST', headers, body: JSON.stringify(body) }), env);

  let res = await post('/api/listings/suggest-price',
    { country_code: 'EG', category_id: 'cat-eg-bicycles', city_id: 'city-cairo' });
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.configured, false);
  assert.equal(body.suggested, null);
  assert.equal(body.currency_code, 'EGP');
  // Foreign category id is rejected, not silently widened.
  res = await post('/api/listings/suggest-price',
    { country_code: 'EG', category_id: 'cat-sa-bicycles' });
  assert.equal(res.status, 400);
  res = await post('/api/valuation', { country_code: 'US', category: 'bicycles' });
  assert.equal(res.status, 400);
  res = await post('/api/valuation', { country_code: 'SA', category: 'bicycles' });
  body = await res.json();
  assert.equal(body.configured, false);
  assert.equal(body.estimate, null);
  assert.equal(body.currency_code, 'SAR');

  res = await handleRequest(req('/api/listings/l-eg-1/valuation?country=EG'), env);
  body = await res.json();
  assert.equal(body.configured, false);
  assert.equal(body.estimate, null);
  res = await handleRequest(req('/api/listings/l-eg-1/valuation?country=SA'), env);
  assert.equal(res.status, 404);

  // Description aid requires an account (publish gate), then honest nulls.
  res = await post('/api/ai/listing-autofill', { title: 'دراجة' });
  assert.equal(res.status, 401);
  res = await post('/api/ai/listing-autofill',
    { country_code: 'EG', title: 'دراجة هوائية' }, await auth('u-eg', 'EG'));
  body = await res.json();
  assert.equal(body.configured, false);
  assert.equal(body.description, null);

  res = await handleRequest(req('/api/ai/providers/status'), env);
  assert.equal((await res.json()).configured, false);
});

test('geo routes: cf detect private, reverse honest null, bad coords 400', async () => {
  const db = makeDb(); const env = envWith(db);
  let res = await handleRequest(cfReq('/api/geo/detect-country', 'SA'), env);
  let body = await res.json();
  assert.equal(body.country, 'SA');
  assert.equal(body.detected, true);
  assert.match(res.headers.get('cache-control'), /no-store/);
  res = await handleRequest(cfReq('/api/geo/detect-country', 'FR'), env);
  body = await res.json();
  assert.equal(body.country, null);
  assert.equal(body.detected, false);
  res = await handleRequest(req('/api/geo/detect-country'), env);
  assert.equal((await res.json()).country, null);

  res = await handleRequest(req('/api/geo/reverse?lat=30.0444&lng=31.2357'), env);
  body = await res.json();
  assert.equal(body.configured, false);
  assert.equal(body.city, null);
  assert.equal(body.country, null);
  for (const path of [
    '/api/geo/reverse?lat=91&lng=31', '/api/geo/reverse?lat=30',
    '/api/geo/reverse?lat=abc&lng=31', '/api/geo/reverse?lat=30&lng=31&lang=fr',
  ]) {
    res = await handleRequest(req(path), env);
    assert.equal(res.status, 400, path);
  }
});
