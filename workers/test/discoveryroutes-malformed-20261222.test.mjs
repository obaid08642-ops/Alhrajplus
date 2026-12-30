// Malformed-input regression tests for discovery-routes (2026-12-22).
// Fake D1-shaped DB: handlers matched by SQL substring, binds recorded.
// Country isolation is structural: no foreign row is ever relabelled,
// no garbage row/count/write-result fakes a success, and no internal
// error message leaves the handler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleDiscoveryRoute } from '../src/discovery-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const NOW = Date.now();
const KEY = 'test-signing-key-discovery-routes-0123456789';
const listingRow = (p = {}) => ({ id: 'l-eg-1', country_code: 'EG', seller_id: 'u-eg',
  category_id: 'cat-eg', city_id: 'city-cairo', region_id: null, district_id: null,
  slug: 'bike-eg', title: 'دراجة جيدة', description: 'وصف جيد', price_minor: 500000,
  currency_code: 'EGP', price_type: 'fixed', condition: 'used', status: 'active',
  attrs_json: '{}', lat: 30.0444, lng: 31.2357, view_count: 10, favorite_count: 1,
  comment_count: 0, contact_hidden: 0, show_phone: 1, sort_at: NOW,
  published_at: NOW - 1000, renewed_at: null, expires_at: NOW + 86400000,
  created_at: NOW - 2000, updated_at: NOW - 1000, deleted_at: null, version: 1,
  seller_has_phone: 1, city_name_ar: 'القاهرة', category_name_ar: 'دراجات', ...p });
const pinRow = (p = {}) => ({ id: 'l-eg-1', country_code: 'EG', slug: 'bike-eg',
  title: 'دراجة جيدة', price_minor: 500000, currency_code: 'EGP',
  category_id: 'cat-eg', city_id: 'city-cairo', lat: 30.0444, lng: 31.2357,
  sort_at: NOW, ...p });
const userRow = (p = {}) => ({ id: 'u-eg', country_code: 'EG',
  display_name: 'بائع مصري', role: 'user', status: 'active', deleted_at: null,
  created_at: NOW - 86400000, email_verified_at: NOW - 1000,
  phone_verified_at: null, ...p });
const collectionRow = (p = {}) => ({ id: 'col-1', country_code: 'EG',
  owner_id: 'u-eg', title: 'مجموعتي', created_at: NOW - 1000,
  updated_at: NOW - 1000, ...p });

function fakeDb(extra = []) {
  const binds = []; const runs = [];
  const handlers = [...extra];
  const on = (m, patch) => handlers.push({ m, ...patch });
  on('FROM categories', { first: (sql, a) => ({ id: a[0], country_code: a[1] }) });
  on('FROM locations', { first: (sql, a) => ({ id: a[0], country_code: a[1] }) });
  on('FROM countries', { first: { code: 'EG', currency_code: 'EGP', is_active: 1 } });
  on('COUNT(*) AS n FROM listings', { first: { n: 3 } });
  on('COUNT(*) AS n FROM collection_members', { first: { n: 1 } });
  on('COUNT(*) AS n FROM collection_items', { first: { n: 1 } });
  on('FROM sessions', { first: async (sql, a) => ({
    user_id: 'u-eg', token_hash: await sha256Hex(globalThis.__tok),
    expires_at: NOW + 86400000, revoked_at: null }) });
  on('FROM users WHERE id = ? AND country_code = ?',
    { first: (sql, a) => userRow({ id: a[0], country_code: a[1] }) });
  on('FROM users WHERE id = ?', { first: (sql, a) => userRow({ id: a[0] }) });
  on('WHERE l.id = ?', { first: (sql, a) => listingRow({ id: a[0], country_code: a[1] }) });
  on('FROM listings l', { all: { results: [listingRow()] }, first: listingRow() });
  on('SELECT user_id FROM collection_members WHERE collection_id = ? AND country_code = ?',
    { all: { results: [{ user_id: 'u-eg' }] } });
  on('FROM collection_items ci', { all: { results: [listingRow()] } });
  on('FROM shared_collections c', { all: { results: [collectionRow()] }, first: collectionRow() });
  on('FROM shared_collections WHERE id = ?',
    { first: (sql, a) => collectionRow({ id: a[0], country_code: a[1] }) });
  on('FROM collection_members WHERE collection_id = ? AND user_id = ?', { first: null });
  on('FROM collection_items WHERE collection_id = ? AND listing_id = ?', { first: null });
  const db = { binds, runs, batchResult: undefined,
    prepare(sql) {
      const stmt = { args: [], bind(...a) { stmt.args = a; binds.push([sql, a]); return stmt; },
        async run() { runs.push(sql);
          const h = handlers.find((x) => sql.includes(x.m) && 'run' in x);
          const out = h ? (typeof h.run === 'function' ? h.run(sql, stmt.args) : h.run)
            : { meta: { changes: 1 } };
          if (out instanceof Error) throw out; return out; },
        async first() { const h = handlers.find((x) => sql.includes(x.m) && 'first' in x);
          const out = h ? (typeof h.first === 'function' ? h.first(sql, stmt.args) : h.first) : null;
          if (out instanceof Error) throw out; return out; },
        async all() { const h = handlers.find((x) => sql.includes(x.m) && 'all' in x);
          const out = h ? (typeof h.all === 'function' ? h.all(sql, stmt.args) : h.all)
            : { results: [] };
          if (out instanceof Error) throw out; return out; } };
      return stmt;
    },
    async batch(stmts) {
      if (db.batchResult !== undefined) return db.batchResult;
      const out = []; for (const s of stmts) out.push(await s.run()); return out;
    } };
  return db;
}
const makeEnv = (db, patch = {}) => ({ DB: db, DEFAULT_COUNTRY: 'EG',
  PUBLIC_SITE_URL: 'https://example.test', SESSION_SIGNING_KEY: KEY, ...patch });
