// Malformed-input regression tests for workers/src/listings-routes.ts
// (2026-12-22). Router-level rejects must happen before any DB work;
// helper/DB throws are contained as 500 JSON without internal leaks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleListingsRoute, clientCountryMismatch, isActor }
  from '../src/listings-routes.ts';

function harness(firstImpl, allImpl) {
  let prepares = 0;
  const db = { prepare() { prepares++; const s = {
    bind() { return s; },
    async first() { return firstImpl ? firstImpl() : null; },
    async all() { return allImpl ? allImpl() : { results: [] }; },
    async run() { return { meta: { changes: 1 } }; },
  }; return s; } };
  return { env: { DB: db, DEFAULT_COUNTRY: 'EG' }, prepares: () => prepares };
}
const call = (env, method, path, body) => {
  const url = new URL(`https://api.invalid${path}`);
  const req = new Request(url, { method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined || method === 'GET' ? undefined : JSON.stringify(body) });
  return handleListingsRoute(req, env, url);
};

test('huge/whitespace/control path ids rejected before DB', async () => {
  const cases = [
    ['GET', `/api/listings/${'x'.repeat(5000)}`],
    ['GET', '/api/listings/%E2%80%AE%20lst%201%0A'],
    ['GET', `/api/listings/by-slug/${'x'.repeat(5000)}`],
    ['PUT', `/api/listings/${'x'.repeat(5000)}`],
    ['POST', `/api/listings/${'x'.repeat(5000)}/pause`],
  ];
  for (const [method, path] of cases) {
    const h = harness();
    const r = await call(h.env, method, path, { title: 'New title' });
    assert.equal(r.status, 404, path.slice(0, 60));
    assert.equal(h.prepares(), 0, path.slice(0, 60));
    assert.ok((await r.text()).length < 300);
  }
});

test('huge query filter ids rejected before DB', async () => {
  for (const path of [
    `/api/listings?category_id=${'x'.repeat(5000)}`,
    `/api/meta/categories?parent_id=${'x'.repeat(5000)}`,
    `/api/locations/children?parent_id=${'x'.repeat(5000)}`,
  ]) {
    const h = harness();
    const r = await call(h.env, 'GET', path);
    assert.equal(r.status, 400, path.slice(0, 60));
    assert.equal(h.prepares(), 0, path.slice(0, 60));
  }
});

test('db throw contained as 500 json, no internal leak', async () => {
  const h = harness(null, () => { throw new Error('db boom secret'); });
  const r = await call(h.env, 'GET', '/api/listings');
  assert.equal(r.status, 500);
  assert.ok(!(await r.text()).includes('secret'));
});

test('malformed browse rows skipped, valid row kept', async () => {
  const good = { id: 'lst-1', country_code: 'EG', seller_id: 'seller-1',
    category_id: 'cat1', city_id: 'city1', slug: 'nice-car', title: 'Nice car',
    description: 'Good', price_minor: 1000, currency_code: 'EGP',
    price_type: 'fixed', condition: 'used', status: 'active', attrs_json: '{}',
    lat: null, lng: null, view_count: 1, favorite_count: 0, comment_count: 0,
    click_count: 0, contact_hidden: 0, show_phone: 1, sort_at: 1000,
    published_at: 900, renewed_at: null, expires_at: null, created_at: 800,
    updated_at: 950, deleted_at: null, version: 1, seller_has_phone: 1,
    seller_status: 'active', seller_deleted_at: null, is_boosted: 0, sort_key: 1000 };
  const h = harness(null, () => ({ results: [
    good, null, { ...good, id: 'lst-2', view_count: 10n },
    { ...good, id: 'lst-3', country_code: 'SA' }] }));
  const r = await call(h.env, 'GET', '/api/listings?country=EG');
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.items.length, 1);
  assert.equal(b.items[0].id, 'lst-1');
});

test('country mismatch echo bounded; helpers malformed-safe', async () => {
  const r = clientCountryMismatch({ country: 'x'.repeat(5000) }, 'EG');
  assert.equal(r.status, 400);
  assert.ok((await r.text()).length < 300);
  assert.equal(isActor(null), false);
  assert.equal(clientCountryMismatch(null, 'EG').status, 400);
});

test('valid guest shapes unchanged', async () => {
  const h = harness();
  const browse = await call(h.env, 'GET', '/api/listings?country=EG');
  assert.equal(browse.status, 200);
  assert.deepEqual((await browse.json()).items, []);
  const missing = await call(h.env, 'GET', '/api/listings/lst-1');
  assert.equal(missing.status, 404);
  assert.equal(await call(h.env, 'GET', '/api/other'), null);
  assert.equal(await call(h.env, 'GET', '/api/listings/recommended'), null);
});
