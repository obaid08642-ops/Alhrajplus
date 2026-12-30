// Recommendations slice: personalized home from the viewer's own free
// signals (favorites/saved searches/follows; recent_views table absent
// here on purpose -- fail-soft), explainable reasons, seller/category
// diversification, and similar-listing reason/distance stamps.
// Real SQLite + migrations + D1 shim, same harness as social.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleSocialRoute } from '../src/social-routes.ts';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  buildAffinityProfile, diversify, haversineKm, scoreRecommended,
  scoreSimilarWithinTier, similarReasons,
} from '../src/recommendations.mjs';

const KEY = 'test-signing-key-recommendations';
let currentDb = null;
async function mintSession(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb?.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,' +
    'last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
    now, now, now + 86400000);
  return tok;
}
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
});
const call = (env, path, init) => handleSocialRoute(
  new Request(`https://api.invalid${path}`, init), env,
  new URL(`https://api.invalid${path}`));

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
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0004_phase2_listings.sql', '0005_phase2_engagement.sql',
    '0006_phase2_discovery.sql', '0007_phase2_social.sql',
    '0012_gap_review.sql', '0026_locations_completeness.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0036_listing_detail_stamps.sql', '0037_listing_trust_snapshot.sql',
    '0011_phase2_groupc.sql', '0018_phase5_coins.sql',
    '0031_boost_rank_scale.sql', '0051_referral_coins.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, slug, parent] of [
    ['cat-eg-vehicles', 'EG', 'vehicles', null],
    ['cat-eg-sedan', 'EG', 'sedan', 'cat-eg-vehicles'],
    ['cat-eg-home', 'EG', 'home', null],
    ['cat-sa-vehicles', 'SA', 'vehicles', null],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, parent, slug, slug, now, now);
  }
  for (const [id, cc, slug] of [['city-cairo', 'EG', 'cairo'],
    ['city-giza', 'EG', 'giza'], ['city-riyadh', 'SA', 'riyadh']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  for (const [id, cc] of [['buyer', 'EG'], ['seller-a', 'EG'],
    ['seller-b', 'EG'], ['seller-sa', 'SA']]) {
    ins('INSERT INTO users (id,country_code,display_name,status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, id, 'active', now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'eg-1', country_code: 'EG', seller_id: 'seller-a',
    category_id: 'cat-eg-sedan', city_id: 'city-cairo',
    region_id: 'region-city-cairo', title: 'هيونداي النترا',
    status: 'active', currency_code: 'EGP', price_minor: 50000000,
    attrs: { brand: 'hyundai', model: 'elantra', year: 2020 },
    view_count: 0, favorite_count: 0, created_at: now,
    expires_at: now + 3600_000, lat: null, lng: null, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
    'region_id,slug,title,description,title_norm,desc_norm,price_minor,' +
    'currency_code,price_type,status,attrs_json,view_count,favorite_count,' +
    'lat,lng,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(row.id, row.country_code, row.seller_id, row.category_id,
    row.city_id, row.region_id, row.id, row.title, 'وصف كافٍ للإعلان هنا',
    normalizeArabic(row.title), 'وصف', row.price_minor, row.currency_code,
    'fixed', row.status, JSON.stringify(row.attrs), row.view_count,
    row.favorite_count, row.lat, row.lng, row.created_at, row.created_at,
    row.expires_at, row.created_at, row.created_at);
  return row;
}
const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});

// --- pure -------------------------------------------------------------------

