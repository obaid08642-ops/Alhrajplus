// Phase 2 first slices gate tests: listings CRUD, Arabic FTS5 search with
// dialect synonyms, total country isolation (adversarial), cursor
// pagination, reveal-number, expiry/renew, moderation states.
// Runs against real SQLite (node:sqlite) with the real migrations applied
// and a thin D1-shaped shim, so SQL predicates/FTS/triggers are exercised,
// not mocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  decodeCursor,
  encodeCursor,
  expandTokenForCountry,
  searchFtsQuery,
  validateListingInput,
} from '../src/listings.mjs';

const KEY = 'test-signing-key-phase2-listings-suite';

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
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  // Gap-review migration (renumbered 0012, after #334's 0009-0011).
  db.exec(readFileSync(new URL('../migrations/0012_gap_review.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('../migrations/0026_locations_completeness.sql', import.meta.url), 'utf8'));
  // 0031: listings browse/search order by boost_rank; without it every
  // public page 500s (reaudit 2026-12-24: 12 listings tests red on main).
  db.exec(readFileSync(new URL('../migrations/0031_boost_rank_scale.sql', import.meta.url), 'utf8'));
  // 0036: create/edit/renew write renew_count/price_updated_at;
  // without it every listing write 500s.
  db.exec(readFileSync(new URL('../migrations/0036_listing_detail_stamps.sql', import.meta.url), 'utf8'));
  // 0037: create/edit/groupa-publish write price_percentile_json /
  // identifiers_json; detail + dispatch stamp read them.
  db.exec(readFileSync(new URL('../migrations/0037_listing_trust_snapshot.sql', import.meta.url), 'utf8'));
  // 0038: create/edit write duplicate_identifier_other_seller;
  // saved_searches.alerts_enabled opt-out store.
  db.exec(readFileSync(new URL('../migrations/0038_saved_search_alerts_risk_signal.sql', import.meta.url), 'utf8'));
  // 0039: create/edit write risk_signals_json.
  db.exec(readFileSync(new URL('../migrations/0039_car_doc_custom_fields_risk.sql', import.meta.url), 'utf8'));
  // 0041: create/edit write risk_score/level/reasons/computed_at.
  db.exec(readFileSync(new URL('../migrations/0041_listing_risk_score.sql', import.meta.url), 'utf8'));
  // 0042: create/edit write moderation_flags_json.
  db.exec(readFileSync(new URL('../migrations/0042_listing_moderation_flags.sql', import.meta.url), 'utf8'));
  // 0018+0051: earned referral coins; browse selects boost_kind/
  // boost_strength and only a live earned upgrade ranks/badges.
  db.exec(readFileSync(new URL('../migrations/0018_phase5_coins.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('../migrations/0051_referral_coins.sql', import.meta.url), 'utf8'));
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, slug, name] of [
    ['cat-eg-vehicles', 'EG', 'vehicles', 'مركبات'],
    ['cat-sa-vehicles', 'SA', 'vehicles', 'مركبات'],
    ['cat-eg-home', 'EG', 'home', 'منزل'],
    ['cat-sa-home', 'SA', 'home', 'منزل'],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
      id, cc, slug, name, now, now);
  }
  for (const [id, cc, slug, name] of [
    ['city-cairo', 'EG', 'cairo', 'القاهرة'],
    ['city-riyadh', 'SA', 'riyadh', 'الرياض'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, name, now, now);
  }
  for (const [id, cc, name, phone, role] of [
    ['u-eg', 'EG', 'بائع مصري', '+201000000001', 'user'],
    ['u-eg2', 'EG', 'مشتري مصري', '+201000000002', 'user'],
    ['u-sa', 'SA', 'بائع سعودي', '+966500000001', 'user'],
    ['mod-eg', 'EG', 'مشرف', null, 'moderator'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, name, phone, role, now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'l-eg-1', country_code: 'EG', seller_id: 'u-eg',
    category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
    title: 'موتوسيكل بحالة ممتازة', description: 'وصف الإعلان',
    price_minor: 5000000, currency_code: 'EGP', status: 'active',
    sort_at: now, expires_at: now + 3600_000, created_at: now,
    contact_hidden: 0, show_phone: 1, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,contact_hidden,show_phone,' +
    'sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.slug ?? row.id, row.title, row.description,
    normalizeArabic(row.title), normalizeArabic(row.description),
    row.price_minor, row.currency_code, 'fixed', row.status,
    row.contact_hidden, row.show_phone, row.sort_at, row.created_at,
    row.expires_at, row.created_at, row.created_at,
  );
  return row;
}

async function token(sub, country, role = 'user') {
  return mintSession(sub, country, role);
}
async function envWith(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
}
const auth = async (sub, country, role) => ({
  authorization: `Bearer ${await token(sub, country, role)}`,
  'content-type': 'application/json',
});

// --- pure logic -------------------------------------------------------------

test('dialect synonyms are per-country; core pairs expand in both markets', () => {
  assert.ok(expandTokenForCountry('دباب', 'EG').includes('موتوسيكل'));
  assert.ok(expandTokenForCountry('موتوسيكل', 'SA').includes('دباب'));
  assert.ok(expandTokenForCountry('سياكل', 'SA').includes('دراجه هواييه'));
  assert.ok(expandTokenForCountry('عربيه', 'EG').includes('سياره'));
  assert.deepEqual(expandTokenForCountry('عربيه', 'SA'), ['عربيه']);
  assert.ok(expandTokenForCountry('وانيت', 'SA').includes('بيك اب'));
  assert.deepEqual(expandTokenForCountry('وانيت', 'EG'), ['وانيت']);
  assert.deepEqual(expandTokenForCountry('دباب', 'XX'), ['دباب']);
});

test('FTS query builder quotes everything (no operator injection)', () => {
  const q = searchFtsQuery('دباب" OR country_code:SA NEAR(', 'EG');
  assert.ok(!q.includes('country_code:'));
  assert.match(q, /"دباب"/);
  assert.equal(searchFtsQuery('!!!', 'EG'), null);
});

test('validation accepts auction type (terms checked at route); protected fields unread', () => {
  // S04: price_type 'auction' is a real publish type now; the route
  // validates auction terms and creates the auction row atomically.
  assert.equal(validateListingInput({
    title: 'عنوان صالح', category_id: 'c', city_id: 'x', price_type: 'auction', price_minor: 1,
  }).ok, true);
  assert.ok(validateListingInput({
    title: 'عنوان صالح', category_id: 'c', city_id: 'x', price_type: 'fixed',
  }).errors.includes('price_required'));
  const v = validateListingInput({
    title: 'عنوان صالح', category_id: 'c', city_id: 'x', price_minor: 100,
    country_code: 'SA', seller_id: 'evil', status: 'active', currency_code: 'SAR',
  });
  assert.equal(v.ok, true);
  assert.equal(v.value.country_code, undefined);
  assert.equal(v.value.seller_id, undefined);
  assert.equal(v.value.status, undefined);
});

test('cursor is bound to country/kind/signature', () => {
  const c = encodeCursor({ kind: 'browse', country: 'EG', sig: 's1', key: 5, id: 'a' });
  assert.equal(decodeCursor(c, { kind: 'browse', country: 'EG', sig: 's1' }).id, 'a');
  assert.equal(decodeCursor(c, { kind: 'browse', country: 'SA', sig: 's1' }), null);
  assert.equal(decodeCursor(c, { kind: 'search', country: 'EG', sig: 's1' }), null);
  assert.equal(decodeCursor(c, { kind: 'browse', country: 'EG', sig: 's2' }), null);
  assert.equal(decodeCursor('garbage!!', { kind: 'browse', country: 'EG', sig: 's1' }), null);
});

// --- create / moderation ----------------------------------------------------

test('create stamps country/currency/seller from account, ignores spoof fields', async () => {
  const db = makeDb();
  const env = await envWith(db);
  const res = await handleRequest(req('/api/listings', {
    method: 'POST',
    headers: await auth('u-eg', 'EG'),
    body: JSON.stringify({
      title: 'دراجة هوائية جديدة', description: 'وصف', category_id: 'cat-eg-vehicles',
      city_id: 'city-cairo', price_minor: 100000,
      seller_id: 'u-sa', status: 'active', currency_code: 'EGP',
    }),
  }), env);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.country_code, 'EG');
  assert.equal(body.currency_code, 'EGP');
  assert.equal(body.seller_id, 'u-eg');
  assert.equal(body.status, 'pending_review');
  assert.ok(!('phone' in body));
});

test('create rejects country switch, foreign category/city, guest, bad token', async () => {
  const db = makeDb();
  const env = await envWith(db);
  const base = {
    title: 'عنوان إعلان صالح', category_id: 'cat-eg-vehicles',
    city_id: 'city-cairo', price_minor: 100,
  };
  const post = (headers, body) => handleRequest(req('/api/listings', {
    method: 'POST', headers, body: JSON.stringify(body),
  }), env);
  let res = await post(await auth('u-eg', 'EG'), { ...base, country_code: 'SA' });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'country_switch_required');
  res = await post(await auth('u-eg', 'EG'), { ...base, category_id: 'cat-sa-vehicles' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'category_not_in_country');
  res = await post(await auth('u-eg', 'EG'), { ...base, city_id: 'city-riyadh' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'city_not_in_country');
  res = await post({ 'content-type': 'application/json' }, base);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).action, 'publish');
  res = await post({ authorization: 'Bearer junk', 'content-type': 'application/json' }, base);
  assert.equal(res.status, 401);
});

test('moderation: pending invisible, owner cannot approve, moderator approves 24h', async () => {
  const db = makeDb();
  seedListing(db, { id: 'l-pend', status: 'pending_review', title: 'إعلان قيد المراجعة' });
  const env = await envWith(db);
  let res = await handleRequest(req('/api/listings?country=EG'), env);
  assert.deepEqual((await res.json()).items, []);
  res = await handleRequest(req('/api/listings/l-pend/moderate', {
    method: 'POST', headers: await auth('u-eg', 'EG'),
    body: JSON.stringify({ decision: 'approve' }),
  }), env);
  assert.equal(res.status, 403);
  const before = Date.now();
  res = await handleRequest(req('/api/listings/l-pend/moderate', {
    method: 'POST', headers: await auth('mod-eg', 'EG', 'moderator'),
    body: JSON.stringify({ decision: 'approve' }),
  }), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'active');
  assert.ok(body.expires_at >= before + 24 * 3600_000 - 5000);
  assert.ok(body.expires_at <= Date.now() + 24 * 3600_000 + 5000);
  res = await handleRequest(req('/api/listings?country=EG'), env);
  assert.deepEqual((await res.json()).items.map((i) => i.id), ['l-pend']);
  res = await handleRequest(req('/api/listings?country=SA'), env);
  assert.deepEqual((await res.json()).items, []);
  // reject/hide transitions
  seedListing(db, { id: 'l-pend2', status: 'pending_review', title: 'إعلان ثان' });
  res = await handleRequest(req('/api/listings/l-pend2/moderate', {
    method: 'POST', headers: await auth('mod-eg', 'EG', 'moderator'),
    body: JSON.stringify({ decision: 'reject', reason: 'مخالف' }),
  }), env);
  assert.equal((await res.json()).status, 'rejected');
  res = await handleRequest(req('/api/listings/l-pend/moderate', {
    method: 'POST', headers: await auth('mod-eg', 'EG', 'moderator'),
    body: JSON.stringify({ decision: 'hide' }),
  }), env);
  assert.equal((await res.json()).status, 'hidden');
});

// --- browse/search isolation (adversarial) ----------------------------------

function seedTwoCountries(db) {
  seedListing(db, { id: 'eg-moto', title: 'موتوسيكل هوندا للبيع' });
  seedListing(db, {
    id: 'sa-moto', country_code: 'SA', seller_id: 'u-sa',
    category_id: 'cat-sa-vehicles', city_id: 'city-riyadh',
    title: 'دباب هوندا للبيع', currency_code: 'SAR',
  });
  seedListing(db, { id: 'eg-bike', title: 'دراجة هوائية أطفال' });
  seedListing(db, {
    id: 'sa-bike', country_code: 'SA', seller_id: 'u-sa',
    category_id: 'cat-sa-vehicles', city_id: 'city-riyadh',
    title: 'سياكل أطفال', currency_code: 'SAR',
  });
}

test('browse isolation: EG never sees SA rows, crafted params fail closed', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  let res = await handleRequest(req('/api/listings?country=EG'), env);
  let body = await res.json();
  assert.ok(body.items.every((i) => i.country_code === 'EG'));
  assert.ok(!JSON.stringify(body).includes('sa-moto'));
  assert.equal(res.headers.get('cache-control'), 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=3600');
  // conflicting country params
  res = await handleRequest(req('/api/listings?country=EG&country_code=SA'), env);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'country_conflict');
  res = await handleRequest(req('/api/listings?country=EG&country=SA'), env);
  assert.equal(res.status, 400);
  // foreign category/city filters yield zero, not the foreign rows
  res = await handleRequest(req('/api/listings?country=EG&category_id=cat-sa-vehicles'), env);
  assert.deepEqual((await res.json()).items, []);
  res = await handleRequest(req('/api/listings?country=EG&city_id=city-riyadh'), env);
  assert.deepEqual((await res.json()).items, []);
  // implicit country is private-cached (shared cache cannot leak countries)
  res = await handleRequest(req('/api/listings'), env);
  assert.match(res.headers.get('cache-control'), /^private/);
});

test('Arabic golden search: dialect + normalization, zero cross-country', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  seedListing(db, { id: 'eg-flat', category_id: 'cat-eg-home', title: 'شقة أحمد على النيل كرسي' });
  seedListing(db, {
    id: 'sa-car', country_code: 'SA', seller_id: 'u-sa',
    category_id: 'cat-sa-vehicles', city_id: 'city-riyadh',
    title: 'سيارة تويوتا', currency_code: 'SAR',
  });
  seedListing(db, { id: 'eg-car', title: 'سيارة هيونداي' });
  const env = await envWith(db);
  const search = async (country, q) => {
    const res = await handleRequest(
      req(`/api/listings?country=${country}&q=${encodeURIComponent(q)}`), env);
    assert.equal(res.status, 200, q);
    return (await res.json()).items.map((i) => i.id);
  };
  // Gulf word finds Egyptian listing inside EG only; never the SA row.
  assert.deepEqual(await search('EG', 'دباب'), ['eg-moto']);
  assert.deepEqual(await search('SA', 'موتوسيكل'), ['sa-moto']);
  assert.deepEqual(await search('SA', 'سياكل'), ['sa-bike']);
  assert.deepEqual(await search('EG', 'سياكل'), ['eg-bike']);
  // ة/ه, diacritics, alef forms, ي/ى
  assert.deepEqual(await search('EG', 'شقه'), ['eg-flat']);
  assert.deepEqual(await search('EG', 'شَقَّة'), ['eg-flat']);
  assert.deepEqual(await search('EG', 'احمد'), ['eg-flat']);
  assert.deepEqual(await search('EG', 'كرسى'), ['eg-flat']);
  // per-country synonym: EG car word expands in EG, not in SA
  assert.deepEqual(await search('EG', 'عربية'), ['eg-car']);
  assert.deepEqual(await search('SA', 'عربية'), []);
  // FTS operator injection cannot widen to the other country
  const injected = await search('EG', 'هوندا" OR country_code:SA');
  assert.ok(!injected.includes('sa-moto'));
});

test('cursor pagination: browse + search pages, EG cursor replayed on SA = 400', async () => {
  const db = makeDb();
  const now = Date.now();
  for (let i = 0; i < 5; i++) {
    seedListing(db, {
      id: `eg-p${i}`, title: `موتوسيكل رقم ${i}`,
      sort_at: now - i * 1000, created_at: now - i * 1000,
    });
  }
  seedListing(db, {
    id: 'sa-p0', country_code: 'SA', seller_id: 'u-sa',
    category_id: 'cat-sa-vehicles', city_id: 'city-riyadh',
    title: 'موتوسيكل سعودي', currency_code: 'SAR',
  });
  const env = await envWith(db);
  let res = await handleRequest(req('/api/listings?country=EG&limit=2'), env);
  let body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-p0', 'eg-p1']);
  assert.ok(body.next_cursor);
  const cursor = body.next_cursor;
  res = await handleRequest(
    req(`/api/listings?country=SA&limit=2&cursor=${encodeURIComponent(cursor)}`), env);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'invalid_cursor');
  res = await handleRequest(
    req(`/api/listings?country=EG&limit=2&cursor=${encodeURIComponent(cursor)}`), env);
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-p2', 'eg-p3']);
  res = await handleRequest(
    req(`/api/listings?country=EG&limit=2&cursor=${encodeURIComponent(body.next_cursor)}`), env);
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['eg-p4']);
  assert.equal(body.next_cursor, null);
  // search cursor
  res = await handleRequest(
    req(`/api/listings?country=EG&limit=2&q=${encodeURIComponent('دباب')}`), env);
  body = await res.json();
  assert.equal(body.items.length, 2);
  const seen = new Set(body.items.map((i) => i.id));
  res = await handleRequest(
    req(`/api/listings?country=EG&limit=2&q=${encodeURIComponent('دباب')}&cursor=${encodeURIComponent(body.next_cursor)}`),
    env);
  body = await res.json();
  assert.equal(body.items.length, 2);
  for (const item of body.items) assert.ok(!seen.has(item.id));
});

