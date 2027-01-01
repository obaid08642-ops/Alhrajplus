// D1 daily-limit slice (2027-01-01): semi-static shared cache for
// credentialed readers, stale-if-error, clean 503 on the D1 cap,
// admin invalidation, and the pure policy/key/classifier laws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, resetSemiStaticCache } from '../src/index.ts';
import {
  semiStaticPolicy, semiStaticCacheKey,
  semiStaticInvalidationPrefixes, isD1LimitError,
  d1LimitRetryAfterSeconds, cacheTagsFor, purgeTagsForMutation,
} from '../src/public-cache.mjs';

const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const LIMIT_ERR = new Error(
  'D1_ERROR: exceeded daily rows read limit for this database');

function fakeKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  const kv = {
    store, puts: 0, deletes: 0,
    get: async (k) => store.get(k) ?? null,
    put: async (k, v) => { kv.puts += 1; store.set(k, v); },
    delete: async (k) => { kv.deletes += 1; store.delete(k); },
    list: async ({ prefix }) => ({
      keys: [...store.keys()].filter((k) => k.startsWith(prefix))
        .map((name) => ({ name })),
    }),
  };
  return kv;
}

// Categories origin: one root row, no DB options. Counts prepares
// so a cache HIT can prove zero D1 work.
function categoriesDb(counter, failWith = null) {
  return {
    prepare: (sql) => {
      counter.n += 1;
      return {
        bind: (...binds) => ({
          all: async () => {
            if (failWith) throw failWith;
            if (sql.includes('FROM categories')) {
              return { results: [{
                id: 'cat-1', country_code: binds[0], parent_id: null,
                slug: 'cars', name_ar: 'سيارات', name_en: 'Cars',
                icon: null, sort_order: 1, attrs_schema_json: '{}',
              }] };
            }
            if (sql.includes('FROM taxonomy_options')) {
              return { results: [{
                country_code: '*', set_key: 'all.condition',
                subcategory_key: '', parent_value: '', value_key: 'new',
                label_ar: 'جديد', label_en: 'New', labels_json: '{}',
                sort_order: 1, is_active: 1,
              }] };
            }
            return { results: [] };
          },
          first: async () => { if (failWith) throw failWith; return null; },
          run: async () => ({ meta: { changes: 0 } }),
        }),
      };
    },
  };
}
const ctx = () => {
  const jobs = [];
  return { jobs, waitUntil: (p) => jobs.push(Promise.resolve(p)) };
};
const settle = async (c) => { await Promise.all(c.jobs); };

test('policy: semi-static allowlist only, private paths never', () => {
  for (const p of ['/api/meta/categories', '/api/meta/countries',
    '/api/locations/children', '/api/locations/get/abc',
    '/api/locations/path/abc', '/api/meta/catalog/cars',
    '/api/meta/car-models', '/api/meta/phone-variants',
    '/api/static-pages/about', '/api/meta/feature-flags',
    '/api/meta/theme', '/api/site/banner']) {
    assert.ok(semiStaticPolicy(p), p);
  }
  for (const p of ['/api/listings', '/api/users/me', '/api/auth/me',
    '/api/admin/users', '/api/chat/threads', '/api/notifications',
    '/api/locations/admin/nodes', '/api/locations/locate',
    '/api/search/saved', '/api/meta/client-contract']) {
    assert.equal(semiStaticPolicy(p), null, p);
  }
  assert.equal(semiStaticPolicy('/api/meta/countries').countryIndependent, true);
  assert.equal(semiStaticPolicy('/api/meta/categories').countryIndependent, false);
});

test('key: country + lang + version inside, oversized never aliases', () => {
  const eg = semiStaticCacheKey('/api/meta/categories',
    'https://x/api/meta/categories?country_code=EG&lang=ar');
  const sa = semiStaticCacheKey('/api/meta/categories',
    'https://x/api/meta/categories?country_code=SA&lang=ar');
  const en = semiStaticCacheKey('/api/meta/categories',
    'https://x/api/meta/categories?country_code=EG&lang=en');
  assert.notEqual(eg, sa);
  assert.notEqual(eg, en);
  assert.match(eg, /^d1cache:v1:\/api\/meta\/categories\?/);
  assert.equal(semiStaticCacheKey('/api/listings',
    'https://x/api/listings?country_code=EG'), null);
  assert.equal(semiStaticCacheKey('/api/meta/categories',
    `https://x/api/meta/categories?country_code=EG&q=${'a'.repeat(500)}`), null);
});

