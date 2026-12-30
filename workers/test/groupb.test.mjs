// Phase 2 group B gate tests: listing adjuncts (30 routes). Real
// SQLite + real migrations (incl. 0010) + D1 shim; routes called via
// handleGroupBRoute, last test proves the index.ts wiring. Covers
// guest 401 gates, total country isolation (foreign = 404), dedupe
// (shares/votes/timeline), malformed input, honesty gates (quality /
// price-position / price-vote samples), and the Phase 5 boost +
// translate-provider 501 boundaries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleGroupBRoute } from '../src/groupb-routes.ts';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  computePricePosition, movingLabel, odometerAnomalies,
  priceVoteAggregate, qualityScore, reconfirmDue, validatePriceDropInput,
} from '../src/groupb.mjs';

const KEY = 'test-signing-key-phase2-groupb-groupb';
const DAY = 86400_000;
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const call = (db, path, init, extraEnv = {}) => handleGroupBRoute(
  req(path, init), envWith(db, extraEnv),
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
  };
}
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...extra,
});
// Real sessions only (#337): phase-2 routes require a sid claim backed
// by a live, unrevoked sessions row — sid-less tokens are rejected.
// Harness tokens therefore insert the row, exactly like login does;
// ghost users (no users row) fail closed with no session row.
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
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const jsonInit = async (method, sub, country, body) => ({
  method, headers: await auth(sub, country),
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql', '0012_gap_review.sql', '0026_locations_completeness.sql',
    '0018_phase5_coins.sql', '0031_boost_rank_scale.sql',
    '0051_referral_coins.sql',
  ]) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)",
    now, now);
  const carFields = JSON.stringify({ fields: [
    { key: 'make', type: 'select', required: true,
      options: [{ key: 'toyota' }, { key: 'hyundai' }] },
    { key: 'year', type: 'number', prominence: 'primary' },
    { key: 'condition', type: 'select', options: [{ key: 'used' }] },
  ] });
  for (const [id, cc, slug, parent, schema] of [
    ['cat-eg-cars', 'EG', 'cars', null, carFields],
    ['cat-eg-sedan', 'EG', 'sedan', 'cat-eg-cars', '{}'],
    ['cat-sa-cars', 'SA', 'cars', null, carFields],
    ['cat-eg-jobs', 'EG', 'jobs', null, '{}'],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,' +
      'attrs_schema_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, parent, slug, slug, schema, now, now);
  }
  for (const [id, cc, slug] of [
    ['city-cairo', 'EG', 'cairo'], ['city-riyadh', 'SA', 'riyadh'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  const old = now - 60 * DAY;
  const users = [
    ['seller-eg', 'EG'], ['buyer-eg', 'EG'], ['buyer-eg2', 'EG'],
    ['buyer-eg3', 'EG'], ['buyer-eg4', 'EG'], ['buyer-eg5', 'EG'],
    ['seller-sa', 'SA'], ['buyer-sa', 'SA'],
  ];
  users.forEach(([id, cc], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,' +
      'created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`, `+20100000020${i}`, old, old);
  });
  currentDb = db;
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'eg-1', country_code: 'EG', seller_id: 'seller-eg',
    category_id: 'cat-eg-cars', city_id: 'city-cairo',
    title: 'تويوتا كورولا 2020 للبيع', description: 'سيارة بحالة ممتازة',
    price_minor: 50000000, currency_code: 'EGP', price_type: 'fixed',
    status: 'active', attrs: { make: 'toyota', model: 'corolla', year: 2020 },
    view_count: 10, expires_at: now + DAY, created_at: now - DAY,
    availability_confirmed_at: null, boosted_until: null, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,' +
    'slug,title,description,title_norm,desc_norm,price_minor,currency_code,' +
    'price_type,status,attrs_json,view_count,boosted_until,sort_at,' +
    'published_at,expires_at,created_at,updated_at,' +
    'availability_confirmed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.id, row.title, row.description, normalizeArabic(row.title),
    normalizeArabic(row.description), row.price_minor, row.currency_code,
    row.price_type, row.status, JSON.stringify(row.attrs), row.view_count,
    row.boosted_until, row.created_at, row.created_at, row.expires_at,
    row.created_at, row.created_at, row.availability_confirmed_at,
  );
  return row;
}
const seedSa = (db, over = {}) => seedListing(db, {
  id: 'sa-1', country_code: 'SA', seller_id: 'seller-sa',
  category_id: 'cat-sa-cars', city_id: 'city-riyadh',
  currency_code: 'SAR', ...over,
});

// --- pure logic --------------------------------------------------------------

test('pure: quality, position, vote gates, drop/moving/odometer/reconfirm', () => {
  const empty = qualityScore({}, []);
  assert.equal(empty.score, 0);
  assert.ok(empty.tips.includes('choose_category'));
  const full = qualityScore({
    title: 'تويوتا كورولا موديل 2020 بحالة ممتازة',
    description: Array.from({length:40},(_,i)=>`تفصيل${i}`).join(' '), price: 500000,
    category: 'cars',
    custom_fields: { make: 'toyota', year: 2020, condition: 'used' },
    images: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg'],
    city_id: 'city-cairo', district_id: 'd1',
  }, [
    { key: 'make', type: 'select', required: true,
      options: [{ key: 'toyota' }] },
    { key: 'year', type: 'number', prominence: 'primary' },
    { key: 'condition', type: 'select', options: [{ key: 'used' }] },
  ]);
  assert.equal(full.score, 100);
  assert.equal(full.grade, 'excellent');

  assert.equal(computePricePosition(10000, [1, 2, 3], 'x'), null);
  const pos = computePricePosition(50000,
    [10000, 20000, 30000, 40000, 50000, 60000, 70000, 80000], 'x');
  assert.equal(pos.percentile, 56.3);
  assert.equal(pos.band, 'fair');
  assert.equal(pos.samples, 8);

  const gated = priceVoteAggregate(
    [{ user_id: 'a', vote: 'fair', weight: 1, price_at_vote_minor: 100 }],
    100);
  assert.equal(gated.available, false);
  assert.equal(gated.fair_pct, undefined, 'no counts below the gate');

  assert.equal(validatePriceDropInput(
    { pct: 10, interval_days: 7, floor_price: 400 }, 50000).ok, true);
  assert.equal(validatePriceDropInput(
    { pct: 10, interval_days: 7, floor_price: 500 }, 50000).ok, false);
  assert.equal(validatePriceDropInput(
    { pct: 10.5, interval_days: 7, floor_price: 400 }, 50000).ok, false);

  const now = Date.now();
  const label = movingLabel(
    { started_at: now - DAY, deadline: now + DAY, max_discount_pct: 20 },
    10000, now);
  assert.equal(label.current_discount_pct, 10);
  assert.equal(label.effective_price, 90);

  const anomalies = odometerAnomalies([
    { date: '2026-01-01', odometer_km: 50000, kind: 'service' },
    { date: '2026-02-01', odometer_km: 40000, kind: 'service' },
  ]);
  assert.equal(anomalies.warnings[0].code, 'odometer_decreased');

  assert.equal(reconfirmDue({
    status: 'active', deleted_at: null, expires_at: now + DAY,
    availability_confirmed_at: now - 20 * DAY, created_at: now - 20 * DAY,
  }, now).reason, 'stale_confirmation');
  assert.equal(reconfirmDue({
    status: 'active', deleted_at: null, expires_at: now + 30 * DAY,
    availability_confirmed_at: now - DAY, created_at: now - DAY,
  }, now).due, false);
});

// --- guest gates + public surfaces -------------------------------------------

test('guest gates 401; trending/position/vote reads are public + isolated', async () => {
  const db = makeDb();
  seedListing(db, { id: 'eg-hot', view_count: 99 });
  seedListing(db, { id: 'eg-cold', view_count: 1 });
  seedSa(db, { id: 'sa-hot', view_count: 1000 });
  for (const [method, path] of [
    ['POST', '/api/listings/quality-score'],
    ['GET', '/api/listings/reconfirm-due'],
    ['POST', '/api/listings/eg-hot/shares'],
    ['POST', '/api/listings/eg-hot/price-vote'],
    ['POST', '/api/listings/eg-hot/translate'],
    ['POST', '/api/listings/eg-hot/reserve-request'],
    ['PUT', '/api/listings/eg-hot/moving-mode'],
  ]) {
    const res = await call(db, path, { method });
    assert.equal(res.status, 401, `${method} ${path}`);
    assert.equal((await res.json()).code, 'auth_required');
  }
  // Earned-coin boost is owned by phase5-coins, not group B: the
  // group B dispatcher passes it through (index-level guest 401 and
  // spend contract are pinned in referral-coins-20261230.test.mjs).
  for (const [method, path] of [
    ['GET', '/api/listings/eg-hot/boost/quote'],
    ['POST', '/api/listings/eg-hot/boost'],
    ['DELETE', '/api/listings/eg-hot/boost'],
  ]) {
    assert.equal(await call(db, path, { method }), null,
      `${method} ${path}`);
  }
  let res = await call(db, '/api/listings/trending?country=EG');
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-hot', 'eg-cold']);
  assert.equal(body.country_code, 'EG');
  res = await call(db, '/api/listings/trending?country=SA');
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['sa-hot']);
  res = await call(db, '/api/listings/trending?country=EG&limit=abc');
  assert.equal(res.status, 422);
  // foreign listing: position is an honest null, vote read is 404
  res = await call(db, '/api/listings/sa-hot/price-position?country=EG');
  assert.deepEqual(await res.json(), { position: null });
  res = await call(db, '/api/listings/sa-hot/price-vote?country=EG');
  assert.equal(res.status, 404);
  res = await call(db, '/api/listings/eg-hot/price-vote?country=EG');
  body = await res.json();
  assert.equal(body.available, false);
  assert.equal(body.fair_pct, undefined);
});

// --- quality / reconfirm / confirm -------------------------------------------

test('quality-score route: category validation, switch 409, malformed 422', async () => {
  const db = makeDb();
  let res = await call(db, '/api/listings/quality-score',
    await jsonInit('POST', 'seller-eg', 'EG', {
      title: 'تويوتا كورولا 2020 بحالة ممتازة للبيع',
      description: Array.from({length:60},(_,i)=>`بند${i}`).join(' '), price: 500000, category: 'cars',
      subcategory: 'sedan',
      custom_fields: { make: 'toyota', year: 2020, condition: 'used' },
      images: ['a.jpg', 'b.jpg', 'c.jpg'], city_id: 'city-cairo',
    }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.score >= 70, `score ${body.score}`);
  assert.equal(body.country_code, 'EG');
  res = await call(db, '/api/listings/quality-score',
    await jsonInit('POST', 'seller-eg', 'EG', { category: 'nope' }));
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/quality-score',
    await jsonInit('POST', 'seller-eg', 'EG',
      { category: 'cars', subcategory: 'nope' }));
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/quality-score',
    await jsonInit('POST', 'seller-eg', 'EG', { price: true }));
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/quality-score',
    await jsonInit('POST', 'seller-eg', 'EG', { country_code: 'SA' }));
  assert.equal(res.status, 409);
});

