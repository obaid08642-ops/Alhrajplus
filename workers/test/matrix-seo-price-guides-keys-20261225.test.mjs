// Matrix parity: GET /api/seo/price-guides 5 keys (area_guides, as_of,
// car_price_guides, gate, model_price_guides) over gate-clearing priced
// listings in the 90-day window; below-gate scopes never appear.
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
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
      .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,0,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  const cats = { cars: 'سيارات', phones: 'جوالات', furniture: 'أثاث', jobs: 'وظائف' };
  for (const [slug, name] of Object.entries(cats)) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-sa-${slug}`, 'SA', slug, name, now, now);
  }
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', 'cars', 'سيارات', now, now);
  for (const [id, cc, slug, name] of [
    ['city-riyadh', 'SA', 'riyadh', 'الرياض'],
    ['city-jeddah', 'SA', 'jeddah', 'جدة'],
    ['city-cairo', 'EG', 'cairo', 'القاهرة'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm2',?,?,?,?)",
      id, cc, slug, name, now, now);
  }
  for (let i = 0; i < 8; i++) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      `seller-${i}`, 'SA', `s${i}`, `s${i}@sa.test`, `+96650000000${i}`, 'user', now, now);
  }
  let seq = 0;
  const listing = ({ cc = 'SA', cat = 'cars', city = 'city-riyadh',
    seller = 0, attrs = {}, priceMinor = 5000000, currency = 'SAR',
    priceType = 'fixed', created = now, status = 'active' }) => {
    seq += 1;
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `l-${seq}`, cc, `seller-${seller}`, `cat-${cc.toLowerCase()}-${cat}`,
      city, `listing-${seq}`, 'إعلان', 'وصف', normalizeArabic('إعلان'),
      normalizeArabic('وصف'), priceMinor, currency, priceType, status,
      JSON.stringify(attrs), created, created, now + 86400000, created, created);
  };
  // 25 priced Camry in Riyadh from 6 sellers: catalog name, slug form
  // and legacy Arabic make all canonicalize to Toyota Camry.
  for (let i = 0; i < 25; i++) {
    const attrs = i < 20 ? { brand: 'Toyota', model: 'Camry' }
      : i < 23 ? { brand: 'toyota', model: 'camry' }
      : { brand: 'تويوتا', model: 'Camry' };
    listing({ seller: i % 6, attrs });
  }
  // Noise that must not count toward any gate: auction, free,
  // foreign currency, symbolic price, stale (outside 90 days),
  // Arabic model name (never guessed), Other model, jobs category.
  for (let i = 0; i < 10; i++) listing({ seller: i % 6, attrs: { brand: 'Toyota', model: 'Corolla', is_auction: true } });
  for (let i = 0; i < 10; i++) listing({ seller: i % 6, priceType: 'free', attrs: { brand: 'Toyota', model: 'Corolla' } });
  for (let i = 0; i < 10; i++) listing({ seller: i % 6, currency: 'EGP', attrs: { brand: 'Toyota', model: 'Corolla' } });
  for (let i = 0; i < 10; i++) listing({ seller: i % 6, priceMinor: 100, attrs: { brand: 'Toyota', model: 'Corolla' } });
  for (let i = 0; i < 10; i++) listing({ seller: i % 6, created: now - 91 * 86400000, attrs: { brand: 'Toyota', model: 'Corolla' } });
  for (let i = 0; i < 10; i++) listing({ seller: i % 6, attrs: { brand: 'Toyota', model: 'كورولا' } });
  for (let i = 0; i < 10; i++) listing({ seller: i % 6, attrs: { brand: 'Other', model: 'Other' } });
  for (let i = 0; i < 25; i++) listing({ cat: 'jobs', seller: i % 6, attrs: {} });
  // 21 priced iPhone 16 in Jeddah from 5 sellers (phones model guide),
  // and 22 priced furniture in Jeddah from 5 sellers (area guide).
  for (let i = 0; i < 21; i++) {
    listing({ cat: 'phones', city: 'city-jeddah', seller: i % 5,
      attrs: { phone_brand: 'Apple', phone_model: 'iPhone 16' } });
  }
  for (let i = 0; i < 22; i++) {
    listing({ cat: 'furniture', city: 'city-jeddah', seller: i % 5, attrs: {} });
  }
  // Below-gate model: 19 priced Corolla in Jeddah (under 20).
  for (let i = 0; i < 19; i++) {
    listing({ city: 'city-jeddah', seller: i % 6,
      attrs: { brand: 'Toyota', model: 'Corolla' } });
  }
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-price-guides',
    PUBLIC_SITE_URL: 'https://example.test' };
  return { db, env, now };
}
const call = (env, path) => {
  const req = new Request(`https://example.test${path}`);
  return handlePhase7Route(req, env, new URL(req.url));
};

