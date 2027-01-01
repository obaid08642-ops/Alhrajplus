// Search/browse cache slice (2027-01-01): normalized country/filter
// keys with size bounds, precise-geo exclusion, wider Cache-Tags,
// archive/admin purge mapping, trending meta TTL, and coalescing
// that no longer depends on the Cache API. Safety law throughout:
// only anonymous explicit-country public 200s are ever shared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.ts';
import {
  CACHE_TIERS, cacheTagsFor, isPreciseGeoSearch, normalizeCacheKey,
  purgeTagsForMutation,
} from '../src/public-cache.mjs';

const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const emptyDbEnv = () => ({ DB: { prepare: () => ({ bind: () => ({
  all: async () => ({ results: [] }),
  first: async () => null,
  run: async () => ({ meta: { changes: 0 } }),
}) }) } });

test('key: country aliases and filter spellings collapse, countries never merge', () => {
  const base = normalizeCacheKey(
    'https://x.test/api/listings?country_code=EG&limit=24&facets=1&min_price=100.5');
  assert.equal(base, normalizeCacheKey(
    'https://x.test/api/listings?cc=eg&limit=024&facets=true&min_price=100.50'));
  assert.equal(base, normalizeCacheKey(
    'https://x.test/api/listings?country=EG&limit=24&facets=1&min_price=100.5&verified_only=false'));
  // A different country or filter is a different key, always.
  assert.notEqual(base, normalizeCacheKey(
    'https://x.test/api/listings?country_code=SA&limit=24&facets=1&min_price=100.5'));
  assert.notEqual(base, normalizeCacheKey(
    'https://x.test/api/listings?country_code=EG&limit=24&facets=1&min_price=101'));
  // Disagreeing aliases are ambiguous: never shared.
  assert.equal(normalizeCacheKey(
    'https://x.test/api/listings?country=EG&country_code=SA'), null);
  // An invalid boolean is the handler's 400 and must not collide
  // with the cached facets=1 variant.
  assert.notEqual(
    normalizeCacheKey('https://x.test/api/listings?country_code=EG&facets=yes'),
    normalizeCacheKey('https://x.test/api/listings?country_code=EG&facets=1'));
});

test('key: size bounds refuse junk variants instead of polluting the cache', () => {
  const many = Array.from({ length: 40 }, (_, i) => `f${i}=x`).join('&');
  assert.equal(normalizeCacheKey(
    `https://x.test/api/listings?country_code=EG&${many}`), null);
  assert.equal(normalizeCacheKey(
    `https://x.test/api/listings?country_code=EG&q=${'a'.repeat(2000)}`), null);
  assert.ok(normalizeCacheKey(
    'https://x.test/api/listings?country_code=EG&q=phone&limit=24'));
});

test('key: precise viewer coordinates never get a shared key', () => {
  for (const q of ['lat=30.0444&lng=31.2357&sort=nearest',
    'latitude=30.0444&longitude=31.2357']) {
    assert.equal(normalizeCacheKey(
      `https://x.test/api/listings?country_code=EG&${q}`), null, q);
  }
  // Map viewport bounds are not viewer location and stay cacheable.
  assert.ok(normalizeCacheKey(
    'https://x.test/api/listings/map/nearby?country_code=EG&min_lat=29&max_lat=31'));
  assert.equal(isPreciseGeoSearch('/api/listings',
    new URLSearchParams('lat=&lng=')), false);
});

test('tags: search surfaces that embed other listings carry the country tag', () => {
  assert.deepEqual(cacheTagsFor('/api/listings/abc/similar', 'EG'),
    ['listing-abc', 'listings-EG']);
  assert.deepEqual(cacheTagsFor('/api/listings/abc/neighbors', 'EG'),
    ['listing-abc', 'listings-EG']);
  assert.deepEqual(cacheTagsFor('/api/listings/abc/share-pack', 'EG'),
    ['listing-abc']);
  assert.deepEqual(cacheTagsFor('/api/listings/abc/price-history', 'EG'),
    ['listing-abc']);
  assert.deepEqual(cacheTagsFor('/api/listings/by-slug/some-slug', 'EG'),
    ['listings-EG']);
  assert.deepEqual(cacheTagsFor('/api/listings/map/nearby', 'SA'),
    ['listings-SA']);
  assert.deepEqual(cacheTagsFor('/api/sellers/s1/listings', 'KW'),
    ['listings-KW']);
  assert.deepEqual(cacheTagsFor('/api/sellers/s1', 'KW'), ['listings-KW']);
  // Trending changes with search events, not listing writes: no tag.
  assert.deepEqual(cacheTagsFor('/api/search/trending', 'EG'), []);
  // No explicit country: no country tag is ever invented.
  assert.deepEqual(cacheTagsFor('/api/listings/map/nearby', null), []);
});

