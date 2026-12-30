// S05 contract: category tree + city search + committed seed.
// Clean D1 from the repo alone: all migrations + seeds/countries.sql +
// generated EG/SA packs (generator source is committed in backend/).
// Then the exact client contracts: meta/categories tree the posting
// screens consume, locations/children q/level/lang city-first search,
// and publishing in two countries with subcategory + required fields.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-s05-posting-contract';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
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
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

let db; let env;
before(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const migDir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(file, migDir), 'utf8'));
  }
  // Committed countries seed, re-run proves idempotency.
  const countries = readFileSync(new URL('../seeds/countries.sql', import.meta.url), 'utf8');
  db.exec(countries);
  db.exec(countries);
  // Generated packs from committed source data (backend taxonomy +
  // locations_data), EG + SA, applied twice: upserts must be idempotent.
  const out = mkdtempSync(join(tmpdir(), 's05-seed-'));
  execFileSync('python3', [
    new URL('../scripts/generate_seed.py', import.meta.url).pathname,
    '--backend', new URL('../../backend', import.meta.url).pathname,
    '--out', out, '--format', 'sql', '--now-ms', '0',
    '--country', 'EG', '--country', 'SA',
  ], { stdio: 'pipe' });
  for (const cc of ['EG', 'SA']) {
    const sql = readFileSync(join(out, `${cc}.sql`), 'utf8');
    db.exec(sql);
    db.exec(sql);
  }
  env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
});