async function call(env, method, path, body, headers = {}, cf) {
  const url = new URL(`https://example.test${path}`);
  const req = new Request(url, { method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined
      : typeof body === 'string' ? body : JSON.stringify(body) });
  if (cf !== undefined) Object.defineProperty(req, 'cf', { value: cf });
  return handleDiscoveryRoute(req, env, url);
}
async function authHeaders() {
  const tok = await signSessionJwt(
    { sub: 'u-eg', country: 'EG', role: 'user', sid: crypto.randomUUID() },
    KEY, { nowMs: NOW });
  globalThis.__tok = tok;
  return { authorization: `Bearer ${tok}` };
}
const badBind = (db) => db.binds.some(([, a]) => a.some((v) =>
  v === undefined || typeof v === 'bigint' || (v !== null && typeof v === 'object')));

test('containment: DB throw is a generic 500, no leak', async () => {
  const db = fakeDb([{ m: 'FROM listings l', all: new Error('db boom secret') }]);
  const r = await call(makeEnv(db), 'GET', '/api/listings/map/nearby?country=EG');
  assert.equal(r.status, 500);
  assert.ok(!(await r.text()).includes('secret'));
});

test('country params: empty/padded/duplicate/huge never silently resolved', async () => {
  const env = makeEnv(fakeDb());
  for (const p of ['/api/listings/map/nearby?country=',
    '/api/listings/map/nearby?country=%20EG%20',
    '/api/listings/map/nearby?country=EG&country=EG',
    `/api/listings/map/nearby?country=${'X'.repeat(5000)}`]) {
    const r = await call(env, 'GET', p);
    assert.equal(r.status, 400, p);
    assert.ok((await r.text()).length < 500, p);
  }
  assert.equal((await call(env, 'GET', '/api/listings/map/nearby?country=EG')).status, 200);
});

test('query params: duplicate/padded/malformed limit, q, ids, bounds rejected', async () => {
  const env = makeEnv(fakeDb());
  for (const p of [
    '/api/listings/map/nearby?country=EG&limit=10&limit=20',
    '/api/listings/map/nearby?country=EG&limit=%2010',
    '/api/listings/map/nearby?country=EG&q=a&q=b',
    '/api/listings/map/nearby?country=EG&category_id=%20cat-eg',
    '/api/listings/map/nearby?country=EG&min_lat=1&min_lat=2&max_lat=3',
    '/api/sellers/u-eg/listings?country=EG&limit=abc',
    '/api/sellers/u-eg/listings?country=EG&limit=2.5',
    '/api/geo/reverse?lat=1&lat=2&lng=3',
  ]) assert.equal((await call(env, 'GET', p)).status, 400, p);
});

test('path ids: padded/huge/traversal are 404 and never bound', async () => {
  const db = fakeDb(); const env = makeEnv(db);
  assert.equal((await call(env, 'GET', '/api/sellers/%20u-eg?country=EG')).status, 404);
  assert.equal((await call(env, 'GET',
    '/api/listings/..%2F..%2Fetc/share-pack?country=EG')).status, 404);
  assert.ok(!badBind(db));
  assert.ok(!db.binds.some(([, a]) => a.some((v) => typeof v === 'string' && v.includes('/'))));
});

test('map pins: garbage/foreign rows dropped, slug sanitized, capped', async () => {
  const db = fakeDb([{ m: 'FROM listings l', all: { results: [
    pinRow({ country_code: 'SA' }), pinRow({ price_minor: 10n }),
    pinRow({ lat: '30' }), pinRow({ currency_code: 'javascript:' }),
    pinRow({ slug: '../../etc' })] } }]);
  const r = await call(makeEnv(db), 'GET', '/api/listings/map/nearby?country=EG');
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.count, 1);
  assert.equal(body.items[0].slug, null);
});

