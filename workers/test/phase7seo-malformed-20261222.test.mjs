// Malformed-input regression tests for phase7-seo (2026-12-22).
// Fake D1-shaped DB: handlers matched by SQL substring, binds recorded.
// SEO output is per-country: no foreign row/URL, no javascript:/data:
// canonical, no XML/HTML injection via stored titles, no fake success.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePhase7Route, generateSnapshots, runPhase7Cron } from '../src/phase7-seo.ts';

const BIDI = '‮', CTRL = '\u0001', HUGE = 'x'.repeat(5000), NOW = Date.now();
const listingRow = (p = {}) => ({ id: 'listing-1', slug: 'car-eg', title: 'سيارة مصرية',
  description: 'وصف', country_code: 'EG', category_slug: 'vehicles', category_name: 'مركبات',
  city_slug: 'capital', city_name: 'العاصمة', price_minor: 500000, currency_code: 'EGP',
  price_type: 'fixed', condition: 'used', status: 'active', deleted_at: null,
  expires_at: NOW + 86400000, view_count: 10, published_at: NOW - 1000,
  updated_at: NOW - 1000, created_at: NOW - 2000, ...p });
function fakeDb(handlers = []) {
  const binds = [];
  return { binds, prepare(sql) {
    const stmt = { args: [], bind(...a) { stmt.args = a; binds.push([sql, a]); return stmt; },
      async run() { const h = handlers.find((x) => sql.includes(x.m) && 'run' in x);
        const out = h ? (typeof h.run === 'function' ? h.run(sql, stmt.args) : h.run) : { meta: { changes: 1 } };
        if (out instanceof Error) throw out; return out; },
      async first() { const h = handlers.find((x) => sql.includes(x.m) && 'first' in x);
        const out = h ? (typeof h.first === 'function' ? h.first(sql, stmt.args) : h.first) : null;
        if (out instanceof Error) throw out; return out; },
      async all() { const h = handlers.find((x) => sql.includes(x.m) && 'all' in x);
        const out = h ? (typeof h.all === 'function' ? h.all(sql, stmt.args) : h.all) : { results: [] };
        if (out instanceof Error) throw out; return out; } };
    return stmt; } };
}
const makeEnv = (db, patch = {}) => ({ DB: db, DEFAULT_COUNTRY: 'EG',
  PUBLIC_SITE_URL: 'https://example.test',
  MEDIA: { puts: [], async put(k, v) { this.puts.push([k, v]); } }, ...patch });
