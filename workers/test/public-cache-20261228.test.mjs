// CDN cache layer for public reads (2026-12-28): canonical key, tags,
// mutation purge mapping, and the router guarantees that make enabling
// Workers Cache ([cache] in wrangler.toml) safe -- default no-store,
// credentialed downgrade, private-path denylist, Vary, Cache-Tag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleRequest } from '../src/index.ts';
import {
  CACHE_TIERS, cacheTagsFor, isPrivateCachePath, localInvalidationKeys,
  normalizeCacheKey, purgeTagsForMutation,
} from '../src/public-cache.mjs';

const req = (path, init) => new Request(`https://api.invalid${path}`, init);

// Empty-but-wired D1: public browse/cache behavior must be proven
// against a real (empty) database answer, not the retired Phase 0
// no-DB stub (browse without a binding is 503 since 2026-12-31).
const emptyDbEnv = { DB: { prepare: () => ({ bind: () => ({
  all: async () => ({ results: [] }),
  first: async () => null,
  run: async () => ({ meta: { changes: 0 } }),
}) }) } };

test('tiers: listings short, taxonomy long, both s-maxage + SWR + stale-if-error', () => {
  assert.match(CACHE_TIERS.listings, /s-maxage=60/);
  assert.match(CACHE_TIERS.taxonomy, /s-maxage=3600/);
  for (const tier of Object.values(CACHE_TIERS)) {
    assert.match(tier, /^public, /);
    assert.match(tier, /stale-while-revalidate=/);
    assert.match(tier, /stale-if-error=/);
  }
});

test('normalizeCacheKey: order/tracking/country-case collapse to one key', () => {
  const a = normalizeCacheKey(
    'https://api.shaary.net/api/listings?limit=5&country_code=eg&utm_source=fb&fbclid=x');
  const b = normalizeCacheKey(
    'https://api.shaary.net/api/listings?country_code=EG&limit=5');
  assert.equal(a, b);
  assert.equal(a, 'https://api.shaary.net/api/listings?country_code=EG&limit=5');
});

test('normalizeCacheKey: header language folds in, conflicts/ambiguity never share', () => {
  assert.equal(
    normalizeCacheKey('https://x.test/api/listings?country=EG', 'ar'),
    'https://x.test/api/listings?country_code=EG&lang=ar');
  assert.equal(
    normalizeCacheKey('https://x.test/api/listings?country=EG&lang=ar', 'ar'),
    'https://x.test/api/listings?country_code=EG&lang=ar');
  // lang param vs header conflict: two possible variants, no sharing.
  assert.equal(
    normalizeCacheKey('https://x.test/api/listings?country=EG&lang=en', 'ar'), null);
  // Duplicate param with differing values: handler reads the first.
  assert.equal(
    normalizeCacheKey('https://x.test/api/listings?country=EG&country=SA'), null);
  assert.equal(normalizeCacheKey('not a url'), null);
  assert.equal(normalizeCacheKey('ftp://x.test/api/listings'), null);
});

test('private paths are denylisted, public reads are not', () => {
  for (const p of ['/api/auth/me', '/api/admin/users', '/api/users/me',
    '/api/users/me/cars', '/api/coins/balance', '/api/wallet',
    '/api/chat/threads', '/api/notifications', '/api/search/saved',
    '/api/locations/admin/nodes']) {
    assert.equal(isPrivateCachePath(p), true, p);
  }
  for (const p of ['/api/listings', '/api/listings/abc', '/api/meta/categories',
    '/api/locations/children', '/api/search/suggest', '/api/discovery/listings']) {
    assert.equal(isPrivateCachePath(p), false, p);
  }
});

test('cache tags: detail, country lists, taxonomy', () => {
  assert.deepEqual(cacheTagsFor('/api/listings/abc-1', 'EG'), ['listing-abc-1']);
  assert.deepEqual(cacheTagsFor('/api/listings/abc-1/similar', 'EG'),
    ['listing-abc-1', 'listings-EG']);
  assert.deepEqual(cacheTagsFor('/api/listings', 'SA'), ['listings-SA']);
  assert.deepEqual(cacheTagsFor('/api/search/suggest', 'EG'), ['listings-EG']);
  assert.deepEqual(cacheTagsFor('/api/meta/categories', 'EG'), ['taxonomy-EG']);
  assert.deepEqual(cacheTagsFor('/api/locations/children', 'KW'), ['taxonomy-KW']);
  assert.deepEqual(cacheTagsFor('/api/meta/countries', null), ['taxonomy-all']);
  assert.deepEqual(cacheTagsFor('/api/listings', null), []);
  assert.deepEqual(cacheTagsFor('/api/auth/me', 'EG'), []);
});

