// Phase 2 slice A gate tests: favorites/hidden, comments/questions with
// moderation + client dedupe, seller ratings aggregate, saved searches /
// history / trending privacy, atomic deduped view/click counters.
// Real SQLite + every real migration (sorted) + D1 shim, adversarial
// country isolation (foreign favorite/comment/rate = 404, trending never
// mixes countries), malformed inputs fail closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest, resetSemiStaticCache } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  counterWindowBucket,
  moderationStateForText,
  normalizeSearchQuery,
  parseIdBatch,
  ratingAggregate,
  validateRatingInput,
  validateSavedSearchInput,
} from '../src/engagement.mjs';

const KEY = 'test-signing-key-phase2-sliceA-engagement';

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

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          const rows = stmt.all(...values.map((v) => v ?? null));
          return { results: rows.map((r) => ({ ...r })) };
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
  // Every real migration, sorted (matrix-test pattern). The old
  // hand-picked 7-migration list predated 0031 boost_rank (browse/
  // detail SELECT l.boost_rank) and the detail-join tables, so the
  // counters/hidden tests 500'd on browse/detail -- harness rot,
  // not product behaviour (watch-2242 root-cause).
  const migDir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc] of [['cat-eg', 'EG'], ['cat-sa', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
      id, cc, 'vehicles', 'مركبات', now, now);
  }
  for (const [id, cc, slug] of [['city-cairo', 'EG', 'cairo'], ['city-riyadh', 'SA', 'riyadh']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  for (const [id, cc, name, role] of [
    ['u-eg', 'EG', 'بائع مصري', 'user'],
    ['u-eg2', 'EG', 'مشتري مصري', 'user'],
    ['u-eg3', 'EG', 'مشتري ثان', 'user'],
    ['mod-eg', 'EG', 'مشرف', 'moderator'],
    ['u-sa', 'SA', 'بائع سعودي', 'user'],
    ['u-sa2', 'SA', 'مشتري سعودي', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, name, role, now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'eg-1', country_code: 'EG', seller_id: 'u-eg', category_id: 'cat-eg',
    city_id: 'city-cairo', title: 'موتوسيكل هوندا للبيع', status: 'active',
    currency_code: 'EGP', expires_at: now + 3600_000, created_at: now, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,published_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id, row.id,
    row.title, 'وصف', normalizeArabic(row.title), 'وصف', 100000, row.currency_code,
    'fixed', row.status, row.created_at, row.created_at, row.expires_at,
    row.created_at, row.created_at,
  );
  return row;
}

function seedTwoCountries(db) {
  seedListing(db, { id: 'eg-1' });
  seedListing(db, { id: 'eg-2', title: 'سيارة هيونداي للبيع' });
  seedListing(db, {
    id: 'sa-1', country_code: 'SA', seller_id: 'u-sa', category_id: 'cat-sa',
    city_id: 'city-riyadh', title: 'دباب هوندا للبيع', currency_code: 'SAR',
  });
}

async function envWith(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
}
const auth = async (sub, country, role = 'user') => ({
  authorization: `Bearer ${await mintSession(sub, country, role)}`,
  'content-type': 'application/json',
});
const post = (env, path, headers, body) => handleRequest(req(path, {
  method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
}), env);

// --- pure logic -------------------------------------------------------------

test('pure: moderation heuristic, id batch, validation, trending privacy, buckets', () => {
  assert.equal(moderationStateForText('هل السعر قابل للتفاوض؟'), 'approved');
  assert.equal(moderationStateForText('كلمني على 01001234567'), 'pending');
  assert.equal(moderationStateForText('شوف www.example.com'), 'pending');
  assert.deepEqual(parseIdBatch('a,b,a'), ['a', 'b']);
  assert.equal(parseIdBatch(''), null);
  assert.equal(parseIdBatch('a,,b'), null);
  assert.equal(parseIdBatch(Array.from({ length: 101 }, (_, i) => `id${i}`).join(',')), null);
  assert.equal(validateRatingInput({ listing_id: 'x', stars: 5 }).ok, true);
  assert.equal(validateRatingInput({ listing_id: 'x', stars: 0 }).ok, false);
  assert.equal(validateRatingInput({ listing_id: 'x', stars: 2.5 }).ok, false);
  assert.equal(validateSavedSearchInput({}).ok, false);
  assert.equal(validateSavedSearchInput({ q: 'دباب', country_code: 'SA' }).value.q_norm, 'دباب');
  assert.equal(normalizeSearchQuery('01001234567'), null); // phone never recorded
  assert.equal(normalizeSearchQuery('أ'), null);
  assert.equal(normalizeSearchQuery('شَقَّة').q_norm, 'شقه');
  assert.equal(ratingAggregate([]).average, null);
  assert.equal(ratingAggregate([{ stars: 5 }, { stars: 4 }]).average, 4.5);
  assert.equal(counterWindowBucket('view', 30 * 60 * 1000), 1);
  assert.equal(counterWindowBucket('nope', 0), null);
});

// --- favorites / hidden -----------------------------------------------------

test('favorites: auth, idempotent add, count from real rows, list/check/batch, remove', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  let res = await post(env, '/api/favorites/eg-1', { 'content-type': 'application/json' });
  assert.equal(res.status, 401);
  const h = await auth('u-eg2', 'EG');
  res = await post(env, '/api/favorites/eg-1', h);
  assert.equal(res.status, 201);
  let body = await res.json();
  assert.equal(body.created, true);
  assert.equal(body.favorite_count, 1);
  res = await post(env, '/api/favorites/eg-1', h);
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.created, false);
  assert.equal(body.favorite_count, 1); // no double count
  res = await handleRequest(req('/api/favorites', { headers: h }), env);
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-1']);
  assert.equal(body.total, 1);
  assert.ok(body.items[0].favorite_at > 0);
  res = await handleRequest(req('/api/favorites/eg-1/check', { headers: h }), env);
  assert.equal((await res.json()).favorite, true);
  res = await handleRequest(req('/api/favorites/eg-2/check', { headers: h }), env);
  assert.equal((await res.json()).favorite, false);
  // batch: foreign id answers false, never leaks existence
  res = await handleRequest(req('/api/favorites/check-batch?ids=eg-1,eg-2,sa-1,missing', { headers: h }), env);
  assert.deepEqual((await res.json()).checks, { 'eg-1': true, 'eg-2': false, 'sa-1': false, missing: false });
  res = await handleRequest(req('/api/favorites/check-batch?ids=', { headers: h }), env);
  assert.equal(res.status, 400);
  // remove + idempotent remove; count back to zero
  res = await handleRequest(req('/api/favorites/eg-1', { method: 'DELETE', headers: h }), env);
  assert.equal((await res.json()).removed, true);
  assert.equal(db.prepare("SELECT favorite_count n FROM listings WHERE id='eg-1'").get().n, 0);
  res = await handleRequest(req('/api/favorites/eg-1', { method: 'DELETE', headers: h }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).removed, false);
});

test('favorites/hidden isolation: foreign listing = 404 everywhere, explicit switch = 409', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  seedListing(db, { id: 'eg-pend', status: 'pending_review', title: 'قيد المراجعة' });
  const env = await envWith(db);
  const h = await auth('u-eg2', 'EG');
  for (const prefix of ['/api/favorites', '/api/hidden-listings']) {
    let res = await post(env, `${prefix}/sa-1`, h);
    assert.equal(res.status, 404, prefix);
    assert.equal((await res.json()).code, 'listing_not_found');
    res = await handleRequest(req(`${prefix}/sa-1/check`, { headers: h }), env);
    assert.equal(res.status, 404, prefix);
    res = await handleRequest(req(`${prefix}/sa-1`, { method: 'DELETE', headers: h }), env);
    assert.equal(res.status, 404, prefix);
    // pending listing of another seller does not exist for engagement
    res = await post(env, `${prefix}/eg-pend`, h);
    assert.equal(res.status, 404, prefix);
    // explicit foreign country on a personal route needs a switch
    res = await handleRequest(req(`${prefix}?country=SA`, { headers: h }), env);
    assert.equal(res.status, 409, prefix);
  }
  // hidden happy path
  let res = await post(env, '/api/hidden-listings/eg-2', h);
  assert.equal(res.status, 201);
  assert.equal((await res.json()).hidden, true);
  res = await handleRequest(req('/api/hidden-listings', { headers: h }), env);
  assert.deepEqual((await res.json()).items.map((i) => i.id), ['eg-2']);
  res = await handleRequest(req('/api/hidden-listings/eg-2', { method: 'DELETE', headers: h }), env);
  assert.equal((await res.json()).removed, true);
  // malformed percent-encoding fails closed, never 500
  res = await post(env, '/api/favorites/%E0%A4%A', h);
  assert.equal(res.status, 404);
});

