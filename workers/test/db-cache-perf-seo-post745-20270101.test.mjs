// DB/cache/perf/SEO slice (post-745, 2027-01-01): canonical SEO
// surfaces (/{cc}/sitemap.xml etc.) carried no purge tag, were never
// Cache-API/coalescing eligible (country in path, not query) and
// re-ran aggregate scans every 60s per crawler; browse/similar/map
// re-read every page row a second time just for is_demo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleRequest } from '../src/index.ts';
import {
  seoPathCountry, cacheTagsFor, seoLocalInvalidationKeys,
  purgeTagsForMutation,
} from '../src/public-cache.mjs';

const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');

test('seoPathCountry: audited SEO shapes only, never app/private', () => {
  for (const [path, cc] of [
    ['/eg/sitemap.xml', 'EG'], ['/sa/sitemaps/listings/3.xml', 'SA'],
    ['/ae/robots.txt', 'AE'], ['/kw/llms-full.txt', 'KW'],
    ['/qa/feed.atom', 'QA'], ['/bh/listing/abc-1', 'BH'],
    ['/om/category/cars', 'OM'], ['/eg/city/cairo/cars', 'EG'],
  ]) assert.equal(seoPathCountry(path), cc, path);
  for (const path of ['/eg', '/eg/', '/eg/chat', '/eg/profile',
    '/eg/admin/users', '/xx/sitemap.xml', '/api/listings',
    '/sitemap.xml', '/eg/listing/a/b/c/d/e', null, 42]) {
    assert.equal(seoPathCountry(path), null, String(path));
  }
});

test('cacheTagsFor: SEO surfaces carry the listings purge tag', () => {
  assert.deepEqual(cacheTagsFor('/eg/sitemap.xml', null), ['listings-EG']);
  assert.deepEqual(cacheTagsFor('/sa/sitemaps/static.xml', null),
    ['listings-SA']);
  assert.deepEqual(cacheTagsFor('/eg/listing/abc', null), ['listings-EG']);
  // Bare country-independent bodies purge with any country write.
  assert.equal(cacheTagsFor('/sitemap.xml', null).length, 7);
  assert.equal(cacheTagsFor('/robots.txt', null).length, 7);
  // A publish already purges exactly that tag.
  assert.ok(purgeTagsForMutation('POST', '/api/listings',
    { country: 'EG', id: 'l1' }).includes('listings-EG'));
});

test('seoLocalInvalidationKeys: nameable keys, bounded, validated', () => {
  const keys = seoLocalInvalidationKeys('https://shaary.net', ['EG', 'XX']);
  assert.ok(keys.includes('https://shaary.net/sitemap.xml'));
  assert.ok(keys.includes('https://shaary.net/eg/sitemap.xml'));
  assert.ok(keys.includes('https://shaary.net/eg/sitemaps/listings/1.xml'));
  assert.ok(!keys.some((k) => k.includes('/xx/')));
  assert.deepEqual(seoLocalInvalidationKeys('not a url', ['EG']), []);
  assert.deepEqual(seoLocalInvalidationKeys('https://x', 'EG'), []);
});