test('reconfirm-due, confirm-availability, reconfirm sold + isolation', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, {
    id: 'eg-stale', created_at: now - 20 * DAY,
    expires_at: now + 30 * DAY,
    availability_confirmed_at: now - 20 * DAY,
  });
  seedListing(db, {
    id: 'eg-fresh', availability_confirmed_at: now - DAY,
    expires_at: now + 30 * DAY,
  });
  seedSa(db, {
    id: 'sa-stale', created_at: now - 20 * DAY,
    expires_at: now + 30 * DAY,
    availability_confirmed_at: now - 20 * DAY,
  });
  let res = await call(db, '/api/listings/reconfirm-due',
    await jsonInit('GET', 'seller-eg', 'EG'));
  let body = await res.json();
  assert.equal(body.total, 1);
  assert.deepEqual(body.items.map((i) => i.id), ['eg-stale']);
  assert.equal(body.items[0].reason, 'stale_confirmation');
  // foreign / non-owner confirm is 404, never a leak
  res = await call(db, '/api/listings/sa-stale/confirm-availability',
    await jsonInit('POST', 'seller-eg', 'EG'));
  assert.equal(res.status, 404);
  res = await call(db, '/api/listings/eg-stale/confirm-availability',
    await jsonInit('POST', 'buyer-eg', 'EG'));
  assert.equal(res.status, 404);
  res = await call(db, '/api/listings/eg-stale/confirm-availability',
    await jsonInit('POST', 'seller-eg', 'EG'));
  assert.equal(res.status, 200);
  res = await call(db, '/api/listings/reconfirm-due',
    await jsonInit('GET', 'seller-eg', 'EG'));
  assert.equal((await res.json()).total, 0);
  // reconfirm sold is idempotent; bad action rejected
  res = await call(db, '/api/listings/eg-fresh/reconfirm',
    await jsonInit('POST', 'seller-eg', 'EG', { action: 'maybe' }));
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/eg-fresh/reconfirm',
    await jsonInit('POST', 'seller-eg', 'EG', { action: 'sold' }));
  assert.equal((await res.json()).action, 'sold');
  res = await call(db, '/api/listings/eg-fresh/reconfirm',
    await jsonInit('POST', 'seller-eg', 'EG', { action: 'sold' }));
  assert.equal((await res.json()).already_sold, true);
});