// --- comments ---------------------------------------------------------------

test('comments: guest read, auth post, client dedupe, reply, delete rules, count', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  let res = await handleRequest(req('/api/listings/eg-1/comments?country=EG'), env);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).items, []);
  res = await post(env, '/api/listings/eg-1/comments', { 'content-type': 'application/json' },
    { body: 'مرحبا', client_id: 'client-0001' });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).action, 'comment');
  const h = await auth('u-eg2', 'EG');
  res = await post(env, '/api/listings/eg-1/comments', h,
    { body: 'هل متاح المعاينة؟', client_id: 'client-0001' });
  assert.equal(res.status, 201);
  const comment = await res.json();
  assert.equal(comment.moderation_state, 'approved');
  assert.equal(comment.author.display_name, 'مشتري مصري');
  // retry dedupes to the same row
  res = await post(env, '/api/listings/eg-1/comments', h,
    { body: 'هل متاح المعاينة؟', client_id: 'client-0001' });
  assert.equal(res.status, 200);
  const replay = await res.json();
  assert.equal(replay.id, comment.id);
  assert.equal(replay.deduped, true);
  // same client id, different content = conflict
  res = await post(env, '/api/listings/eg-1/comments', h,
    { body: 'نص مختلف', client_id: 'client-0001' });
  assert.equal(res.status, 409);
  // reply + invalid parent
  const seller = await auth('u-eg', 'EG');
  res = await post(env, '/api/listings/eg-1/comments', seller,
    { body: 'متاح غدا', client_id: 'client-0002', parent_id: comment.id });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).is_seller, true);
  res = await post(env, '/api/listings/eg-1/comments', h,
    { body: 'رد', client_id: 'client-0003', parent_id: 'missing-parent' });
  assert.equal(res.status, 400);
  // malformed inputs
  for (const bad of [
    { body: '', client_id: 'client-0004' },
    { body: 'نص' },
    { body: 'نص', client_id: 'x' },
    { body: 'ن'.repeat(2001), client_id: 'client-0005' },
  ]) {
    res = await post(env, '/api/listings/eg-1/comments', h, bad);
    assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal(db.prepare("SELECT comment_count n FROM listings WHERE id='eg-1'").get().n, 2);
  // foreign listing comment = 404; foreign-country guest read = 404
  res = await post(env, '/api/listings/sa-1/comments', h,
    { body: 'مرحبا', client_id: 'client-0006' });
  assert.equal(res.status, 404);
  res = await handleRequest(req('/api/listings/eg-1/comments?country=SA'), env);
  assert.equal(res.status, 404);
  // stranger cannot delete; author can; count follows
  const stranger = await auth('u-eg3', 'EG');
  res = await handleRequest(req(`/api/listing-comments/${comment.id}`,
    { method: 'DELETE', headers: stranger }), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req(`/api/listing-comments/${comment.id}`,
    { method: 'DELETE', headers: h }), env);
  assert.equal(res.status, 200);
  assert.equal(db.prepare("SELECT comment_count n FROM listings WHERE id='eg-1'").get().n, 1);
  res = await handleRequest(req('/api/listings/eg-1/comments?country=EG&offset=-1'), env);
  assert.equal(res.status, 400);
});

