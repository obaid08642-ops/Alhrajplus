// Malformed-input regression tests for workers/src/social-routes.ts
// (2026-12-22). Router-level rejects must happen before any DB work;
// helper/DB throws are contained as 500 JSON without internal leaks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleSocialRoute } from '../src/social-routes.ts';

function harness(firstImpl) {
  let prepares = 0;
  const db = { prepare() { prepares++; const s = {
    bind() { return s; },
    async first() { return firstImpl ? firstImpl() : null; },
    async all() { return { results: [] }; },
    async run() { return { meta: { changes: 1 } }; },
  }; return s; } };
  return { env: { DB: db, DEFAULT_COUNTRY: 'EG' }, prepares: () => prepares };
}
const call = (env, method, path, body) => {
  const url = new URL(`https://api.invalid${path}`);
  const req = new Request(url, { method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined || method === 'GET' ? undefined : JSON.stringify(body) });
  return handleSocialRoute(req, env, url);
};

test('huge/whitespace/control path ids rejected before DB', async () => {
  const cases = [
    ['GET', `/api/sellers/${'s'.repeat(5000)}/followers`, 404],
    ['GET', '/api/sellers/%20seller%201%0A/follow-status', 404],
    ['POST', `/api/listings/stories/${'x'.repeat(5000)}/view`, 404],
    ['DELETE', '/api/listings/stories/%E2%80%AE%20st1', 404],
    ['PUT', '/api/listing-comments/%E2%80%AEc%201', 404],
    ['POST', `/api/follow/category/${'c'.repeat(5000)}`, 400],
  ];
  for (const [method, path, status] of cases) {
    const h = harness();
    const r = await call(h.env, method, path, { body: 'hi' });
    assert.equal(r.status, status, path.slice(0, 60));
    assert.equal(h.prepares(), 0, path.slice(0, 60));
    assert.ok((await r.text()).length < 300);
  }
});

test('db throw contained as 500 json, no internal leak', async () => {
  const h = harness(() => { throw new Error('db boom secret'); });
  const r = await call(h.env, 'GET', '/api/sellers/seller-1/followers');
  assert.equal(r.status, 500);
  assert.ok(!(await r.text()).includes('secret'));
});

test('malformed follower count sanitized to finite number', async () => {
  let n = 0;
  const h = harness(() => {
    n++;
    if (n === 1) return { id: 'seller-1', country_code: 'EG',
      display_name: 'S', status: 'active', deleted_at: null, created_at: 1 };
    return { n: 'lots' };
  });
  const r = await call(h.env, 'GET', '/api/sellers/seller-1/followers');
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.ok(Number.isFinite(b.total));
});

test('valid guest shapes unchanged', async () => {
  const h = harness();
  const missing = await call(h.env, 'GET', '/api/sellers/seller-1/followers');
  assert.equal(missing.status, 404);
  const feed = await call(h.env, 'GET', '/api/listings/recommended?limit=5');
  assert.equal(feed.status, 200);
  assert.deepEqual((await feed.json()).items, []);
  assert.equal(await call(h.env, 'GET', '/api/other'), null);
});
