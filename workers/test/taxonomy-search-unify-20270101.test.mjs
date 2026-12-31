// Taxonomy single-source law (2027-01-01): posting pickers and
// search filters read the same taxonomy_options vocabulary
// (migration 0080), a listing is stored in that vocabulary, and
// filtering by the picked model/brand/trim/spec finds it.
// End-to-end on the real worker + real SQLite + every migration:
// publish (POST /api/listings) -> browse (GET /api/listings?cf[...])
// for phones, cars and electronics, plus legacy stored forms,
// multi/boolean specs, 'other' manual values, and country isolation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { canonicalizeAttrsAgainstSchema } from '../src/listings.mjs';

const KEY = 'test-signing-key-taxonomy-search-unify';
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role, sid }, KEY, { nowMs: now });
  currentDb?.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,' +
    'created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return tok;
}
function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(
            ...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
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
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

const opt = (key, ar) => ({ key, label: ar, label_ar: ar });
const SCHEMAS = {
  cars: { fields: [
    { key: 'brand', type: 'catalog', catalog: 'cars', required: true,
      filterable: true },
    { key: 'model', type: 'catalog', catalog: 'cars', required: true,
      filterable: true },
    { key: 'trim', type: 'catalog', catalog: 'cars', filterable: true },
    { key: 'year', type: 'number', required: true, filterable: true,
      min: 1920, max: 2027 },
    { key: 'transmission', type: 'select', required: true,
      filterable: true,
      options_detail: [opt('automatic', 'أوتوماتيك'),
        opt('manual', 'عادي')] },
    { key: 'fuel_type', type: 'select', required: true,
      filterable: true,
      options_detail: [opt('petrol', 'بنزين'), opt('diesel', 'ديزل')] },
    { key: 'color', type: 'select', filterable: true,
      options_detail: [opt('white', 'أبيض'), opt('black', 'أسود'),
        opt('other', 'أخرى')] },
    { key: 'features', type: 'multi', filterable: true,
      options_detail: [opt('sunroof', 'فتحة سقف'),
        opt('leather_seats', 'مقاعد جلد')] },
    { key: 'finance_available', type: 'boolean', filterable: true },
  ] },
  phones: { fields: [
    { key: 'brand', type: 'catalog', catalog: 'phones', required: true,
      filterable: true },
    { key: 'model', type: 'catalog', catalog: 'phones', required: true,
      filterable: true },
    { key: 'storage', type: 'select', filterable: true,
      options_detail: [opt('128gb', '128GB'), opt('256gb', '256GB')] },
    { key: 'color', type: 'text', filterable: true },
    { key: 'condition', type: 'select', filterable: true,
      options_detail: [opt('new', 'جديد'), opt('used', 'مستعمل')] },
  ] },
  electronics: { fields: [
    { key: 'brand', type: 'catalog', catalog: 'electronics_brands',
      required: true, filterable: true },
    { key: 'model', type: 'text', filterable: true },
    { key: 'condition', type: 'select', filterable: true,
      options_detail: [opt('new', 'جديد'), opt('used', 'مستعمل')] },
    { key: 'ram', type: 'select', filterable: true,
      options_detail: [opt('16gb', '16GB'), opt('8gb', '8GB')] },
  ] },
  auctions: { fields: [
    { key: 'payment_method', type: 'select', filterable: true,
      options_detail: [opt('cash', 'كاش')] },
  ] },
};

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const migDir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migDir)
      .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url),
      'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES " +
    "('SA','السعودية','Saudi Arabia','SAR','+966',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES " +
    "('EG','مصر','Egypt','EGP','+20',1,2,?,?)", now, now);
  for (const cc of ['SA', 'EG']) {
    const p = cc.toLowerCase();
    for (const [slug, schema] of Object.entries(SCHEMAS)) {
      ins('INSERT INTO categories (id,country_code,parent_id,slug,' +
        'name_ar,attrs_schema_json,created_at,updated_at) ' +
        'VALUES (?,?,NULL,?,?,?,?,?)',
        `cat-${p}-${slug}`, cc, slug, slug,
        JSON.stringify(schema), now, now);
    }
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug," +
      "name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${p}`, cc, `region-${p}`, `region-${p}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug," +
      "name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${p}`, cc, `region-${p}`, `city-${p}`, `city-${p}`, now, now);
    ins('INSERT INTO users (id,country_code,display_name,role,' +
      'created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `seller-${p}`, cc, 'seller', 'user', now, now);
    ins('INSERT INTO users (id,country_code,display_name,role,' +
      'created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `mod-${p}`, cc, 'mod', 'moderator', now, now);
  }
  return db;
}
const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'SA',
  LISTING_AUTO_APPROVE: 'on',
});
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
async function publish(env, cc, category, attrs, title) {
  const tok = await mintSession(`seller-${cc.toLowerCase()}`, cc);
  const res = await handleRequest(req('/api/listings', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tok}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      title,
      description: 'وصف كافٍ وواضح للإعلان المعروض للبيع',
      category_id: `cat-${cc.toLowerCase()}-${category}`,
      city_id: `city-${cc.toLowerCase()}`,
      price_minor: 100000,
      attrs,
    }),
  }), env);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  // No AI provider in tests: the listing holds in pending_review
  // (fail-closed auto-approve), so a same-country moderator
  // approves it -- the real publish journey to a public listing.
  if (body.status === 'pending_review') {
    const modTok = await mintSession(
      `mod-${cc.toLowerCase()}`, cc, 'moderator');
    const modRes = await handleRequest(
      req(`/api/listings/${body.id}/moderate`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${modTok}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ decision: 'approve' }),
      }), env);
    assert.equal(modRes.status, 200, await modRes.clone().text());
  }
  return body;
}
async function browse(env, path) {
  const res = await handleRequest(req(path), env);
  const body = await res.json();
  assert.equal(res.status, 200, `${path} -> ${JSON.stringify(body)}`);
  return body;
}
const ids = (body) => body.items.map((i) => i.id).sort();
const cf = (params) => new URLSearchParams(params).toString();