// --- shares / boost ------------------------------------------------------------

test('shares dedupe; boost needs earned coins, no free grant', async () => {
  const db = makeDb();
  seedListing(db);
  seedSa(db);
  let res = await call(db, '/api/listings/eg-1/shares',
    await jsonInit('POST', 'buyer-eg', 'EG',
      { client_share_id: 'share-123456', channel: 'WhatsApp' }));
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.share.channel, 'whatsapp');
  assert.ok(body.url.includes(body.share.id));
  res = await call(db, '/api/listings/eg-1/shares',
    await jsonInit('POST', 'buyer-eg', 'EG',
      { client_share_id: 'share-123456', channel: 'whatsapp' }));
  body = await res.json();
  assert.equal(body.duplicate, true);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM listing_shares').get().n, 1);
  res = await call(db, '/api/listings/sa-1/shares',
    await jsonInit('POST', 'buyer-eg', 'EG',
      { client_share_id: 'share-999999' }));
  assert.equal(res.status, 404, 'foreign listing share');
  res = await call(db, '/api/listings/eg-1/shares',
    await jsonInit('POST', 'buyer-eg', 'EG', { client_share_id: 'x' }));
  assert.equal(res.status, 422);

  // Boost verbs pass through group B to phase5-coins (quote/spend/
  // cancel contract pinned in referral-coins-20261230.test.mjs);
  // group B itself never grants a boost.
  for (const [method, path, user, cc] of [
    ['GET', '/api/listings/eg-1/boost/quote', 'seller-eg', 'EG'],
    ['POST', '/api/listings/eg-1/boost', 'seller-eg', 'EG'],
    ['DELETE', '/api/listings/eg-1/boost', 'seller-eg', 'EG'],
    ['DELETE', '/api/listings/sa-1/boost', 'seller-eg', 'EG'],
  ]) {
    assert.equal(await call(db, path,
      await jsonInit(method, user, cc,
        method === 'POST' ? { idempotency_key: 'groupb-boost-1' }
          : undefined)), null, `${method} ${path}`);
  }
  assert.equal(
    db.prepare('SELECT boosted_until FROM listings WHERE id=?')
      .get('eg-1').boosted_until, null, 'no boost granted');
});

