// Static sitemap indexability (2026-12-29, Lane B audit): category
// and city pages are noindex below MIN_SAMPLE (5) active listings,
// so the static sitemap must not submit them before they clear the
// same threshold — live it submitted ~2.4k noindex URLs across the
// 7 countries while listings = 0. The country-home loc must also
// be the canonical /{cc} form, not the 301-redirecting /{cc}/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase7Route } from '../src/phase7-seo.ts';
import { normalizeArabic } from '../src/logic.mjs';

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
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  for (const [id, slug, name] of [
    ['eg-cat-cars', 'cars_used', 'عربيات مستعملة'],
    ['eg-cat-thin', 'thin_cat', 'فئة خفيفة'],
  ]) ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    id, 'EG', slug, name, now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  for (const [id, slug, name] of [['city-cairo', 'cairo', 'القاهرة'], ['city-thin', 'thin_city', 'مدينة خفيفة']])
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, 'EG', 'region-eg', slug, name, now, now);
  ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'u-a', 'EG', 'u-a', '+201100000300', 'user', now, now);
  const listing = (id, cat, city, status = 'active', expires = now + 3_600_000) =>
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
      'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
      'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'u-a', cat, city, id, `إعلان ${id}`, 'وصف كافٍ للإعلان',
    normalizeArabic(`إعلان ${id}`), normalizeArabic('وصف كافٍ للإعلان'),
    100000, 'EGP', 'fixed', status, now, expires, now, now);
  return { db, listing };
}

const call = (env, path) => {
  const req = new Request(`https://example.test${path}`);
  return handlePhase7Route(req, env, new URL(req.url));
};
const envOf = (db) => ({ DB: d1Shim(db), PUBLIC_SITE_URL: 'https://example.test', DEFAULT_COUNTRY: 'EG' });

test('empty market: static sitemap submits only the canonical country home', async () => {
  const { db } = makeDb();
  const body = await (await call(envOf(db), '/eg/sitemaps/static.xml')).text();
  assert.ok(body.includes('<loc>https://example.test/eg</loc>'), body);
  assert.ok(!body.includes('https://example.test/eg/</loc>'), 'no redirecting trailing-slash loc');
  assert.ok(!body.includes('/category/'), 'no noindex category URLs');
  assert.ok(!body.includes('/city/'), 'no noindex city URLs');
});

test('category/city enter the sitemap only at the indexable threshold', async () => {
  const { db, listing } = makeDb();
  // 5 active in cars_used x cairo (indexable); 4 active + 1 expired
  // in thin_cat x thin_city (still noindex, must stay out).
  for (let i = 0; i < 5; i += 1) listing(`car-${i}`, 'eg-cat-cars', 'city-cairo');
  for (let i = 0; i < 4; i += 1) listing(`thin-${i}`, 'eg-cat-thin', 'city-thin');
  listing('thin-expired', 'eg-cat-thin', 'city-thin', 'active', Date.now() - 1000);
  const body = await (await call(envOf(db), '/eg/sitemaps/static.xml')).text();
  assert.ok(body.includes('<loc>https://example.test/eg/category/cars_used</loc>'), body);
  assert.ok(body.includes('<loc>https://example.test/eg/city/cairo</loc>'), body);
  assert.ok(!body.includes('thin_cat'), 'below-threshold category stays out');
  assert.ok(!body.includes('thin_city'), 'below-threshold city stays out');
});