test('comments moderation: phone/link pending, author+seller see it, moderator approves/hides', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  const h = await auth('u-eg2', 'EG');
  let res = await post(env, '/api/listings/eg-1/comments', h,
    { body: 'كلمني 01001234567', client_id: 'client-mod1' });
  assert.equal(res.status, 201);
  const pending = await res.json();
  assert.equal(pending.moderation_state, 'pending');
  // guest does not see it; author and seller do
  res = await handleRequest(req('/api/listings/eg-1/comments?country=EG'), env);
  assert.deepEqual((await res.json()).items, []);
  res = await handleRequest(req('/api/listings/eg-1/comments?country=EG', { headers: h }), env);
  assert.equal((await res.json()).items.length, 1);
  const seller = await auth('u-eg', 'EG');
  res = await handleRequest(req('/api/listings/eg-1/comments?country=EG', { headers: seller }), env);
  assert.equal((await res.json()).items.length, 1);
  assert.equal(db.prepare("SELECT comment_count n FROM listings WHERE id='eg-1'").get().n, 0);
  // non-moderator cannot moderate
  res = await post(env, `/api/listing-comments/${pending.id}/moderate`, h, { decision: 'approve' });
  assert.equal(res.status, 403);
  const mod = await auth('mod-eg', 'EG', 'moderator');
  res = await post(env, `/api/listing-comments/${pending.id}/moderate`, mod, { decision: 'approve' });
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/listings/eg-1/comments?country=EG'), env);
  assert.equal((await res.json()).items.length, 1);
  assert.equal(db.prepare("SELECT comment_count n FROM listings WHERE id='eg-1'").get().n, 1);
  res = await post(env, `/api/listing-comments/${pending.id}/moderate`, mod, { decision: 'hide' });
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/listings/eg-1/comments?country=EG'), env);
  assert.deepEqual((await res.json()).items, []);
  assert.equal(db.prepare("SELECT comment_count n FROM listings WHERE id='eg-1'").get().n, 0);
  res = await post(env, `/api/listing-comments/${pending.id}/moderate`, mod, { decision: 'bogus' });
  assert.equal(res.status, 400);
  // hourly rate limit
  const now = Date.now();
  for (let i = 0; i < 20; i++) {
    db.prepare(
      'INSERT INTO listing_comments (id,listing_id,country_code,author_id,body,client_id,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?)',
    ).run(`seed-c${i}`, 'eg-1', 'EG', 'u-eg3', 'تعليق', `seed-client-${i}`, now - 1000, now - 1000);
  }
  const h3 = await auth('u-eg3', 'EG');
  res = await post(env, '/api/listings/eg-1/comments', h3,
    { body: 'تعليق جديد', client_id: 'client-rate1' });
  assert.equal(res.status, 429);
});