test('purge: archive/restore/relist/copy and admin visibility writes invalidate', () => {
  for (const action of ['archive', 'restore', 'relist', 'copy']) {
    assert.deepEqual(
      purgeTagsForMutation('POST', `/api/listings/abc/${action}`,
        { country: 'EG' }),
      ['listing-abc', 'listings-EG'], action);
  }
  // Revealing a phone changes no public body: no purge.
  assert.deepEqual(purgeTagsForMutation(
    'POST', '/api/listings/abc/reveal-contact', { country: 'EG' }), []);
  assert.deepEqual(purgeTagsForMutation(
    'POST', '/api/admin/listings/abc/reject', { country: 'SA' }),
    ['listing-abc', 'listings-SA']);
  assert.deepEqual(purgeTagsForMutation(
    'DELETE', '/api/admin/listings/abc', { country: 'SA' }),
    ['listing-abc', 'listings-SA']);
  for (const path of ['/api/admin/listings/bulk-delete',
    '/api/admin/listings/bulk-hide',
    '/api/admin/listings/appeals/ap1/decide',
    '/api/admin/users/u1/ban', '/api/admin/users/u1/erase']) {
    assert.deepEqual(
      purgeTagsForMutation('POST', path, { country: 'EG' }),
      ['listings-EG'], path);
  }
  assert.deepEqual(purgeTagsForMutation(
    'DELETE', '/api/admin/demo-listings', { country: 'EG' }),
    ['listings-EG']);
  // Unrelated admin writes do not cold-start the lists.
  assert.deepEqual(purgeTagsForMutation(
    'POST', '/api/admin/team/grant-by-email', { country: 'EG' }), []);
  assert.deepEqual(purgeTagsForMutation(
    'GET', '/api/admin/listings/abc/reject', { country: 'EG' }), []);
});

test('router: geo browse is private, plain browse stays public and tagged', async () => {
  const geo = await handleRequest(req(
    '/api/listings?country_code=EG&sort=nearest&lat=30.0444&lng=31.2357'),
  emptyDbEnv());
  assert.equal(geo.status, 200);
  assert.equal(geo.headers.get('cache-control'), 'private, max-age=60');
  assert.equal(geo.headers.get('cache-tag'), null);
  assert.equal(geo.headers.get('x-cache'), null);
  const plain = await handleRequest(
    req('/api/listings?country_code=EG&limit=5'), emptyDbEnv());
  assert.equal(plain.headers.get('cache-control'), CACHE_TIERS.listings);
  assert.equal(plain.headers.get('cache-tag'), 'listings-EG');
});

test('router: alias/filter spellings hit one entry; credentialed never reads it', async () => {
  const store = new Map();
  globalThis.caches = { default: {
    async match(r) { const hit = store.get(r.url); return hit ? hit.clone() : undefined; },
    async put(r, res) { store.set(r.url, res.clone()); },
    async delete(key) { return store.delete(key); },
  } };
  try {
    const first = await handleRequest(
      req('/api/listings?cc=eg&limit=024&facets=true'), emptyDbEnv());
    assert.equal(first.headers.get('x-cache'), 'MISS');
    const second = await handleRequest(
      req('/api/listings?country_code=EG&limit=24&facets=1'), emptyDbEnv());
    assert.equal(second.headers.get('x-cache'), 'HIT');
    // Another country is another entry, never this body.
    const other = await handleRequest(
      req('/api/listings?country_code=SA&limit=24&facets=1'), emptyDbEnv());
    assert.equal(other.headers.get('x-cache'), 'MISS');
    assert.equal((await other.clone().json()).country, 'SA');
    // Credentialed (favorites/hidden-personalized lane): no shared read.
    const authed = await handleRequest(
      req('/api/listings?country_code=EG&limit=24&facets=1',
        { headers: { authorization: 'Bearer token' } }), emptyDbEnv());
    assert.equal(authed.headers.get('x-cache'), null);
    assert.equal(authed.headers.get('cache-control'), 'private, no-store');
  } finally {
    delete globalThis.caches;
  }
});

test('router: trending uses the meta tier, still country-scoped', async () => {
  const res = await handleRequest(
    req('/api/search/trending?country_code=EG'), emptyDbEnv());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), CACHE_TIERS.meta);
  assert.match(CACHE_TIERS.meta, /s-maxage=300/);
});

test('router: identical anonymous bursts coalesce without the Cache API', async () => {
  delete globalThis.caches;
  const countingEnv = (counter) => ({ DB: { prepare: () => {
    counter.n += 1;
    return { bind: () => ({
      all: async () => {
        await new Promise((r) => setTimeout(r, 25));
        return { results: [] };
      },
      first: async () => null,
      run: async () => ({ meta: { changes: 0 } }),
    }) };
  } } });
  const single = { n: 0 };
  const one = await handleRequest(
    req('/api/listings?country_code=EG&limit=5'), countingEnv(single));
  assert.equal(one.status, 200);
  assert.ok(single.n > 0);
  const burst = { n: 0 };
  const env = countingEnv(burst);
  const [a, b] = await Promise.all([
    handleRequest(req('/api/listings?country_code=EG&limit=5'), env),
    handleRequest(req('/api/listings?cc=eg&limit=05'), env),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  // One render served both: same D1 prepare count as a single call.
  assert.equal(burst.n, single.n);
  assert.ok([a, b].some((r) => r.headers.get('x-cache') === 'COALESCED'));
});