test('canonicalize: labels/legacy/case become stable keys', () => {
  const fields = SCHEMAS.cars.fields;
  const out = canonicalizeAttrsAgainstSchema(fields, {
    brand: 'Other', transmission: 'أوتوماتيك', year: '2024',
    features: ['فتحة سقف', 'sunroof'], finance_available: 'نعم',
    color: 'أبيض',
  }, 'cars_used', { brand: { toyota: 'Toyota' } });
  assert.equal(out.brand, 'other');
  assert.equal(out.transmission, 'automatic');
  assert.equal(out.year, 2024);
  assert.deepEqual(out.features, ['sunroof']);
  assert.equal(out.finance_available, true);
  assert.equal(out.color, 'white');
});

test('publish -> filter by model: cars, phones, electronics', async () => {
  const db = makeDb(); const env = envWith(db);

  // Car posted with Arabic/case/string forms of the picker values.
  const car = await publish(env, 'SA', 'cars', {
    brand: 'تويوتا', model: 'camry', trim: 'xle', year: '2024',
    transmission: 'أوتوماتيك', fuel_type: 'بنزين', color: 'أبيض',
    features: ['فتحة سقف', 'leather_seats'],
    finance_available: 'true',
  }, 'تويوتا كامري 2024 للبيع');
  const stored = JSON.parse(db.prepare(
    'SELECT attrs_json FROM listings WHERE id = ?').get(car.id).attrs_json);
  assert.equal(stored.brand, 'Toyota', 'Arabic brand stored as value_key');
  assert.equal(stored.model, 'Camry');
  assert.equal(stored.trim, 'XLE');
  assert.equal(stored.year, 2024);
  assert.equal(stored.transmission, 'automatic');
  assert.deepEqual(stored.features, ['sunroof', 'leather_seats']);
  assert.equal(stored.finance_available, true);

  let r = await browse(env, `/api/listings?country=SA&category=cars&${
    cf({ 'cf[brand]': 'Toyota', 'cf[model]': 'Camry',
      'cf[trim]': 'XLE' })}`);
  assert.deepEqual(ids(r), [car.id], 'brand+model+trim filter finds car');
  r = await browse(env, `/api/listings?country=SA&${
    cf({ 'cf[model]': 'Corolla' })}`);
  assert.deepEqual(ids(r), [], 'different model does not match');
  r = await browse(env, `/api/listings?country=SA&${
    cf({ 'cf[features]': 'sunroof',
      'cf[finance_available]': 'true',
      'cf[transmission]': 'automatic',
      'cf[year][min]': '2024', 'cf[year][max]': '2024' })}`);
  assert.deepEqual(ids(r), [car.id],
    'multi membership + boolean + select + year range match');

  // Phone: storage label form, variant color, Arabic condition.
  const phone = await publish(env, 'SA', 'phones', {
    brand: 'Apple', model: 'iPhone 17 Pro Max', storage: '256GB',
    color: 'Silver', condition: 'جديد',
  }, 'آيفون 17 برو ماكس جديد');
  r = await browse(env, `/api/listings?country=SA&category=phones&${
    cf({ 'cf[brand]': 'Apple', 'cf[model]': 'iPhone 17 Pro Max',
      'cf[storage]': '256gb', 'cf[color]': 'silver',
      'cf[condition]': 'new' })}`);
  assert.deepEqual(ids(r), [phone.id], 'phone model/spec filter matches');
  r = await browse(env, `/api/listings?country=SA&${
    cf({ 'cf[model]': 'iPhone 17' })}`);
  assert.deepEqual(ids(r), [], 'exact model, not prefix');
  // Top-level condition filter + facet read the column derived
  // from attrs.condition at publish (clients send only attrs).
  r = await browse(env,
    '/api/listings?country=SA&category=phones&condition=new&facets=1');
  assert.deepEqual(ids(r), [phone.id], 'condition=new finds phone');
  assert.ok(r.facets.conditions.some(
    (c) => c.value === 'new' && c.count >= 1),
  'condition facet counts the posted phone');

  // Electronics: catalog brand (electronics_brands) + manual model.
  const laptop = await publish(env, 'SA', 'electronics', {
    brand: 'dell', model: 'XPS 15', condition: 'used', ram: '16GB',
  }, 'لابتوب ديل XPS 15 مستعمل');
  const storedLaptop = JSON.parse(db.prepare(
    'SELECT attrs_json FROM listings WHERE id = ?')
    .get(laptop.id).attrs_json);
  assert.equal(storedLaptop.brand, 'Dell');
  assert.equal(storedLaptop.ram, '16gb');
  r = await browse(env, `/api/listings?country=SA&category=electronics&${
    cf({ 'cf[brand]': 'Dell', 'cf[model]': 'XPS 15',
      'cf[ram]': '16gb' })}`);
  assert.deepEqual(ids(r), [laptop.id], 'electronics filter matches');
});