// --- questions --------------------------------------------------------------

test('questions: ask/answer/hide/unhide/delete, own+foreign rules, pending moderation', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  const h = await auth('u-eg2', 'EG');
  const seller = await auth('u-eg', 'EG');
  let res = await post(env, '/api/listings/eg-1/questions', seller,
    { question: 'سؤال لنفسي؟', client_id: 'q-client-01' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'own_listing');
  res = await post(env, '/api/listings/sa-1/questions', h,
    { question: 'سؤال أجنبي؟', client_id: 'q-client-02' });
  assert.equal(res.status, 404);
  res = await post(env, '/api/listings/eg-1/questions', h,
    { question: 'هل يوجد ضمان؟', client_id: 'q-client-03' });
  assert.equal(res.status, 201);
  const q = await res.json();
  res = await post(env, '/api/listings/eg-1/questions', h,
    { question: 'هل يوجد ضمان؟', client_id: 'q-client-03' });
  assert.equal((await res.json()).deduped, true);
  // only the seller answers
  res = await post(env, `/api/listing-questions/${q.id}/answer`, h, { answer: 'نعم' });
  assert.equal(res.status, 404);
  res = await post(env, `/api/listing-questions/${q.id}/answer`, seller, { answer: 'ضمان شهر' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).answer, 'ضمان شهر');
  res = await handleRequest(req('/api/listings/eg-1/questions?country=EG'), env);
  assert.equal((await res.json()).items[0].answer, 'ضمان شهر');
  // seller hides -> guest cannot see; unhide restores
  res = await post(env, `/api/listing-questions/${q.id}/hide`, seller);
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/listings/eg-1/questions?country=EG'), env);
  assert.deepEqual((await res.json()).items, []);
  res = await post(env, `/api/listing-questions/${q.id}/unhide`, seller);
  assert.equal(res.status, 200);
  // pending question (phone) invisible to guests until moderator approves
  res = await post(env, '/api/listings/eg-1/questions', h,
    { question: 'رقمك 01001234567؟', client_id: 'q-client-04' });
  const pending = await res.json();
  assert.equal(pending.moderation_state, 'pending');
  res = await handleRequest(req('/api/listings/eg-1/questions?country=EG'), env);
  assert.equal((await res.json()).items.length, 1);
  const mod = await auth('mod-eg', 'EG', 'moderator');
  res = await post(env, `/api/listing-questions/${pending.id}/moderate`, mod, { decision: 'reject' });
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/listings/eg-1/questions?country=EG'), env);
  assert.equal((await res.json()).items.length, 1);
  // asker deletes own
  res = await handleRequest(req(`/api/listing-questions/${q.id}`,
    { method: 'DELETE', headers: h }), env);
  assert.equal(res.status, 200);
});

