// Phase 2 social slice gate tests: seller/category follows (desired-
// state idempotent, toggle legacy), following/followers lists,
// recommended 60/40 mix, story feed/create/delete/view, comment edit.
// Real SQLite + real migrations (0001..0007) + D1 shim, adversarial
// country isolation (foreign seller/category/listing/comment = 404 or
// legacy 422, feeds never mix countries), guest gates, malformed input.
// Most tests call handleSocialRoute directly; the last test proves the
// index.ts wiring order (social before engagement).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleSocialRoute } from '../src/social-routes.ts';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  isStoryAttrs, parseCategoryName, parseFeedLimit, parseFollowingParam,
  recommendedSplit, storyAttrs, validateCommentEditInput,
} from '../src/social.mjs';

const KEY = 'test-signing-key-phase2-social-social';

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
const call = (env, path, init) => handleSocialRoute(req(path, init), env, new URL(`https://api.invalid${path}`));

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
    '0004_phase2_listings.sql', '0005_phase2_engagement.sql',
    '0006_phase2_discovery.sql', '0007_phase2_social.sql', '0012_gap_review.sql', '0026_locations_completeness.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql', '0036_listing_detail_stamps.sql',
    '0037_listing_trust_snapshot.sql', '0011_phase2_groupc.sql', '0018_phase5_coins.sql',
    '0031_boost_rank_scale.sql', '0051_referral_coins.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, slug] of [
    ['cat-eg-vehicles', 'EG', 'vehicles'], ['cat-sa-vehicles', 'SA', 'vehicles'],
    ['cat-eg-home', 'EG', 'home'], ['cat-sa-only', 'SA', 'sa-only'],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
      id, cc, slug, slug, now, now);
  }
  for (const [id, cc, slug] of [['city-cairo', 'EG', 'cairo'], ['city-riyadh', 'SA', 'riyadh']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  for (const [id, cc, name, status] of [
    ['u-eg', 'EG', 'بائع مصري', 'active'],
    ['u-eg2', 'EG', 'مشتري مصري', 'active'],
    ['u-eg3', 'EG', 'مشتري ثان', 'active'],
    ['u-eg-banned', 'EG', 'محظور', 'banned'],
    ['u-sa', 'SA', 'بائع سعودي', 'active'],
    ['u-sa2', 'SA', 'مشتري سعودي', 'active'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, name, status, now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'eg-1', country_code: 'EG', seller_id: 'u-eg',
    category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
    title: 'موتوسيكل هوندا للبيع', status: 'active', currency_code: 'EGP',
    attrs: {}, view_count: 0, created_at: now, expires_at: now + 3600_000, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,view_count,' +
    'sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id, row.id,
    row.title, 'وصف', normalizeArabic(row.title), 'وصف', 100000, row.currency_code,
    'fixed', row.status, JSON.stringify(row.attrs), row.view_count,
    row.created_at, row.created_at, row.expires_at, row.created_at, row.created_at,
  );
  return row;
}

const envWith = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' });
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const post = (env, path, headers, body) => call(env, path, {
  method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
});

// --- pure logic -------------------------------------------------------------

test('pure: following param, feed limit clamp, split, category, story, edit', () => {
  assert.equal(parseFollowingParam(null), null);
  assert.equal(parseFollowingParam('true'), true);
  assert.equal(parseFollowingParam('0'), false);
  assert.equal(parseFollowingParam('yes'), 'invalid');
  assert.equal(parseFeedLimit(null), 20);
  assert.equal(parseFeedLimit('100'), 20);
  assert.equal(parseFeedLimit('0'), 1);
  assert.equal(parseFeedLimit('abc'), null);
  assert.deepEqual(recommendedSplit(20, true), { category: 12, trending: 8 });
  assert.deepEqual(recommendedSplit(20, false), { category: 0, trending: 20 });
  assert.equal(parseCategoryName('Vehicles'), 'vehicles');
  assert.equal(parseCategoryName('a/b'), null);
  assert.equal(isStoryAttrs({ listing_format: 'story' }), true);
  assert.equal(isStoryAttrs({ is_story: true }), true);
  assert.equal(isStoryAttrs({ listing_format: 'standard', is_story: true }), false);
  assert.deepEqual(storyAttrs({ listing_format: 'standard', x: 1 }),
    { x: 1, listing_format: 'story' });
  assert.equal(validateCommentEditInput({ body: 'تمام' }).ok, true);
  assert.equal(validateCommentEditInput({ text: 'تمام' }).value.body, 'تمام');
  assert.equal(validateCommentEditInput({ body: 'أ', text: 'ب' }).ok, false);
  assert.equal(validateCommentEditInput({ body: '  ' }).ok, false);
  assert.equal(validateCommentEditInput({ body: 'كلمني 01001234567' }).value.moderation_state, 'pending');
});

// --- seller follow ----------------------------------------------------------

test('follow: guest 401, desired-state idempotent, toggle, self 400, status', async () => {
  const db = makeDb();
  const env = envWith(db);
  let res = await post(env, '/api/sellers/u-eg/follow', { 'content-type': 'application/json' });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).action, 'personal');
  const h = await auth('u-eg2', 'EG');
  res = await post(env, '/api/sellers/u-eg2/follow', h);
  assert.equal(res.status, 400); // self
  res = await post(env, '/api/sellers/u-eg/follow?following=yes', h);
  assert.equal(res.status, 400); // malformed never toggles
  res = await post(env, '/api/sellers/u-eg/follow?following=true', h);
  let body = await res.json();
  assert.deepEqual([body.following, body.country_code, body.followers], [true, 'EG', 1]);
  res = await post(env, '/api/sellers/u-eg/follow?following=true', h);
  body = await res.json();
  assert.equal(body.following, true);
  assert.equal(body.followers, 1); // dedupe: still one row
  assert.equal(db.prepare('SELECT COUNT(*) n FROM follows').get().n, 1);
  res = await call(env, '/api/sellers/u-eg/follow-status', { headers: h });
  assert.equal((await res.json()).following, true);
  // bare POST = legacy toggle off, then toggle on
  res = await post(env, '/api/sellers/u-eg/follow', h);
  assert.equal((await res.json()).following, false);
  res = await post(env, '/api/sellers/u-eg/follow', h);
  assert.equal((await res.json()).following, true);
  // DELETE unfollow + idempotent repeat
  res = await call(env, '/api/sellers/u-eg/follow', { method: 'DELETE', headers: h });
  assert.equal((await res.json()).removed, true);
  res = await call(env, '/api/sellers/u-eg/follow', { method: 'DELETE', headers: h });
  body = await res.json();
  assert.deepEqual([res.status, body.following, body.removed], [200, false, false]);
  res = await call(env, '/api/sellers/u-eg2/follow-status', { headers: h });
  body = await res.json();
  assert.deepEqual([body.following, body.exists, body.self], [false, true, true]);
});

test('follow isolation: foreign/banned/blocked seller, explicit switch 409', async () => {
  const db = makeDb();
  const env = envWith(db);
  const h = await auth('u-eg2', 'EG');
  let res = await post(env, '/api/sellers/u-sa/follow?following=true', h);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'seller_not_found');
  res = await post(env, '/api/sellers/u-eg-banned/follow?following=true', h);
  assert.equal(res.status, 404);
  res = await call(env, '/api/sellers/u-sa/follow-status', { headers: h });
  let body = await res.json();
  assert.deepEqual([body.following, body.exists], [false, false]);
  res = await call(env, '/api/sellers/u-sa/follow', { method: 'DELETE', headers: h });
  assert.equal(res.status, 404); // foreign id, no row
  res = await post(env, '/api/sellers/u-eg/follow?country=SA', h);
  assert.equal(res.status, 409);
  // block either direction refuses follow; unfollow still works after block
  await post(env, '/api/sellers/u-eg/follow?following=true', h);
  db.prepare('INSERT INTO blocks VALUES (?,?,?,?,?)')
    .run('u-eg', 'u-eg2', 'EG', null, Date.now());
  const h3 = await auth('u-eg3', 'EG');
  db.prepare('INSERT INTO blocks VALUES (?,?,?,?,?)')
    .run('u-eg3', 'u-eg', 'EG', null, Date.now());
  res = await post(env, '/api/sellers/u-eg/follow?following=true', h3);
  assert.equal(res.status, 403);
  res = await call(env, '/api/sellers/u-eg/follow-status', { headers: h });
  assert.equal((await res.json()).exists, false); // blocked: no live claim
  res = await call(env, '/api/sellers/u-eg/follow', { method: 'DELETE', headers: h });
  assert.equal((await res.json()).removed, true);
  // DB trigger: cross-country follow row cannot exist at all
  assert.throws(() => db.prepare(
    "INSERT INTO follows VALUES ('u-eg2','seller','u-sa','EG',?)",
  ).run(Date.now()), /country_isolation/);
});

