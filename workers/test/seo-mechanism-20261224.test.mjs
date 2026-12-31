// SEO/GEO/AEO/ASO/deep-link mechanism gate (2026-12-24 lane D):
// publish -> sitemap(+lastmod) -> IndexNow -> initial HTML JSON-LD ->
// internal links -> keyword extraction ar/en -> deep-link routing
// (all formats, country-conflict reject) -> web fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { handlePhase7Route, submitListingIndexNow, drainIndexNowQueue } from '../src/phase7-seo.ts';
import { extractKeywords } from '../src/seo-keywords.mjs';
import { normalizeArabic } from '../src/logic.mjs';
import { parseDeepLink, listingDeepLinks } from '../../mobile/src/deepLink.js';

function d1Shim(db) {
  return { prepare(sql) { const stmt = db.prepare(sql);
    const wrap = (v) => ({ bind: (...m) => wrap([...v, ...m]),
      async all() { return { results: stmt.all(...v.map((x) => x ?? null)).map((r) => ({ ...r })) }; },
      async first() { const r = stmt.get(...v.map((x) => x ?? null)); return r ? { ...r } : null; },
      async run() { const i = stmt.run(...v.map((x) => x ?? null)); return { meta: { changes: Number(i.changes) } }; } });
    return wrap([]); },
    async batch(s) { const o = []; for (const x of s) o.push(await x.run()); return o; } };
}
function makeEnv(extra = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort())
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const now = Date.now(); const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      `cat-${cc}`, cc, 'vehicles', 'مركبات', 'Vehicles', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', 'Region', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?,?)",
      `city-${cc}`, cc, `region-${cc}`, 'capital', 'القاهرة', 'Cairo', now, now);
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      `u-${cc}`, cc, cc, `u@${cc}.test`, cc === 'EG' ? '+201000000001' : '+966500000001', 'user', now, now);
  }
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: 'k', PUBLIC_SITE_URL: 'https://example.test', ...extra };
  return { db, env, now };
}
function publish(db, now, id = 'l-EG-1', slug = 'toyota-corolla-2020') {
  db.prepare('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,attrs_json,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, 'EG', 'u-EG', 'cat-EG', 'city-EG', slug,
      'تويوتا كورولا 2020 Toyota Corolla', 'سيارة عائلية بحالة ممتازة، صيانة دورية في التوكيل',
      normalizeArabic('تويوتا كورولا'), normalizeArabic('سيارة'), 85000000, 'EGP', 'active',
      JSON.stringify({ make: 'Toyota', model: 'Corolla', year: 2020, fuel: 'بنزين' }),
      now, now, now + 86400000, now, now);
}
const call = (env, path, opts = {}) => {
  const req = new Request(`https://example.test${path}`, opts);
  return handlePhase7Route(req, env, new URL(req.url));
};

test('keywords: ar+en opening phrases from title/desc/attrs, no invented en', () => {
  const kw = extractKeywords({ title: 'تويوتا كورولا 2020 Toyota Corolla',
    description: 'سيارة عائلية بحالة ممتازة', categoryNameAr: 'مركبات', categoryNameEn: 'Vehicles',
    cityNameAr: 'القاهرة', cityNameEn: 'Cairo', attrs: { make: 'Toyota', fuel: 'بنزين' } });
  assert.ok(kw.ar.some((k) => k.includes('للبيع في القاهرة')));
  assert.ok(kw.en.some((k) => k.includes('for sale in Cairo')));
  assert.ok(kw.en.includes('toyota'));
  assert.ok(kw.seoTitleAr.includes('القاهرة'));
  const arOnly = extractKeywords({ title: 'كنبة جلد', description: 'كنبة مريحة' });
  assert.deepEqual(arOnly.en, []); // nothing English written -> no fake en
  assert.equal(arOnly.seoTitleEn, '');
});

