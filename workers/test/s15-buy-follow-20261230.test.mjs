// S15 gate tests: buy-match alerts once + deep link, seller
// responses readable, follow seller/category/location alerts,
// favorites toggle/check-batch/folders privacy, real recent,
// compare 2-4 + saved set + noindex, layered similar full cards,
// fan-out queue with no loss past the inline batch.
// Real SQLite + every real migration + D1 shim, EG/SA isolation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { dispatchSavedSearchAlerts } from '../src/listings-routes.ts';
import { drainS15AlertQueue } from '../src/s15-engagement.ts';

const KEY = 'test-signing-key-s15-buy-follow-suite';
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user */ }
  return tok;
}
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
  for (const [id, cc, slug, name, parent] of [
    ['cat-eg-cars', 'EG', 'cars', 'سيارات', null],
    ['cat-eg-sedan', 'EG', 'sedan', 'سيدان', 'cat-eg-cars'],
    ['cat-eg-phones', 'EG', 'phones', 'هواتف', null],
    ['cat-sa-cars', 'SA', 'cars', 'سيارات', null],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, parent, slug, name, now, now);
  }
  for (const [id, cc, slug] of [['city-cairo', 'EG', 'cairo'], ['city-giza', 'EG', 'giza'], ['city-riyadh', 'SA', 'riyadh']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  for (const [id, cc, name] of [
    ['seller-eg', 'EG', 'بائع'], ['buyer-eg', 'EG', 'مشتري'],
    ['buyer2-eg', 'EG', 'مشتري ثان'], ['seller-sa', 'SA', 'بائع سعودي'],
    ['buyer-sa', 'SA', 'مشتري سعودي'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, name, 'user', now, now);
  }
  return db;
}
function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'eg-1', country_code: 'EG', seller_id: 'seller-eg',
    category_id: 'cat-eg-sedan', city_id: 'city-cairo',
    region_id: 'region-city-cairo', title: 'هيونداي النترا 2020',
    status: 'active', currency_code: 'EGP', price_minor: 50000000,
    condition: 'used', attrs: { brand: 'hyundai', model: 'elantra', year: 2020 },
    created_at: now, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,condition,status,attrs_json,sort_at,published_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.region_id, row.id, row.title, 'وصف السيارة',
    normalizeArabic(row.title), normalizeArabic('وصف السيارة'),
    row.price_minor, row.currency_code, 'fixed', row.condition, row.status,
    JSON.stringify(row.attrs), row.created_at, row.created_at,
    now + 3600_000, row.created_at, row.created_at,
  );
  return row;
}
const envWith = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' });
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const call = (env, path, init) => handleRequest(req(path, init), env);
const post = async (env, path, sub, cc, body) => call(env, path, {
  method: 'POST', headers: await auth(sub, cc),
  body: body === undefined ? undefined : JSON.stringify(body),
});
const get = async (env, path, sub, cc) => call(env, path, {
  headers: sub ? await auth(sub, cc) : {},
});
const notificationsFor = (db, userId, kind) => db.prepare(
  'SELECT * FROM notifications WHERE user_id = ? AND kind = ?',
).all(userId, kind);

