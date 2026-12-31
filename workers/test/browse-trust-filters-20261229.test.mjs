// Browse legacy-filter contract (2026-12-29 lane B): web + mobile
// have always sent category/subcategory/location_id/days/
// verified_only/min_trust/has_real_price/photo_only/seller_type/
// cf[...] and browse silently ignored every one, returning the
// whole country. These tests pin each filter, country fencing,
// invalid-value rejection, and cursor-signature separation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleListingsRoute } from '../src/listings-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
        async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

const NOW = Date.now();
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", NOW, NOW);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,1,?,?)", NOW, NOW);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', 'cars', 'عربيات', NOW, NOW);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'cat-eg-suv', 'EG', 'cat-eg-cars', 'suv', 'دفع رباعي', NOW, NOW);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-phones', 'EG', 'phones', 'موبايلات', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'العاصمة', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg-2', 'EG', 'region-EG', 'other', 'مدينة أخرى', NOW, NOW);
  // Verified trader (licence grant + proven phone + email, old account).
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,phone_verified_at,phone_proof_method,email_verified_at,licence_verified_at,profile_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'u-verified', 'EG', 'verified', 'v@eg.test', '+20100000001', 'user',
    NOW, 'sms_otp', NOW, NOW, '{"account_type":"dealer"}', NOW - 200 * 86400000, NOW);
  // Plain new individual.
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-plain', 'EG', 'plain', 'p@eg.test', '+20100000002', 'user', NOW, NOW);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-buyer', 'EG', 'buyer', 'b@eg.test', '+20100000003', 'user', NOW, NOW);
  return db;
}

function seed(db, id, opts = {}) {
  const o = {
    seller: 'u-plain', category: 'cat-eg-cars', city: 'city-eg',
    price: 100000, priceType: 'fixed', sortAt: NOW,
    attrs: { year: 2020, fuel: 'petrol' }, ...opts,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,price_type,status,attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', o.seller, o.category, o.city, `slug-${id}`,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'),
    normalizeArabic('وصف'), o.price, 'EGP', o.priceType, 'active',
    JSON.stringify(o.attrs), o.sortAt, o.sortAt, NOW + 86400000, NOW, NOW);
}

async function browse(db, path) {
  const req = new Request(`https://api.invalid${path}`);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-trust', DEFAULT_COUNTRY: 'EG' };
  const res = await handleListingsRoute(req, env, new URL(req.url));
  return { status: res.status, json: await res.json() };
}
const ids = (json) => json.items.map((i) => i.id).sort();

test('category slug filters; unknown slug is exact empty, not whole country', async () => {
  const db = makeDb();
  seed(db, 'l-car'); seed(db, 'l-phone', { category: 'cat-eg-phones' });
  let r = await browse(db, '/api/listings?country=EG&category=cars');
  assert.deepEqual(ids(r.json), ['l-car']);
  r = await browse(db, '/api/listings?country=EG&category=nope');
  assert.equal(r.json.total, 0);
  assert.deepEqual(r.json.items, []);
  r = await browse(db, '/api/listings?country=EG&subcategory=suv');
  assert.deepEqual(r.json.items, []);
});

test('location_id and days narrow inside the country', async () => {
  const db = makeDb();
  seed(db, 'l-here');
  seed(db, 'l-there', { city: 'city-eg-2' });
  seed(db, 'l-old', { sortAt: NOW - 40 * 86400000 });
  let r = await browse(db, '/api/listings?country=EG&location_id=city-eg');
  assert.deepEqual(ids(r.json), ['l-here', 'l-old']);
  r = await browse(db, '/api/listings?country=EG&days=7');
  assert.deepEqual(ids(r.json), ['l-here', 'l-there']);
  r = await browse(db, '/api/listings?country=EG&location_id=missing-id');
  assert.deepEqual(r.json.items, []);
});

test('verified_only, min_trust tiers, seller_type', async () => {
  const db = makeDb();
  seed(db, 'l-verified', { seller: 'u-verified' });
  seed(db, 'l-plain');
  for (const [path, want] of [
    ['verified_only=true', ['l-verified']],
    ['min_trust=contact_verified', ['l-verified']],
    ['min_trust=established', ['l-verified']],
    ['min_trust=trusted', ['l-verified']],
    ['seller_type=trader', ['l-verified']],
    ['seller_type=individual', ['l-plain']],
  ]) {
    const r = await browse(db, `/api/listings?country=EG&${path}`);
    assert.deepEqual(ids(r.json), want, path);
  }
});

