// Regression: '_' in a market/model slug segment is a LIKE wildcard.
// slugOk admits '_', so /market/vehicles/toyota/corol_a used to match
// 'corolla' listings (pattern landing = duplicate SEO content). The term
// must match literally (ESCAPE '\'), like searchListings already does.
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
function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort())
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const now = Date.now(); const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-EG', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-EG', 'EG', 'region-EG', 'capital', 'العاصمة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-EG', 'EG', 'EG', 'u@eg.test', '+201000000001', 'user', now, now);
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-EG', 'EG', 'u-EG', 'cat-EG', 'city-EG', 'corolla-eg',
    'Toyota Corolla', 'وصف', normalizeArabic('toyota corolla'), normalizeArabic('وصف'),
    500000, 'EGP', 'active', now, now, now + 86400000, now, now);
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-like-escape', PUBLIC_SITE_URL: 'https://example.test',
    MEDIA: { async put() {}, async get() { return null; } } };
}
const call = (env, path) => {
  const req = new Request(`https://example.test${path}`);
  return handlePhase7Route(req, env, new URL(req.url));
};

test('market model segment: literal match hits, _ wildcard does not', async () => {
  const env = makeEnv();
  const hit = await call(env, '/eg/market/vehicles/toyota/corolla');
  assert.equal(hit.status, 200);
  assert.match(await hit.text(), /Toyota Corolla/);
  const wild = await call(env, '/eg/market/vehicles/toyota/corol_a');
  assert.equal(wild.status, 200);
  assert.doesNotMatch(await wild.text(), /Toyota Corolla/);
});
test('city market model segment: _ wildcard does not match', async () => {
  const env = makeEnv();
  const wild = await call(env, '/eg/city/capital/market/vehicles/toyota/corol_a');
  assert.equal(wild.status, 200);
  assert.doesNotMatch(await wild.text(), /Toyota Corolla/);
  const hit = await call(env, '/eg/city/capital/market/vehicles/toyota/corolla');
  assert.equal(hit.status, 200);
  assert.match(await hit.text(), /Toyota Corolla/);
});