// --- following / followers / category --------------------------------------

test('following + category follow: idempotent, foreign slug 422, lists scoped', async () => {
  const db = makeDb();
  const env = envWith(db);
  const h = await auth('u-eg2', 'EG');
  let res = await call(env, '/api/following');
  assert.equal(res.status, 401);
  res = await post(env, '/api/follow/category/vehicles', h);
  let body = await res.json();
  assert.deepEqual([body.ok, body.following, body.category_id], [true, true, 'cat-eg-vehicles']);
  res = await post(env, '/api/follow/category/vehicles', h);
  assert.equal(res.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM follows WHERE target_type='category'").get().n, 1);
  res = await post(env, '/api/follow/category/sa-only', h);
  assert.equal(res.status, 422); // exists only in SA
  res = await post(env, '/api/follow/category/bad%20name', h);
  assert.equal(res.status, 400);
  await post(env, '/api/sellers/u-eg/follow?following=true', h);
  res = await call(env, '/api/following', { headers: h });
  body = await res.json();
  assert.equal(body.country_code, 'EG');
  assert.deepEqual(body.categories.map((c) => c.category), ['vehicles']);
  assert.deepEqual(body.sellers.map((s) => s.seller_id), ['u-eg']);
  assert.equal(body.sellers[0].seller.display_name, 'بائع مصري');
  res = await call(env, '/api/follow/category/vehicles', { method: 'DELETE', headers: h });
  assert.equal((await res.json()).following, false);
  res = await call(env, '/api/follow/category/vehicles', { method: 'DELETE', headers: h });
  assert.equal(res.status, 200); // idempotent
  res = await call(env, '/api/following?country=SA', { headers: h });
  assert.equal(res.status, 409);
});

test('followers list: public, country-scoped, foreign seller 404, paging', async () => {
  const db = makeDb();
  const env = envWith(db);
  const h2 = await auth('u-eg2', 'EG');
  const h3 = await auth('u-eg3', 'EG');
  await post(env, '/api/sellers/u-eg/follow?following=true', h2);
  await post(env, '/api/sellers/u-eg/follow?following=true', h3);
  let res = await call(env, '/api/sellers/u-eg/followers?country=EG');
  let body = await res.json();
  assert.equal(body.total, 2);
  assert.deepEqual(body.items.map((i) => i.id).sort(), ['u-eg2', 'u-eg3']);
  assert.ok(!JSON.stringify(body).includes('phone'));
  res = await call(env, '/api/sellers/u-eg/followers?country=SA');
  assert.equal(res.status, 404); // EG seller does not exist in SA browse
  res = await call(env, '/api/sellers/u-sa/followers?country=EG');
  assert.equal(res.status, 404);
  res = await call(env, '/api/sellers/u-eg/followers?country=EG&limit=1&offset=1');
  body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.total, 2);
  res = await call(env, '/api/sellers/u-eg/followers?country=EG&offset=-1');
  assert.equal(res.status, 400);
});