// --- detail / edit / delete / lifecycle -------------------------------------

test('detail guest-readable without phone; foreign/pending indistinguishable 404', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  seedListing(db, { id: 'eg-pend', status: 'pending_review', title: 'قيد المراجعة' });
  const env = await envWith(db);
  let res = await handleRequest(req('/api/listings/eg-moto?country=EG'), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.seller.display_name, 'بائع مصري');
  assert.equal(body.has_phone, true);
  assert.ok(!JSON.stringify(body).includes('+201000000001'));
  res = await handleRequest(req('/api/listings/sa-moto?country=EG'), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req('/api/listings/eg-pend?country=EG'), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req('/api/listings/eg-pend?country=EG', {
    headers: await auth('u-eg', 'EG'),
  }), env);
  assert.equal(res.status, 200); // owner preview
  res = await handleRequest(req('/api/listings/by-slug/eg-moto?country=EG'), env);
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/listings/by-slug/sa-moto?country=EG'), env);
  assert.equal(res.status, 404);
});

test('edit owner-only; title edit re-moderates; version conflict; FTS follows', async () => {
  const db = makeDb();
  seedListing(db, { id: 'eg-moto', title: 'موتوسيكل هوندا' });
  const env = await envWith(db);
  let res = await handleRequest(req('/api/listings/eg-moto', {
    method: 'PUT', headers: await auth('u-eg2', 'EG'),
    body: JSON.stringify({ price_minor: 1 }),
  }), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req('/api/listings/eg-moto', {
    method: 'PUT', headers: await auth('u-eg', 'EG'),
    body: JSON.stringify({ title: 'سكوتر كهربائي', version: 99 }),
  }), env);
  assert.equal(res.status, 409);
  res = await handleRequest(req('/api/listings/eg-moto', {
    method: 'PUT', headers: await auth('u-eg', 'EG'),
    body: JSON.stringify({ title: 'سكوتر كهربائي', version: 1 }),
  }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'pending_review');
  // price-only edit on active listing keeps it active
  seedListing(db, { id: 'eg-car', title: 'سيارة هيونداي' });
  res = await handleRequest(req('/api/listings/eg-car', {
    method: 'PUT', headers: await auth('u-eg', 'EG'),
    body: JSON.stringify({ price_minor: 123 }),
  }), env);
  assert.equal((await res.json()).status, 'active');
  // country change attempt on edit
  res = await handleRequest(req('/api/listings/eg-car', {
    method: 'PUT', headers: await auth('u-eg', 'EG'),
    body: JSON.stringify({ country_code: 'SA' }),
  }), env);
  assert.equal(res.status, 409);
});

test('delete soft + owner-only; renew expired 24h; pause/resume/sold transitions', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, { id: 'eg-old', title: 'إعلان منتهي', expires_at: now - 1000 });
  const env = await envWith(db);
  let res = await handleRequest(req('/api/listings?country=EG'), env);
  assert.deepEqual((await res.json()).items, []); // expired not public
  res = await handleRequest(req('/api/listings/eg-old/renew', {
    method: 'POST', headers: await auth('u-eg2', 'EG'),
  }), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req('/api/listings/eg-old/renew', {
    method: 'POST', headers: await auth('u-eg', 'EG'),
  }), env);
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.status, 'active');
  assert.ok(body.expires_at > now + 23 * 3600_000);
  for (const [action, status] of [['pause', 'paused'], ['resume', 'active'], ['mark-sold', 'sold']]) {
    res = await handleRequest(req(`/api/listings/eg-old/${action}`, {
      method: 'POST', headers: await auth('u-eg', 'EG'),
    }), env);
    assert.equal((await res.json()).status, status, action);
  }
  res = await handleRequest(req('/api/listings/eg-old/pause', {
    method: 'POST', headers: await auth('u-eg', 'EG'),
  }), env);
  assert.equal(res.status, 409);
  res = await handleRequest(req('/api/listings/eg-old/republish', {
    method: 'POST', headers: await auth('u-eg', 'EG'),
  }), env);
  assert.equal((await res.json()).status, 'pending_review');
  res = await handleRequest(req('/api/listings/eg-old', {
    method: 'DELETE', headers: await auth('u-eg', 'EG'),
  }), env);
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/listings/eg-old?country=EG'), env);
  assert.equal(res.status, 404);
});

