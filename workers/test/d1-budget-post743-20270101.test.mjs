// D1/KV budget post-743 (2027-01-01): semi-static variant minting,
// location search/multi-location point queries, facet cache,
// impression counter, market/SEO semi-static, purge tags,
// migrations 0082/0083 shape, and flat batched analytics events
// (web/mobile clients POST {events:[flat...]}).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest, resetSemiStaticCache } from '../src/index.ts';
import { flushImpressionBuffer } from '../src/listings-routes.ts';
import {
  normalizeCacheKey, semiStaticPolicy, purgeTagsForMutation,
  cacheTagsFor,
} from '../src/public-cache.mjs';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-d1-budget-post743';
let currentDb = null;
const sqlCounts = { facet: 0, locationLoad: 0 };

function d1Shim(db) {
  return {
    prepare(sql) {
      if (sql.includes('GROUP BY l.category_id')) sqlCounts.facet += 1;
      if (sql.includes('FROM locations WHERE country_code = ? AND is_active = 1 ORDER BY')) {
        sqlCounts.locationLoad += 1;
      }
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
  const migDir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', null, 'cars', 'سيارات', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'reg-eg', 'EG', null, 'adm1', 'cairo-region', 'القاهرة الكبرى', 'Cairo Region', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'city-cairo', 'EG', 'reg-eg', 'adm2', 'cairo', 'القاهرة', 'Cairo', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'city-giza', 'EG', 'reg-eg', 'adm2', 'giza', 'الجيزة', 'Giza', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'city-riyadh', 'SA', null, 'adm2', 'riyadh', 'الرياض', 'Riyadh', now, now);
  for (const [id, cc] of [['seller-eg', 'EG'], ['buyer-eg', 'EG'], ['buyer2-eg', 'EG']]) {
    ins('INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, id, 'user', 'active', now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,'
    + 'title_norm,desc_norm,price_minor,currency_code,price_type,condition,status,attrs_json,sort_at,published_at,'
    + 'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  'eg-1', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'reg-eg', 'eg-1',
  'هيونداي النترا 2020', 'وصف تفصيلي للحالة والمواصفات',
  normalizeArabic('هيونداي النترا 2020'), normalizeArabic('وصف'),
  50000000, 'EGP', 'fixed', 'used', 'active', '{}',
  now - 1000, now - 1000, now + 86400000, now - 1000, now - 1000);
  return db;
}
const envWith = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' });
async function authHeaders(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}` };
}
const get = (env, path, headers = {}) => handleRequest(
  new Request(`https://api.invalid${path}`, { headers }), env);
const postJson = (env, path, body, headers = {}) => handleRequest(
  new Request(`https://api.invalid${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }), env);

test('semi-static keys: junk params dropped, lang canonical, dup never shares', () => {
  const base = normalizeCacheKey(
    'https://x/api/meta/categories?country_code=EG&lang=ar');
  assert.equal(base, normalizeCacheKey(
    'https://x/api/meta/categories?country_code=EG&x=1&junk=abc'));
  assert.equal(base, normalizeCacheKey(
    'https://x/api/meta/categories?cc=eg&lang=de')); // unsupported -> ar
  assert.equal(base, normalizeCacheKey(
    'https://x/api/meta/categories?country_code=EG&lang=ar-EG'));
  assert.notEqual(base, normalizeCacheKey(
    'https://x/api/meta/categories?country_code=EG&lang=en'));
  assert.equal(normalizeCacheKey(
    'https://x/api/meta/categories?country_code=EG&lang=ar&lang=ar'), null);
  // Header lang is ignored on semi-static (handlers never read it).
  assert.equal(base, normalizeCacheKey(
    'https://x/api/meta/categories?country_code=EG', 'en'));
  // Catalog 400s on unsupported lang: never shares the ar variant.
  assert.equal(normalizeCacheKey(
    'https://x/api/meta/catalog/cars?country_code=EG&lang=de'), null);
  assert.ok(normalizeCacheKey(
    'https://x/api/meta/catalog/cars?country_code=EG&lang=ur&brand=toyota&x=9')
    .includes('brand=toyota'));
  // Children lang validated-but-unused drops out; invalid shape null.
  assert.equal(
    normalizeCacheKey('https://x/api/locations/children?country_code=EG&lang=en'),
    normalizeCacheKey('https://x/api/locations/children?country_code=EG'));
  assert.equal(normalizeCacheKey(
    'https://x/api/locations/children?country_code=EG&lang=EN'), null);
  // Market/seo/trending joined the policy; junk params dropped.
  for (const p of ['/api/market/heat', '/api/market/heat/top',
    '/api/market/price-trend', '/api/market/season',
    '/api/seo/price-guides', '/api/seo/answer', '/api/seo/market-report',
    '/api/search/trending']) {
    assert.ok(semiStaticPolicy(p), p);
  }
  assert.equal(semiStaticPolicy('/api/market/heat').kv, false);
  assert.equal(semiStaticPolicy('/api/search/trending').kv, true);
  assert.equal(
    normalizeCacheKey('https://x/api/seo/answer?country_code=EG&category_key=cars&x=1'),
    normalizeCacheKey('https://x/api/seo/answer?country_code=EG&category=cars'));
  assert.equal(normalizeCacheKey(
    'https://x/api/seo/answer?country_code=EG&category=cars&category_key=phones'),
    null);
});

test('purge tags: boost/comments/media + market tag', () => {
  assert.deepEqual(
    purgeTagsForMutation('POST', '/api/listings/abc/boost', { country: 'EG' }),
    ['listing-abc', 'listings-EG']);
  assert.deepEqual(
    purgeTagsForMutation('DELETE', '/api/listings/abc/boost', { country: 'EG' }),
    ['listing-abc', 'listings-EG']);
  assert.deepEqual(
    purgeTagsForMutation('POST', '/api/listings/abc/comments', { country: 'SA' }),
    ['listing-abc', 'listings-SA']);
  assert.ok(purgeTagsForMutation('PUT', '/api/listing-comments/c1', { country: 'EG' })
    .includes('listings-EG'));
  assert.ok(purgeTagsForMutation('DELETE', '/api/media/m1', { country: 'EG' })
    .includes('listings-EG'));
  assert.deepEqual(cacheTagsFor('/api/market/heat', 'EG'), ['listings-EG']);
  assert.deepEqual(cacheTagsFor('/api/search/trending', 'EG'), []);
});

test('migrations 0082/0083: no duplicate indexes, counter + cleanup indexes', () => {
  const m82 = readFileSync(new URL('../migrations/0082_d1_read_indexes.sql', import.meta.url), 'utf8');
  assert.ok(!m82.includes('idx_notif_deliv_channel_status_created'));
  assert.ok(!m82.includes('idx_broadcast_jobs_status_created'));
  assert.ok(!m82.includes('idx_calls_state_created'));
  assert.ok(!m82.includes('idx_auctions_status_ends'));
  assert.ok(m82.includes('idx_taxonomy_options_kind_cover'));
  assert.ok(m82.includes('idx_taxonomy_options_catalog_cover'));
  assert.ok(m82.includes('idx_broadcast_jobs_country_status_created'));
  const m83 = readFileSync(new URL('../migrations/0083_d1_write_budget.sql', import.meta.url), 'utf8');
  for (const name of ['listing_impression_daily', 'idx_locations_country_slug',
    'idx_locations_country_name_ar', 'idx_locations_country_name_en_lower',
    'idx_push_sub_revoked', 'idx_notif_deliv_created',
    'idx_analytics_events_created', 'idx_visitor_events_created',
    'idx_ad_events_created', 'idx_referral_opens_created',
    'idx_indexnow_status_submitted', 'idx_listing_impressions_created']) {
    assert.ok(m83.includes(name), name);
  }
});

test('location q ranks from cached country rows; multi-location point resolve', async () => {
  resetSemiStaticCache();
  const db = makeDb();
  const env = envWith(db);
  sqlCounts.locationLoad = 0;
  let res = await get(env,
    `/api/locations/children?country_code=EG&q=${encodeURIComponent('القاهره')}`);
  assert.equal(res.status, 200, await res.clone().text());
  let body = await res.json();
  assert.ok(body.items.some((i) => i.id === 'city-cairo'), JSON.stringify(body));
  const loadsAfterFirst = sqlCounts.locationLoad;
  assert.equal(loadsAfterFirst, 1);
  res = await get(env,
    `/api/locations/children?country_code=EG&q=${encodeURIComponent('الجيزه')}`);
  assert.equal(res.status, 200);
  body = await res.json();
  assert.ok(body.items.some((i) => i.id === 'city-giza'));
  assert.equal(sqlCounts.locationLoad, loadsAfterFirst,
    'second distinct q served from in-isolate rows, no D1 scan');

  // Multi-location: Arabic spelling variant resolves by point query.
  res = await get(env,
    `/api/search/multi-location?country_code=EG&locations=${encodeURIComponent('القاهره')}`);
  assert.equal(res.status, 200, await res.clone().text());
  body = await res.json();
  assert.ok(body.items.some((i) => i.id === 'eg-1'), JSON.stringify(body));
  // Unknown and foreign places stay 400.
  res = await get(env,
    `/api/search/multi-location?country_code=EG&locations=${encodeURIComponent('الرياض')}`);
  assert.equal(res.status, 400);
  res = await get(env, '/api/search/multi-location?country_code=EG&locations=nope-city');
  assert.equal(res.status, 400);
});

test('credentialed facets cached 60s; impressions aggregate per listing', async () => {
  resetSemiStaticCache();
  const db = makeDb();
  const env = envWith(db);
  sqlCounts.facet = 0;
  const headers = await authHeaders('buyer-eg', 'EG');
  let res = await get(env, '/api/listings?country_code=EG&facets=1', headers);
  assert.equal(res.status, 200, await res.clone().text());
  let body = await res.json();
  assert.ok(body.facets && body.facets.price.total >= 1, JSON.stringify(body.facets));
  assert.equal(sqlCounts.facet, 1);
  res = await get(env, '/api/listings?country_code=EG&facets=1', headers);
  assert.equal(res.status, 200);
  assert.equal(sqlCounts.facet, 1, 'second credentialed browse reuses facets');
  // A different viewer with no exclusions shares the public variant.
  const headers2 = await authHeaders('buyer2-eg', 'EG');
  res = await get(env, '/api/listings?country_code=EG&facets=1', headers2);
  assert.equal(res.status, 200);
  assert.equal(sqlCounts.facet, 1);

  // Stale-while-revalidate (post-747): past the 60s TTL the browse
  // serves the stale facets immediately (old total, despite a new
  // listing) while one background refresh recomputes; the next
  // browse sees the refreshed total with no extra facet scan.
  const totalBefore = body.facets.price.total;
  db.prepare("INSERT INTO listings (id,country_code,seller_id,"
    + "category_id,city_id,region_id,slug,title,description,title_norm,"
    + "desc_norm,price_minor,currency_code,price_type,condition,status,"
    + "attrs_json,sort_at,published_at,expires_at,created_at,updated_at) "
    + "SELECT 'eg-2',country_code,seller_id,"
    + "category_id,city_id,region_id,'eg-2',title,description,title_norm,"
    + "desc_norm,price_minor,currency_code,price_type,condition,status,"
    + "attrs_json,sort_at,published_at,expires_at,created_at,updated_at "
    + "FROM listings WHERE id='eg-1'").run();
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  try {
    res = await get(env, '/api/listings?country_code=EG&facets=1', headers);
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.facets.price.total, totalBefore,
      'stale facets served past TTL, no synchronous cold scan');
  } finally { Date.now = realNow; }
  await new Promise((r) => setTimeout(r, 50)); // background refresh lands
  const facetScans = sqlCounts.facet;
  res = await get(env, '/api/listings?country_code=EG&facets=1', headers);
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.facets.price.total, totalBefore + 1,
    'background refresh updated the cached facets');
  assert.equal(sqlCounts.facet, facetScans,
    'refreshed entry is fresh again, no new scan');

  await flushImpressionBuffer(env.DB);
  const counter = db.prepare(
    'SELECT impressions FROM listing_impression_daily WHERE listing_id = ?',
  ).get('eg-1');
  assert.ok(counter && counter.impressions >= 2,
    `two viewers aggregated into one counter row: ${JSON.stringify(counter)}`);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM listing_impressions').get().n, 0);
});

test('analytics: flat batched web+mobile events accepted, dimensions preserved', async () => {
  const db = makeDb();
  const env = envWith(db);
  const res = await postJson(env, '/api/analytics/events?country_code=EG', {
    events: [
      { // web shape
        event: 'screen_view', visitor_id: 'v_abc-123', session_id: 's_xyz-789',
        path: '/eg/cars', category: 'cars', listing_id: 'eg-1',
        country_code: 'SA', device_type: 'mobile', os: 'Android',
        browser: 'Chrome', source: 'google', campaign: 'launch',
        referrer: 'https://example.com/', duration_ms: 42000,
        screen_width: 390, screen_height: 844,
      },
      { // mobile shape
        event: 'session_heartbeat', visitor_id: 'v_m1_a2',
        session_id: 's_m1_b2', path: '/home', duration_ms: 300000,
      },
      { name: 'listing.view', props: { category: 'cars' } }, // legacy shape
    ],
  });
  assert.equal(res.status, 201, await res.clone().text());
  const body = await res.json();
  assert.equal(body.accepted, 3);
  assert.equal(body.country_code, 'EG', 'server stamps country, client claim ignored');
  const rows = db.prepare(
    'SELECT country_code, event_name, props_json FROM analytics_events ORDER BY event_name',
  ).all();
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.country_code === 'EG'));
  const web = rows.find((r) => r.event_name === 'screen_view');
  const props = JSON.parse(web.props_json);
  assert.equal(props.visitor_id, 'v_abc-123');
  assert.equal(props.session_id, 's_xyz-789');
  assert.equal(props.path, '/eg/cars');
  assert.equal(props.duration_ms, 42000);
  assert.equal(props.screen_width, 390);
  assert.equal(props.country_code, undefined, 'client country not stored as dimension');

  for (const [badBody, label] of [
    [{ events: [{ event: 'x.y', session_id: 'auth-token-value' }] }, 'session shape'],
    [{ events: [{ event: 'x.y', visitor_id: 's_wrongprefix' }] }, 'visitor prefix'],
    [{ events: [{ event: 'x.y', duration_ms: 99999999999 }] }, 'duration bound'],
    [{ events: [{ event: 'x.y', screen_width: 100001 }] }, 'screen bound'],
    [{ events: [{ event: 'x.y', email: 'a@b.invalid' }] }, 'unknown/PII field'],
    [{ events: [{ event: 'x.y', props: { session_id: 's_abc' } }] }, 'props session_id still banned'],
    [{ events: [{ event: 'x.y', path: '/x'.repeat(300) }] }, 'path too long'],
    [{ events: Array.from({ length: 21 }, () => ({ event: 'a.b' })) }, 'batch cap 20'],
    [{ events: [{ event: 'x.y', country_code: 'XX' }] }, 'unsupported country claim'],
  ]) {
    const bad = await postJson(env, '/api/analytics/events?country_code=EG', badBody);
    assert.ok(bad.status === 422 || bad.status === 400,
      `${label}: got ${bad.status}`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM analytics_events').get().n, 3,
    'rejected batches write nothing');
});