test('invalidation prefixes + tags for admin edits', () => {
  assert.deepEqual(
    semiStaticInvalidationPrefixes('PATCH', '/api/locations/admin/nodes/x'),
    ['d1cache:v1:/api/locations/']);
  assert.deepEqual(
    semiStaticInvalidationPrefixes('POST', '/api/admin/theme'),
    ['d1cache:v1:/api/meta/theme']);
  assert.deepEqual(
    semiStaticInvalidationPrefixes('PUT', '/api/admin/controls/site_banner'),
    ['d1cache:v1:/api/site/banner']);
  assert.deepEqual(semiStaticInvalidationPrefixes('GET', '/api/admin/theme'), []);
  assert.deepEqual(cacheTagsFor('/api/meta/catalog/cars', 'EG'), ['taxonomy-EG']);
  assert.deepEqual(cacheTagsFor('/api/static-pages/about', 'SA'), ['taxonomy-SA']);
  assert.deepEqual(
    purgeTagsForMutation('POST', '/api/admin/theme', { country: 'EG' }),
    ['taxonomy-EG']);
});

test('d1 limit classifier: limit-shaped only, retry to UTC reset', () => {
  assert.equal(isD1LimitError(LIMIT_ERR), true);
  assert.equal(isD1LimitError(new Error('Too many requests')), true);
  assert.equal(isD1LimitError({ message: 'quota exceeded' }), true);
  assert.equal(isD1LimitError(new Error('no such table: users')), false);
  assert.equal(isD1LimitError(new Error('UNIQUE constraint failed')), false);
  assert.equal(isD1LimitError(null), false);
  assert.equal(d1LimitRetryAfterSeconds(Date.UTC(2027, 0, 1, 23, 0, 0)), 3600);
  const r = d1LimitRetryAfterSeconds(Date.UTC(2027, 0, 1, 0, 0, 30));
  assert.ok(r > 86000 && r <= 86400);
});

test('credentialed categories: MISS then HIT with zero extra D1, no public leak', async () => {
  resetSemiStaticCache();
  const counter = { n: 0 };
  const kv = fakeKv();
  const env = { DB: categoriesDb(counter), CACHE: kv, DEFAULT_COUNTRY: 'EG' };
  const auth = { headers: { authorization: 'Bearer test-token' } };
  const c1 = ctx();
  const first = await handleRequest(
    req('/api/meta/categories?country_code=EG&lang=ar', auth), env, c1);
  await settle(c1);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-cache'), 'MISS');
  // Credentialed copy is never shared-cacheable at the HTTP layer.
  assert.match(first.headers.get('cache-control'), /private/);
  assert.match(first.headers.get('cache-control'), /no-store/);
  const afterFirst = counter.n;
  assert.ok(afterFirst > 0);
  assert.equal(kv.puts, 1);

  const second = await handleRequest(
    req('/api/meta/categories?country_code=EG&lang=ar', auth), env, ctx());
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('x-cache'), 'HIT');
  assert.equal(counter.n, afterFirst); // zero D1 on HIT
  const body = await second.json();
  assert.equal(body.country, 'EG');
  assert.equal(body.items[0].slug, 'cars');

  // Country and lang are separate variants, never cross-served.
  const sa = await handleRequest(
    req('/api/meta/categories?country_code=SA&lang=ar', auth), env, ctx());
  assert.equal(sa.headers.get('x-cache'), 'MISS');
  assert.equal((await sa.json()).country, 'SA');
  const en = await handleRequest(
    req('/api/meta/categories?country_code=EG&lang=en', auth), env, ctx());
  assert.equal(en.headers.get('x-cache'), 'MISS');
});

test('anonymous categories carry taxonomy tier + tag; private path uncached', async () => {
  resetSemiStaticCache();
  const counter = { n: 0 };
  const kv = fakeKv();
  const env = { DB: categoriesDb(counter), CACHE: kv, DEFAULT_COUNTRY: 'EG' };
  const res = await handleRequest(
    req('/api/meta/categories?country_code=KW&lang=ar'), env, ctx());
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /public/);
  assert.match(res.headers.get('cache-control'), /s-maxage=3600/);
  assert.match(res.headers.get('cache-control'), /stale-if-error=86400/);
  assert.equal(res.headers.get('cache-tag'), 'taxonomy-KW');

  const putsBefore = kv.puts;
  const priv = await handleRequest(req('/api/users/me', {
    headers: { authorization: 'Bearer test-token' },
  }), env, ctx());
  assert.notEqual(priv.headers.get('x-cache'), 'HIT');
  assert.match(priv.headers.get('cache-control') ?? '', /no-store|private/);
  assert.equal(kv.puts, putsBefore);
});