test('price-guides: gate/as_of + car/model/area guides, country isolated', async () => {
  const { env } = makeEnv();
  const res = await call(env, '/api/seo/price-guides?country=SA');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.country_code, 'SA');
  assert.match(body.as_of, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(body.gate,
    { min_priced: 20, min_sellers: 5, window_days: 90 });
  // Native aggregates keys kept alongside.
  assert.equal(typeof body.listings, 'number');
  assert.ok(body.canonical_url);

  const camry = body.car_price_guides.filter((g) => g.model === 'Camry');
  assert.equal(camry.length, 2); // country scope + Riyadh scope
  const country = camry.find((g) => g.city_id === null);
  assert.equal(country.priced_listings, 25);
  assert.equal(country.make, 'Toyota');
  assert.equal(country.category, 'cars');
  assert.equal(country.kind, 'model');
  assert.equal(country.path, '/market/cars/toyota/camry?country_code=SA');
  assert.equal(country.url,
    'https://example.test/market/cars/toyota/camry?country_code=SA');
  assert.match(country.title_ar, /Camry/);
  assert.match(country.title_ar, /السعودية/);
  assert.match(country.lastmod, /^\d{4}-\d{2}-\d{2}T/);
  const city = camry.find((g) => g.city_id === 'city-riyadh');
  assert.equal(city.priced_listings, 25);
  assert.equal(city.path, '/city/riyadh/market/cars/toyota/camry');
  assert.equal(city.place_ar, 'الرياض');
  // Below-gate / excluded models never mint guides.
  assert.equal(body.car_price_guides.some((g) => g.model === 'Corolla'), false);
  assert.equal(body.car_price_guides.some((g) => g.make === 'Other'), false);

  const iphone = body.model_price_guides.filter((g) => g.category === 'phones');
  assert.equal(iphone.length, 2);
  assert.equal(iphone[0].model, 'iPhone 16');
  assert.equal(iphone[0].priced_listings, 21);

  const furniture = body.area_guides.filter((g) => g.category === 'furniture');
  assert.equal(furniture.length, 1);
  assert.equal(furniture[0].priced_listings, 22);
  assert.equal(furniture[0].path, '/market/city/jeddah/furniture');
  assert.equal(furniture[0].make, null);
  assert.match(furniture[0].title_ar, /جدة/);
  // Jobs are report-excluded even above the gate.
  assert.equal(body.area_guides.some((g) => g.category === 'jobs'), false);
  // Cars-in-Riyadh area guide also clears: 25 Camry + 10 Arabic-model
  // + 10 Other priced cars (area guides count priced listings, not
  // canonical models).
  assert.ok(body.area_guides.some(
    (g) => g.category === 'cars' && g.city_id === 'city-riyadh' &&
      g.priced_listings === 45));
  // Total hub cap respected.
  assert.ok(body.car_price_guides.length + body.model_price_guides.length +
    body.area_guides.length <= 120);

  // Egypt has no inventory: honest empty guides, same gate shape.
  const eg = await (await call(env, '/api/seo/price-guides?country=EG')).json();
  assert.equal(eg.country_code, 'EG');
  assert.deepEqual(eg.car_price_guides, []);
  assert.deepEqual(eg.model_price_guides, []);
  assert.deepEqual(eg.area_guides, []);
  assert.deepEqual(eg.gate, body.gate);
});

test('price-guides: env threshold retune + unsupported country', async () => {
  const { env } = makeEnv();
  env.SEO_REPORT_MIN_PRICED = '26';
  const body = await (await call(env, '/api/seo/price-guides?country=SA')).json();
  // 25-priced Camry no longer clears; reported gate keeps backend
  // constants exactly like seo_price_guides_data.
  assert.equal(body.car_price_guides.length, 0);
  assert.equal(body.gate.min_priced, 20);
  assert.equal((await call(env, '/api/seo/price-guides?country=XX')).status, 400);
});
