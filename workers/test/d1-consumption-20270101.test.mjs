// D1 read-budget regression (2027-01-01): the free-tier daily
// row-read cap (5M/day, error 7500) was exhausted by reference-data
// reads that scanned whole taxonomy/location sets per request:
//   * GET /api/meta/categories (full) scanned ~20k taxonomy_options
//     index entries to return 2,266 (kind not in any 0080 index);
//   * view=summary paid that same full cost (server ignored it);
//   * catalog picker clicks read whole model/trim/variant sets
//     (1,021-11,355 rows, LIMIT 5000 truncating phone variants)
//     and filtered parent_value in JS;
//   * GET /api/locations/{get,path} read every location row of the
//     country to build one breadcrumb.
// These tests count rows RETURNED by each query through a shim
// (local SQLite has no D1 rows_read meter; returned rows plus the
// EXPLAIN plan are the honest proxy) and pin the bounded shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { catalogParentValue } from '../src/groupc.mjs';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
      .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url),
      'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES " +
    "('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES " +
    "('SA','السعودية','Saudi Arabia','SAR','+966',1,2,?,?)", now, now);
  const schema = JSON.stringify({ fields: [
    { key: 'condition', type: 'select', filterable: true,
      options_detail: [{ key: 'new', label: 'جديد', label_ar: 'جديد' }] },
  ] });
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,' +
      'name_ar,attrs_schema_json,created_at,updated_at) ' +
      'VALUES (?,?,NULL,?,?,?,?,?)',
      `cat-${cc}-cars`, cc, 'cars', 'سيارات', schema, now, now);
    ins('INSERT INTO categories (id,country_code,parent_id,slug,' +
      'name_ar,attrs_schema_json,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?)',
      `cat-${cc}-cars-used`, cc, `cat-${cc}-cars`, 'cars_used',
      'مستعملة', schema, now, now);
  }
  // Location chain region -> city -> district, plus 500 unrelated
  // EG rows a breadcrumb must never read.
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug," +
    "name_ar,created_at,updated_at) VALUES " +
    "('eg-region','EG',NULL,'adm1','eg-region','منطقة',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug," +
    "name_ar,created_at,updated_at) VALUES " +
    "('eg-city','EG','eg-region','adm2','eg-city','مدينة',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug," +
    "name_ar,created_at,updated_at) VALUES " +
    "('eg-district','EG','eg-city','adm3','eg-district','حي',?,?)",
    now, now);
  for (let i = 0; i < 500; i += 1) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug," +
      "name_ar,created_at,updated_at) VALUES " +
      "(?,'EG',NULL,'adm2',?,?,?,?)",
      `eg-other-${i}`, `eg-other-${i}`, `أخرى ${i}`, now, now);
  }
  return db;
}

// D1 shim that records rows returned per statement.
function countingShim(db, log) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          const results = stmt.all(
            ...values.map((v) => v ?? null)).map((r) => ({ ...r }));
          log.push({ sql, rows: results.length });
          return { results };
        },
        async first() {
          const row = stmt.get(...values.map((v) => v ?? null));
          log.push({ sql, rows: row ? 1 : 0 });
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

async function get(db, path) {
  const log = [];
  const env = { DB: countingShim(db, log), DEFAULT_COUNTRY: 'EG' };
  const res = await handleRequest(
    new Request(`https://api.invalid${path}`), env);
  return { res, body: await res.json(), log };
}
const rowsFor = (log, needle) => log
  .filter((e) => e.sql.includes(needle))
  .reduce((sum, e) => sum + e.rows, 0);
const queriesFor = (log, needle) => log
  .filter((e) => e.sql.includes(needle)).length;

test('catalogParentValue names the JS-filter parent exactly', () => {
  assert.equal(catalogParentValue('cars', 'Toyota', null), 'Toyota');
  assert.equal(catalogParentValue('cars', 'Toyota', 'Camry'),
    'Toyota|Camry');
  assert.equal(catalogParentValue('phones', 'Apple', 'iPhone 15'),
    'Apple|iPhone 15');
  assert.equal(catalogParentValue('cars', null, null), '');
  assert.equal(catalogParentValue('appliance_types', 'x', 'y'), null);
  assert.equal(catalogParentValue('electronics_brands', null, null),
    null);
});

test('meta/categories view=summary never reads taxonomy_options',
  async () => {
    const db = makeDb();
    const { res, body, log } = await get(db,
      '/api/meta/categories?country=EG&view=summary');
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(queriesFor(log, 'taxonomy_options'), 0,
      'summary must not load picker options');
    assert.equal(body.options_source, 'summary');
    const cars = body.items.find((i) => i.slug === 'cars');
    assert.ok(cars, 'tree still served');
    assert.deepEqual(cars.fields, []);
    assert.equal(cars.subcategories.length, 1);
    assert.equal(cars.subcategories[0].slug, 'cars_used');
    // Only the categories rows themselves are read.
    assert.ok(rowsFor(log, 'FROM categories') <= 10);
  });

test('meta/categories full view still enriches from DB options',
  async () => {
    const db = makeDb();
    const { res, body, log } = await get(db,
      '/api/meta/categories?country=EG');
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.options_source, 'db');
    const cars = body.items.find((i) => i.slug === 'cars');
    const condition = cars.fields.find((f) => f.key === 'condition');
    assert.ok(condition.options_detail.length > 1,
      'DB options_detail present in full view');
    // Returned option rows are the select/multi/year/manual subset
    // (2,266 on the 0080 seed), never the whole 20,148-row table.
    const returned = rowsFor(log, 'FROM taxonomy_options');
    assert.ok(returned > 1000 && returned < 4000,
      `option rows returned=${returned}`);
    // 0082 covering index serves the kind range (no table scan of
    // the universal set to test kind).
    const plan = db.prepare(
      'EXPLAIN QUERY PLAN SELECT country_code, set_key, ' +
      'subcategory_key, parent_value, value_key, label_ar, ' +
      'label_en, labels_json, sort_order, is_active ' +
      'FROM taxonomy_options WHERE country_code IN (?, \'*\') ' +
      'AND kind IN (\'select\',\'multi\',\'year\',\'manual\') ' +
      'ORDER BY sort_order ASC, value_key ASC LIMIT 8000',
    ).all('EG').map((r) => r.detail).join(' | ');
    assert.match(plan, /COVERING INDEX idx_taxonomy_options_kind_cover/);
    assert.match(plan, /kind=\?/);
  });