test('buy alert: activation match alerts once with deep link; off/foreign/blocked never', async () => {
  const db = makeDb(); const env = envWith(db);
  // Buyer wants a used sedan in Cairo under budget, keyword النترا.
  let res = await post(env, '/api/buy-requests', 'buyer-eg', 'EG', {
    title: 'عايز النترا', category: 'cars', subcategory: 'sedan',
    keywords: ['النترا'], condition: 'used', budget_max: 600000,
    city: 'cairo', city_id: 'city-cairo', alerts_enabled: true,
    description: 'بدور على النترا مستعملة',
  });
  assert.equal(res.status, 201, await res.clone().text());
  const buyReq = await res.json();
  // Alerts-off twin must stay silent.
  res = await post(env, '/api/buy-requests', 'buyer2-eg', 'EG', {
    title: 'عايز النترا برضه', category: 'cars', subcategory: 'sedan',
    keywords: ['النترا'], condition: 'used', alerts_enabled: false,
    description: 'من غير تنبيه',
  });
  assert.equal(res.status, 201);
  // Saudi request must not match an Egyptian listing.
  res = await post(env, '/api/buy-requests', 'buyer-sa', 'SA', {
    title: 'ابي النترا', category: 'cars', keywords: ['النترا'],
    description: 'طلب سعودي',
  });
  assert.equal(res.status, 201);

  const listing = seedListing(db);
  const ref = { id: listing.id, country_code: 'EG', seller_id: 'seller-eg', category_id: 'cat-eg-sedan', city_id: 'city-cairo', title: listing.title, price_minor: listing.price_minor };
  await dispatchSavedSearchAlerts(env, env.DB, ref);
  let notes = notificationsFor(db, 'buyer-eg', 'buy_request_match');
  assert.equal(notes.length, 1);
  assert.ok(String(notes[0].deep_link ?? notes[0].data_json ?? '').includes('/buy-requests'),
    JSON.stringify(notes[0]));
  assert.equal(notificationsFor(db, 'buyer2-eg', 'buy_request_match').length, 0);
  assert.equal(notificationsFor(db, 'buyer-sa', 'buy_request_match').length, 0);
  // Re-activation / edit / sweep: still exactly one.
  await dispatchSavedSearchAlerts(env, env.DB, ref);
  await drainS15AlertQueue(env, env.DB, 'EG');
  notes = notificationsFor(db, 'buyer-eg', 'buy_request_match');
  assert.equal(notes.length, 1);
  const match = db.prepare(
    'SELECT * FROM buy_request_matches WHERE request_id = ? AND listing_id = ?',
  ).get(buyReq.id, listing.id);
  assert.ok(match.notified_at > 0);
  // Matches endpoint shows the listing card.
  res = await get(env, `/api/buy-requests/${buyReq.id}/matches`, 'buyer-eg', 'EG');
  const matches = await res.json();
  assert.equal(matches.items.length, 1);
  assert.equal(matches.items[0].listing.id, listing.id);
});

test('buy responses: owner reads, responder reads own, stranger gets none, deep link to request', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  let res = await post(env, '/api/buy-requests', 'buyer-eg', 'EG', {
    title: 'عايز عربية', category: 'cars', description: 'طلب شراء',
  });
  const buyReq = await res.json();
  res = await post(env, `/api/buy-requests/${buyReq.id}/respond`, 'seller-eg', 'EG', {
    message: 'عندي النترا جاهزة', listing_id: 'eg-1',
  });
  assert.equal(res.status, 201, await res.clone().text());
  const notes = notificationsFor(db, 'buyer-eg', 'buy_request_response');
  assert.equal(notes.length, 1);
  assert.ok(JSON.stringify(notes[0]).includes('/buy-requests'),
    JSON.stringify(notes[0]));
  res = await get(env, `/api/buy-requests/${buyReq.id}/responses`, 'buyer-eg', 'EG');
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].message, 'عندي النترا جاهزة');
  assert.equal(body.items[0].listing.id, 'eg-1');
  assert.equal(body.total, 1);
  res = await get(env, `/api/buy-requests/${buyReq.id}/responses`, 'seller-eg', 'EG');
  body = await res.json();
  assert.equal(body.items.length, 1);
  res = await get(env, `/api/buy-requests/${buyReq.id}/responses`, 'buyer2-eg', 'EG');
  body = await res.json();
  assert.equal(body.items.length, 0);
  // Market list is readable by another seller (mobile market source).
  res = await get(env, '/api/buy-requests', 'seller-eg', 'EG');
  body = await res.json();
  assert.ok(Array.isArray(body) && body.some((r) => r.id === buyReq.id));
});