test('pure: affinity decays, saved-search fit and reasons explain rank', () => {
  const now = Date.now();
  const profile = buildAffinityProfile({
    favorites: [{ listing_id: 'f1', category_id: 'cars', city_id: 'cairo',
      seller_id: 's1', brand: 'hyundai', model: 'elantra', ts: now }],
    recent: [{ listing_id: 'r1', category_id: 'phones', ts: now - 60 * 86400_000 }],
    savedSearches: [{ category_id: 'cars', city_id: 'cairo',
      min_price_minor: 100, max_price_minor: 1000, q_norm: 'elantra', ts: now }],
    sellerFollows: ['s9'], categoryFollows: ['cars'],
    homeCityId: 'cairo',
  }, now);
  assert.ok(profile.categories.get('cars') > profile.categories.get('phones'));
  assert.ok(profile.seenListingIds.has('f1'));
  const hit = scoreRecommended({
    category_id: 'cars', city_id: 'cairo', seller_id: 's9',
    brand: 'hyundai', model: 'elantra', price_minor: 500,
    title_norm: 'elantra 2020', created_at: now, sort_at: now,
  }, profile, now);
  for (const reason of ['followed_category', 'similar_to_saved',
    'followed_seller', 'saved_search', 'your_city']) {
    assert.ok(hit.reasons.includes(reason), reason);
  }
  const miss = scoreRecommended({
    category_id: 'sofas', city_id: 'giza', seller_id: 'sx',
    created_at: now - 30 * 86400_000, sort_at: now - 30 * 86400_000,
  }, profile, now);
  assert.ok(hit.score > miss.score + 5);
  assert.deepEqual(miss.reasons, ['trending']);
  // Malformed input never throws.
  assert.equal(buildAffinityProfile(null, now).signalCount, 0);
  assert.equal(buildAffinityProfile({ favorites: [null, 7, {}] }, now)
    .signalCount, 0);
  assert.deepEqual(scoreRecommended(null, profile, now).reasons, []);
});

test('pure: diversify caps seller/category then backfills', () => {
  const mk = (id, seller, cat) => ({ row: { id, seller_id: seller, category_id: cat } });
  const ranked = [mk('1', 'a', 'cars'), mk('2', 'a', 'cars'), mk('3', 'a', 'cars'),
    mk('4', 'b', 'cars'), mk('5', 'c', 'phones'), mk('6', 'd', 'phones')];
  const picked = diversify(ranked, 4, { maxPerSeller: 2, maxPerCategory: 3 });
  assert.deepEqual(picked.map((e) => e.row.id), ['1', '2', '4', '5']);
  // Thin market: caps relax via backfill so the rail still fills.
  const thin = diversify(ranked.slice(0, 3), 3, { maxPerSeller: 1 });
  assert.equal(thin.length, 3);
  assert.deepEqual(diversify(ranked, 0), []);
});

test('pure: haversine + similar blend/reasons', () => {
  const cairoGiza = haversineKm(30.0444, 31.2357, 30.0131, 31.2089);
  assert.ok(cairoGiza > 3 && cairoGiza < 8, String(cairoGiza));
  assert.equal(haversineKm(null, 31, 30, 31), null);
  assert.equal(haversineKm(0, 0, 30, 31), null);
  assert.equal(haversineKm(91, 31, 30, 31), null);
  const now = Date.now();
  const nearFresh = scoreSimilarWithinTier({
    row: { created_at: now, sort_at: now, favorite_count: 5 },
    geo: 1, priceGap: 0.05, distanceKm: 5,
  }, now);
  const farStale = scoreSimilarWithinTier({
    row: { created_at: now - 60 * 86400_000, sort_at: now - 60 * 86400_000 },
    geo: 3, priceGap: 0.9, distanceKm: 800,
  }, now);
  assert.ok(nearFresh > farStale + 2);
  assert.deepEqual(similarReasons({
    sameModel: true, sameBrand: true, sameCategory: true,
    distanceKm: 4, priceGap: 0.1, trustedSeller: true,
  }), ['same_model', 'same_category', 'nearby', 'similar_price',
    'trusted_seller']);
});

// --- integration --------------------------------------------------------------