async function call(env, method, path, body, headers = {}) {
  const url = new URL(`https://example.test${path}`);
  const req = new Request(url, { method, headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  return handlePhase7Route(req, env, url);
}
const badBind = (db) => db.binds.some(([, a]) => a.some((v) =>
  v === undefined || typeof v === 'bigint' || (v !== null && typeof v === 'object') ||
  (typeof v === 'string' && (v.length > 4096 || v.includes(BIDI) || v.includes(CTRL)))));

test('containment: DB throw is a generic 500, no leak', async () => {
  const db = fakeDb([{ m: 'FROM listings l JOIN categories', first: new Error('db boom secret') }]);
  const r = await call(makeEnv(db), 'GET', '/eg/listing/car-eg');
  assert.equal(r.status, 500);
  assert.ok(!(await r.text()).includes('secret'));
});

test('country params: duplicates, aliases, padding never silently ignored', async () => {
  const env = makeEnv(fakeDb());
  for (const p of ['/eg/robots.txt?country=EG&country=SA', '/eg/robots.txt?cc=SA',
    '/eg/robots.txt?country=EG&country_code=SA', '/eg/robots.txt?country=%20EG%20',
    '/eg/robots.txt?lang=ar&lang=en']) {
    assert.equal((await call(env, 'GET', p)).status, 400, p);
  }
  assert.equal((await call(env, 'GET', '/eg/robots.txt?country=EG')).status, 200);
});

test('path ids: padded/bidi/huge/traversal rejected, never bound', async () => {
  const db = fakeDb([{ m: 'FROM listings l JOIN categories', first: listingRow() }]);
  const env = makeEnv(db);
  for (const p of ['/eg/listing/%20car-eg%20', `/eg/listing/car${encodeURIComponent(BIDI)}eg`,
    `/eg/listing/${HUGE}`, '/eg/listing/..%2F..%2Fadmin', `/eg/city/${HUGE}`,
    '/eg/guides/..%2Fsecret', `/eg/jobs/${HUGE}`]) {
    const r = await call(env, 'GET', p);
    assert.ok(r === null || (r.status >= 400 && r.status < 500), p);
  }
  assert.ok(!badBind(db));
});

test('query params: malformed limit/q/category/ids rejected', async () => {
  const env = makeEnv(fakeDb());
  for (const p of ['/api/agent/search?country=EG&limit=abc',
    '/api/agent/search?country=EG&limit=2.5', '/api/agent/search?country=EG&limit=-5',
    '/api/agent/search?country=EG&limit=5&limit=6',
    `/api/agent/search?country=EG&q=${HUGE}`,
    '/api/seo/landing?country=EG&category=vehicles&category_key=phones',
    '/api/seo/compare?country=EG&ids=a,b,c,d,e',
    '/api/seo/compare?country=EG&ids=%20listing-1']) {
    assert.equal((await call(env, 'GET', p)).status, 400, p);
  }
});

test('garbage listing rows dropped; BigInt safe; no NaN/javascript:/injection', async () => {
  const db = fakeDb([
    { m: 'FROM categories WHERE', first: { country_code: 'EG', slug: 'vehicles', name_ar: 'مركبات' } },
    { m: 'FROM listings l JOIN categories', all: { results: [
      listingRow({ price_minor: 500000n, view_count: 10n,
        title: `a${CTRL}${BIDI}b</title><script>alert(1)</script>` }),
      listingRow({ id: 'l2', slug: 'car-sa', country_code: 'SA', title: 'saudi' }),
      listingRow({ id: 'l3', slug: 'sold-1', status: 'sold', title: 'soldtitle' }),
      null, 'garbage',
      listingRow({ id: 'l4', slug: '../evil', title: 'evilt' }),
    ] } },
  ]);
  const r = await call(makeEnv(db), 'GET', '/eg/category/vehicles');
  const t = await r.text();
  assert.equal(r.status, 200);
  assert.ok(t.includes('car-eg') && !t.includes('saudi') && !t.includes('soldtitle'));
  assert.ok(!t.includes(CTRL) && !t.includes(BIDI) && !t.includes('<script>alert'));
  const db2 = fakeDb([{ m: 'FROM listings l JOIN categories',
    first: listingRow({ price_minor: 500000n, view_count: 10n }) }]);
  const j = await (await call(makeEnv(db2), 'GET', '/api/seo/listing/car-eg?country=EG')).json();
  assert.equal(j.listing.price_minor, 500000);
});

test('foreign guide/static/share rows never served; share changes strict', async () => {
  const db = fakeDb([
    { m: 'FROM seo_guides WHERE', first: { country_code: 'SA', slug: 'buy-car', title: 'saudi', body: 'x' } },
    { m: 'FROM seo_static_pages', first: { country_code: 'SA', slug: 'about', title: 'saudi', body: 'x', updated_at: 1n } },
    { m: 'FROM listing_shares', first: { id: 'share-1', country_code: 'SA', listing_id: 'listing-1' } },
  ]);
  const env = makeEnv(db);
  assert.equal((await call(env, 'GET', '/eg/guides/buy-car')).status, 404);
  // Static/legal pages ship complete in code (privacy-policies
  // slice): a foreign DB row is never served, but the page itself
  // no longer 404s — the full code copy for this country is.
  const aboutRes = await call(env, 'GET', '/api/static-pages/about?country=EG');
  assert.equal(aboutRes.status, 200);
  const about = await aboutRes.json();
  assert.equal(about.country_code, 'EG');
  assert.notEqual(about.body, 'x');
  assert.ok(about.body.length > 100);
  assert.equal((await call(env, 'POST', '/api/shares/share-1/open?country=EG', {})).status, 404);
  const db2 = fakeDb([
    { m: 'FROM listing_shares', first: { id: 'share-1', country_code: 'EG', listing_id: 'listing-1' } },
    { m: 'INSERT INTO share_opens', run: { meta: { changes: '1' } } },
    { m: 'FROM listings l JOIN categories', first: listingRow() },
  ]);
  assert.equal((await call(makeEnv(db2), 'POST', '/api/shares/share-1/open?country=EG', {})).status, 500);
});

test('sitemap: huge count capped, garbage rows/dates dropped', async () => {
  // Count+lastmod merged into one aggregate (post-752 D1 budget);
  // the fixture pattern follows the real query shape.
  const db = fakeDb([{ m: 'COUNT(*) AS n, MAX(l.updated_at) AS lastmod FROM listings l', first: { n: 1e15, lastmod: NOW } },
    { m: 'COUNT(*) AS n FROM (SELECT 1 FROM listings l', first: { n: 1e15 } }]);
  const r = await call(makeEnv(db), 'GET', '/eg/sitemap.xml');
  assert.equal(r.status, 200);
  const indexBody = await r.text();
  assert.ok(indexBody.length < 20000000);
  // Sitemap-index ceiling: 50,000 entries (post-753 cap).
  assert.ok((indexBody.match(/<sitemap>/g) ?? []).length <= 50000);
  const db2 = fakeDb([{ m: 'SELECT id, slug, updated_at FROM listings', all: { results: [
    { id: 'l1', slug: 'car-eg', updated_at: NOW },
    { id: 'l2', slug: 'javascript:alert(1)', updated_at: 'garbage' },
    { id: null, slug: null, updated_at: 1e30 }, null,
  ] } }]);
  const t = await (await call(makeEnv(db2), 'GET', '/eg/sitemaps/listings/1.xml')).text();
  assert.ok(t.includes('car-eg') && !t.includes('javascript') && !t.includes('null'));
});

test('env injection: site URL, IndexNow key, assetlinks validated', async () => {
  const db = fakeDb([{ m: 'FROM listings l JOIN categories', first: listingRow() }]);
  const env = makeEnv(db, { PUBLIC_SITE_URL: 'https://user:pass@evil.test' });
  assert.ok(!(await (await call(env, 'GET', '/eg/robots.txt')).text()).includes('pass@'));
  const env2 = makeEnv(fakeDb(), { INDEXNOW_KEY: 'abcd1234\nSet-Cookie: x' });
  assert.ok(!(await (await call(env2, 'GET', '/api/seo/indexnow/key?country=EG')).text()).includes('Set-Cookie'));
  const env3 = makeEnv(fakeDb(), { ANDROID_APP_LINK_PACKAGE: 'x',
    ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS: 'javascript:alert(1)' });
  assert.equal((await (await call(env3, 'GET', '/.well-known/assetlinks.json?country=EG')).text()).trim(), '[]');
});

test('MCP/preview bodies: country conflict, padded, huge q, byte cap', async () => {
  const env = makeEnv(fakeDb([{ m: 'FROM listings l JOIN categories',
    all: { results: [listingRow({ country_code: 'SA', slug: 'car-sa' })] } }]));
  const r = await call(env, 'POST', '/api/mcp?country=EG', { jsonrpc: '2.0', id: 1,
    method: 'tools/call', params: { name: 'search_listings', arguments: { country: 'SA', q: 'car' } } });
  assert.ok(!(await r.text()).includes('car-sa'));
  assert.equal((await call(env, 'POST', '/api/listings/discovery-preview?country=EG',
    { q: 'car', country: 'SA' })).status, 400);
  assert.equal((await call(env, 'POST', '/api/listings/discovery-preview?country=EG',
    JSON.stringify({ q: 'ع'.repeat(40000) }))).status, 400);
});

test('snapshots/cron: traversal country, javascript base, changes=0 refused', async () => {
  const db = fakeDb([{ m: 'FROM listings l JOIN categories', all: { results: [listingRow()] } }]);
  const env = makeEnv(db);
  assert.equal((await generateSnapshots(env, '../SA', 'https://example.test', 10)).generated, 0);
  assert.equal((await generateSnapshots(env, 'EG', 'javascript:alert(1)', 10)).generated, 0);
  const db2 = fakeDb([
    { m: 'FROM listings l JOIN categories', all: { results: [listingRow()] } },
    { m: 'INSERT INTO seo_snapshots', run: { meta: { changes: 0 } } },
  ]);
  assert.equal((await generateSnapshots(makeEnv(db2), 'EG', 'https://example.test', 10)).generated, 0);
  const cron = await runPhase7Cron(makeEnv(fakeDb(), { PUBLIC_SITE_URL: 'https://x"><script>' }));
  assert.equal(cron.configured, false);
});