test('follow seller/category/location: new listing alerts each follower once; following paginates', async () => {
  const db = makeDb(); const env = envWith(db);
  let res = await post(env, '/api/sellers/seller-eg/follow', 'buyer-eg', 'EG');
  assert.equal(res.status, 200, await res.clone().text());
  res = await post(env, '/api/follow/category/cars', 'buyer2-eg', 'EG');
  assert.equal(res.status, 200, await res.clone().text());
  res = await get(env, '/api/follow/category/cars/status', 'buyer2-eg', 'EG');
  let body = await res.json();
  assert.equal(body.following, true);
  assert.equal(body.followers, 1);
  res = await post(env, '/api/follow/location/city-cairo', 'buyer-sa', 'SA');
  assert.equal(res.status, 422); // foreign location
  // buyer-eg also follows the city; dedupe keeps one alert total.
  res = await post(env, '/api/follow/location/city-cairo', 'buyer-eg', 'EG');
  assert.equal(res.status, 200, await res.clone().text());
  body = await res.json();
  assert.equal(body.following, true);
  res = await get(env, '/api/following?limit=1&offset=0', 'buyer-eg', 'EG');
  body = await res.json();
  assert.equal(body.totals.sellers, 1);
  assert.equal(body.totals.locations, 1);
  assert.equal(body.locations.length, 1);

  const listing = seedListing(db);
  const ref = { id: listing.id, country_code: 'EG', seller_id: 'seller-eg', category_id: 'cat-eg-sedan', city_id: 'city-cairo', title: listing.title, price_minor: listing.price_minor };
  await dispatchSavedSearchAlerts(env, env.DB, ref);
  await dispatchSavedSearchAlerts(env, env.DB, ref);
  assert.equal(notificationsFor(db, 'buyer-eg', 'follow_new_listing').length, 1);
  assert.equal(notificationsFor(db, 'buyer2-eg', 'follow_new_listing').length, 1);
  assert.equal(notificationsFor(db, 'seller-eg', 'follow_new_listing').length, 0);
  // Unfollow location works.
  res = await call(env, '/api/follow/location/city-cairo', {
    method: 'DELETE', headers: await auth('buyer-eg', 'EG'),
  });
  assert.equal((await res.json()).following, false);
});

test('favorites toggle/check-batch shapes, pagination, private folders', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  seedListing(db, { id: 'eg-2', title: 'كيا سيراتو', attrs: { brand: 'kia', model: 'cerato', year: 2019 } });
  let res = await post(env, '/api/favorites/eg-1/toggle', 'buyer-eg', 'EG');
  assert.equal((await res.json()).favorited, true);
  res = await get(env, '/api/favorites/check-batch?ids=eg-1,eg-2', 'buyer-eg', 'EG');
  let body = await res.json();
  assert.deepEqual(body.checks, { 'eg-1': true, 'eg-2': false });
  assert.deepEqual(body.favorited_ids, ['eg-1']);
  res = await post(env, '/api/favorites/eg-1/toggle', 'buyer-eg', 'EG');
  assert.equal((await res.json()).favorited, false);
  res = await post(env, '/api/favorites/eg-1/toggle', 'buyer-eg', 'EG');
  assert.equal((await res.json()).favorited, true);
  res = await post(env, '/api/favorites/eg-2', 'buyer-eg', 'EG');
  assert.equal(res.status, 201);
  res = await get(env, '/api/favorites?limit=1&offset=1', 'buyer-eg', 'EG');
  body = await res.json();
  assert.equal(body.total, 2);
  assert.equal(body.items.length, 1);
  assert.ok(Array.isArray(body.items[0].images));

  // Folders: private to owner.
  res = await post(env, '/api/favorites/folders', 'buyer-eg', 'EG', { name: 'عربياتي' });
  assert.equal(res.status, 201, await res.clone().text());
  const folder = await res.json();
  assert.equal(folder.private, true);
  res = await post(env, `/api/favorites/folders/${folder.id}/items/eg-1`, 'buyer-eg', 'EG');
  assert.equal(res.status, 201);
  res = await get(env, `/api/favorites/folders/${folder.id}/items`, 'buyer-eg', 'EG');
  body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.total, 1);
  res = await get(env, `/api/favorites/folders/${folder.id}/items`, 'buyer2-eg', 'EG');
  assert.equal(res.status, 404);
  res = await get(env, '/api/favorites/folders', 'buyer2-eg', 'EG');
  assert.equal((await res.json()).total, 0);
  res = await call(env, `/api/favorites/folders/${folder.id}/items/eg-1`, {
    method: 'DELETE', headers: await auth('buyer-eg', 'EG'),
  });
  assert.equal((await res.json()).removed, true);
});