// --- recommended ------------------------------------------------------------

test('recommended: guest, 60% category + trending fill, country isolation', async () => {
  const db = makeDb();
  const now = Date.now();
  for (let i = 0; i < 3; i++) {
    seedListing(db, { id: `eg-veh-${i}`, created_at: now - i * 1000, view_count: i });
  }
  seedListing(db, { id: 'eg-home-hot', category_id: 'cat-eg-home', view_count: 999, created_at: now - 500 });
  seedListing(db, { id: 'eg-old-hot', category_id: 'cat-eg-home', view_count: 5000, created_at: now - 8 * 86400_000 });
  seedListing(db, {
    id: 'sa-hot', country_code: 'SA', seller_id: 'u-sa', category_id: 'cat-sa-vehicles',
    city_id: 'city-riyadh', currency_code: 'SAR', view_count: 9999,
  });
  seedListing(db, { id: 'eg-expired', expires_at: now - 1000, view_count: 8888 });
  const env = envWith(db);
  let res = await call(env, '/api/listings/recommended?country=EG&category=vehicles&limit=5');
  let body = await res.json();
  assert.equal(body.country_code, 'EG');
  assert.equal(body.total, body.items.length);
  assert.ok(body.items.every((i) => i.country_code === 'EG'));
  // split(5)=3 category newest first, then trending fill (hot home), no dupes
  assert.deepEqual(body.items.slice(0, 3).map((i) => i.id), ['eg-veh-0', 'eg-veh-1', 'eg-veh-2']);
  assert.equal(body.items[3].id, 'eg-home-hot');
  assert.equal(body.items[3].recommended_reason, 'trending');
  assert.ok(!body.items.some((i) => ['sa-hot', 'eg-old-hot', 'eg-expired'].includes(i.id)));
  // no category: pure trending inside window
  res = await call(env, '/api/listings/recommended?country=EG&limit=2');
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-home-hot', 'eg-veh-2']);
  // foreign category id resolves to nothing; trending still fills, no SA leak
  res = await call(env, '/api/listings/recommended?country=EG&category_id=cat-sa-vehicles&limit=2');
  body = await res.json();
  assert.ok(body.items.every((i) => i.country_code === 'EG'));
  // U-109: personalize=0 ignores the category slice (pure trending).
  res = await call(env, '/api/listings/recommended?country=EG&category=vehicles&limit=5&personalize=0');
  body = await res.json();
  assert.ok(body.items.every((i) => i.recommended_reason === 'trending'));
  assert.equal(body.items[0].id, 'eg-home-hot');
  // limit clamp + malformed
  res = await call(env, '/api/listings/recommended?country=EG&limit=100');
  assert.ok((await res.json()).items.length <= 20);
  res = await call(env, '/api/listings/recommended?country=EG&limit=abc');
  assert.equal(res.status, 400);
  res = await call(env, '/api/listings/recommended?country=XX');
  assert.equal(res.status, 400);
});