// --- ratings ----------------------------------------------------------------

test('ratings: one per buyer-seller-listing, aggregate from real rows, isolation', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  // no ratings yet: average is null, never invented
  let res = await handleRequest(req('/api/sellers/u-eg/ratings?country=EG'), env);
  let body = await res.json();
  assert.equal(body.aggregate.count, 0);
  assert.equal(body.aggregate.average, null);
  const h = await auth('u-eg2', 'EG');
  // S09: no confirmed deal = no rating, however much browsing.
  res = await post(env, '/api/sellers/u-eg/ratings', h,
    { listing_id: 'eg-1', stars: 5, body: 'تعامل ممتاز' });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'rating_requires_confirmed_deal');
  const nowMs = Date.now();
  for (const [dealId, listingId, buyerId] of [
    ['deal-eg-1', 'eg-1', 'u-eg2'], ['deal-eg-2', 'eg-2', 'u-eg3'],
  ]) {
    db.prepare(`INSERT INTO deal_confirmations (id,country_code,listing_id,seller_id,buyer_id,initiator_id,final_price_minor,status,confirmed_at,created_at,updated_at)
      VALUES (?,'EG',?,'u-eg',?,'u-eg',100000,'confirmed',?,?,?)`)
      .run(dealId, listingId, buyerId, nowMs, nowMs, nowMs);
  }
  res = await post(env, '/api/sellers/u-eg/ratings', h,
    { listing_id: 'eg-1', stars: 5, body: 'تعامل ممتاز' });
  assert.equal(res.status, 201);
  const rating = await res.json();
  // re-rate edits the same row
  res = await post(env, '/api/sellers/u-eg/ratings', h,
    { listing_id: 'eg-1', stars: 4, body: 'جيد' });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.id, rating.id);
  assert.equal(body.created, false);
  const h3 = await auth('u-eg3', 'EG');
  res = await post(env, '/api/sellers/u-eg/ratings', h3, { listing_id: 'eg-2', stars: 2 });
  assert.equal(res.status, 201);
  res = await handleRequest(req('/api/sellers/u-eg/ratings?country=EG'), env);
  body = await res.json();
  // Aggregate is confirmed-deal ratings only; legacy rows are
  // labelled and excluded until a blind deal rating is revealed.
  assert.equal(body.aggregate.count, 0);
  assert.equal(body.aggregate.proof, 'confirmed_deal_only');
  assert.ok(body.items.every((i) => i.proof === 'legacy_unverified'));
  db.prepare(`INSERT INTO deal_ratings (id,country_code,deal_id,listing_id,author_id,subject_id,role,stars,status,window_closes_at,created_at,updated_at)
    VALUES ('dr-1','EG','deal-eg-1','eg-1','u-eg2','u-eg','buyer',4,'revealed',?,?,?)`)
    .run(nowMs + 86400000, nowMs, nowMs);
  res = await handleRequest(req('/api/sellers/u-eg/ratings?country=EG'), env);
  body = await res.json();
  assert.equal(body.aggregate.count, 1);
  assert.equal(body.aggregate.average, 4);
  // self rating, foreign seller, wrong-seller listing, bad stars
  const seller = await auth('u-eg', 'EG');
  res = await post(env, '/api/sellers/u-eg/ratings', seller, { listing_id: 'eg-1', stars: 5 });
  assert.equal(res.status, 400);
  res = await post(env, '/api/sellers/u-sa/ratings', h, { listing_id: 'sa-1', stars: 5 });
  assert.equal(res.status, 404);
  res = await post(env, '/api/sellers/u-eg3/ratings', h, { listing_id: 'eg-1', stars: 5 });
  assert.equal(res.status, 404); // listing is not u-eg3's
  for (const stars of [0, 6, 2.5, '5']) {
    res = await post(env, '/api/sellers/u-eg/ratings', h, { listing_id: 'eg-1', stars });
    assert.equal(res.status, 400, String(stars));
  }
  // guest read under the wrong country: seller does not exist there
  res = await handleRequest(req('/api/sellers/u-eg/ratings?country=SA'), env);
  assert.equal(res.status, 404);
  // moderator hide excludes from aggregate; restore brings it back
  const mod = await auth('mod-eg', 'EG', 'moderator');
  res = await post(env, `/api/seller-ratings/${rating.id}/moderate`, mod, { decision: 'hide' });
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/sellers/u-eg/ratings?country=EG'), env);
  assert.equal((await res.json()).aggregate.count, 1);
  res = await post(env, `/api/seller-ratings/${rating.id}/moderate`, mod, { decision: 'restore' });
  assert.equal(res.status, 200);
  // buyer deletes own; stranger cannot
  res = await handleRequest(req(`/api/seller-ratings/${rating.id}`,
    { method: 'DELETE', headers: h3 }), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req(`/api/seller-ratings/${rating.id}`,
    { method: 'DELETE', headers: h }), env);
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/sellers/u-eg/ratings?country=EG'), env);
  assert.equal((await res.json()).aggregate.count, 1);
});