test('has_real_price, photo_only, has_video, min_rating', async () => {
  const db = makeDb();
  seed(db, 'l-real', { seller: 'u-verified' });
  seed(db, 'l-ask', { price: 0, priceType: 'on_request' });
  const media = (id, listing, kind) => db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-verified', listing, kind, `eg/media/${id}`,
    kind === 'video' ? 'video/mp4' : 'image/jpeg', 1000, 'ready', NOW);
  media('m-img', 'l-real', 'image');
  media('m-vid', 'l-real', 'video');
  db.prepare(`INSERT INTO deal_confirmations (id,country_code,listing_id,seller_id,buyer_id,initiator_id,final_price_minor,status,confirmed_at,created_at,updated_at) VALUES (?,'EG',?,?,?,?,100000,'confirmed',?,?,?)`).run('deal-1','l-real','u-verified','u-buyer','u-verified',NOW,NOW,NOW);
  db.prepare(`INSERT INTO deal_ratings (id,country_code,deal_id,listing_id,author_id,subject_id,role,stars,status,window_closes_at,created_at,updated_at) VALUES (?,'EG',?,?,?,?,'buyer',?,'revealed',?,?,?)`).run('dr-deal-1','deal-1','l-real','u-buyer','u-verified',5,NOW+86400000,NOW,NOW);
  for (const [path, want] of [
    ['has_real_price=true', ['l-real']],
    ['photo_only=true', ['l-real']],
    ['has_video=true', ['l-real']],
    ['min_rating=4.5', ['l-real']],
    ['min_rating=5', ['l-real']],
  ]) {
    const r = await browse(db, `/api/listings?country=EG&${path}`);
    assert.deepEqual(ids(r.json), want, path);
  }
});

test('cf scalar, list and range filters over attrs_json', async () => {
  const db = makeDb();
  seed(db, 'l-2020', { attrs: { year: 2020, fuel: 'petrol' } });
  seed(db, 'l-2015', { attrs: { year: 2015, fuel: 'diesel' } });
  let r = await browse(db, '/api/listings?country=EG&cf[fuel]=petrol');
  assert.deepEqual(ids(r.json), ['l-2020']);
  r = await browse(db, '/api/listings?country=EG&cf[fuel]=petrol,diesel');
  assert.deepEqual(ids(r.json), ['l-2015', 'l-2020']);
  r = await browse(db, '/api/listings?country=EG&cf[year][min]=2018&cf[year][max]=2022');
  assert.deepEqual(ids(r.json), ['l-2020']);
});

test('cf matches stored multi arrays, booleans and manual other', async () => {
  const db = makeDb();
  seed(db, 'l-multi', { attrs: {
    brand: 'Toyota', model: 'Camry', year: 2021,
    features: ['sunroof', 'leather'], finance_available: true } });
  seed(db, 'l-other', { attrs: {
    brand: 'other', brand_other: 'Tecno', finance_available: false } });
  seed(db, 'l-legacy', { attrs: { brand: 'Other' } });
  let r = await browse(db,
    '/api/listings?country=EG&cf[brand]=Toyota&cf[model]=Camry&cf[year][min]=2021&cf[year][max]=2021');
  assert.deepEqual(ids(r.json), ['l-multi']);
  r = await browse(db, '/api/listings?country=EG&cf[features]=leather');
  assert.deepEqual(ids(r.json), ['l-multi'], 'multi element matches');
  r = await browse(db, '/api/listings?country=EG&cf[finance_available]=true');
  assert.deepEqual(ids(r.json), ['l-multi'], 'boolean true matches stored 1');
  r = await browse(db, '/api/listings?country=EG&cf[finance_available]=false');
  // Union law (cf-spec-filters-20270101): absent counts as false --
  // optional booleans are only stored when answered, legacy rows
  // may lack the key entirely; 'no' must not hide them. l-legacy
  // has no finance_available key, so it matches alongside stored 0.
  assert.deepEqual(ids(r.json).sort(), ['l-legacy', 'l-other'],
    'boolean false matches stored 0 and absent');
  r = await browse(db, '/api/listings?country=EG&cf[brand]=other');
  assert.deepEqual(ids(r.json).sort(), ['l-legacy', 'l-other'],
    'manual other matches both stored spellings');
});

