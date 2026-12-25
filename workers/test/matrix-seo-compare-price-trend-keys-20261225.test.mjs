// Matrix parity 2026-12-25: GET /api/seo/compare must also emit the 9
// backend editorial comparison keys (backend/seo_s5.py
// comparison_payload) and GET /api/market/price-trend the 8 backend
// keys (server.py price_trend + reaudit_gaps price_trend_series:
// category/subcategory/city/basis/label/gate/series/
// change_pct_first_to_last_published), alongside the Workers-native
// listings / category_key / trend shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase7Route, comparisonPayload, priceTrendSeries } from '../src/phase7-seo.ts';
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

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort())
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const now = Date.now(); const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'cat-eg', 'EG', null, 'vehicles', 'vehicles', now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'sub-eg', 'EG', 'cat-eg', 'cars', 'cars', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'region', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'capital', 'capital', now, now);
  for (let i = 1; i <= 3; i++)
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      `u-${i}`, 'EG', `u${i}`, `u${i}@eg.test`, `+20100000000${i}`, 'user', now, now);
  const d = new Date(now);
  const prevMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 15);
  let seq = 0;
  const listing = (priceMinor, seller, created) => {
    seq += 1;
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `l-${seq}`, 'EG', seller, 'sub-eg', 'city-eg', `car-${seq}`, 'car title', 'desc',
      normalizeArabic('car'), normalizeArabic('desc'), priceMinor, 'EGP', 'active',
      created, created, now + 86400000, created, created);
  };
  // Current month: 6 priced listings, 3 sellers, major prices
  // 100..600 step 100 -> median 350, past the 5/3 honesty gate.
  for (let i = 1; i <= 6; i++) listing(i * 10000, `u-${(i % 3) + 1}`, now);
  // Previous month: 2 priced listings -> gated, no median.
  listing(50000, 'u-1', prevMonth); listing(70000, 'u-2', prevMonth);
  return { db, env: { DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-seo-compare-trend',
    PUBLIC_SITE_URL: 'https://example.test' } };
}
const call = (env, path) => {
  const req = new Request(`https://example.test${path}`);
  return handlePhase7Route(req, env, new URL(req.url));
};

test('seo/compare: 9 backend keys (ar default, en, fr, unknown->ar) + listings kept', async () => {
  const { env } = makeEnv();
  const ar = await (await call(env, '/api/seo/compare?country=EG&ids=l-1')).json();
  for (const k of ['lang', 'path', 'reviewed_at', 'updated_at', 'title',
    'intro', 'platforms', 'rows', 'disclaimer']) assert.ok(k in ar, k);
  assert.equal(ar.lang, 'ar'); assert.equal(ar.path, '/compare');
  assert.equal(ar.reviewed_at, '2026-08-16');
  assert.equal(ar.updated_at, '2026-12-10');
  assert.equal(ar.platforms.length, 4);
  assert.deepEqual(ar.platforms.map((p) => p.key),
    ['alhrajplus', 'haraj', 'opensooq', 'dubizzle']);
  assert.equal(ar.rows.length, 11);
  assert.equal(ar.country_code, 'EG');
  assert.equal(ar.listings.length, 1);
  const en = await (await call(env, '/api/seo/compare?country=EG&lang=en')).json();
  assert.equal(en.lang, 'en'); assert.equal(en.path, '/compare?lang=en');
  assert.equal(en.title, 'Classifieds platform comparison');
  assert.equal(en.platforms[0].name, 'Alhraj Plus');
  const fr = await (await call(env, '/api/seo/compare?country=EG&lang=fr')).json();
  assert.equal(fr.lang, 'fr'); assert.equal(fr.path, '/compare?lang=fr');
  assert.equal(fr.rows.length, 11);
  const unknown = comparisonPayload('xx');
  assert.equal(unknown.lang, 'ar'); assert.equal(unknown.path, '/compare');
});

test('market/price-trend: 8 backend keys, gated series, real filters', async () => {
  const { env } = makeEnv();
  const res = await (await call(env,
    '/api/market/price-trend?country=EG&category=vehicles&subcategory=cars&city=capital&months=2')).json();
  for (const k of ['category', 'subcategory', 'city', 'basis', 'label',
    'gate', 'series', 'change_pct_first_to_last_published']) assert.ok(k in res, k);
  assert.equal(res.category, 'vehicles');
  assert.equal(res.subcategory, 'cars');
  assert.equal(res.city, 'capital');
  assert.equal(res.category_key, 'vehicles');
  assert.ok(Array.isArray(res.trend));
  assert.equal(res.basis, 'asking_prices');
  assert.deepEqual(res.gate, { min_listings_per_month: 5, min_distinct_sellers: 3 });
  assert.equal(res.series.length, 2);
  const [prev, current] = res.series;
  assert.equal(prev.sample_size, 2); assert.equal(prev.gated, true);
  assert.equal(prev.median_price, null);
  assert.equal(current.sample_size, 6);
  assert.equal(current.distinct_sellers, 3);
  assert.equal(current.gated, false);
  assert.equal(current.median_price, 350);
  assert.equal(res.change_pct_first_to_last_published, null);
  // Filter that matches nothing: honest empty series, still gated.
  const none = await (await call(env,
    '/api/market/price-trend?country=EG&city=nowhere&months=2')).json();
  assert.equal(none.series.every((s) => s.sample_size === 0 && s.gated), true);
  // Malformed months rejected, not silently defaulted.
  assert.equal((await call(env,
    '/api/market/price-trend?country=EG&months=abc')).status, 400);
});

test('priceTrendSeries: change pct across two published months', () => {
  const now = Date.UTC(2026, 11, 15);
  const rows = [];
  for (let i = 0; i < 5; i++)
    rows.push({ price: 100, seller: `s${i % 3}`, created_at: Date.UTC(2026, 10, 10) });
  for (let i = 0; i < 5; i++)
    rows.push({ price: 150, seller: `s${i % 3}`, created_at: Date.UTC(2026, 11, 10) });
  const out = priceTrendSeries(rows, 2, now);
  assert.equal(out.series[0].median_price, 100);
  assert.equal(out.series[1].median_price, 150);
  assert.equal(out.change_pct_first_to_last_published, 50);
});