test('catalog picker clicks read only their parent rows', async () => {
  const db = makeDb();
  // Brand -> models: 135 Toyota rows, not the 1,654-row set.
  let r = await get(db, '/api/meta/catalog/cars?country=EG&brand=Toyota');
  assert.equal(r.res.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.source, 'db');
  assert.ok(r.body.entries.some((e) => e.key === 'Camry'));
  assert.ok(rowsFor(r.log, 'FROM taxonomy_options') < 200,
    `model rows=${rowsFor(r.log, 'FROM taxonomy_options')}`);
  // Brand+model -> trims: a handful, not the 3,006-row set.
  r = await get(db,
    '/api/meta/catalog/cars?country=EG&brand=Toyota&model=Camry');
  assert.equal(r.body.source, 'db');
  assert.ok(r.body.entries.length > 0);
  assert.ok(rowsFor(r.log, 'FROM taxonomy_options') < 50,
    `trim rows=${rowsFor(r.log, 'FROM taxonomy_options')}`);
  // Phone variants: ~10 rows, not 11,355 truncated at LIMIT 5000.
  r = await get(db, '/api/meta/catalog/phones?country=EG&brand=Apple' +
    '&model=iPhone%2015');
  assert.equal(r.body.source, 'db');
  assert.ok(r.body.storage.length > 0 && r.body.color.length > 0);
  assert.ok(rowsFor(r.log, 'FROM taxonomy_options') < 50,
    `variant rows=${rowsFor(r.log, 'FROM taxonomy_options')}`);
  // No brand -> brands + years only.
  r = await get(db, '/api/meta/catalog/cars?country=EG');
  assert.equal(r.body.source, 'db');
  assert.ok(r.body.entries.some((e) => e.key === 'Toyota'));
  assert.ok(rowsFor(r.log, 'FROM taxonomy_options') < 300,
    `brand rows=${rowsFor(r.log, 'FROM taxonomy_options')}`);
  // Generic catalogs are not parent-scoped and keep working.
  r = await get(db, '/api/meta/catalog/appliance_types?country=EG');
  assert.equal(r.res.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.source, 'db');
  assert.ok(r.body.entries.length > 0);
  // 0082 catalog covering index ranges by parent_value.
  const plan = db.prepare(
    'EXPLAIN QUERY PLAN SELECT country_code, set_key, ' +
    'subcategory_key, parent_value, value_key, label_ar, ' +
    'label_en, labels_json, sort_order, is_active ' +
    'FROM taxonomy_options WHERE country_code IN (?, \'*\') ' +
    'AND set_key IN (?) AND parent_value = ? ' +
    'ORDER BY sort_order ASC, value_key ASC LIMIT 5000',
  ).all('EG', 'cars.model', 'Toyota')
    .map((row) => row.detail).join(' | ');
  assert.match(plan,
    /COVERING INDEX idx_taxonomy_options_catalog_cover/);
  assert.match(plan, /parent_value=\?/);
});

test('locations path walks parents, never scans the country',
  async () => {
    const db = makeDb();
    const { res, body, log } = await get(db,
      '/api/locations/path/eg-district?country=EG');
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(body.map((n) => n.id),
      ['eg-region', 'eg-city', 'eg-district']);
    assert.ok(rowsFor(log, 'FROM locations') <= 3,
      `location rows=${rowsFor(log, 'FROM locations')} ` +
      'despite 503 EG rows in the table');
    // Foreign country: indistinguishable 404, still bounded.
    const foreign = await get(db,
      '/api/locations/path/eg-district?country=SA');
    assert.equal(foreign.res.status, 404);
    assert.ok(rowsFor(foreign.log, 'FROM locations') <= 1);
    // get/{id} shares the bounded walk.
    const one = await get(db, '/api/locations/get/eg-city?country=EG');
    assert.equal(one.res.status, 200, JSON.stringify(one.body));
    assert.ok(rowsFor(one.log, 'FROM locations') <= 2);
  });