test('invalid filter values are 400, never silently unfiltered', async () => {
  const db = makeDb();
  seed(db, 'l-1');
  for (const path of [
    'verified_only=yes', 'min_trust=gold', 'seller_type=alien',
    'days=0', 'days=9999', 'min_rating=9', 'category=Bad Slug!',
    'cf[year][min]=abc',
  ]) {
    const r = await browse(db, `/api/listings?country=EG&${path}`);
    assert.equal(r.status, 400, path);
  }
});

test('cursor from one filter set is rejected under another', async () => {
  const db = makeDb();
  seed(db, 'l-a', { seller: 'u-verified' });
  seed(db, 'l-b', { seller: 'u-verified' });
  seed(db, 'l-c');
  const page1 = await browse(db,
    '/api/listings?country=EG&verified_only=true&limit=1');
  assert.ok(page1.json.next_cursor);
  const mixed = await browse(db,
    `/api/listings?country=EG&limit=1&cursor=${encodeURIComponent(page1.json.next_cursor)}`);
  assert.equal(mixed.status, 400);
  const page2 = await browse(db,
    `/api/listings?country=EG&verified_only=true&limit=1&cursor=${encodeURIComponent(page1.json.next_cursor)}`);
  assert.equal(page2.status, 200);
  assert.equal(page2.json.items.length, 1);
});

test('seller_type mirrors full detail basis: storefront, volume, licence', async () => {
  const db = makeDb();
  const user = (id, profile = '{}') => db.prepare(
    'INSERT INTO users (id,country_code,display_name,email,phone_e164,role,profile_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', id, `${id}@eg.test`, `+2010${String([...id].reduce((a,c)=>a+c.charCodeAt(0),0)).padStart(7,'0')}`, 'user', profile, NOW, NOW);
  // Configured storefront (name + description), no declared type.
  user('u-store');
  db.prepare(
    'INSERT INTO user_storefronts (user_id,country_code,store_name,store_slug,store_description,business_hours_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run('u-store', 'EG', 'متجر النور', 'noor', 'بيع وشراء', '{}', NOW, NOW);
  seed(db, 'l-store', { seller: 'u-store' });
  // Name-only storefront is NOT configured: stays individual.
  user('u-nameonly');
  db.prepare(
    'INSERT INTO user_storefronts (user_id,country_code,store_name,store_slug,store_description,business_hours_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run('u-nameonly', 'EG', 'اسم بس', 'nameonly', '', '{"sat":{"open":""}}', NOW, NOW);
  seed(db, 'l-nameonly', { seller: 'u-nameonly' });
  // Business-hours-only configured storefront counts.
  user('u-hours');
  db.prepare(
    'INSERT INTO user_storefronts (user_id,country_code,store_name,store_slug,store_description,business_hours_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run('u-hours', 'EG', 'محل الساعات', 'hours', '', '{"sat":{"open":"09:00"}}', NOW, NOW);
  seed(db, 'l-hours', { seller: 'u-hours' });
  // Active volume >= 10 (detail threshold), nothing declared.
  user('u-volume');
  for (let i = 0; i < 10; i++) seed(db, `l-vol-${i}`, { seller: 'u-volume' });
  // Declared licence and Arabic declared value and profile type key.
  seed(db, 'l-licence', { attrs: { agent_license: 'LIC-1' } });
  seed(db, 'l-arabic', { attrs: { seller_type: 'تاجر' } });
  user('u-profiletype', '{"type":"showroom"}');
  seed(db, 'l-profiletype', { seller: 'u-profiletype' });
  // Seeker with a company name is a job seeker, not a trader.
  seed(db, 'l-seeker', { attrs: { post_type: 'seeker', company_name: 'شركة' } });
  seed(db, 'l-plain2');
  const trader = await browse(db, '/api/listings?country=EG&seller_type=trader&limit=50');
  const traderIds = ids(trader.json);
  for (const id of ['l-store', 'l-hours', 'l-licence', 'l-arabic',
    'l-profiletype', 'l-vol-0', 'l-vol-9']) {
    assert.ok(traderIds.includes(id), `trader includes ${id}`);
  }
  for (const id of ['l-nameonly', 'l-seeker', 'l-plain2']) {
    assert.ok(!traderIds.includes(id), `trader excludes ${id}`);
  }
  const individual = await browse(
    db, '/api/listings?country=EG&seller_type=individual&limit=50');
  assert.deepEqual(ids(individual.json),
    ['l-nameonly', 'l-plain2', 'l-seeker']);
});