test('legacy stored forms still match the stable-key filter', async () => {
  const db = makeDb(); const env = envWith(db);
  const now = Date.now();
  const seed = (id, attrs) => db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,' +
    'city_id,region_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,price_type,condition,status,attrs_json,' +
    'sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'SA', 'seller-sa', 'cat-sa-cars', 'city-sa', 'region-sa',
    id, 'سيارة قديمة', 'وصف', normalizeArabic('سيارة'),
    normalizeArabic('وصف'), 1000, 'SAR', 'fixed', 'used', 'active',
    JSON.stringify(attrs), now, now, now + 86400000, now, now);
  seed('legacy-arabic', {
    brand: 'تويوتا', model: 'Camry', transmission: 'أوتوماتيك',
    features: ['فتحة سقف'], finance_available: true, year: 2020,
  });
  seed('legacy-keys', { make: 'Toyota', car_model: 'Camry', year: 2020 });
  const r = await browse(env, `/api/listings?country=SA&${
    cf({ 'cf[brand]': 'Toyota', 'cf[model]': 'Camry',
      'cf[features]': 'sunroof' })}`);
  assert.deepEqual(ids(r), ['legacy-arabic'],
    'Arabic label + multi array match stable keys');
  const r2 = await browse(env, `/api/listings?country=SA&${
    cf({ 'cf[brand]': 'Toyota', 'cf[model]': 'Camry' })}`);
  assert.deepEqual(ids(r2), ['legacy-arabic', 'legacy-keys'],
    'legacy field names make/car_model match brand/model filter');
});