// Sitemap-index origin over a counting fake D1: proves the combined
// count+lastmod aggregate (3 statements, not 4), the long taxonomy
// edge TTL + purge tag, and that the second anonymous fetch is a
// Cache-API HIT with zero further D1 prepares.
test('sitemap index: 3 statements, long TTL + tag, then cache HIT', async () => {
  const counter = { n: 0, sql: [] };
  const db = {
    prepare: (sql) => {
      counter.n += 1; counter.sql.push(sql);
      return {
        bind: () => ({
          first: async () => (sql.includes('MAX(l.updated_at)')
            ? { n: 12, lastmod: 1700000000000 } : { n: 2 }),
          all: async () => ({ results: [] }),
          run: async () => ({ meta: { changes: 0 } }),
        }),
      };
    },
  };
  const store = new Map();
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      match: async (r) => store.get(r.url)?.clone() ?? undefined,
      put: async (r, res) => { store.set(r.url, res.clone()); },
      delete: async (r) => store.delete(typeof r === 'string' ? r : r.url),
    },
  };
  try {
    const env = { DB: db, PUBLIC_SITE_URL: 'https://example.test',
      DEFAULT_COUNTRY: 'EG' };
    const jobs = [];
    const ctx = { waitUntil: (p) => jobs.push(Promise.resolve(p)) };
    const first = await handleRequest(
      new Request('https://example.test/eg/sitemap.xml'), env, ctx);
    await Promise.all(jobs);
    assert.equal(first.status, 200);
    assert.match(first.headers.get('cache-control') ?? '',
      /s-maxage=3600/);
    assert.equal(first.headers.get('cache-tag'), 'listings-EG');
    assert.ok(!(first.headers.get('vary') ?? '')
      .toLowerCase().includes('accept-language'));
    const body = await first.text();
    assert.ok(body.includes('/eg/sitemaps/listings/1.xml'));
    assert.ok(body.includes('2023-11-14'), 'lastmod from combined row');
    assert.equal(counter.n, 3, counter.sql.join('\n'));
    assert.ok(counter.sql[0].includes('COUNT(*) AS n, MAX(l.updated_at)'));

    const second = await handleRequest(
      new Request('https://example.test/eg/sitemap.xml'), env, ctx);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-cache'), 'HIT');
    assert.equal(counter.n, 3, 'cache HIT must not touch D1');
  } finally {
    if (prevCaches === undefined) delete globalThis.caches;
    else globalThis.caches = prevCaches;
  }
});

test('bare robots + global sitemap are public long-TTL', async () => {
  const db = {
    prepare: () => ({
      bind: () => ({
        first: async () => ({ n: 0, lastmod: null }),
        all: async () => ({ results: [] }),
        run: async () => ({ meta: { changes: 0 } }),
      }),
    }),
  };
  const env = { DB: db, PUBLIC_SITE_URL: 'https://example.test',
    DEFAULT_COUNTRY: 'EG' };
  for (const path of ['/robots.txt', '/sitemap.xml']) {
    const res = await handleRequest(
      new Request(`https://example.test${path}`), env);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('cache-control') ?? '',
      /^public,.*s-maxage=3600/, path);
  }
});

test('is_demo stamp probes PKs via json_each, never country scan', () => {
  // LISTING_COLUMNS cannot carry is_demo: gate suites (and the
  // documented optional-column law) run pre-0020 schemas, where a
  // hard column reference 500s browse. The stamp stays, but its
  // country+IN shape let the planner scan the country partition
  // for one page; the json_each join is one PK probe per id.
  for (const f of ['listings-routes.ts', 'discovery-routes.ts']) {
    assert.ok(src(f).includes(
      'CROSS JOIN listings l ON l.id = j.value WHERE l.country_code = ?'), f);
    assert.ok(!src(f).includes(
      'SELECT id, is_demo FROM listings WHERE country_code = ?'), f);
  }
});

test('sitemap media names fetched ids via json_each, no re-scan', () => {
  const phase7 = src('phase7-seo.ts');
  assert.ok(phase7.includes(
    'm.listing_id IN (SELECT value FROM json_each(?))'));
  assert.ok(!phase7.includes("vary: 'Accept-Language'"));
});

test('0084 drops only the proven-redundant indexes', () => {
  const sql = readFileSync(new URL(
    '../migrations/0084_drop_duplicate_indexes.sql', import.meta.url),
  'utf8');
  for (const name of ['idx_listings_trending', 'idx_follows_target',
    'idx_price_alerts_listing', 'idx_watches_listing']) {
    assert.ok(sql.includes(`DROP INDEX IF EXISTS ${name};`), name);
  }
  assert.ok(!/DROP TABLE|DELETE FROM|UPDATE /.test(sql));
});