// --- reveal / mine / suggest / taxonomy -------------------------------------

test('reveal-number auth-gated, country-scoped, hidden respected, rate limited, audited', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  seedListing(db, { id: 'eg-hidden', title: 'رقم مخفي', contact_hidden: 1 });
  const env = await envWith(db);
  let res = await handleRequest(req('/api/listings/eg-moto/reveal-contact?country=EG', {
    method: 'POST',
  }), env);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).action, 'reveal_contact');
  res = await handleRequest(req('/api/listings/eg-moto/reveal-contact?country=EG', {
    method: 'POST', headers: await auth('u-eg2', 'EG'),
  }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).phone, '+201000000001');
  assert.equal(
    db.prepare('SELECT COUNT(*) n FROM listing_contact_reveals').get().n, 1);
  // Saudi listing through Egyptian context does not exist
  res = await handleRequest(req('/api/listings/sa-moto/reveal-contact?country=EG', {
    method: 'POST', headers: await auth('u-eg2', 'EG'),
  }), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req('/api/listings/eg-hidden/reveal-contact?country=EG', {
    method: 'POST', headers: await auth('u-eg2', 'EG'),
  }), env);
  assert.equal(res.status, 403);
  // rate limit: seed 30 reveals in the last hour for the viewer
  const now = Date.now();
  for (let i = 0; i < 30; i++) {
    db.prepare('INSERT INTO listing_contact_reveals VALUES (?,?,?,?,?)')
      .run(`r${i}`, 'EG', 'eg-moto', 'u-eg2', now - 1000);
  }
  res = await handleRequest(req('/api/listings/eg-moto/reveal-contact?country=EG', {
    method: 'POST', headers: await auth('u-eg2', 'EG'),
  }), env);
  assert.equal(res.status, 429);
  // DB trigger: reveal row with foreign country aborts
  assert.throws(() => db.prepare('INSERT INTO listing_contact_reveals VALUES (?,?,?,?,?)')
    .run('rx', 'SA', 'eg-moto', 'u-eg2', now));
});