async function auth(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  db.prepare('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
}

test('clean seed: 7 countries with currencies, categories+locations per country', async () => {
  const res = await handleRequest(req('/api/meta/countries'), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.items.map((c) => [c.code, c.currency_code]), [
    ['SA', 'SAR'], ['AE', 'AED'], ['KW', 'KWD'], ['QA', 'QAR'],
    ['BH', 'BHD'], ['OM', 'OMR'], ['EG', 'EGP'],
  ]);
  for (const cc of ['EG', 'SA']) {
    const cats = db.prepare(
      'SELECT COUNT(*) n FROM categories WHERE country_code=? AND is_active=1').get(cc).n;
    const locs = db.prepare(
      'SELECT COUNT(*) n FROM locations WHERE country_code=? AND is_active=1').get(cc).n;
    assert.ok(cats > 200, `${cc} categories ${cats}`);
    assert.ok(locs > 2000, `${cc} locations ${locs}`);
  }
});

test('meta/categories returns the client tree: key/subcategories/fields', async () => {
  for (const cc of ['EG', 'SA']) {
    const res = await handleRequest(req(`/api/meta/categories?country=${cc}&lang=ar`), env);
    assert.equal(res.status, 200);
    const { items } = await res.json();
    assert.ok(items.length >= 20, `${cc} roots ${items.length}`);
    // Web cleanCategory contract: every root has a key; none rejected.
    assert.ok(items.every((c) => typeof c.key === 'string' && c.key.length > 0));
    assert.ok(items.every((c) => c.country_code === cc && c.parent_id === null));
    const cars = items.find((c) => c.key === 'cars');
    assert.ok(cars, `${cc} cars root`);
    assert.ok(cars.subcategories.length > 0, 'subcategories present');
    assert.ok(cars.subcategories.every((s) => s.key && s.name_ar));
    const brand = cars.fields.find((f) => f.key === 'brand');
    assert.ok(brand && brand.required === true && brand.catalog === 'cars');
    assert.ok(Array.isArray(brand.subcategories) && brand.subcategories.length > 0);
    const withOptions = cars.fields.find((f) => Array.isArray(f.options_detail) && f.options_detail.length);
    assert.ok(withOptions, 'options_detail present');
    assert.ok(withOptions.options_detail.every((o) => o.key && o.label_ar));
    assert.equal(withOptions.options.length, withOptions.options_detail.length);
    assert.equal(withOptions.options_ar.length, withOptions.options_detail.length);
  }
  // parent_id returns that node's subcategories only.
  const res = await handleRequest(
    req('/api/meta/categories?country=EG&parent_id=eg-cat-cars'), env);
  assert.equal(res.status, 200);
  const { items } = await res.json();
  assert.ok(items.length > 0 && items.every((s) => s.parent_id === 'eg-cat-cars'));
  const bad = await handleRequest(
    req('/api/meta/categories?country=EG&parent_id=sa-cat-cars'), env);
  assert.equal(bad.status, 400);
});

test('locations/children q/level/lang city-first search, country-isolated', async () => {
  const search = async (qs) => {
    const res = await handleRequest(req(`/api/locations/children?${qs}`), env);
    assert.equal(res.status, 200, qs);
    return (await res.json()).items;
  };
  const riyadh = await search(`country=SA&level=adm2&q=${encodeURIComponent('الرياض')}&lang=ar&limit=30`);
  assert.ok(riyadh.length > 0);
  assert.ok(riyadh.every((i) => i.country_code === 'SA' && i.level === 'adm2'));
  assert.ok(riyadh.some((i) => i.name_ar.includes('رياض')));
  // Same query in EG must not leak Saudi rows.
  const egRiyadh = await search(`country=EG&level=adm2&q=${encodeURIComponent('الرياض')}&lang=ar&limit=30`);
  assert.ok(egRiyadh.every((i) => i.country_code === 'EG'));
  // Hamza/taa folding: القاهره finds القاهرة.
  const cairo = await search(`country=EG&level=adm2,adm3,city&q=${encodeURIComponent('القاهره')}&lang=ar&limit=30`);
  assert.ok(cairo.some((i) => i.name_ar.includes('قاهرة')));
  // District search under a city parent.
  const city = cairo.find((i) => i.level === 'adm2');
  assert.ok(city);
  const districts = await search(
    `country=EG&parent_id=${city.id}&level=adm3,city&q=${encodeURIComponent('مدينة نصر')}&lang=ar&limit=30`);
  assert.ok(districts.every((i) => i.parent_id === city.id));
  // Invalid level/lang are honest 400s, never silently ignored.
  for (const qs of ['country=EG&level=bogus', 'country=EG&lang=!!']) {
    const res = await handleRequest(req(`/api/locations/children?${qs}`), env);
    assert.equal(res.status, 400, qs);
  }
  // Plain cascade still returns roots only.
  const roots = await search('country=SA&limit=5');
  assert.ok(roots.every((i) => i.parent_id === null));
});

test('publish with subcategory + required fields succeeds in EG and SA', async () => {
  const now = Date.now();
  const cases = [
    { cc: 'EG', user: 'u-s05-eg', cityQ: 'القاهرة', currency: 'EGP' },
    { cc: 'SA', user: 'u-s05-sa', cityQ: 'الرياض', currency: 'SAR' },
  ];
  for (const { cc, user, cityQ, currency } of cases) {
    db.prepare('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(user, cc, 'بائع', cc === 'EG' ? '+201000000099' : '+966500000099', 'user', now, now);
    const catsRes = await handleRequest(req(`/api/meta/categories?country=${cc}`), env);
    const cars = (await catsRes.json()).items.find((c) => c.key === 'cars');
    const sub = cars.subcategories[0];
    assert.ok(sub && sub.id.startsWith(`${cc.toLowerCase()}-cat-`));
    const locRes = await handleRequest(req(
      `/api/locations/children?country=${cc}&level=adm2&q=${encodeURIComponent(cityQ)}&limit=5`), env);
    const city = (await locRes.json()).items[0];
    assert.ok(city && city.country_code === cc);
    const res = await handleRequest(req('/api/listings', {
      method: 'POST', headers: await auth(user, cc),
      body: JSON.stringify({
        title: 'سيارة للبيع بحالة ممتازة', description: 'وصف كامل للسيارة',
        category_id: sub.id, city_id: city.id, price_minor: 50000000,
        // S17: server enforces every required schema field, so the
        // fixture carries the full required set, not brand/year only.
        attrs: {
          brand: 'toyota', model: 'camry', year: 2022,
          transmission: 'automatic', fuel_type: 'petrol',
          condition: 'good', seller_type: 'individual',
        },
      }),
    }), env);
    assert.equal(res.status, 201, `${cc} publish`);
    const body = await res.json();
    assert.equal(body.country_code, cc);
    assert.equal(body.currency_code, currency);
  }
});