// --- saved searches / history / trending ------------------------------------

test('saved searches: create/dedupe/run country-scoped, foreign taxonomy, cap, delete own only', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  const h = await auth('u-eg2', 'EG');
  let res = await post(env, '/api/search/save', h, { q: 'موتوسيكل', name: 'موتوسيكلاتي' });
  assert.equal(res.status, 201);
  const saved = await res.json();
  assert.equal(saved.country_code, 'EG');
  res = await post(env, '/api/search/save', h, { q: 'موتوسيكل' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).deduped, true);
  res = await post(env, '/api/search/save', h, { category_id: 'cat-sa' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'category_not_in_country');
  res = await post(env, '/api/search/save', h, { city_id: 'city-riyadh' });
  assert.equal(res.status, 400);
  res = await post(env, '/api/search/save', h, {});
  assert.equal(res.status, 400);
  res = await post(env, '/api/search/save', h, { q: 'x', country_code: 'SA' });
  assert.equal(res.status, 409);
  // run: EG rows only, SA moto never appears
  res = await handleRequest(req(`/api/search/saved/${saved.id}/run`, { headers: h }), env);
  let body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-1']);
  // another user cannot run/delete it
  const h3 = await auth('u-eg3', 'EG');
  res = await handleRequest(req(`/api/search/saved/${saved.id}/run`, { headers: h3 }), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req(`/api/search/saved/${saved.id}`, { method: 'DELETE', headers: h3 }), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req('/api/search/saved', { headers: h }), env);
  assert.equal((await res.json()).items.length, 1);
  // cap: seed to 50 then next save is 429
  const now = Date.now();
  for (let i = 0; i < 49; i++) {
    db.prepare(
      'INSERT INTO saved_searches (id,user_id,country_code,q,q_norm,signature,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?)',
    ).run(`seed-s${i}`, 'u-eg2', 'EG', `q${i}`, `q${i}`, `sig${i}`, now, now);
  }
  res = await post(env, '/api/search/save', h, { q: 'جديد تماما' });
  assert.equal(res.status, 429);
  res = await handleRequest(req(`/api/search/saved/${saved.id}`, { method: 'DELETE', headers: h }), env);
  assert.equal(res.status, 200);
});