test('recommended: signed-in hidden/blocked excluded, private cache', async () => {
  const db = makeDb();
  seedListing(db, { id: 'eg-1', view_count: 10 });
  seedListing(db, { id: 'eg-2', seller_id: 'u-eg3', view_count: 20 });
  db.prepare('INSERT INTO hidden_listings VALUES (?,?,?,?)')
    .run('u-eg2', 'eg-2', 'EG', Date.now());
  const env = envWith(db);
  const h = await auth('u-eg2', 'EG');
  const res = await call(env, '/api/listings/recommended?country=EG', { headers: h });
  const body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-1']);
  assert.match(res.headers.get('cache-control'), /private/);
});

// --- stories ----------------------------------------------------------------

test('stories feed: story-format only, category filter, isolation, guest', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, { id: 'eg-story-1', attrs: { listing_format: 'story' }, created_at: now });
  seedListing(db, { id: 'eg-story-legacy', attrs: { is_story: true }, created_at: now - 1000 });
  seedListing(db, { id: 'eg-standard', attrs: { listing_format: 'standard', is_story: true } });
  seedListing(db, { id: 'eg-plain' });
  seedListing(db, {
    id: 'sa-story', country_code: 'SA', seller_id: 'u-sa', category_id: 'cat-sa-vehicles',
    city_id: 'city-riyadh', currency_code: 'SAR', attrs: { listing_format: 'story' },
  });
  const env = envWith(db);
  let res = await call(env, '/api/listings/stories?country=EG');
  let body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-story-1', 'eg-story-legacy']);
  assert.ok(body.items.every((i) => i.listing_format === 'story' && i.country_code === 'EG'));
  res = await call(env, '/api/listings/stories?country=EG&category=home');
  assert.deepEqual((await res.json()).items, []);
  res = await call(env, '/api/listings/stories?country=SA');
  assert.deepEqual((await res.json()).items.map((i) => i.id), ['sa-story']);
});