// --- car timeline / moving / possession ---------------------------------------

test('car timeline merge+dedupe+warnings; moving mode; possession flow', async () => {
  const db = makeDb();
  seedListing(db);
  seedListing(db, { id: 'eg-2', created_at: Date.now() - 2 * DAY });
  seedSa(db);
  let res = await call(db, '/api/listings/eg-1/car-timeline',
    await jsonInit('PUT', 'seller-eg', 'EG', { entries: [
      { date: '2025-01-01', odometer_km: 50000, kind: 'service' },
      { date: '2025-06-01', odometer_km: 45000, kind: 'inspection' },
    ] }));
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.warnings[0].code, 'odometer_decreased');
  res = await call(db, '/api/listings/eg-1/car-timeline',
    await jsonInit('PUT', 'seller-eg', 'EG', { entries: [
      { date: '2025-01-01', odometer_km: 50000, kind: 'service' },
    ] }));
  body = await res.json();
  assert.equal(body.entries.length, 2, 'duplicate entry deduped');
  res = await call(db, '/api/listings/eg-1/car-timeline',
    await jsonInit('PUT', 'seller-eg', 'EG',
      { entries: [{ date: 'junk', odometer_km: -5 }] }));
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/eg-1/car-timeline',
    await jsonInit('GET', 'buyer-eg', 'EG'));
  body = await res.json();
  assert.equal(body.history_basis, 'this_platform_only');
  assert.deepEqual(
    body.relist_history.map((h) => h.listing_id).sort(), ['eg-1', 'eg-2']);
  res = await call(db, '/api/listings/sa-1/car-timeline',
    await jsonInit('GET', 'buyer-eg', 'EG'));
  assert.equal(res.status, 404);

  const deadline = new Date(Date.now() + 10 * DAY).toISOString();
  res = await call(db, '/api/listings/eg-1/moving-mode',
    await jsonInit('PUT', 'seller-eg', 'EG',
      { deadline, max_discount_pct: 20 }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).label.mode, 'leaving_moving');
  res = await call(db, '/api/listings/eg-1/moving-mode',
    await jsonInit('GET', 'buyer-eg', 'EG'));
  assert.ok((await res.json()).label);
  res = await call(db, '/api/listings/eg-1/moving-mode',
    await jsonInit('PUT', 'seller-eg', 'EG',
      { deadline: new Date(Date.now() - DAY).toISOString(),
        max_discount_pct: 20 }));
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/eg-1/moving-mode',
    await jsonInit('DELETE', 'buyer-eg', 'EG'));
  assert.equal(res.status, 404, 'non-owner delete');
  res = await call(db, '/api/listings/eg-1/moving-mode',
    await jsonInit('DELETE', 'seller-eg', 'EG'));
  assert.equal(res.status, 200);
  res = await call(db, '/api/listings/eg-1/moving-mode',
    await jsonInit('DELETE', 'seller-eg', 'EG'));
  assert.equal(res.status, 404);

  res = await call(db, '/api/listings/eg-1/possession-challenge',
    await jsonInit('POST', 'seller-eg', 'EG'));
  body = await res.json();
  assert.match(body.code, /^[A-Z0-9]{6}$/);
  const stored = db.prepare(
    'SELECT code_hash FROM listing_possession WHERE listing_id=?')
    .get('eg-1');
  assert.notEqual(stored.code_hash, body.code, 'only the hash is stored');
  res = await call(db, '/api/listings/eg-1/possession-challenge/complete',
    await jsonInit('POST', 'seller-eg', 'EG',
      { code: 'ZZZZZZ', photo_url: 'https://example.invalid/p.jpg' }));
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/eg-1/possession-challenge/complete',
    await jsonInit('POST', 'seller-eg', 'EG',
      { code: body.code, photo_url: 'javascript:alert(1)' }));
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/eg-1/possession-challenge/complete',
    await jsonInit('POST', 'seller-eg', 'EG',
      { code: body.code, photo_url: 'https://example.invalid/p.jpg' }));
  body = await res.json();
  assert.equal(body.possession.status, 'fresh');
  assert.equal(body.possession.platform_ocr_verified, false);
  res = await call(db, '/api/listings/eg-1/possession-challenge',
    await jsonInit('DELETE', 'seller-eg', 'EG'));
  assert.equal((await res.json()).possession, null);
});

