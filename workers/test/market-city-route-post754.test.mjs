// Post-754 audit: GET /market/city/{slug}/{cat} was shadowed by
// the /(market|model)/{cat}/{make}/{model} pattern (cat='city'),
// so every real city+category SEO landing answered a generic 404.
// The city-category block now matches first; unknown city/category
// still soft-404s honestly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';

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

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const migDir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migDir)
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES "
    + "('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,'
    + 'name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  'cat-eg-cars', 'EG', null, 'cars', 'سيارات', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,'
    + 'name_ar,name_en,created_at,updated_at) '
    + 'VALUES (?,?,?,?,?,?,?,?,?)',
  'city-cairo', 'EG', null, 'adm2', 'cairo', 'القاهرة', 'Cairo',
  now, now);
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-market-city',
    DEFAULT_COUNTRY: 'EG' };
}

test('market/city landing serves real city+category, 404s unknown',
  async () => {
    const env = makeEnv();
    const get = (path) => handleRequest(
      new Request(`https://api.invalid${path}`), env);
    const ok = await get('/market/city/cairo/cars');
    assert.equal(ok.status, 200, await ok.clone().text());
    const html = await ok.text();
    assert.ok(html.includes('القاهرة') && html.includes('سيارات'),
      'landing names the city and category');
    const badCity = await get('/market/city/nope-city/cars');
    assert.equal(badCity.status, 404);
    const badCat = await get('/market/city/cairo/nope-cat');
    assert.equal(badCat.status, 404);
  });