test('publish -> instantly in sitemap with lastmod + index lastmod', async () => {
  const { db, env, now } = makeEnv();
  publish(db, now);
  const part = await (await call(env, '/eg/sitemaps/listings/1.xml')).text();
  assert.ok(part.includes('https://example.test/eg/listing/toyota-corolla-2020'));
  assert.ok(part.includes(`<lastmod>${new Date(now).toISOString()}</lastmod>`));
  const index = await (await call(env, '/eg/sitemap.xml')).text();
  assert.ok(index.includes('/eg/sitemaps/listings/1.xml'));
  assert.ok(index.includes('<lastmod>'));
  const sa = await (await call(env, '/sa/sitemaps/listings/1.xml')).text();
  assert.ok(!sa.includes('toyota-corolla')); // country isolation
});

test('listing initial HTML: JSON-LD, keywords, breadcrumb, internal links, attrs', async () => {
  const { db, env, now } = makeEnv();
  publish(db, now); publish(db, now, 'l-EG-2', 'hyundai-elantra');
  const html = await (await call(env, '/eg/listing/toyota-corolla-2020')).text();
  assert.ok(html.includes('application/ld+json'));
  assert.ok(html.includes('"@type":"BreadcrumbList"'));
  assert.ok(html.includes('name="keywords"'));
  assert.ok(html.includes('للبيع في القاهرة')); // opening phrase in title/keywords
  assert.ok(html.includes('href="https://example.test/eg/category/vehicles"'));
  assert.ok(html.includes('href="https://example.test/eg/city/capital/vehicles"'));
  assert.ok(html.includes('href="https://example.test/eg/listing/hyundai-elantra"')); // related
  assert.ok(html.includes('<dt>make</dt><dd>Toyota</dd>'));
  assert.ok(html.includes('rel="canonical" href="https://example.test/eg/listing/toyota-corolla-2020"'));
  assert.ok(!html.includes('al:android')); // no package configured -> no app meta
});

test('app-link meta only when owner config present', async () => {
  const { db, env, now } = makeEnv({ ANDROID_APP_LINK_PACKAGE: 'com.harajplus.app', APPLE_APP_STORE_ID: '123456789' });
  publish(db, now);
  const html = await (await call(env, '/eg/listing/toyota-corolla-2020')).text();
  assert.ok(html.includes('al:android:package" content="com.harajplus.app"'));
  assert.ok(html.includes('apple-itunes-app" content="app-id=123456789'));
});

test('IndexNow: submit on publish (mocked), queue unconfigured, cron drain', async () => {
  const { db, env, now } = makeEnv({ INDEXNOW_KEY: 'testkey123456' });
  publish(db, now);
  const seen = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { seen.push([url, JSON.parse(opts.body)]); return { ok: true, status: 200 }; };
  try {
    const out = await submitListingIndexNow(env, env.DB, 'EG',
      { slug: 'toyota-corolla-2020', categorySlug: 'vehicles', citySlug: 'capital' });
    assert.equal(out.submitted, 3);
    assert.equal(seen[0][0], 'https://api.indexnow.org/indexnow');
    assert.ok(seen[0][1].urlList.includes('https://example.test/eg/listing/toyota-corolla-2020'));
    const rows = db.prepare('SELECT status FROM indexnow_submissions').all();
    assert.ok(rows.every((r) => r.status === 'submitted'));
    // unconfigured: queued honestly, then drain after key appears
    const env2 = { ...env, INDEXNOW_KEY: '' };
    const out2 = await submitListingIndexNow(env2, env.DB, 'EG', { slug: 'hyundai-elantra' });
    assert.deepEqual([out2.configured, out2.submitted], [false, 0]);
    const drained = await drainIndexNowQueue(env, 'EG');
    assert.equal(drained.submitted, 1);
  } finally { globalThis.fetch = origFetch; }
});

test('deep-links endpoint: per-listing, stores null unconfigured, conflict rejected', async () => {
  const { db, env, now } = makeEnv();
  publish(db, now);
  const body = await (await call(env, '/eg/api/seo/deep-links?listing=toyota-corolla-2020')).json();
  assert.equal(body.listing.web, 'https://example.test/eg/listing/toyota-corolla-2020');
  assert.equal(body.listing.app, 'shaary://eg/listing/toyota-corolla-2020');
  assert.equal(body.stores.google_play, null);
  const conflict = await call(env, '/eg/api/seo/deep-links?listing=toyota-corolla-2020&country=SA');
  assert.equal(conflict.status, 400);
  const foreign = await call(env, '/sa/api/seo/deep-links?listing=toyota-corolla-2020');
  assert.equal(foreign.status, 404);
});