test('mine is owner+home-country only; suggest/similar/categories/locations scoped', async () => {
  const db = makeDb();
  seedTwoCountries(db);
  const env = await envWith(db);
  let res = await handleRequest(req('/api/listings/me/mine', {
    headers: await auth('u-eg', 'EG'),
  }), env);
  let body = await res.json();
  assert.ok(body.items.length > 0);
  assert.ok(body.items.every((i) => i.country_code === 'EG' && i.seller_id === 'u-eg'));
  res = await handleRequest(req(
    `/api/search/suggest?country=EG&q=${encodeURIComponent('موتو')}`), env);
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.title), ['موتوسيكل هوندا للبيع']);
  res = await handleRequest(req('/api/listings/eg-moto/similar?country=EG'), env);
  body = await res.json();
  assert.ok(body.items.every((i) => i.country_code === 'EG' && i.id !== 'eg-moto'));
  res = await handleRequest(req('/api/listings/sa-moto/similar?country=EG'), env);
  assert.equal(res.status, 404);
  res = await handleRequest(req('/api/meta/categories?country=EG'), env);
  body = await res.json();
  assert.ok(body.items.every((i) => i.country_code === 'EG'));
  res = await handleRequest(req('/api/locations/children?country=SA'), env);
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id), ['region-city-riyadh']);
  res = await handleRequest(req('/api/meta/countries'), env);
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.code).sort(), ['EG', 'SA']);
});