test('seller: foreign/mismatched/garbage rows 404, garbage count 500', async () => {
  let db = fakeDb([{ m: 'FROM users', first: userRow({ country_code: 'SA' }) }]);
  assert.equal((await call(makeEnv(db), 'GET', '/api/sellers/u-eg?country=EG')).status, 404);
  db = fakeDb([{ m: 'FROM users', first: userRow({ email_verified_at: 'yes' }) }]);
  const r = await call(makeEnv(db), 'GET', '/api/sellers/u-eg?country=EG');
  assert.equal((await r.json()).email_verified, false);
  db = fakeDb([{ m: 'COUNT(*) AS n FROM listings', first: { n: '3' } }]);
  assert.equal((await call(makeEnv(db), 'GET', '/api/sellers/u-eg?country=EG')).status, 500);
});

test('collections: body byte cap, duplicate keys, aliases, fake changes', async () => {
  const headers = await authHeaders();
  let db = fakeDb(); let env = makeEnv(db);
  const big = JSON.stringify({ title: 'ab', pad: 'م'.repeat(40000) });
  assert.equal((await call(env, 'POST', '/api/collections', big, headers)).status, 400);
  assert.equal((await call(env, 'POST', '/api/collections',
    '{"title":"ab","title":"cd"}', headers)).status, 400);
  assert.equal((await call(env, 'POST', '/api/collections',
    { title: 'ab', country: ['EG'] }, headers)).status, 400);
  assert.equal((await call(env, 'POST', '/api/collections',
    { title: 'ab', cc: 'SA' }, headers)).status, 409);
  db = fakeDb([{ m: 'INSERT INTO shared_collections', run: { meta: { changes: '1' } } }]);
  env = makeEnv(db);
  assert.equal((await call(env, 'POST', '/api/collections', { title: 'ab' }, headers)).status, 500);
  db = fakeDb(); db.batchResult = [{ meta: { changes: 1 } }, { meta: { changes: 0 } }];
  env = makeEnv(db);
  assert.equal((await call(env, 'POST', '/api/collections',
    { title: 'ab', listing_ids: ['l-eg-1'] }, headers)).status, 500);
  assert.ok(db.runs.some((s) => s.includes('DELETE FROM shared_collections')));
});

test('collections join/add: country-scoped existing, mismatch, fake changes', async () => {
  const headers = await authHeaders();
  const db = fakeDb(); const env = makeEnv(db);
  assert.equal((await call(env, 'POST', '/api/collections/col-1/join',
    { country: 'SA' }, headers)).status, 409);
  assert.equal((await call(env, 'POST', '/api/collections/col-1/items',
    { listing_id: 'l-eg-1', country: 'SA' }, headers)).status, 409);
  // S15 privacy: bare-id join is closed without the owner invite.
  const r = await call(env, 'POST', '/api/collections/col-1/join', {}, headers);
  assert.equal(r.status, 403);
  assert.ok(!db.runs.some((s) => s.includes('INSERT INTO collection_members')));
});

test('share/neighbors/valuation: env injection and foreign rows contained', async () => {
  let env = makeEnv(fakeDb(), { PUBLIC_SITE_URL: 'javascript:alert(1)' });
  let r = await call(env, 'GET', '/api/listings/l-eg-1/share-pack?country=EG');
  assert.ok((await r.json()).url.startsWith('https://example.test/eg/'));
  env = makeEnv(fakeDb(), { PUBLIC_SITE_URL: { x: 1 } });
  r = await call(env, 'GET', '/api/listings/l-eg-1/share-pack?country=EG');
  assert.equal(r.status, 200);
  const db = fakeDb([{ m: 'WHERE l.id = ?', first: listingRow({ country_code: 'SA' }) }]);
  env = makeEnv(db);
  assert.equal((await call(env, 'GET', '/api/listings/l-eg-1/share-pack?country=EG')).status, 404);
  assert.equal((await call(env, 'GET', '/api/listings/l-eg-1/valuation?country=EG')).status, 404);
});

test('AI helpers: alias conflicts, cc honored, scoped id without DB fails closed', async () => {
  let env = makeEnv(fakeDb());
  assert.equal((await call(env, 'POST', '/api/valuation',
    { country: 'EG', country_code: 'SA' })).status, 400);
  assert.equal((await call(env, 'POST', '/api/valuation?country=SA',
    { country: 'EG' })).status, 400);
  let r = await call(env, 'POST', '/api/valuation', { cc: 'SA' });
  assert.equal((await r.json()).country_code, 'SA');
  assert.equal((await call(env, 'POST', '/api/valuation',
    { category: 'vehicles', category_id: 'cat-eg' })).status, 400);
  env = makeEnv(fakeDb(), { DB: undefined });
  assert.equal((await call(env, 'POST', '/api/valuation',
    { category_id: 'cat-eg' })).status, 503);
});

test('geo detect: garbage cf never echoed', async () => {
  const env = makeEnv(fakeDb());
  const r = await call(env, 'GET', '/api/geo/detect-country', undefined, {},
    { country: `EG<script>${'x'.repeat(2000)}` });
  const body = await r.json();
  assert.equal(body.country, null);
  assert.equal(body.raw_country, null);
});
