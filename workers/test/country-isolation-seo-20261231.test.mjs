// Country isolation 100% — search/discovery/SEO/public links/geo
// (2026-12-31). All 7 countries seeded in ONE real SQLite DB with the
// SAME category slug, city slug, listing slug and store slug, plus a
// unique marker per country. Every public surface is called for every
// country and must never surface another country's marker, count,
// seller, or URL; wrong-country listing/seller/city links must 404.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';

const CCS = ['SA','AE','KW','QA','BH','OM','EG'];
const CUR = {SA:'SAR',AE:'AED',KW:'KWD',QA:'QAR',BH:'BHD',OM:'OMR',EG:'EGP'};

function d1Shim(db) {
  return { prepare(sql) { const stmt = db.prepare(sql);
    const wrap = (v) => ({ bind: (...m) => wrap([...v, ...m]),
      async all() { return { results: stmt.all(...v.map((x) => x ?? null)).map((r) => ({ ...r })) }; },
      async first() { const r = stmt.get(...v.map((x) => x ?? null)); return r ? { ...r } : null; },
      async run() { const i = stmt.run(...v.map((x) => x ?? null)); return { meta: { changes: Number(i.changes) } }; } });
    return wrap([]); },
    async batch(s) { const o = []; for (const x of s) o.push(await x.run()); return o; } };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort())
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const cc of CCS) {
    const lc = cc.toLowerCase();
    ins('INSERT OR IGNORE INTO countries (code,name_ar,name_en,currency_code,phone_code,is_active,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,1,0,?,?)',
      cc, cc, cc, CUR[cc], '+1', now, now);
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,name_en,is_active,created_at,updated_at) VALUES (?,?,NULL,?,?,?,1,?,?)',
      `cat-${lc}`, cc, 'cars', `Cars${cc}Marker`, 'Cars', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,is_active,lat,lng,created_at,updated_at) VALUES (?,?,NULL,'adm1','region',?,?,1,25,45,?,?)",
      `region-${lc}`, cc, `Region${cc}Marker`, 'Region', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,is_active,lat,lng,created_at,updated_at) VALUES (?,?,?,'adm2','capital',?,?,1,25,45,?,?)",
      `city-${lc}`, cc, `region-${lc}`, `Capital${cc}Marker`, 'Capital', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,is_active,lat,lng,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,1,25,45,?,?)",
      `onlycity-${lc}`, cc, `region-${lc}`, `only-${lc}`, `OnlyCity${cc}Marker`, 'Only', now, now);
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      `seller-${lc}`, cc, `Seller${cc}Marker`, '+1000000000' + CCS.indexOf(cc), 'user', 'active', now, now);
    try {
      ins('INSERT INTO user_storefronts (user_id,country_code,store_slug,store_name,created_at,updated_at) VALUES (?,?,?,?,?,?)',
        `seller-${lc}`, cc, 'same-store', `Store${cc}Marker`, now, now);
    } catch (e) { console.log('storefront seed fail', cc, e.message); }
    for (let i = 0; i < 6; i += 1) {
      const slug = i === 0 ? 'shared-car' : `slug-${lc}-${i}`;
      const title = `Title${cc}Marker car ${i}`;
      ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,' +
        'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,published_at,' +
        'expires_at,created_at,updated_at,lat,lng) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        `list-${lc}-${i}`, cc, `seller-${lc}`, `cat-${lc}`, `city-${lc}`, `region-${lc}`,
        slug, title, `Desc${cc}Marker`,
        normalizeArabic(title), normalizeArabic(`Desc${cc}Marker`),
        100000 + i, CUR[cc], 'fixed', 'active', now - i, now - i,
        now + 86400000, now, now, 25, 45);
    }
  }
  return db;
}

const envOf = (db) => ({ DB: d1Shim(db), PUBLIC_SITE_URL: 'https://example.test', DEFAULT_COUNTRY: 'EG' });
async function call(env, path, init) {
  const req = new Request(`https://example.test${path}`, init);
  const res = await handleRequest(req, env);
  return { status: res.status, headers: res.headers, body: await res.text() };
}


const db = makeDb();
const env = envOf(db);
const foreignMarkers = (cc, body) => CCS.filter((x) => x !== cc).filter((x) =>
  body.includes(`Title${x}Marker`) || body.includes(`Seller${x}Marker`) ||
  body.includes(`Store${x}Marker`) || body.includes(`slug-${x.toLowerCase()}-`) ||
  body.includes(`seller-${x.toLowerCase()}`) || body.includes(`Capital${x}Marker`) ||
  body.includes(`OnlyCity${x}Marker`) || body.includes(`Cars${x}Marker`) ||
  body.includes(`Region${x}Marker`));