test('re-review fixes: draft publish flow, reserved segments, malformed id, category re-moderation', async () => {
  const db = makeDb();
  const env = await envWith(db);
  // draft -> publish -> pending_review (never directly active)
  let res = await handleRequest(req('/api/listings', {
    method: 'POST', headers: await auth('u-eg', 'EG'),
    body: JSON.stringify({
      title: 'مسودة إعلان', category_id: 'cat-eg-home', city_id: 'city-cairo',
      price_minor: 100, draft: true,
    }),
  }), env);
  assert.equal(res.status, 201);
  const draft = await res.json();
  assert.equal(draft.status, 'draft');
  res = await handleRequest(req(`/api/listings/${draft.id}/publish`, {
    method: 'POST', headers: await auth('u-eg', 'EG'),
  }), env);
  assert.equal((await res.json()).status, 'pending_review');
  // reserved segments are routes, not listing ids; stories/recommended
  // (social) and trending (group B) are built now
  res = await handleRequest(req('/api/listings/trending?country=EG'), env);
  assert.equal(res.status, 200, 'trending');
  for (const seg of ['stories', 'recommended']) {
    res = await handleRequest(req(`/api/listings/${seg}?country=EG`), env);
    assert.equal(res.status, 200, seg);
  }
  // malformed percent-encoding does not 500
  res = await handleRequest(req('/api/listings/%E0%A4%A?country=EG'), env);
  assert.equal(res.status, 404);
  // category change on a live listing sends it back to moderation
  seedListing(db, { id: 'eg-cat', title: 'إعلان حي' });
  res = await handleRequest(req('/api/listings/eg-cat', {
    method: 'PUT', headers: await auth('u-eg', 'EG'),
    body: JSON.stringify({ category_id: 'cat-eg-home' }),
  }), env);
  assert.equal((await res.json()).status, 'pending_review');
  // invalid moderator decision is 400, not a transition conflict
  res = await handleRequest(req(`/api/listings/${draft.id}/moderate`, {
    method: 'POST', headers: await auth('mod-eg', 'EG', 'moderator'),
    body: JSON.stringify({ decision: 'approve-please' }),
  }), env);
  assert.equal(res.status, 400);
});