test('recommended: personalized from favorites/saved/follows, seen+own excluded', async () => {
  const db = makeDb(); const env = envWith(db); const now = Date.now();
  seedListing(db, { id: 'fav-car', created_at: now - 86400_000 });
  seedListing(db, { id: 'match-car', seller_id: 'seller-b', view_count: 5 });
  seedListing(db, { id: 'own-car', seller_id: 'buyer', view_count: 50 });
  seedListing(db, {
    id: 'hot-sofa', category_id: 'cat-eg-home', city_id: 'city-giza',
    region_id: 'region-city-giza', title: 'كنبة', attrs: {},
    view_count: 100000, created_at: now,
  });
  seedListing(db, {
    id: 'sa-car', country_code: 'SA', seller_id: 'seller-sa',
    category_id: 'cat-sa-vehicles', city_id: 'city-riyadh',
    region_id: 'region-city-riyadh', currency_code: 'SAR', view_count: 9999,
  });
  db.prepare('INSERT INTO favorites VALUES (?,?,?,?)')
    .run('buyer', 'fav-car', 'EG', now);
  db.prepare(
    'INSERT INTO saved_searches (id,user_id,country_code,name,q,q_norm,' +
    'category_id,city_id,min_price_minor,max_price_minor,signature,' +
    'created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('ss1', 'buyer', 'EG', '', 'النترا', normalizeArabic('النترا'),
    'cat-eg-sedan', 'city-cairo', 10000000, 90000000, 'sig1', now, now);
  db.prepare(
    "INSERT INTO follows (follower_id,target_type,target_id,country_code," +
    "created_at) VALUES ('buyer','seller','seller-b','EG',?)").run(now);

  const res = await call(env, '/api/listings/recommended?country=EG&limit=10',
    { headers: await auth('buyer', 'EG') });
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.personalized, true);
  const ids = body.items.map((i) => i.id);
  assert.equal(ids[0], 'match-car', JSON.stringify(ids));
  assert.ok(!ids.includes('fav-car'), 'already favorited excluded');
  assert.ok(!ids.includes('own-car'), 'own listing excluded');
  assert.ok(!ids.includes('sa-car'), 'country isolation');
  const top = body.items[0];
  assert.ok(top.recommended_reasons.includes('similar_to_saved'));
  assert.ok(top.recommended_reasons.includes('followed_seller'));
  assert.equal(top.recommended_reason, top.recommended_reasons[0]);
  assert.match(res.headers.get('cache-control'), /private/);
});

test('recommended: no signals keeps legacy trending; guest city rail nearby-first', async () => {
  const db = makeDb(); const env = envWith(db); const now = Date.now();
  seedListing(db, { id: 'cairo-car', view_count: 10 });
  seedListing(db, {
    id: 'giza-hot', city_id: 'city-giza', region_id: 'region-city-giza',
    view_count: 5000, created_at: now,
  });
  // Signed-in, zero signals -> legacy trending order, personalized:false.
  let res = await call(env, '/api/listings/recommended?country=EG&limit=2',
    { headers: await auth('buyer', 'EG') });
  let body = await res.json();
  assert.equal(body.personalized, false);
  assert.equal(body.items[0].id, 'giza-hot');
  // Guest with an explicit in-country city -> nearby first.
  res = await call(env,
    '/api/listings/recommended?country=EG&limit=2&city_id=city-cairo');
  body = await res.json();
  assert.equal(body.personalized, true);
  assert.equal(body.items[0].id, 'cairo-car');
  assert.ok(body.items[0].recommended_reasons.includes('your_city'));
  // Foreign/unknown city is ignored, never widened.
  res = await call(env,
    '/api/listings/recommended?country=EG&limit=2&city_id=city-riyadh');
  body = await res.json();
  assert.equal(body.personalized, false);
  assert.ok(body.items.every((i) => i.country_code === 'EG'));
});

test('similar: reasons + distance_km stamped, seller flood capped', async () => {
  const db = makeDb(); const env = envWith(db); const now = Date.now();
  seedListing(db, { id: 'base', status: 'sold', lat: 30.0444, lng: 31.2357 });
  seedListing(db, {
    id: 'near-twin', seller_id: 'seller-b', lat: 30.05, lng: 31.24,
    created_at: now - 1000,
  });
  for (let i = 0; i < 5; i++) {
    seedListing(db, {
      id: `flood-${i}`, seller_id: 'seller-a',
      created_at: now - 2000 - i * 1000,
    });
  }
  seedListing(db, {
    id: 'other-seller', seller_id: 'buyer', created_at: now - 9000,
  });
  const res = await handleRequest(
    new Request('https://api.invalid/api/listings/base/similar?country=EG&limit=6'),
    env);
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.items[0].id, 'near-twin');
  assert.equal(body.items[0].similar_tier, 0);
  assert.ok(body.items[0].similar_reasons.includes('same_model'));
  assert.ok(body.items[0].similar_reasons.includes('nearby'));
  assert.ok(body.items[0].distance_km > 0 && body.items[0].distance_km < 3);
  const flood = body.items.filter((i) => i.seller_id === 'seller-a');
  assert.ok(body.items.some((i) => i.id === 'other-seller'),
    'diversity lets another seller in before the flood fills the rail');
  assert.ok(flood.length <= 4, JSON.stringify(body.items.map((i) => i.id)));
});