test('stale-if-error: D1 cap serves last good taxonomy, not 500', async () => {
  resetSemiStaticCache();
  const key = 'd1cache:v1:/api/meta/categories?country_code=EG&lang=ar';
  const kv = fakeKv({
    [key]: JSON.stringify({
      v: 1, stored_at: Date.now() - 7 * 3600_000, // past fresh, in stale
      body: JSON.stringify({ items: [], country: 'EG', marker: 'stale' }),
      content_type: 'application/json; charset=utf-8', country: 'EG',
    }),
  });
  const counter = { n: 0 };
  const env = {
    DB: categoriesDb(counter, LIMIT_ERR), CACHE: kv, DEFAULT_COUNTRY: 'EG',
  };
  const res = await handleRequest(
    req('/api/meta/categories?country_code=EG&lang=ar', {
      headers: { authorization: 'Bearer test-token' },
    }), env, ctx());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-cache'), 'STALE');
  assert.match(res.headers.get('cache-control'), /private/);
  assert.equal((await res.json()).marker, 'stale');
});

test('d1 cap with no stale copy: clean 503 + Retry-After + localized message', async () => {
  resetSemiStaticCache();
  const counter = { n: 0 };
  const env = {
    DB: categoriesDb(counter, LIMIT_ERR), CACHE: fakeKv(),
    DEFAULT_COUNTRY: 'EG',
  };
  const res = await handleRequest(
    req('/api/meta/categories?country_code=QA&lang=ar'), env, ctx());
  assert.equal(res.status, 503);
  assert.ok(Number(res.headers.get('retry-after')) >= 60);
  assert.match(res.headers.get('cache-control'), /no-store/);
  const body = await res.json();
  assert.equal(body.code, 'd1_daily_limit');
  assert.ok(body.message_ar.length > 0);
  assert.ok(body.message_en.length > 0);
});

test('login OTP during D1 cap: 503 service_busy, never internal_error', async () => {
  resetSemiStaticCache();
  const env = {
    DB: categoriesDb({ n: 0 }, LIMIT_ERR),
    CACHE: fakeKv(), DEFAULT_COUNTRY: 'EG',
    SESSION_SIGNING_KEY: 'x'.repeat(48),
    RESEND_API_KEY: 'test', EMAIL_OTP_FROM: 'otp@example.com',
  };
  const res = await handleRequest(req('/api/auth/otp/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      channel: 'email', identifier: 'user@example.com', country_code: 'EG',
    }),
  }), env, ctx());
  assert.equal(res.status, 503);
  // Combined post-742: sign-in surfaces share the one service_busy
  // code (staging-login slice); d1_daily_limit stays on browse reads.
  assert.equal((await res.json()).code, 'service_busy');
  assert.ok(Number(res.headers.get('retry-after')) >= 60);
});

test('admin theme edit drops semi-static KV variants', async () => {
  resetSemiStaticCache();
  const kv = fakeKv({
    'd1cache:v1:/api/meta/theme?country_code=EG':
      JSON.stringify({ v: 1, stored_at: Date.now(), body: '{}',
        content_type: 'application/json', country: 'EG' }),
    'd1cache:v1:/api/meta/categories?country_code=EG&lang=ar':
      JSON.stringify({ v: 1, stored_at: Date.now(), body: '{}',
        content_type: 'application/json', country: 'EG' }),
  });
  // Unauthenticated admin mutation must not purge (401/403, no delete).
  const env = { DB: categoriesDb({ n: 0 }), CACHE: kv, DEFAULT_COUNTRY: 'EG' };
  const res = await handleRequest(req('/api/admin/theme', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ primary_color: '#123456' }),
  }), env, ctx());
  assert.ok(res.status >= 400);
  assert.equal(kv.deletes, 0);
  assert.equal(kv.store.size, 2);
});

test('embedded fallback catalog is never pinned as fresh cache', async () => {
  resetSemiStaticCache();
  const kv = fakeKv();
  const env = {
    DB: categoriesDb({ n: 0 }), CACHE: kv, DEFAULT_COUNTRY: 'EG',
  };
  const auth = { headers: { authorization: 'Bearer test-token' } };
  for (let i = 0; i < 2; i += 1) {
    const res = await handleRequest(
      req('/api/meta/catalog/cars?country_code=EG&lang=ar', auth), env, ctx());
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-cache'), 'MISS');
    assert.equal((await res.json()).source, 'fallback');
  }
  assert.equal(kv.puts, 0);
});