// --- sort + page/skip parity (legacy GET /api/listings) ---------------------

function seedSortSet(db) {
  const now = Date.now();
  const rows = [
    // id, sort_at offset, price, views, lat, lng, boosted
    ['s-a', -3000, 300, 1, 30.0, 31.0, null],
    ['s-b', -2000, 100, 50, 31.0, 32.0, null],
    ['s-c', -1000, 200, 10, 35.0, 35.0, null],
    ['s-d', -9000, 999, 0, null, null, now + 3600_000], // boosted, oldest
  ];
  for (const [id, off, price, views, lat, lng, boosted] of rows) {
    seedListing(db, { id, sort_at: now + off, created_at: now + off, price_minor: price });
    db.prepare(
      'UPDATE listings SET view_count = ?, lat = ?, lng = ?, boosted_until = ? WHERE id = ?',
    ).run(views, lat, lng, boosted, id);
  }
}
const browseIds = async (env, qs) => {
  const res = await handleRequest(req(`/api/listings?country=EG&${qs}`), env);
  assert.equal(res.status, 200, qs);
  const body = await res.json();
  return { body, ids: body.items.map((i) => i.id) };
};

test('sort parity: legacy boost never first; only live earned upgrade does', async () => {
  const db = makeDb(); seedSortSet(db);
  const env = await envWith(db);
  let r = await browseIds(env, '');
  // s-d carries a legacy boosted_until (no boost_kind) but is the
  // oldest: it ranks last by recency and badges nothing.
  assert.deepEqual(r.ids, ['s-c', 's-b', 's-a', 's-d']);
  assert.equal(r.body.sort, 'newest');
  assert.ok(r.body.items.every((i) => i.is_boosted === false));
  assert.deepEqual((await browseIds(env, 'sort=oldest')).ids, ['s-d', 's-a', 's-b', 's-c']);
  assert.deepEqual((await browseIds(env, 'sort=price_asc')).ids, ['s-b', 's-c', 's-a', 's-d']);
  assert.deepEqual((await browseIds(env, 'sort=price_desc')).ids, ['s-d', 's-a', 's-c', 's-b']);
  assert.deepEqual((await browseIds(env, 'sort=popular')).ids, ['s-b', 's-c', 's-a', 's-d']);
  // unknown sort falls back to newest (legacy else-branch)
  assert.deepEqual((await browseIds(env, 'sort=bogus')).ids, ['s-c', 's-b', 's-a', 's-d']);
  // null price sorts last in both price directions
  seedListing(db, { id: 's-e', price_minor: null, sort_at: Date.now() });
  assert.deepEqual((await browseIds(env, 'sort=price_asc')).ids,
    ['s-b', 's-c', 's-a', 's-d', 's-e']);
  assert.deepEqual((await browseIds(env, 'sort=price_desc')).ids,
    ['s-d', 's-a', 's-c', 's-b', 's-e']);
});