test('assetlinks/AASA config-driven, empty when unconfigured', async () => {
  const { env } = makeEnv();
  assert.deepEqual(await (await call(env, '/.well-known/assetlinks.json')).json(), []);
  const aasa = await (await call(env, '/.well-known/apple-app-site-association')).json();
  assert.equal(aasa.configured, false);
  const fp = Array(32).fill('AB').join(':');
  const env2 = { ...env, ANDROID_APP_LINK_PACKAGE: 'com.harajplus.app',
    ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS: fp, IOS_UNIVERSAL_LINK_APP_IDS: 'TEAMID.com.harajplus.app' };
  const links = await (await call(env2, '/.well-known/assetlinks.json')).json();
  assert.equal(links[0].target.package_name, 'com.harajplus.app');
  const aasa2 = await (await call(env2, '/.well-known/apple-app-site-association')).json();
  assert.ok(aasa2.applinks.details[0].paths.includes('/*/listing/*'));
  assert.ok(aasa2.applinks.details[0].paths.includes('/*/seller/*'));
  // City market/model/jobs intent routes are claimed now: the
  // mobile parser handles them and Android always claimed /city/.
  assert.ok(!aasa2.applinks.details[0].paths.some((x) => x.startsWith('NOT ')));
  assert.ok(aasa2.applinks.details[0].paths.includes('/*/market/*'));
  // Package defaults to the app.json package (backend parity); only
  // the Play fingerprint is owner-supplied.
  const env3 = { ...env, ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS: fp };
  const links3 = await (await call(env3, '/.well-known/assetlinks.json')).json();
  assert.equal(links3[0].target.package_name, 'com.harajplus.app');
});

test('mobile deep-link routing: all formats, conflict/foreign rejected', () => {
  const hosts = ['www.shaary.net', 'shaary.net'];
  const ok = [
    ['https://www.shaary.net/eg/listing/toyota-1', 'ListingDetail', 'EG'],
    ['https://www.shaary.net/listing/toyota-1', 'ListingDetail', null],
    ['shaary://listing/toyota-1', 'ListingDetail', null],
    ['shaary://eg/listing/toyota-1', 'ListingDetail', 'EG'],
    ['https://shaary.net/sa/category/vehicles', 'CategoryListings', 'SA'],
    // Journey merge canonicalised the CityCategory/CitySearch alias
    // screens away; city URLs land on CategoryListings/Search.
    ['https://shaary.net/eg/city/cairo/vehicles', 'CategoryListings', 'EG'],
    ['https://shaary.net/city/cairo', 'Search', null],
  ];
  for (const [url, screen, cc] of ok) {
    const r = parseDeepLink(url, hosts);
    assert.equal(r.ok, true, url); assert.equal(r.screen, screen, url); assert.equal(r.country, cc, url);
  }
  assert.equal(parseDeepLink('https://www.shaary.net/eg/listing/x?country=SA', hosts).reason, 'country_conflict');
  assert.equal(parseDeepLink('https://www.shaary.net/xx/listing/x', hosts).reason, 'country_unsupported');
  assert.equal(parseDeepLink('https://evil.example/eg/listing/x', hosts).reason, 'foreign_host');
  assert.equal(parseDeepLink('javascript:alert(1)', hosts).ok, false);
  const links = listingDeepLinks('https://www.shaary.net', 'EG', 'toyota-1');
  assert.equal(links.web, 'https://www.shaary.net/eg/listing/toyota-1');
  assert.equal(links.app, 'shaary://eg/listing/toyota-1');
});

test('android intentFilters cover country-prefixed canonical paths', () => {
  const require = createRequire(import.meta.url);
  const deeplinks = require('../../mobile/app.config.deeplinks.js');
  const data = deeplinks.intentFilters().flatMap((f) => f.data);
  for (const cc of ['sa', 'ae', 'kw', 'qa', 'bh', 'om', 'eg'])
    for (const kind of ['listing', 'category', 'city'])
      assert.ok(data.some((d) => d.pathPrefix === `/${cc}/${kind}/`), `${cc}/${kind}`);
});