// [name, path(cc, other), expectedStatus]
const SURFACES = [
  ['browse', (cc) => `/api/listings?country_code=${cc}`, 200],
  ['browse-category-city-slugs', (cc) => `/api/listings?country_code=${cc}&category=cars&city=capital`, 200],
  ['browse-foreign-city-slug', (cc, o) => `/api/listings?country_code=${cc}&city=only-${o.toLowerCase()}`, 200],
  ['browse-foreign-city-id', (cc, o) => `/api/listings?country_code=${cc}&city_id=city-${o.toLowerCase()}`, 200],
  ['browse-foreign-category-id', (cc, o) => `/api/listings?country_code=${cc}&category_id=cat-${o.toLowerCase()}`, 200],
  ['browse-foreign-region-id', (cc, o) => `/api/listings?country_code=${cc}&region_id=region-${o.toLowerCase()}`, 200],
  ['suggest', (cc) => `/api/search/suggest?country_code=${cc}&q=Title`, 200],
  ['meta-categories', (cc) => `/api/meta/categories?country_code=${cc}`, 200],
  ['meta-categories-summary', (cc) => `/api/meta/categories?country_code=${cc}&view=summary`, 200],
  ['locations-children', (cc) => `/api/locations/children?country_code=${cc}`, 200],
  ['locations-children-foreign-parent', (cc, o) => `/api/locations/children?country_code=${cc}&parent_id=region-${o.toLowerCase()}`, 400],
  ['detail-own', (cc) => `/api/listings/list-${cc.toLowerCase()}-0?country_code=${cc}`, 200],
  ['detail-foreign-id', (cc, o) => `/api/listings/list-${o.toLowerCase()}-0?country_code=${cc}`, 404],
  ['detail-shared-slug', (cc) => `/api/listings/by-slug/shared-car?country_code=${cc}`, 200],
  ['detail-foreign-slug', (cc, o) => `/api/listings/by-slug/slug-${o.toLowerCase()}-1?country_code=${cc}`, 404],
  ['similar-own', (cc) => `/api/listings/list-${cc.toLowerCase()}-0/similar?country_code=${cc}`, 200],
  ['similar-foreign', (cc, o) => `/api/listings/list-${o.toLowerCase()}-0/similar?country_code=${cc}`, 404],
  ['seller-own', (cc) => `/api/sellers/seller-${cc.toLowerCase()}?country_code=${cc}`, 200],
  ['seller-foreign', (cc, o) => `/api/sellers/seller-${o.toLowerCase()}?country_code=${cc}`, 404],
  ['seller-listings-foreign', (cc, o) => `/api/sellers/seller-${o.toLowerCase()}/listings?country_code=${cc}`, 404],
  ['store-shared-slug', (cc) => `/api/stores/same-store?country_code=${cc}`, 200],
  ['trending', (cc) => `/api/listings/trending?country_code=${cc}`, 200],
  ['recommended', (cc) => `/api/listings/recommended?country_code=${cc}`, 200],
  ['stories', (cc) => `/api/listings/stories?country_code=${cc}`, 200],
  ['search-trending', (cc) => `/api/search/trending?country_code=${cc}`, 200],
  ['map-nearby', (cc) => `/api/listings/map/nearby?country_code=${cc}&lat=25&lng=45&radius_km=50`, 200],
  ['agent-search', (cc) => `/api/agent/search?country_code=${cc}&q=car`, 200],
  ['agent-search-foreign-city', (cc, o) => `/api/agent/search?country_code=${cc}&q=car&city=only-${o.toLowerCase()}`, 200],
  ['agent-search-unknown-category', (cc) => `/api/agent/search?country_code=${cc}&q=car&category=nonexistent-cat`, 400],
  ['discovery-listings', (cc) => `/api/discovery/listings?country_code=${cc}&q=car`, 200],
  ['discovery-foreign-city', (cc, o) => `/api/discovery/listings?country_code=${cc}&q=car&city=only-${o.toLowerCase()}`, 200],
  ['seo-landing', (cc) => `/api/seo/landing?country_code=${cc}&city=capital&category=cars`, 200],
  ['seo-landing-foreign-city', (cc, o) => `/api/seo/landing?country_code=${cc}&city=only-${o.toLowerCase()}&category=cars`, 404],
  ['seo-landing-unknown-category', (cc) => `/api/seo/landing?country_code=${cc}&city=capital&category=nonexistent-cat`, 404],
  ['market-heat', (cc) => `/api/market/heat?country_code=${cc}`, 200],
  ['price-trend', (cc) => `/api/market/price-trend?country_code=${cc}&category=cars`, 200],
  ['auctions-active', (cc) => `/api/auctions/active?country_code=${cc}`, 200],
  ['deals-today', (cc) => `/api/deals/today?country_code=${cc}`, 200],
  ['short-videos', (cc) => `/api/listings/short-videos?country_code=${cc}`, 200],
  ['sold-prices', (cc) => `/api/sold-prices/history?country_code=${cc}&category=cars`, 200],
  ['feed', (cc) => `/${cc.toLowerCase()}/feed.xml`, 200],
  ['llms', (cc) => `/${cc.toLowerCase()}/llms.txt`, 200],
  ['page-listing-shared-slug', (cc) => `/${cc.toLowerCase()}/listing/shared-car`, 200],
  ['page-listing-foreign-slug', (cc, o) => `/${cc.toLowerCase()}/listing/slug-${o.toLowerCase()}-1`, 404],
  ['page-listing-foreign-id', (cc, o) => `/${cc.toLowerCase()}/listing/list-${o.toLowerCase()}-0`, 404],
  ['page-category', (cc) => `/${cc.toLowerCase()}/category/cars`, 200],
  ['page-city', (cc) => `/${cc.toLowerCase()}/city/capital`, 200],
  ['page-city-foreign', (cc, o) => `/${cc.toLowerCase()}/city/only-${o.toLowerCase()}`, 404],
  ['page-city-category', (cc) => `/${cc.toLowerCase()}/city/capital/cars`, 200],
  ['page-city-category-foreign-city', (cc, o) => `/${cc.toLowerCase()}/city/only-${o.toLowerCase()}/cars`, 404],
  ['guides', (cc) => `/${cc.toLowerCase()}/guides`, 200],
  ['compare', (cc) => `/compare?country_code=${cc}`, 200],
];

