// Matrix 2026-12-25 watch-1942: saved-search custom_fields
// taxonomy validation (seeded attrs_schema_json), legacy
// key/boolean alias matching, new_account_high_value +
// missing_defect_disclosure risk signals. Real SQLite + every
// real migration (0036-0039 staged in the overlay) + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { savedSearchMatches } from '../src/listings.mjs';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-taxonomy-risk-1942';
const DAY = 86_400_000;
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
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

const CARS_SCHEMA = JSON.stringify({ fields: [
  { key: 'brand', type: 'catalog', filterable: true },
  { key: 'year', type: 'number', filterable: true },
  { key: 'transmission', type: 'select', filterable: true,
    options: [
      { key: 'automatic', label_ar: 'أوتوماتيك', label_en: 'Automatic' },
      { key: 'manual', label_ar: 'عادي', label_en: 'Manual' },
    ] },
  { key: 'negotiable', type: 'boolean', filterable: true },
  { key: 'event_date', type: 'date', filterable: true },
  { key: 'internal_note', type: 'text', filterable: false },
] });

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,attrs_schema_json,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
    'eg-cat-cars', 'EG', 'cars', 'سيارات', CARS_SCHEMA, now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,attrs_schema_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'eg-cat-spare_parts', 'EG', 'eg-cat-cars', 'spare_parts', 'قطع غيار', CARS_SCHEMA, now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,attrs_schema_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'eg-cat-cars_used', 'EG', 'eg-cat-cars', 'cars_used', 'سيارات مستعملة', CARS_SCHEMA, now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'eg-cat-furniture', 'EG', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const [id, role, ageDays] of [
    ['admin-eg', 'admin', 90], ['u-new', 'user', 1],
    ['u-old', 'user', 90], ['u-old2', 'user', 90],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `+2011000000${seq++}`, role,
      now - ageDays * DAY, now);
  }
  return db;
}

function env(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
}

async function token(sub, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + DAY);
  return tok;
}