test("'other' manual value: findable, never pollutes picker lists",
  async () => {
    const db = makeDb(); const env = envWith(db);
    const phone = await publish(env, 'SA', 'phones', {
      brand: 'Other', brand_other: 'ZqxBrand', model: 'other',
      model_other: 'Spark 20', storage: '128gb', condition: 'new',
    }, 'جوال تيكنو سبارك جديد');
    const stored = JSON.parse(db.prepare(
      'SELECT attrs_json FROM listings WHERE id = ?')
      .get(phone.id).attrs_json);
    assert.equal(stored.brand, 'other', "'Other' stored as 'other'");
    assert.equal(stored.brand_other, 'ZqxBrand');
    let r = await browse(env, `/api/listings?country=SA&${
      cf({ 'cf[brand]': 'other' })}`);
    assert.deepEqual(ids(r), [phone.id]);
    r = await browse(env, `/api/listings?country=SA&${
      cf({ 'cf[brand]': 'Apple' })}`);
    assert.deepEqual(ids(r), []);
    const catalog = await browse(env,
      '/api/meta/catalog/phones?country=SA');
    assert.equal(catalog.source, 'db');
    const keys = catalog.entries.map((e) => e.key);
    assert.ok(keys.includes('other'));
    assert.ok(!keys.includes('ZqxBrand'),
      'manual brand never enters taxonomy_options picker list');
  });

test('catalogs serve DB rows; country overrides never leak', async () => {
  const db = makeDb(); const env = envWith(db);
  const models = await browse(env,
    '/api/meta/catalog/cars?country=SA&brand=Toyota');
  assert.equal(models.source, 'db');
  assert.ok(models.entries.some((e) => e.key === 'Camry'));
  const trims = await browse(env,
    '/api/meta/catalog/cars?country=SA&brand=Toyota&model=Camry');
  assert.ok(trims.entries.some((e) => e.key === 'XLE'),
    'trim list from cars.trim rows');
  const variants = await browse(env,
    '/api/meta/catalog/phones?country=SA&brand=Apple' +
    '&model=iPhone%2017%20Pro%20Max');
  assert.ok(variants.color.includes('Silver'));

  // auctions.payment_method: EG excludes apple_stc_pay, SA excludes
  // vodafone_cash (0080 country overrides) via meta/categories.
  const paymentKeys = async (cc) => {
    const body = await browse(env,
      `/api/meta/categories?country=${cc}`);
    const auctions = body.items.find((i) => i.slug === 'auctions');
    const field = auctions.fields.find(
      (f) => f.key === 'payment_method');
    return field.options_detail.map((o) => o.key);
  };
  const eg = await paymentKeys('EG');
  const sa = await paymentKeys('SA');
  assert.ok(!eg.includes('apple_stc_pay'), 'EG exclusion applies in EG');
  assert.ok(sa.includes('apple_stc_pay'), 'EG exclusion never leaks to SA');
  assert.ok(!sa.includes('vodafone_cash'), 'SA exclusion applies in SA');
  assert.ok(eg.includes('vodafone_cash'), 'SA exclusion never leaks to EG');
});

test('country isolation: same model, separate markets', async () => {
  const db = makeDb(); const env = envWith(db);
  const attrs = {
    brand: 'Toyota', model: 'Camry', year: 2023,
    transmission: 'automatic', fuel_type: 'petrol',
  };
  const saCar = await publish(env, 'SA', 'cars', attrs,
    'تويوتا كامري في السعودية');
  const egCar = await publish(env, 'EG', 'cars', attrs,
    'تويوتا كامري في مصر');
  const q = cf({ 'cf[brand]': 'Toyota', 'cf[model]': 'Camry' });
  assert.deepEqual(
    ids(await browse(env, `/api/listings?country=SA&${q}`)), [saCar.id]);
  assert.deepEqual(
    ids(await browse(env, `/api/listings?country=EG&${q}`)), [egCar.id]);
});