// --- price drop / position / votes ----------------------------------------------

test('price-drop lifecycle, floor owner-only; price position sample', async () => {
  const db = makeDb();
  seedListing(db);
  let res = await call(db, '/api/listings/eg-1/price-drop-schedule',
    await jsonInit('PUT', 'seller-eg', 'EG',
      { pct: 10, interval_days: 7, floor_price: 400000 }));
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.floor_price, 400000);
  assert.equal(body.label.active, true);
  res = await call(db, '/api/listings/eg-1/price-drop-schedule',
    await jsonInit('GET', 'buyer-eg', 'EG'));
  body = await res.json();
  assert.equal(body.is_owner, false);
  assert.equal(body.schedule.floor_price, undefined, 'floor never leaks');
  assert.equal(body.schedule.pct, 10);
  res = await call(db, '/api/listings/eg-1/price-drop-schedule/pause',
    await jsonInit('POST', 'seller-eg', 'EG'));
  assert.equal((await res.json()).status, 'paused');
  res = await call(db, '/api/listings/eg-1/price-drop-schedule/pause',
    await jsonInit('POST', 'seller-eg', 'EG'));
  assert.equal(res.status, 409);
  res = await call(db, '/api/listings/eg-1/price-drop-schedule/resume',
    await jsonInit('POST', 'seller-eg', 'EG'));
  assert.equal((await res.json()).status, 'active');
  res = await call(db, '/api/listings/eg-1/price-drop-schedule',
    await jsonInit('PUT', 'seller-eg', 'EG',
      { pct: 10, interval_days: 7, floor_price: 500000 }));
  assert.equal(res.status, 422, 'floor must be below current price');
  res = await call(db, '/api/listings/eg-1/price-drop-schedule',
    await jsonInit('DELETE', 'seller-eg', 'EG'));
  assert.equal((await res.json()).cancelled, 1);
  res = await call(db, '/api/listings/eg-1/price-drop-schedule',
    await jsonInit('DELETE', 'seller-eg', 'EG'));
  assert.equal((await res.json()).cancelled, 0, 'idempotent delete');

  for (let i = 0; i < 8; i += 1) {
    seedListing(db, {
      id: `eg-comp-${i}`, seller_id: 'buyer-eg',
      price_minor: (i + 1) * 10000000,
    });
  }
  res = await call(db, '/api/listings/eg-1/price-position?country=EG');
  body = await res.json();
  assert.equal(body.position.samples, 8);
  assert.equal(body.position.scope, 'city_subcategory');
  assert.equal(body.position.price, 500000);
});