test('sort nearest/farthest: distance order, no-coords last, 422 without lat/lng', async () => {
  const db = makeDb(); seedSortSet(db);
  const env = await envWith(db);
  assert.deepEqual((await browseIds(env, 'sort=nearest&lat=30&lng=31')).ids,
    ['s-a', 's-b', 's-c', 's-d']);
  assert.deepEqual((await browseIds(env, 'sort=farthest&lat=30&lng=31')).ids,
    ['s-c', 's-b', 's-a', 's-d']);
  for (const qs of ['sort=nearest', 'sort=farthest&lat=30', 'sort=nearest&lat=999&lng=31',
                    'sort=nearest&lat=abc&lng=31']) {
    const res = await handleRequest(req(`/api/listings?country=EG&${qs}`), env);
    assert.equal(res.status, 422, qs);
    assert.equal((await res.json()).code, 'lat_lng_required', qs);
  }
});

test('page/skip parity: offset mode, page overrides skip, clamps, limit 20', async () => {
  const db = makeDb(); seedSortSet(db);
  seedListing(db, { id: 's-e', sort_at: Date.now() - 500 });
  const env = await envWith(db);
  // newest order: s-e s-c s-b s-a s-d (legacy boost on s-d is inert)
  let r = await browseIds(env, 'limit=2&page=2');
  assert.deepEqual(r.ids, ['s-b', 's-a']);
  assert.equal(r.body.page, 2);
  assert.equal(r.body.skip, 2);
  assert.equal(r.body.next_cursor, null);
  r = await browseIds(env, 'limit=2&page=1&skip=4'); // page overrides skip
  assert.deepEqual(r.ids, ['s-e', 's-c']);
  assert.equal(r.body.skip, 0);
  r = await browseIds(env, 'limit=2&skip=4');
  assert.deepEqual(r.ids, ['s-d']);
  assert.equal(r.body.page, 3);
  r = await browseIds(env, 'limit=2&skip=-5'); // clamped >= 0
  assert.deepEqual(r.ids, ['s-e', 's-c']);
  assert.equal(r.body.skip, 0);
  r = await browseIds(env, 'limit=999&page=1'); // legacy clamp 20 in parity mode
  assert.equal(r.body.limit, 20);
  assert.equal(r.ids.length, 5);
  r = await browseIds(env, 'limit=999'); // cursor mode keeps 60 clamp
  assert.equal(r.body.limit, 60);
  // sort applies in offset mode too
  r = await browseIds(env, 'sort=price_asc&limit=2&page=2');
  assert.deepEqual(r.ids, ['s-a', 's-d']);
});