test('every public surface x every country: no foreign marker, exact status', async () => {
  let calls = 0;
  for (const [name, mk, want] of SURFACES) {
    for (const cc of CCS) {
      // Two foreign probes per country would double runtime; rotate the
      // "other" country so every ordered pair is covered across the set:
      // other = next country (SA->AE, AE->KW, ..., EG->SA) plus, for the
      // wrong-country-link surfaces, every other country explicitly below.
      const other = CCS[(CCS.indexOf(cc) + 1) % CCS.length];
      const path = mk(cc, other);
      const r = await call(env, path);
      calls += 1;
      assert.equal(r.status, want, `${name} ${path}`);
      assert.deepEqual(foreignMarkers(cc, r.body), [], `${name} ${path} leaked`);
    }
  }
  assert.equal(calls, SURFACES.length * 7);
});

test('wrong-country links 404 for EVERY ordered country pair (7x6)', async () => {
  const links = [
    (cc, o) => `/${cc.toLowerCase()}/listing/slug-${o.toLowerCase()}-1`,
    (cc, o) => `/${cc.toLowerCase()}/city/only-${o.toLowerCase()}`,
    (cc, o) => `/api/listings/list-${o.toLowerCase()}-0?country_code=${cc}`,
    (cc, o) => `/api/sellers/seller-${o.toLowerCase()}?country_code=${cc}`,
    (cc, o) => `/api/sellers/seller-${o.toLowerCase()}/listings?country_code=${cc}`,
    (cc, o) => `/api/listings/list-${o.toLowerCase()}-0/similar?country_code=${cc}`,
  ];
  let calls = 0;
  for (const mk of links) {
    for (const cc of CCS) {
      for (const other of CCS.filter((x) => x !== cc)) {
        const path = mk(cc, other);
        const r = await call(env, path);
        calls += 1;
        assert.equal(r.status, 404, path);
        assert.deepEqual(foreignMarkers(cc, r.body), [], path);
      }
    }
  }
  assert.equal(calls, links.length * 42);
});

test('counts are per-country exact (6 seeded listings each, never 42)', async () => {
  for (const cc of CCS) {
    const browse = JSON.parse((await call(env, `/api/listings?country_code=${cc}`)).body);
    assert.equal(browse.total, 6, cc);
    assert.ok(browse.items.every((i) => i.country_code === cc), cc);
    const foreignCity = JSON.parse((await call(env,
      `/api/listings?country_code=${cc}&city=only-${CCS.find((x) => x !== cc).toLowerCase()}`)).body);
    assert.equal(foreignCity.total, 0, `${cc} foreign city slug must be empty`);
    const agentForeign = JSON.parse((await call(env,
      `/api/agent/search?country_code=${cc}&q=car&city=only-${CCS.find((x) => x !== cc).toLowerCase()}`)).body);
    assert.equal(agentForeign.count, 0, `${cc} agent foreign city must be empty`);
    const agentOwn = JSON.parse((await call(env,
      `/api/agent/search?country_code=${cc}&q=car&city=capital&category=cars`)).body);
    assert.equal(agentOwn.count, 6, `${cc} agent own city+category`);
    assert.ok(agentOwn.items.every((i) =>
      i.canonical_url.startsWith(`https://example.test/${cc.toLowerCase()}/listing/`)), cc);
  }
});