test('history + trending: personal only, phone refused, distinct-actor threshold, no country mixing', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  const h = await auth('u-eg2', 'EG');
  let res = await post(env, '/api/search/history', h, { q: 'شَقَّة' });
  assert.equal(res.status, 200);
  res = await post(env, '/api/search/history', h, { q: 'شقه' });
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/search/history', { headers: h }), env);
  let body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].search_count, 2);
  // another user's history is empty (no leak)
  const h3 = await auth('u-eg3', 'EG');
  res = await handleRequest(req('/api/search/history', { headers: h3 }), env);
  assert.deepEqual((await res.json()).items, []);
  // phone-like query refused
  res = await post(env, '/api/search/history', h, { q: '01001234567' });
  assert.equal(res.status, 400);
  // one actor alone never trends
  res = await handleRequest(req('/api/search/trending?country=EG'), env);
  assert.deepEqual((await res.json()).items, []);
  // two more distinct EG actors via guest events -> trends in EG
  for (const client of ['guest-client-1', 'guest-client-2']) {
    res = await post(env, '/api/search/event', { 'content-type': 'application/json' },
      { q: 'شقه', client_id: client, country_code: 'EG' });
    assert.equal(res.status, 202);
    assert.equal((await res.json()).recorded, true);
  }
  // same guest again in the same hour does not inflate
  res = await post(env, '/api/search/event', { 'content-type': 'application/json' },
    { q: 'شقه', client_id: 'guest-client-1', country_code: 'EG' });
  assert.equal((await res.json()).recorded, false);
  // Trending rides the semi-static tier (300s fresh, D1 budget):
  // the empty answer above is cached, so simulate the fresh window
  // expiring before asserting the new threshold crossing.
  resetSemiStaticCache();
  res = await handleRequest(req('/api/search/trending?country=EG'), env);
  body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].q, 'شقه');
  assert.equal(body.items[0].actors, 3);
  assert.ok(!JSON.stringify(body).includes('u-eg2')); // no user leak
  // SA actors searching the same word trend separately, never merged
  for (const client of ['sa-guest-001', 'sa-guest-002', 'sa-guest-003']) {
    await post(env, '/api/search/event', { 'content-type': 'application/json' },
      { q: 'شقه', client_id: client, country_code: 'SA' });
  }
  res = await handleRequest(req('/api/search/trending?country=SA'), env);
  body = await res.json();
  assert.equal(body.items[0].actors, 3);
  res = await handleRequest(req('/api/search/trending?country=EG'), env);
  assert.equal((await res.json()).items[0].actors, 3); // still 3, not 6
  // malformed guest event
  res = await post(env, '/api/search/event', { 'content-type': 'application/json' },
    { q: 'شقه', client_id: 'x', country_code: 'EG' });
  assert.equal(res.status, 400);
  res = await post(env, '/api/search/event', { 'content-type': 'application/json' },
    { q: 'شقه', client_id: 'guest-client-9', country_code: 'XX' });
  assert.equal(res.status, 400);
  // clear history
  res = await handleRequest(req('/api/search/history', { method: 'DELETE', headers: h }), env);
  assert.equal((await res.json()).deleted, 1);
});

// --- counters ---------------------------------------------------------------

test('counters: deduped per actor/window, owner excluded, foreign 404, no fake counts', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  const guest = { 'content-type': 'application/json' };
  let res = await post(env, '/api/listings/eg-1/view?country=EG', guest, { client_id: 'device-0001' });
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.counted, true);
  assert.equal(body.view_count, 1);
  res = await post(env, '/api/listings/eg-1/view?country=EG', guest, { client_id: 'device-0001' });
  body = await res.json();
  assert.equal(body.counted, false);
  assert.equal(body.view_count, 1);
  res = await post(env, '/api/listings/eg-1/view?country=EG', guest, { client_id: 'device-0002' });
  assert.equal((await res.json()).view_count, 2);
  // click is a separate counter
  res = await post(env, '/api/listings/eg-1/click?country=EG', guest, { client_id: 'device-0001' });
  body = await res.json();
  assert.equal(body.click_count, 1);
  assert.equal(body.view_count, 2);
  // authed buyer counts once by user id even across devices
  const h = await auth('u-eg2', 'EG');
  res = await post(env, '/api/listings/eg-1/view?country=EG', h, { client_id: 'device-9999' });
  assert.equal((await res.json()).counted, true);
  res = await post(env, '/api/listings/eg-1/view?country=EG', h, { client_id: 'device-8888' });
  assert.equal((await res.json()).counted, false);
  // owner view never counts
  const seller = await auth('u-eg', 'EG');
  res = await post(env, '/api/listings/eg-1/view?country=EG', seller, {});
  body = await res.json();
  assert.equal(body.counted, false);
  assert.equal(body.reason, 'own_listing');
  assert.equal(body.view_count, 3);
  // foreign country / missing listing / anonymous without identity
  res = await post(env, '/api/listings/eg-1/view?country=SA', guest, { client_id: 'device-0001' });
  assert.equal(res.status, 404);
  res = await post(env, '/api/listings/sa-1/view?country=EG', guest, { client_id: 'device-0001' });
  assert.equal(res.status, 404);
  res = await post(env, '/api/listings/eg-1/view?country=EG', guest, {});
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'client_id_required');
  res = await post(env, '/api/listings/eg-1/view?country=EG', guest, { client_id: 'x' });
  assert.equal(res.status, 400);
  // counts surface in the public detail payload
  res = await handleRequest(req('/api/listings/eg-1?country=EG'), env);
  body = await res.json();
  assert.equal(body.view_count, 3);
  assert.equal(body.click_count, 1);
  // method guard
  res = await handleRequest(req('/api/listings/eg-1/view?country=EG'), env);
  assert.equal(res.status, 405);
});

// --- DB-level isolation -----------------------------------------------------