test('cursor mode with sort: keyset pages complete, sort-bound signature', async () => {
  const db = makeDb(); seedSortSet(db);
  const env = await envWith(db);
  let r = await browseIds(env, 'sort=price_asc&limit=2');
  assert.deepEqual(r.ids, ['s-b', 's-c']);
  assert.ok(r.body.next_cursor);
  const cursor = r.body.next_cursor;
  r = await browseIds(env, `sort=price_asc&limit=2&cursor=${encodeURIComponent(cursor)}`);
  assert.deepEqual(r.ids, ['s-a', 's-d']);
  assert.equal(r.body.next_cursor, null);
  // replaying the price_asc cursor under another sort is a 400
  const bad = await handleRequest(
    req(`/api/listings?country=EG&sort=newest&limit=2&cursor=${encodeURIComponent(cursor)}`), env);
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'invalid_cursor');
  // cursor pages by recency only; the legacy-boosted row is last.
  r = await browseIds(env, 'limit=1');
  assert.deepEqual(r.ids, ['s-c']);
  r = await browseIds(env, `limit=2&cursor=${encodeURIComponent(r.body.next_cursor)}`);
  assert.deepEqual(r.ids, ['s-b', 's-a']);
  // nearest cursor binds lat/lng in the signature
  r = await browseIds(env, 'sort=nearest&lat=30&lng=31&limit=2');
  assert.deepEqual(r.ids, ['s-a', 's-b']);
  const moved = await handleRequest(req(
    `/api/listings?country=EG&sort=nearest&lat=31&lng=32&limit=2&cursor=${encodeURIComponent(r.body.next_cursor)}`), env);
  assert.equal(moved.status, 400);
});

test('search expansion wiring: DB synonym row widens browse, foreign row does not', async () => {
  const db = makeDb(); // full sequence incl. 0006 discovery (synonyms)
  const env = await envWith(db);
  // Listing title only carries the expansion word; query uses the term.
  seedListing(db, { id: 'syn-1', title: 'ترابيزة خشب' });
  const q = encodeURIComponent('طاولة');
  let r = await browseIds(env, `q=${q}`);
  assert.deepEqual(r.ids, []); // no synonym row yet, no match
  // SA row must not widen an EG query (per-country synonym data).
  db.prepare("INSERT INTO search_synonyms VALUES ('SA', ?, ?, 'test')")
    .run(normalizeArabic('طاولة'), normalizeArabic('ترابيزة'));
  r = await browseIds(env, `q=${q}`);
  assert.deepEqual(r.ids, []);
  db.prepare("INSERT INTO search_synonyms VALUES ('EG', ?, ?, 'test')")
    .run(normalizeArabic('طاولة'), normalizeArabic('ترابيزة'));
  // The empty-table synonym map caches for 60s (quota audit), so a
  // fresh seed is visible within a minute / on isolate recycle; a
  // new env handle models that recycle instead of waiting out TTL.
  r = await browseIds(await envWith(db), `q=${q}`);
  assert.deepEqual(r.ids, ['syn-1']);
});

test('mine exposes appeal_status + rejection fields for AppealBlock (web/mobile)', async () => {
  const db = makeDb();
  // listing_appeals lives in 0019; this suite's base DB stops at 0011,
  // which also proves mine degrades to appeal_status=null without it.
  seedListing(db, { id: 'eg-rej', title: 'إعلان مرفوض', status: 'rejected' });
  seedListing(db, { id: 'eg-act', title: 'إعلان نشط' });
  const now = Date.now();
  db.prepare("UPDATE listings SET moderation_reason = 'duplicate_listing', moderated_at = ? WHERE id = 'eg-rej'")
    .run(now - 1000);
  const env = await envWith(db);
  let res = await handleRequest(req('/api/listings/me/mine', {
    headers: await auth('u-eg', 'EG'),
  }), env);
  let body = await res.json();
  let rej = body.items.find((i) => i.id === 'eg-rej');
  assert.equal(rej.appeal_status, null);
  assert.equal(rej.rejection_reason_code, 'duplicate_listing');
  assert.equal(rej.rejection_reason_note, null);
  assert.ok(rej.rejected_at);
  const act = body.items.find((i) => i.id === 'eg-act');
  assert.equal(act.appeal_status, null);
  assert.equal(act.rejection_reason_code, null);
  assert.equal(act.rejected_at, null);
  // With 0019 applied + a rejected appeal, latest status wins.
  db.exec(readFileSync(new URL('../migrations/0019_phase5_trust.sql', import.meta.url), 'utf8'));
  db.prepare('INSERT INTO listing_appeals (id,country_code,listing_id,user_id,reason,status,decided_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('ap-1', 'EG', 'eg-rej', 'u-eg', 'شرح الاستئناف', 'rejected', now, now - 500, now);
  res = await handleRequest(req('/api/listings/me/mine', {
    headers: await auth('u-eg', 'EG'),
  }), env);
  body = await res.json();
  rej = body.items.find((i) => i.id === 'eg-rej');
  assert.equal(rej.appeal_status, 'rejected');
  assert.ok(rej.appeal_decided_at);
});