test('story create/delete/view: auth gates, owner-only, deduped view', async () => {
  const db = makeDb();
  seedListing(db, { id: 'eg-story-1', attrs: { listing_format: 'story' } });
  seedListing(db, {
    id: 'sa-story', country_code: 'SA', seller_id: 'u-sa', category_id: 'cat-sa-vehicles',
    city_id: 'city-riyadh', currency_code: 'SAR', attrs: { listing_format: 'story' },
  });
  const env = envWith(db);
  let res = await post(env, '/api/listings/stories', { 'content-type': 'application/json' },
    { title: 'قصة للبيع', category_id: 'cat-eg-vehicles', city_id: 'city-cairo', price_minor: 100 });
  assert.equal(res.status, 401);
  const h = await auth('u-eg', 'EG');
  res = await post(env, '/api/listings/stories', h, {
    title: 'قصة موتوسيكل', category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
    price_minor: 100, attrs: { listing_format: 'standard' }, country_code: 'EG',
  });
  let body = await res.json();
  assert.equal(res.status, 201);
  assert.equal(body.listing_format, 'story'); // client cannot un-story
  assert.equal(body.status, 'pending_review'); // moderation parity
  assert.equal(body.country_code, 'EG');
  const createdId = body.id;
  // U-122: story expires ~24h after creation, never permanent.
  const storyRow = db.prepare('SELECT expires_at, created_at FROM listings WHERE id = ?').get(createdId);
  assert.ok(storyRow.expires_at > storyRow.created_at + 23 * 3600000);
  assert.ok(storyRow.expires_at <= storyRow.created_at + 25 * 3600000);
  res = await post(env, '/api/listings/stories', h, {
    title: 'قصة أجنبية', category_id: 'cat-sa-vehicles', city_id: 'city-cairo', price_minor: 100,
  });
  assert.equal(res.status, 400); // foreign category
  res = await post(env, '/api/listings/stories', h, { title: 'x' });
  assert.equal(res.status, 400);
  // view: guest counts once per window, owner never, foreign 404
  res = await post(env, '/api/listings/stories/eg-story-1/view?country=EG',
    { 'cf-connecting-ip': '203.0.113.7' });
  body = await res.json();
  assert.deepEqual([body.tracked, body.view_count], [true, 1]);
  res = await post(env, '/api/listings/stories/eg-story-1/view?country=EG',
    { 'cf-connecting-ip': '203.0.113.7' });
  body = await res.json();
  assert.deepEqual([body.tracked, body.view_count], [false, 1]);
  res = await post(env, '/api/listings/stories/eg-story-1/view?country=EG', h);
  assert.equal((await res.json()).tracked, false); // owner
  res = await post(env, '/api/listings/stories/sa-story/view?country=EG',
    { 'cf-connecting-ip': '203.0.113.8' });
  assert.equal(res.status, 404);
  // delete: stranger 404, owner ok, repeat 404
  const h2 = await auth('u-eg2', 'EG');
  res = await call(env, `/api/listings/stories/${createdId}`, { method: 'DELETE', headers: h2 });
  assert.equal(res.status, 404);
  res = await call(env, `/api/listings/stories/${createdId}`, { method: 'DELETE', headers: h });
  assert.equal((await res.json()).status, 'deleted');
  res = await call(env, `/api/listings/stories/${createdId}`, { method: 'DELETE', headers: h });
  assert.equal(res.status, 404);
  res = await call(env, '/api/listings/stories/sa-story', { method: 'DELETE', headers: h });
  assert.equal(res.status, 404);
});

// --- comment edit -----------------------------------------------------------

function seedComment(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'c-eg-1', listing_id: 'eg-1', country_code: 'EG', author_id: 'u-eg2',
    body: 'هل السعر قابل للتفاوض؟', status: 'visible',
    moderation_state: 'approved', created_at: now, ...over,
  };
  db.prepare(
    'INSERT INTO listing_comments (id,listing_id,country_code,author_id,body,status,' +
    'moderation_state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(row.id, row.listing_id, row.country_code, row.author_id, row.body,
    row.status, row.moderation_state, row.created_at, row.created_at);
  return row;
}