async function call(db, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-country-code': 'EG',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handleRequest(req, env(db));
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('taxonomy validation: filterable/type/option law at save', async () => {
  const db = makeDb();
  const tok = await token('u-old');
  const save = (body) => call(db, '/api/search/save',
    { method: 'POST', tok, body });
  const ok = await save({
    q: 'سيارة تويوتا', category_id: 'eg-cat-cars',
    custom_fields: {
      brand: 'Toyota', year: { min: 2018, max: 2022 },
      transmission: 'automatic', negotiable: true,
    },
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  // Seeded Arabic option label is a valid legacy value.
  const label = await save({
    q: 'سيارة هيونداي', category_id: 'eg-cat-cars',
    custom_fields: { transmission: 'أوتوماتيك' },
  });
  assert.equal(label.status, 201, JSON.stringify(label.json));
  // Subcategory resolves to the parent (main) schema.
  const sub = await save({
    q: 'قطع غيار تويوتا', category_id: 'eg-cat-spare_parts',
    custom_fields: { year: '2020' },
  });
  assert.equal(sub.status, 201, JSON.stringify(sub.json));
  for (const [name, custom] of [
    ['unknown field', { nope_field: 'x' }],
    ['non-filterable', { internal_note: 'x' }],
    ['bad select value', { transmission: 'cvt' }],
    ['range on select', { transmission: { min: 1 } }],
    ['date bound on number', { year: { min: '2020-01-01' } }],
    ['bad boolean', { negotiable: 'maybe' }],
    ['bad date', { event_date: 'tomorrow' }],
    ['legacy key rejected like backend cf[make]', { make: 'Toyota' }],
  ]) {
    const bad = await save({
      q: `بحث ${name}`, category_id: 'eg-cat-cars',
      custom_fields: custom,
    });
    assert.equal(bad.status, 400, `${name}: ${JSON.stringify(bad.json)}`);
    assert.deepEqual(bad.json.errors, ['custom_fields_invalid'], name);
  }
  // No category: union of seeded main schemas still validates.
  const unionOk = await save({
    q: 'سيارة كيا', custom_fields: { transmission: 'manual' },
  });
  assert.equal(unionOk.status, 201, JSON.stringify(unionOk.json));
  const unionBad = await save({
    q: 'سيارة نيسان', custom_fields: { nope_field: 'x' },
  });
  assert.equal(unionBad.status, 400, JSON.stringify(unionBad.json));
  // Unseeded category schema: shape-only law stands (no fake data).
  const unseeded = await save({
    q: 'كنبة جلد', category_id: 'eg-cat-furniture',
    custom_fields: { material: 'leather' },
  });
  assert.equal(unseeded.status, 201, JSON.stringify(unseeded.json));
});

test('alias matching: legacy keys both ways + boolean Arabic', () => {
  const match = (custom, attrs) =>
    savedSearchMatches({ custom_fields: custom }, { attrs });
  assert.equal(match({ brand: 'Toyota' }, { make: 'Toyota' }), true);
  assert.equal(match({ make: 'Toyota' }, { brand: 'Toyota' }), true);
  assert.equal(match({ brand: 'Toyota' }, { car_brand: 'Toyota' }), true);
  assert.equal(match({ brand: 'Toyota' }, { make: 'Kia' }), false);
  assert.equal(match(
    { kilometers: { min: 10000, max: 50000 } },
    { mileage: 30000 }), true);
  assert.equal(match(
    { kilometers: { min: 10000 } }, { mileage: 5000 }), false);
  assert.equal(match({ negotiable: true }, { negotiable: 'نعم' }), true);
  assert.equal(match({ negotiable: false }, { negotiable: 'لا' }), true);
  assert.equal(match({ negotiable: true }, { negotiable: 'لا' }), false);
  assert.equal(match({ deal_type: 'sale' }, { listing_type: 'sale' }), true);
  assert.equal(match({ year: 2020 }, { car_year: '2020' }), true);
  assert.equal(match({ brand: 'Toyota' }, {}), false);
});

function seedPrior(db, id, seller) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', seller, 'eg-cat-cars', 'city-cairo', id,
    'سيارة سابقة', 'وصف', normalizeArabic('سيارة سابقة'),
    normalizeArabic('وصف'), 5_000_000, 'EGP', 'fixed', 'active',
    now, now + 3_600_000, now, now);
}

async function createAndSignals(db, user, body) {
  const tok = await token(user);
  const created = await call(db, '/api/listings',
    { method: 'POST', tok, body });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.ok(!('risk_signals' in created.json));
  return JSON.parse(db.prepare(
    'SELECT risk_signals_json s FROM listings WHERE id = ?',
  ).get(created.json.id).s);
}

test('risk: new-account + defect signals observed, admin-only', async () => {
  const db = makeDb();
  const base = {
    description: 'وصف كافٍ للإعلان', city_id: 'city-cairo',
    price_minor: 5_000_000, price_type: 'fixed',
  };
  // New account (<7 days), cars, no declaration: both true.
  const fresh = await createAndSignals(db, 'u-new', {
    ...base, title: 'سيارة جديدة للبيع',
    category_id: 'eg-cat-cars_used', attrs: { brand: 'Toyota', model: 'Camry', year: 2021, transmission: 'automatic', fuel_type: 'petrol', condition: 'used' },
  });
  assert.equal(fresh.new_account_high_value, true);
  assert.equal(fresh.missing_defect_disclosure, true);
  // Old account with a prior approved listing + declaration.
  seedPrior(db, 'prior-1', 'u-old');
  const seasoned = await createAndSignals(db, 'u-old', {
    ...base, title: 'سيارة أخرى للبيع',
    category_id: 'eg-cat-cars_used',
    attrs: { brand: 'Toyota', model: 'Camry', year: 2021,
      transmission: 'automatic', fuel_type: 'petrol', condition: 'used',
      defects_declaration: { status: 'none_declared', items: [] } },
  });
  assert.equal(seasoned.new_account_high_value, false);
  assert.equal(seasoned.missing_defect_disclosure, false);
  // Old account, zero prior, exempt subcategory: new-account
  // true via prior==0, disclosure not required for spare parts.
  const exempt = await createAndSignals(db, 'u-old2', {
    ...base, title: 'قطعة غيار للبيع',
    category_id: 'eg-cat-spare_parts',
    attrs: { part_type: 'other', condition: 'used' },
  });
  assert.equal(exempt.new_account_high_value, true);
  assert.equal(exempt.missing_defect_disclosure, false);
  // Non-high-value category: both observed false.
  const plain = await createAndSignals(db, 'u-new', {
    ...base, title: 'كنبة للبيع',
    category_id: 'eg-cat-furniture',
    attrs: { furniture_type: 'sofa_majlis', condition: 'used' },
  });
  assert.equal(plain.new_account_high_value, false);
  assert.equal(plain.missing_defect_disclosure, false);
  // Admin exposure carries the new keys, still no score/level.
  const admin = await token('admin-eg', 'admin');
  const list = await call(db, '/api/admin/listings/lifecycle',
    { tok: admin });
  assert.equal(list.status, 200, JSON.stringify(list.json));
  const flagged = list.json.items.find(
    (i) => i.risk_signals?.new_account_high_value === true &&
      i.risk_signals?.missing_defect_disclosure === true);
  assert.ok(flagged, 'flagged listing in admin list');
  // Photo gate observed (0043): new_account + missing_defect = 35.
  assert.equal(flagged.risk_score, 35);
  assert.equal(flagged.risk_level, 'medium');
});