test('price votes: gate, dedupe/change, own 403, mine, delete', async () => {
  const db = makeDb();
  seedListing(db);
  let res = await call(db, '/api/listings/eg-1/price-vote',
    await jsonInit('POST', 'seller-eg', 'EG', { vote: 'fair' }));
  assert.equal(res.status, 403, 'own listing');
  res = await call(db, '/api/listings/eg-1/price-vote',
    await jsonInit('POST', 'buyer-eg', 'EG', { vote: 'cheap' }));
  assert.equal(res.status, 422);
  const voters = ['buyer-eg', 'buyer-eg2', 'buyer-eg3', 'buyer-eg4'];
  for (const voter of voters) {
    res = await call(db, '/api/listings/eg-1/price-vote',
      await jsonInit('POST', voter, 'EG', { vote: 'fair' }));
    assert.equal((await res.json()).available, false);
  }
  res = await call(db, '/api/listings/eg-1/price-vote',
    await jsonInit('POST', 'buyer-eg5', 'EG', { vote: 'expensive' }));
  let body = await res.json();
  assert.equal(body.available, true);
  assert.equal(body.distinct_voters, 5);
  assert.equal(body.fair_pct, 80);
  assert.equal(body.my_vote, 'expensive');
  // changing a vote updates the one row, never a second
  res = await call(db, '/api/listings/eg-1/price-vote',
    await jsonInit('POST', 'buyer-eg5', 'EG', { vote: 'fair' }));
  body = await res.json();
  assert.equal(body.fair_pct, 100);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM price_votes').get().n, 5);
  res = await call(db, '/api/listings/eg-1/price-vote/mine',
    await jsonInit('GET', 'buyer-eg5', 'EG'));
  assert.equal((await res.json()).my_vote, 'fair');
  res = await call(db, '/api/listings/eg-1/price-vote',
    await jsonInit('DELETE', 'buyer-eg5', 'EG'));
  body = await res.json();
  assert.equal(body.my_vote, null);
  assert.equal(body.available, false, 'back below the gate');
  res = await call(db, '/api/listings/eg-1/price-vote',
    await jsonInit('POST', 'buyer-sa', 'SA', { vote: 'fair' }));
  assert.equal(res.status, 404, 'foreign voter');
});