test('comment edit: guest 401, author-only, re-moderation, count follows', async () => {
  const db = makeDb();
  seedListing(db, { id: 'eg-1' });
  seedComment(db);
  const env = envWith(db);
  const put = (headers, body) => call(env, '/api/listing-comments/c-eg-1', {
    method: 'PUT', headers, body: JSON.stringify(body),
  });
  let res = await put({ 'content-type': 'application/json' }, { body: 'تعديل' });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).action, 'comment');
  const stranger = await auth('u-eg3', 'EG');
  res = await put(stranger, { body: 'تعديل غريب' });
  assert.equal(res.status, 404);
  const seller = await auth('u-eg', 'EG');
  res = await put(seller, { body: 'تعديل البائع' });
  assert.equal(res.status, 404); // seller cannot rewrite others
  const author = await auth('u-eg2', 'EG');
  res = await put(author, { body: '  ' });
  assert.equal(res.status, 400);
  res = await put(author, { body: 'سعر نهائي؟', country_code: 'SA' });
  assert.equal(res.status, 409);
  res = await put(author, { body: 'سعر نهائي؟', author_id: 'u-eg', status: 'hidden' });
  let body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.body, 'سعر نهائي؟');
  assert.equal(body.author.id, 'u-eg2'); // protected fields ignored
  assert.equal(body.status, 'visible');
  assert.ok(body.edited_at > 0);
  // edit into contact-bypass text -> pending, public count drops
  assert.equal(db.prepare("SELECT comment_count n FROM listings WHERE id='eg-1'").get().n, 1);
  res = await call(env, '/api/listing-comments/c-eg-1', {
    method: 'PATCH', headers: author,
    body: JSON.stringify({ text: 'كلمني على 01001234567' }),
  });
  body = await res.json();
  assert.equal(body.moderation_state, 'pending');
  assert.equal(db.prepare("SELECT comment_count n FROM listings WHERE id='eg-1'").get().n, 0);
  // clean edit restores approved + count
  res = await put(author, { body: 'تمام، شكرا' });
  assert.equal((await res.json()).moderation_state, 'approved');
  assert.equal(db.prepare("SELECT comment_count n FROM listings WHERE id='eg-1'").get().n, 1);
});

test('comment edit isolation: foreign comment 404, rejected 409, malformed id', async () => {
  const db = makeDb();
  seedListing(db, { id: 'eg-1' });
  seedListing(db, {
    id: 'sa-1', country_code: 'SA', seller_id: 'u-sa', category_id: 'cat-sa-vehicles',
    city_id: 'city-riyadh', currency_code: 'SAR',
  });
  seedComment(db, {
    id: 'c-sa-1', listing_id: 'sa-1', country_code: 'SA', author_id: 'u-sa2',
  });
  seedComment(db, { id: 'c-rejected', moderation_state: 'rejected' });
  const env = envWith(db);
  const author = await auth('u-eg2', 'EG');
  let res = await call(env, '/api/listing-comments/c-sa-1', {
    method: 'PUT', headers: author, body: JSON.stringify({ body: 'تعديل' }),
  });
  assert.equal(res.status, 404);
  res = await call(env, '/api/listing-comments/c-rejected', {
    method: 'PUT', headers: author, body: JSON.stringify({ body: 'تعديل' }),
  });
  assert.equal(res.status, 409);
  res = await call(env, '/api/listing-comments/%E0%A4%A', {
    method: 'PUT', headers: author, body: JSON.stringify({ body: 'تعديل' }),
  });
  assert.equal(res.status, 404);
  // router leaves other comment methods to engagement (null, not 405)
  assert.equal(await call(env, '/api/listing-comments/c-rejected',
    { method: 'DELETE', headers: author }), null);
  assert.equal(await call(env, '/api/unknown', { headers: author }), null);
});


test('wiring: index.ts serves social before engagement (comment PUT not 405)', async () => {
  const db = makeDb();
  const env = envWith(db);
  // Engagement alone 405s PUT /api/listing-comments/{id}; social owns it,
  // so a guest gets social's 401 auth_required through the real router.
  const res = await handleRequest(req('/api/listing-comments/c-1', {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: 'x' }),
  }), env);
  assert.equal(res.status, 401);
  const rec = await handleRequest(req('/api/listings/recommended?country=EG'), env);
  assert.equal(rec.status, 200);
});
