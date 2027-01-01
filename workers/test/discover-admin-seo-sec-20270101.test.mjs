// Discovery audit slice 4 (2027-01-01): admin/SEO/i18n/isolation/
// security/server-perf. Regression guards for:
//  - D1 100-bound-parameter cap: per-id IN lists that silently or
//    loudly failed past ~99 ids now bind one json_each(?) JSON list
//    (or chunk 90 where a country bind rides along).
//  - Sitemap completeness: country deals + global indexable pages
//    were in no sitemap; empty sitemap pages past the first and
//    out-of-range listings-index shards answered 200 phantoms.
//  - Admin SEO settings: panel save always 400'd (flat vs {settings})
//    and stored values were consumed nowhere; public-settings now
//    feeds the edge shell rewrite, allowlisted.
//  - Admin demo purge: panel confirm=DELETE_DEMO vs handler 'true'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { handlePhase7Route } from '../src/phase7-seo.ts';

function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => {
        const all = [...values, ...more];
        // D1 hard cap: a statement may bind at most 100 parameters.
        assert.ok(all.length <= 100,
          `bind budget exceeded (${all.length}): ${sql.slice(0, 80)}`);
        return wrap(all);
      },
      async all() {
        return { results: stmt.all(...values.map((v) => v ?? null))
          .map((r) => ({ ...r })) };
      },
      async first() {
        const row = stmt.get(...values.map((v) => v ?? null));
        return row ? { ...row } : null;
      },
      async run() {
        const info = stmt.run(...values.map((v) => v ?? null));
        return { meta: { changes: Number(info.changes) } };
      },
    });
    return wrap([]);
  };
  return { prepare: wrapStmt };
}

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-sa', 'SA', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-sa', 'SA', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-sa', 'SA', 'region-sa', 'riyadh', 'الرياض', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'seller-sa', 'SA', 'بائع', 'seller@sa.test', '+966500000001', 'user', now, now, now);
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,published_at,expires_at,is_demo,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-1', 'SA', 'seller-sa', 'cat-sa', 'city-sa', 'car-1', 'سيارة',
    'وصف كافٍ للإعلان هنا', 'سياره', 'وصف', 500000, 'SAR', 'fixed',
    'active', now, now, now + 86400000, 0, now, now);
  ins('INSERT INTO seo_settings (country_code, settings_json, updated_by, updated_at) VALUES (?,?,?,?)',
    'SA', JSON.stringify({
      site_title: 'عنوان مخصص', site_description: 'وصف مخصص',
      meta_keywords: 'كلمات', og_image: '/og-custom.png',
      robots_txt: 'User-agent: *\nDisallow: /',
      evil: 'must-not-leak',
    }), 'seller-sa', now);
  return {
    db,
    env: { DB: d1Shim(db), PUBLIC_SITE_URL: 'https://example.test' },
  };
}

// Migrations are slow; one shared env serves the read-only tests.
const shared = makeEnv();
const call = (env, path) => {
  const req = new Request(`https://example.test${path}`);
  return handlePhase7Route(req, env, new URL(req.url));
};

test('sitemap: country deals + global pages listed, root index links global', async () => {
  const { env } = shared;
  const statik = await (await call(env, '/sa/sitemaps/static.xml')).text();
  assert.match(statik, /https:\/\/example\.test\/sa<\/loc>/);
  assert.match(statik, /https:\/\/example\.test\/sa\/deals<\/loc>/);
  const global = await (await call(env, '/sitemaps/global.xml')).text();
  for (const p of ['/terms', '/privacy', '/deals', '/auctions', '/free',
    '/entities', '/download', '/about', '/contact', '/safety', '/refunds']) {
    assert.ok(global.includes(`https://example.test${p}</loc>`), p);
  }
  const root = await (await call(env, '/sitemap.xml')).text();
  assert.match(root, /sitemaps\/global\.xml/);
  assert.match(root, /\/sa\/sitemap\.xml/);
});

test('sitemap: empty page past first and phantom shard are true 404', async () => {
  const { env } = shared;
  assert.equal((await call(env, '/sa/sitemaps/listings/1.xml')).status, 200);
  assert.equal((await call(env, '/sa/sitemaps/listings/999.xml')).status, 404);
  assert.equal((await call(env, '/sa/sitemaps/landings/999.xml')).status, 404);
  assert.equal((await call(env, '/sa/sitemaps/sellers/999.xml')).status, 404);
  assert.equal(
    (await call(env, '/sa/sitemaps/listings-index/999.xml')).status, 404);
  const shard = await (await call(env,
    '/sa/sitemaps/listings-index/1.xml')).text();
  assert.match(shard, /listings\/1\.xml/);
  assert.doesNotMatch(shard, /listings\/2\.xml/);
});

test('seo public-settings: allowlisted stored values only', async () => {
  const { env } = shared;
  const res = await call(env, '/api/seo/public-settings?country=SA');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.country_code, 'SA');
  assert.equal(data.settings.site_title, 'عنوان مخصص');
  assert.equal(data.settings.og_image, '/og-custom.png');
  assert.ok(!('robots_txt' in data.settings));
  assert.ok(!JSON.stringify(data).includes('must-not-leak'));
  // Other country: isolation -- SA settings never leak into EG.
  const eg = await (await call(env,
    '/api/seo/public-settings?country=EG')).json();
  assert.equal(eg.settings.site_title, null);
});

test('json_each bind shape carries 500 ids in one parameter (sqlite)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (id TEXT)');
  const ids = Array.from({ length: 500 }, (_, i) => `id-${i}`);
  db.prepare('INSERT INTO t VALUES (?)').run('id-499');
  const rows = db.prepare(
    'SELECT id FROM t WHERE id IN (SELECT value FROM json_each(?))',
  ).all(JSON.stringify(ids));
  assert.equal(rows.length, 1);
});

test('source guard: fixed over-cap IN patterns stay fixed', () => {
  const read = (f) => readFileSync(
    new URL(`../src/${f}`, import.meta.url), 'utf8');
  const banned = [
    ['discovery-routes.ts', 'i += 100'],
    ['gap-routes.ts', 'i += 100'],
    ['groupc-routes.ts', 'blockedSellers.map'],
    ['groupc-routes.ts', 'locIds.map'],
    ['engagement-routes.ts', 'sellerIds.map'],
    ['phase5-admin.ts', 'ids.map(() => \'?\')'],
    ['phase6-notifications.ts', 'ids.map(() => \'?\')'],
    ['listings-routes.ts', 'counterpartIds.map'],
    ['index.ts', 'ids.map(() => \'?\')'],
  ];
  for (const [file, pattern] of banned) {
    assert.ok(!read(file).includes(pattern), `${file} still has ${pattern}`);
  }
  // Demo purge token the panel actually sends is accepted.
  assert.ok(read('phase5-admin.ts').includes("'DELETE_DEMO'"));
});