test('DB triggers reject cross-country engagement rows directly', () => {
  const db = makeDb();
  seedTwoCountries(db);
  const now = Date.now();
  const throws = (sql, ...v) => assert.throws(() => db.prepare(sql).run(...v));
  // EG user favoriting SA listing stamped SA
  throws('INSERT INTO favorites VALUES (?,?,?,?)', 'u-eg2', 'sa-1', 'SA', now);
  throws('INSERT INTO hidden_listings VALUES (?,?,?,?)', 'u-eg2', 'sa-1', 'SA', now);
  throws('INSERT INTO hidden_listings VALUES (?,?,?,?)', 'u-eg2', 'eg-1', 'SA', now);
  // EG author commenting on SA listing
  throws(
    'INSERT INTO listing_comments (id,listing_id,country_code,author_id,body,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'c-x', 'sa-1', 'SA', 'u-eg2', 'مرحبا', now, now,
  );
  // rating with foreign buyer / wrong seller
  throws(
    'INSERT INTO seller_ratings (id,country_code,seller_id,buyer_id,listing_id,stars,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'r-x', 'EG', 'u-eg', 'u-sa2', 'eg-1', 5, now, now,
  );
  throws(
    'INSERT INTO seller_ratings (id,country_code,seller_id,buyer_id,listing_id,stars,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'r-y', 'EG', 'u-eg3', 'u-eg2', 'eg-1', 5, now, now,
  );
  // saved search with foreign category; history stamped foreign
  throws(
    'INSERT INTO saved_searches (id,user_id,country_code,signature,category_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    's-x', 'u-eg2', 'EG', 'sig', 'cat-sa', now, now,
  );
  throws(
    'INSERT INTO search_history (id,user_id,country_code,q,q_norm,last_searched_at,created_at) VALUES (?,?,?,?,?,?,?)',
    'h-x', 'u-eg2', 'SA', 'شقه', 'شقه', now, now,
  );
  // counter event stamped foreign; search event unseeded country
  throws(
    'INSERT INTO listing_counter_events (id,country_code,listing_id,kind,actor_hash,window_bucket,created_at) VALUES (?,?,?,?,?,?,?)',
    'e-x', 'SA', 'eg-1', 'view', 'a'.repeat(64), 1, now,
  );
  throws(
    'INSERT INTO search_events (id,country_code,q_norm,actor_hash,bucket_hour,created_at) VALUES (?,?,?,?,?,?)',
    'e-y', 'XX', 'شقه', 'a'.repeat(64), 1, now,
  );
  // self-rating and duplicate rating are constraint-blocked
  throws(
    'INSERT INTO seller_ratings (id,country_code,seller_id,buyer_id,listing_id,stars,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'r-z', 'EG', 'u-eg', 'u-eg', 'eg-1', 5, now, now,
  );
});

test('hidden listings leave the hider browse only; history prunes to newest 100', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  const h = await auth('u-eg2', 'EG');
  let res = await post(env, '/api/hidden-listings/eg-1', h);
  assert.equal(res.status, 201);
  res = await handleRequest(req('/api/listings?country=EG', { headers: h }), env);
  let body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-2']);
  assert.match(res.headers.get('cache-control'), /^private/);
  // guest and other users still see it
  res = await handleRequest(req('/api/listings?country=EG'), env);
  assert.equal((await res.json()).items.length, 2);
  const h3 = await auth('u-eg3', 'EG');
  res = await handleRequest(req('/api/listings?country=EG', { headers: h3 }), env);
  assert.equal((await res.json()).items.length, 2);
  // search path also excludes
  res = await handleRequest(
    req(`/api/listings?country=EG&q=${encodeURIComponent('موتوسيكل')}`, { headers: h }), env);
  assert.deepEqual((await res.json()).items, []);
  // history prune
  const now = Date.now();
  for (let i = 0; i < 105; i++) {
    db.prepare(
      'INSERT INTO search_history (id,user_id,country_code,q,q_norm,last_searched_at,created_at) ' +
      'VALUES (?,?,?,?,?,?,?)',
    ).run(`hh${i}`, 'u-eg2', 'EG', `بحث ${i}`, `بحث ${i}`, now - (105 - i) * 1000, now);
  }
  res = await post(env, '/api/search/history', h, { q: 'بحث جديد' });
  assert.equal(res.status, 200);
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM search_history WHERE user_id='u-eg2'").get().n, 100);
});