// --- reserve / trade-in / translate ----------------------------------------------

test('reserve + trade-in intent records; translate 501/cache/provider', async () => {
  const db = makeDb();
  seedListing(db);
  seedSa(db);
  let res = await call(db, '/api/listings/eg-1/reserve-request',
    await jsonInit('POST', 'seller-eg', 'EG', { hold_hours: 24 }));
  assert.equal(res.status, 422, 'own listing');
  res = await call(db, '/api/listings/eg-1/reserve-request',
    await jsonInit('POST', 'buyer-eg', 'EG',
      { hold_hours: 999, message: 'x' }));
  assert.equal(res.status, 422);
  res = await call(db, '/api/listings/eg-1/reserve-request',
    await jsonInit('POST', 'buyer-eg', 'EG',
      { hold_hours: 48, message: 'كلمني على 01001234567' }));
  assert.equal(res.status, 201);
  let body = await res.json();
  assert.equal(body.status, 'requested');
  assert.ok(!body.message.includes('01001234567'), 'contact masked');
  res = await call(db, '/api/listings/eg-1/reserve-request',
    await jsonInit('POST', 'buyer-eg', 'EG', { hold_hours: 48 }));
  assert.equal(res.status, 409, 'duplicate open request');
  res = await call(db, '/api/listings/sa-1/reserve-request',
    await jsonInit('POST', 'buyer-eg', 'EG', { hold_hours: 48 }));
  assert.equal(res.status, 404);

  res = await call(db, '/api/listings/eg-1/trade-in',
    await jsonInit('POST', 'seller-eg', 'EG',
      { trade_in_value: 200000, trade_in_title: 'هيونداي إلنترا' }));
  assert.equal(res.status, 400, 'own listing');
  res = await call(db, '/api/listings/eg-1/trade-in',
    await jsonInit('POST', 'buyer-eg', 'EG',
      { trade_in_value: 200000, trade_in_title: 'هيونداي إلنترا 2018' }));
  assert.equal(res.status, 201);
  body = await res.json();
  assert.equal(body.estimated_difference, 300000);
  assert.equal(body.status, 'pending');

  res = await call(db, '/api/listings/eg-1/translate',
    await jsonInit('POST', 'buyer-eg', 'EG', { target_lang: 'zz' }));
  assert.equal(res.status, 400);
  res = await call(db, '/api/listings/sa-1/translate',
    await jsonInit('POST', 'buyer-eg', 'EG', { target_lang: 'en' }));
  assert.equal(res.status, 404);
  res = await call(db, '/api/listings/eg-1/translate',
    await jsonInit('POST', 'buyer-eg', 'EG', { target_lang: 'en' }));
  assert.equal(res.status, 501, 'no provider configured');

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'Toyota Corolla for sale' }] } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    res = await call(db, '/api/listings/eg-1/translate',
      await jsonInit('POST', 'buyer-eg', 'EG', { target_lang: 'en' }),
      { GEMINI_API_KEY: 'test-key' });
    body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.text, 'Toyota Corolla for sale');
    assert.equal(body.cached, false);
    res = await call(db, '/api/listings/eg-1/translate',
      await jsonInit('POST', 'buyer-eg', 'EG', { target_lang: 'en' }),
      { GEMINI_API_KEY: 'test-key' });
    assert.equal((await res.json()).cached, true);
    assert.equal(fetchCalls, 1, 'second call served from cache');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('index wiring: group B routes reachable, unknown stays 404', async () => {
  const db = makeDb();
  seedListing(db);
  const env = envWith(db);
  let res = await handleRequest(
    req('/api/listings/trending?country=EG'), env);
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/listings/quality-score',
    { method: 'POST' }), env);
  assert.equal(res.status, 401);
  res = await handleRequest(
    req('/api/listings/eg-1/price-position?country=EG'), env);
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/listings/eg-1/nope'), env);
  assert.equal(res.status, 404);
});
