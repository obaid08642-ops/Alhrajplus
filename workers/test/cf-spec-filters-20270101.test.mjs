// cf[...] spec filters must match the value exactly as posting
// stored it (search/post spec link): scalar catalog keys, multi
// array members, booleans (incl. absent = false), legacy Arabic
// labels + legacy field keys, other-companion, year/date ranges.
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
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", NOW, NOW);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-phones', 'EG', 'phones', 'موبايلات', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', NOW, NOW);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'العاصمة', NOW, NOW);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-1', 'EG', 'user', 'u@eg.test', '+20100000001', 'user', NOW, NOW);
  return db;
}

function seed(db, id, attrs) {
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,price_type,status,attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-1', 'cat-eg-phones', 'city-eg', `slug-${id}`,
    'هاتف للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('هاتف للبيع'),
    normalizeArabic('وصف'), 100000, 'EGP', 'fixed', 'active',
    JSON.stringify(attrs), NOW, NOW, NOW + 86400000, NOW, NOW);
}

async function browse(db, query) {
  const req = new Request(`https://api.invalid/api/listings?country=EG&${query}`);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-cf', DEFAULT_COUNTRY: 'EG' };
  const res = await handleListingsRoute(req, env, new URL(req.url));
  return { status: res.status, json: await res.json() };
}
const ids = (json) => (json.items || []).map((i) => i.id).sort();

test('brand/model/year filter by the exact keys posting stored', async () => {
  const db = makeDb();
  seed(db, 'l-samsung', { brand: 'Samsung', model: 'Galaxy S24 Ultra', year: '2024' });
  seed(db, 'l-apple', { brand: 'Apple', model: 'iPhone 16', year: '2024' });
  seed(db, 'l-old', { brand: 'Samsung', model: 'Galaxy S10', year: '2019' });
  let r = await browse(db, 'cf[brand]=Samsung');
  assert.deepEqual(ids(r.json), ['l-old', 'l-samsung']);
  r = await browse(db, 'cf[model]=Galaxy%20S24%20Ultra');
  assert.deepEqual(ids(r.json), ['l-samsung']);
  r = await browse(db, 'cf[year][min]=2020&cf[year][max]=2025');
  assert.deepEqual(ids(r.json), ['l-apple', 'l-samsung']);
});

test('multi array members and booleans (incl. absent=false) match', async () => {
  const db = makeDb();
  seed(db, 'l-feat', { features: ['abs', 'camera'], negotiable: true, first_owner: false });
  seed(db, 'l-plain', { features: ['camera'] });
  let r = await browse(db, 'cf[features]=abs');
  assert.deepEqual(ids(r.json), ['l-feat']);
  r = await browse(db, 'cf[negotiable]=true');
  assert.deepEqual(ids(r.json), ['l-feat']);
  r = await browse(db, 'cf[negotiable]=false');
  assert.deepEqual(ids(r.json), ['l-plain']);
  r = await browse(db, 'cf[first_owner]=false');
  assert.deepEqual(ids(r.json), ['l-feat', 'l-plain']);
});

test('other + companion, legacy label and legacy field key match', async () => {
  const db = makeDb();
  seed(db, 'l-other', { brand: 'other', brand_other: 'XYZPhone' });
  seed(db, 'l-legacy', { make: 'Samsung', fuel_type: 'بنزين' });
  seed(db, 'l-stable', { brand: 'Samsung', fuel_type: 'petrol' });
  let r = await browse(db, 'cf[brand]=other&cf[brand_other]=XYZPhone');
  assert.deepEqual(ids(r.json), ['l-other']);
  r = await browse(db, 'cf[brand]=Samsung');
  assert.deepEqual(ids(r.json), ['l-legacy', 'l-stable']);
  r = await browse(db, 'cf[fuel_type]=petrol');
  assert.deepEqual(ids(r.json), ['l-legacy', 'l-stable']);
});

test('date range bounds filter instead of 400ing the browse', async () => {
  const db = makeDb();
  seed(db, 'l-jan', { event_date: '2027-01-10' });
  seed(db, 'l-mar', { event_date: '2027-03-10' });
  const r = await browse(db, 'cf[event_date][min]=2027-02-01&cf[event_date][max]=2027-12-31');
  assert.equal(r.status, 200);
  assert.deepEqual(ids(r.json), ['l-mar']);
});

test('many cf filters stay within D1 100-bind budget', async () => {
  const db = makeDb();
  const attrs = { year: '2024' };
  for (let i = 0; i < 10; i += 1) attrs[`spec_${i}`] = `v${i}`;
  for (let i = 0; i < 7; i += 1) attrs[`num_${i}`] = 50;
  seed(db, 'l-many', attrs);
  seed(db, 'l-other', { year: '2024' });
  const parts = [];
  for (let i = 0; i < 10; i += 1) {
    const vals = [`v${i}`,
      ...Array.from({ length: 19 }, (_, j) => `x${i}-${j}`)];
    parts.push(`cf[spec_${i}]=${vals.join(',')}`);
  }
  for (let i = 0; i < 7; i += 1) {
    parts.push(`cf[num_${i}][min]=10`, `cf[num_${i}][max]=90`);
  }
  // 24 cf entries: values ride one JSON bind each, ranges two.
  const origPrepare = db.prepare.bind(db);
  let maxPlaceholders = 0;
  db.prepare = (sql) => {
    maxPlaceholders = Math.max(maxPlaceholders,
      (String(sql).match(/\?/g) || []).length);
    return origPrepare(sql);
  };
  const r = await browse(db, parts.join('&'));
  assert.equal(r.status, 200);
  assert.deepEqual(ids(r.json), ['l-many']);
  assert.ok(maxPlaceholders <= 100,
    `browse statement has ${maxPlaceholders} placeholders > D1 100`);
});