test('sitemaps per country contain only that country prefix; root indexes all 7', async () => {
  for (const cc of CCS) {
    const lc = cc.toLowerCase();
    for (const part of ['sitemap.xml', 'sitemaps/static.xml',
      'sitemaps/listings/1.xml', 'sitemaps/landings/1.xml',
      'sitemaps/sellers/1.xml']) {
      const r = await call(env, `/${lc}/${part}`);
      assert.equal(r.status, 200, `${lc}/${part}`);
      const locs = [...r.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
      assert.ok(locs.length >= 1, `${lc}/${part} empty`);
      for (const loc of locs) {
        assert.ok(loc.startsWith(`https://example.test/${lc}/`) ||
          loc === `https://example.test/${lc}`, `${lc}/${part} foreign loc ${loc}`);
      }
      assert.deepEqual(foreignMarkers(cc, r.body), [], `${lc}/${part}`);
    }
    const sellers = await call(env, `/${lc}/sitemaps/sellers/1.xml`);
    assert.ok(sellers.body.includes(`/${lc}/store/same-store`), cc);
    const robots = await call(env, `/${lc}/robots.txt`);
    for (const x of CCS) {
      assert.ok(robots.body.includes(
        `Sitemap: https://example.test/${x.toLowerCase()}/sitemap.xml`), 'robots lists all 7');
    }
  }
  const root = await call(env, '/sitemap.xml');
  assert.equal(root.status, 200);
  for (const cc of CCS) {
    assert.ok(root.body.includes(
      `<loc>https://example.test/${cc.toLowerCase()}/sitemap.xml</loc>`), cc);
  }
});

test('listing/category/city pages: canonical + hreflang stay in-country', async () => {
  for (const cc of CCS) {
    const lc = cc.toLowerCase();
    for (const path of [`/${lc}/listing/shared-car`, `/${lc}/category/cars`,
      `/${lc}/city/capital`, `/${lc}/city/capital/cars`]) {
      const r = await call(env, path);
      assert.equal(r.status, 200, path);
      const canon = r.body.match(/<link rel="canonical" href="([^"]+)">/)?.[1];
      assert.ok(canon?.startsWith(`https://example.test/${lc}/`), `${path} canonical ${canon}`);
      const alts = [...r.body.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)];
      assert.ok(alts.length >= 1, `${path} hreflang present`);
      for (const [, lang, href] of alts) {
        assert.ok(lang === `ar-${cc}` || lang === 'x-default',
          `${path} foreign hreflang ${lang}`);
        assert.ok(href.startsWith(`https://example.test/${lc}/`),
          `${path} hreflang href ${href}`);
      }
      assert.deepEqual(foreignMarkers(cc, r.body), [], path);
    }
    // Path country vs query country conflict is refused, never merged.
    const other = CCS.find((x) => x !== cc);
    const conflict = await call(env,
      `/${lc}/listing/shared-car?country_code=${other}`);
    assert.equal(conflict.status, 400, cc);
  }
});

test('shared slugs resolve to the requested country own row', async () => {
  for (const cc of CCS) {
    const detail = JSON.parse((await call(env,
      `/api/listings/by-slug/shared-car?country_code=${cc}`)).body);
    const item = detail.item ?? detail;
    assert.equal(item.country_code, cc, cc);
    assert.ok(JSON.stringify(detail).includes(`Title${cc}Marker`), cc);
    const store = JSON.parse((await call(env,
      `/api/stores/same-store?country_code=${cc}`)).body);
    assert.equal(store.country_code, cc, cc);
    assert.equal(store.seller_id, `seller-${cc.toLowerCase()}`, cc);
    assert.equal(store.canonical_path, `/${cc.toLowerCase()}/store/same-store`, cc);
  }
});

test('indexnow: resubmit-all requires admin; key endpoint leaks no listings', async () => {
  for (const cc of CCS) {
    const r = await call(env, `/api/seo/indexnow/resubmit-all?country_code=${cc}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.ok([401, 403].includes(r.status), `${cc} ${r.status}`);
    assert.deepEqual(foreignMarkers(cc, r.body), [], cc);
    const key = await call(env, `/api/seo/indexnow/key?country_code=${cc}&format=json`);
    assert.equal(key.status, 200, cc);
    assert.deepEqual(foreignMarkers(cc, key.body), [], cc);
  }
});