test('purge mapping: listing writes purge detail + lists, reads purge nothing', () => {
  assert.deepEqual(purgeTagsForMutation('GET', '/api/listings/abc', null), []);
  assert.deepEqual(
    purgeTagsForMutation('DELETE', '/api/listings/abc', { country: 'EG' }),
    ['listing-abc', 'listings-EG']);
  assert.deepEqual(
    purgeTagsForMutation('POST', '/api/listings/abc/pause', { country: 'SA' }),
    ['listing-abc', 'listings-SA']);
  assert.deepEqual(
    purgeTagsForMutation('POST', '/api/listings', { country: 'EG', id: 'new-1' }),
    ['listing-new-1', 'listings-EG']);
  // Unknown country: every country list tag (cold list beats stale list).
  const wide = purgeTagsForMutation('PUT', '/api/listings/abc', null);
  assert.equal(wide[0], 'listing-abc');
  assert.equal(wide.length, 8);
  assert.deepEqual(
    purgeTagsForMutation('POST', '/api/locations/admin/nodes', { country: 'EG' }),
    ['taxonomy-EG', 'taxonomy-all']);
  assert.deepEqual(purgeTagsForMutation('POST', '/api/chat/threads', null), []);
});

test('local invalidation keys name the canonical detail variants only', () => {
  const keys = localInvalidationKeys('https://api.shaary.net', 'abc-1');
  assert.equal(keys.length, 42); // 7 countries x 2 param names x lang ar/en/absent
  assert.ok(keys.includes(
    'https://api.shaary.net/api/listings/abc-1?country_code=EG&lang=ar'));
  assert.ok(keys.includes(
    'https://api.shaary.net/api/listings/abc-1?country=SA'));
  assert.deepEqual(localInvalidationKeys('https://api.shaary.net', 'bad/id'), []);
  assert.deepEqual(localInvalidationKeys('not-an-origin', 'abc'), []);
});

test('router: public browse carries tier, Cache-Tag and full Vary', async () => {
  const res = await handleRequest(req('/api/listings?country=sa&limit=5'), emptyDbEnv);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), CACHE_TIERS.listings);
  assert.equal(res.headers.get('cache-tag'), 'listings-SA');
  assert.equal(res.headers.get('vary'), 'Origin, X-Shaary-Language, X-Country-Code');
});

test('router: credentialed request never yields a storable public response', async () => {
  for (const headers of [
    { authorization: 'Bearer token' },
    { cookie: 'hp_access=abc.def.ghi' },
  ]) {
    const res = await handleRequest(req('/auth.md', { headers }), emptyDbEnv);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('cache-tag'), null);
  }
  // Anonymous still gets the public tier.
  const anon = await handleRequest(req('/auth.md'), emptyDbEnv);
  assert.match(anon.headers.get('cache-control'), /^public, /);
});

test('router: unmarked response defaults to no-store (no heuristic freshness)', async () => {
  const res = await handleRequest(req('/api/ai/price-badge/!!!'), emptyDbEnv);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('router: normalized key hits across param order and tracking params', async () => {
  const store = new Map();
  globalThis.caches = {
    default: {
      async match(r) { const hit = store.get(r.url); return hit ? hit.clone() : undefined; },
      async put(r, res) { store.set(r.url, res.clone()); },
      async delete(key) { return store.delete(key); },
    },
  };
  try {
    const first = await handleRequest(
      req('/api/listings?limit=5&country_code=eg&utm_source=fb'), emptyDbEnv);
    assert.equal(first.headers.get('x-cache'), 'MISS');
    const second = await handleRequest(
      req('/api/listings?country_code=EG&limit=5'), emptyDbEnv);
    assert.equal(second.headers.get('x-cache'), 'HIT');
    assert.equal(second.headers.get('cache-tag'), 'listings-EG');
    // Conflicting duplicate country: never shared, never a hit.
    const conflict = await handleRequest(
      req('/api/listings?country_code=EG&country_code=SA&limit=5'), emptyDbEnv);
    assert.notEqual(conflict.headers.get('x-cache'), 'HIT');
    // IP country differing from the explicit URL country must not
    // disable sharing (no handler selects a variant by cf-ipcountry;
    // cross-country browse is the normal expat/VPN case).
    const crossCountry = await handleRequest(
      req('/api/listings?country_code=EG&limit=5', {
        headers: { 'cf-ipcountry': 'US' },
      }), emptyDbEnv);
    assert.equal(crossCountry.headers.get('x-cache'), 'HIT');
    // An explicit X-Country-Code contradicting the URL still blocks.
    const headerConflict = await handleRequest(
      req('/api/listings?country_code=EG&limit=5', {
        headers: { 'x-country-code': 'SA' },
      }), emptyDbEnv);
    assert.notEqual(headerConflict.headers.get('x-cache'), 'HIT');
    // Credentialed: never reads the shared entry.
    const authed = await handleRequest(req('/api/listings?country_code=EG&limit=5', {
      headers: { authorization: 'Bearer token' },
    }), emptyDbEnv);
    assert.equal(authed.headers.get('x-cache'), null);
    assert.equal(authed.headers.get('cache-control'), 'private, no-store');
  } finally {
    delete globalThis.caches;
  }
});

test('wrangler: Workers Cache enabled, cross-version sharing stays off', () => {
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.match(toml, /\[cache\]\s*\nenabled = true/);
  assert.doesNotMatch(toml, /cross_version_cache\s*=\s*true/);
});