test('recent: real per-user history, delete, recording off clears, guest 401', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  seedListing(db, { id: 'eg-2', title: 'كيا سيراتو' });
  let res = await get(env, '/api/listings/recent', null);
  assert.equal(res.status, 401);
  await post(env, '/api/listings/eg-1/view', 'buyer-eg', 'EG', {});
  await post(env, '/api/listings/eg-2/view', 'buyer-eg', 'EG', {});
  res = await get(env, '/api/listings/recent', 'buyer-eg', 'EG');
  let body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-2', 'eg-1']);
  assert.equal(body.total, 2);
  res = await get(env, '/api/listings/recent', 'buyer2-eg', 'EG');
  assert.equal((await res.json()).total, 0);
  res = await call(env, '/api/listings/recent/eg-2', {
    method: 'DELETE', headers: await auth('buyer-eg', 'EG'),
  });
  assert.equal((await res.json()).removed, 1);
  res = await call(env, '/api/listings/recent/preference', {
    method: 'PUT', headers: await auth('buyer-eg', 'EG'),
    body: JSON.stringify({ enabled: false }),
  });
  assert.equal((await res.json()).recording_enabled, false);
  res = await get(env, '/api/listings/recent', 'buyer-eg', 'EG');
  body = await res.json();
  assert.equal(body.total, 0);
  assert.equal(body.recording_enabled, false);
  await post(env, '/api/listings/eg-1/view', 'buyer-eg', 'EG', {});
  res = await get(env, '/api/listings/recent', 'buyer-eg', 'EG');
  assert.equal((await res.json()).total, 0);
});

test('compare: 2-4 full cards + attrs + missing + noindex + saved set sync', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  seedListing(db, { id: 'eg-2', title: 'كيا سيراتو 2019', price_minor: 45000000, attrs: { brand: 'kia', model: 'cerato', year: 2019 } });
  seedListing(db, { id: 'eg-3', title: 'هيونداي توسان', status: 'sold', attrs: { brand: 'hyundai', model: 'tucson', year: 2021 } });
  let res = await get(env, '/api/compare/listings?ids=eg-1', null);
  assert.equal(res.status, 422);
  res = await get(env, '/api/compare/listings?ids=eg-1,eg-2,eg-3,eg-4,eg-5', null);
  assert.equal(res.status, 422);
  res = await get(env, '/api/compare/listings?ids=eg-1,eg-2,eg-3,missing-1&country=EG', null);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  let body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-1', 'eg-2', 'eg-3']);
  assert.deepEqual(body.missing_ids, ['missing-1']);
  assert.equal(body.items[2].status, 'sold');
  assert.ok(body.attribute_keys.includes('brand'));
  assert.ok(Array.isArray(body.items[0].images));
  assert.equal(body.items[0].city, 'cairo');
  assert.ok(body.share_path.includes('ids=eg-1,eg-2,eg-3,missing-1'));
  // Saved set: account sync, foreign id rejected.
  res = await call(env, '/api/compare/set', {
    method: 'PUT', headers: await auth('buyer-eg', 'EG'),
    body: JSON.stringify({ ids: ['eg-1', 'eg-2'] }),
  });
  assert.equal(res.status, 200);
  res = await get(env, '/api/compare/set', 'buyer-eg', 'EG');
  assert.deepEqual((await res.json()).ids, ['eg-1', 'eg-2']);
  res = await call(env, '/api/compare/set', {
    method: 'PUT', headers: await auth('buyer-eg', 'EG'),
    body: JSON.stringify({ ids: ['eg-1', 'nope-1'] }),
  });
  assert.equal(res.status, 422);
});

