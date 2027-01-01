// Listing SEO images: real photos in crawlable HTML, structured
// data, share image and image sitemap; honest generic fallback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase7Route, generateSnapshots, PHASE7_ROUTES } from '../src/phase7-seo.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
const KEY = 'test-signing-key-phase7-seo-suite';
let currentDb = null;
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
  const db = new DatabaseSync(':memory:'); currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort())
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const now = Date.now(); const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${cc}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${cc}`, cc, `region-${cc}`, 'capital', 'العاصمة', now, now);
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      `u-${cc}`, cc, cc, `u@${cc}.test`, cc === 'EG' ? '+201000000001' : '+966500000001', 'user', now, now);
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `l-${cc}`, cc, `u-${cc}`, `cat-${cc}`, `city-${cc}`, `car-${cc.toLowerCase()}`,
      cc === 'EG' ? 'سيارة مصرية' : 'سيارة سعودية', 'وصف', normalizeArabic('سيارة'), normalizeArabic('وصف'),
      500000, cc === 'EG' ? 'EGP' : 'SAR', 'active', now, now, now + 86400000, now, now);
  }
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'admin-EG', 'EG', 'a', 'a@eg.test', '+201000000009', 'admin', now, now);
  ins('INSERT INTO seo_guides (country_code,slug,title,body,updated_at) VALUES (?,?,?,?,?)', 'EG', 'buy-car', 'دليل مصر', 'نص', now);
  const r2 = new Map();
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, PUBLIC_SITE_URL: 'https://example.test',
    MEDIA: { async put(k, v) { r2.set(k, v); }, async get(k) { return r2.get(k) ?? null; } } };
  return { db, env, r2 };
}
const call = (env, path, opts = {}) => {
  const req = new Request(`https://example.test${path}`, opts);
  return handlePhase7Route(req, env, new URL(req.url));
};

test('listing HTML carries real photos, og product price, image sitemap', async () => {
  const { db, env } = makeEnv();
  const now = Date.now();
  env.R2_PUBLIC_BASE_URL = 'https://media.example.test';
  const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,sort_order,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    'm1', 'EG', 'u-EG', 'l-EG', 'image', 'eg/media/listing/u-EG/photo1-main.jpg', 'image/jpeg', 100, 0, 'ready', now);
  ins("INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,sort_order,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    'm2', 'EG', 'u-EG', 'l-EG', 'image', 'eg/media/listing/u-EG/photo2-main.jpg', 'image/jpeg', 100, 1, 'uploading', now);
  const body = await (await call(env, '/eg/listing/car-eg')).text();
  assert.match(body, /<img src="https:\/\/media\.example\.test\/eg\/media\/listing\/u-EG\/photo1-main\.jpg" alt="سيارة مصرية"/);
  assert.doesNotMatch(body, /photo2/);
  assert.match(body, /property="og:image" content="https:\/\/media\.example\.test\//);
  assert.match(body, /property="og:type" content="product"/);
  assert.match(body, /product:price:currency" content="EGP"/);
  assert.match(body, /"image":\["https:\/\/media\.example\.test\//);
  const sm = await (await call(env, '/eg/sitemaps/listings/1.xml')).text();
  assert.match(sm, /xmlns:image=/);
  assert.match(sm, /<image:image><image:loc>https:\/\/media\.example\.test\/eg\/media\/listing\/u-EG\/photo1-main\.jpg<\/image:loc><\/image:image>/);
  assert.doesNotMatch(sm, /photo2/);
});
test('no configured media base: generic share image, no fabricated photo', async () => {
  const { env } = makeEnv();
  const body = await (await call(env, '/eg/listing/car-eg')).text();
  assert.match(body, /og:image" content="https:\/\/example\.test\/og-image\.png\?v=[0-9a-f]{12}"/); // stamped (post-753)
  assert.doesNotMatch(body, /<img /);
  const sm = await (await call(env, '/eg/sitemaps/listings/1.xml')).text();
  assert.doesNotMatch(sm, /image:image/);
});