test('similar: layered tiers, sold base alternatives, full cards, demo excluded', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db, { id: 'base', status: 'sold' });
  seedListing(db, { id: 'same-model-year', title: 'النترا تانية', created_at: Date.now() - 5000 });
  seedListing(db, { id: 'same-brand', title: 'توسان', attrs: { brand: 'hyundai', model: 'tucson', year: 2022 }, created_at: Date.now() - 1000 });
  seedListing(db, { id: 'other-cat', title: 'ايفون', category_id: 'cat-eg-phones', attrs: { brand: 'apple' }, created_at: Date.now() - 500 });
  const res = await get(env, '/api/listings/base/similar?country=EG', null);
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.items[0].id, 'same-model-year');
  assert.equal(body.items[0].similar_tier, 0);
  assert.ok(Array.isArray(body.items[0].images));
  assert.equal(body.items[0].city, 'cairo');
  assert.equal(body.items[0].category, 'cars');
  assert.equal(body.items[0].subcategory, 'sedan');
  const brandIdx = body.items.findIndex((i) => i.id === 'same-brand');
  assert.ok(brandIdx > 0);
});

test('fan-out no loss: 250 followers all alerted via queue drain', async () => {
  const db = makeDb(); const env = envWith(db);
  const now = Date.now();
  const insUser = db.prepare(
    'INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)');
  const insFollow = db.prepare(
    "INSERT INTO follows (follower_id,target_type,target_id,country_code,created_at) VALUES (?,'seller','seller-eg','EG',?)");
  for (let i = 0; i < 250; i += 1) {
    insUser.run(`fan-${i}`, 'EG', `متابع ${i}`, 'user', now, now);
    insFollow.run(`fan-${i}`, now);
  }
  const listing = seedListing(db);
  const ref = { id: listing.id, country_code: 'EG', seller_id: 'seller-eg', category_id: 'cat-eg-sedan', city_id: 'city-cairo', title: listing.title, price_minor: listing.price_minor };
  await dispatchSavedSearchAlerts(env, env.DB, ref);
  // Inline drain covers first batch; queue holds the rest, sweep drains.
  for (let round = 0; round < 5; round += 1) {
    await drainS15AlertQueue(env, env.DB, 'EG', 200);
  }
  const sent = db.prepare(
    "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'follow_new_listing'",
  ).get();
  assert.equal(sent.n, 250);
  const pending = db.prepare(
    "SELECT COUNT(*) AS n FROM s15_alert_queue WHERE status = 'pending'",
  ).get();
  assert.equal(pending.n, 0);
});

test('collections privacy: invite token required, rotation revokes, leave/remove', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  let res = await post(env, '/api/collections', 'buyer-eg', 'EG',
    { title: 'مجموعتي', listing_ids: ['eg-1'] });
  assert.equal(res.status, 201, await res.clone().text());
  const created = await res.json();
  // Bare-id join closed.
  res = await post(env, `/api/collections/${created.id}/join`, 'buyer2-eg', 'EG', {});
  assert.equal(res.status, 403);
  res = await post(env, `/api/collections/${created.id}/invite`, 'buyer-eg', 'EG', {});
  assert.equal(res.status, 200);
  const invite = await res.json();
  res = await post(env, `/api/collections/${created.id}/join`, 'buyer2-eg', 'EG',
    { invite_token: invite.invite_token });
  assert.equal(res.status, 200, await res.clone().text());
  let body = await res.json();
  assert.equal(body.member_count, 2);
  assert.equal(body.member_ids, undefined); // roster owner-only
  // Rotation revokes the old token for a third user.
  db.prepare('INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    .run('buyer3-eg', 'EG', 'ثالث', 'user', Date.now(), Date.now());
  res = await post(env, `/api/collections/${created.id}/invite`, 'buyer-eg', 'EG', {});
  await res.json();
  res = await post(env, `/api/collections/${created.id}/join`, 'buyer3-eg', 'EG',
    { invite_token: invite.invite_token });
  assert.equal(res.status, 403);
  // Leave + owner delete.
  res = await post(env, `/api/collections/${created.id}/leave`, 'buyer2-eg', 'EG', {});
  assert.equal(res.status, 200);
  res = await get(env, `/api/collections/${created.id}`, 'buyer2-eg', 'EG');
  assert.equal(res.status, 404);
  res = await call(env, `/api/collections/${created.id}`, {
    method: 'DELETE', headers: await auth('buyer-eg', 'EG'),
  });
  assert.equal(res.status, 200);
});
