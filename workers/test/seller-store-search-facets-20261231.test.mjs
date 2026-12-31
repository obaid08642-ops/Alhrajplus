// Seller-store search (?q=) + category facet counts (2026-12-31,
// free competitor parity; no migration). Facets reflect the q-filtered
// store before the category_id filter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';

const migDir = new URL('../migrations/', import.meta.url);
const migFiles = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const r = stmt.get(...values.map((v) => v ?? null)); return r ? { ...r } : null; },
        async run() { const i = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
    async exec(sql) { db.exec(sql); return { count: 0, duration: 0 }; },
  };
}

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of migFiles) db.exec(readFileSync(new URL(f, migDir), 'utf8'));
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  for (const c of ['cat-cars', 'cat-phones']) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
      c, 'EG', c, c, now, now);
  }
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?,?)",
    'region-eg', 'EG', 'r', 'r', 'R', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'c', 'c', 'C', now, now);
  ins('INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'seller-eg', 'EG', 'Seller', 'user', 'active', now, now);
  const rows = [
    ['l-1', 'cat-cars', 'سيارة هيونداي', 'حالة ممتازة'],
    ['l-2', 'cat-cars', 'سيارة كيا', 'موديل حديث'],
    ['l-3', 'cat-phones', 'هاتف سامسونج', 'سيارة؟ لا، هاتف'],
    ['l-4', 'cat-phones', 'هاتف آيفون', 'جديد'],
  ];
  rows.forEach(([id, cat, title, desc], i) => {
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,view_count,favorite_count,contact_hidden,show_phone,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', 'seller-eg', cat, 'city-eg', 'region-eg', id, title, desc,
      normalizeArabic(title), normalizeArabic(desc), 1000, 'EGP', 'fixed',
      'active', '{}', 0, 0, 0, 1, now + i, now, now + 86400000, now, now);
  });
  return { DB: d1Shim(db), DEFAULT_COUNTRY: 'EG', ENVIRONMENT: 'test' };
}

async function get(env, path) {
  const res = await handleRequest(new Request(`https://api.invalid${path}`), env);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text };
}
const base = '/api/sellers/seller-eg/listings?country=EG';

test('store search q matches normalized title/desc; facets pre-category', async () => {
  const env = makeEnv();
  const all = await get(env, base);
  assert.equal(all.status, 200, all.text);
  assert.equal(all.json.total, 4);
  assert.deepEqual(all.json.facets.categories, [
    { category_id: 'cat-cars', count: 2 },
    { category_id: 'cat-phones', count: 2 },
  ]);
  // ة/ه folding: query with ه finds سيارة in title and desc.
  const q = await get(env, `${base}&q=${encodeURIComponent('سياره')}`);
  assert.equal(q.status, 200, q.text);
  assert.equal(q.json.total, 3);
  const both = await get(env,
    `${base}&q=${encodeURIComponent('سياره')}&category_id=cat-cars`);
  assert.equal(both.json.total, 2);
  assert.equal(both.json.items.length, 2);
  // Facets still describe the q-filtered store, not the category slice.
  assert.deepEqual(both.json.facets.categories, [
    { category_id: 'cat-cars', count: 2 },
    { category_id: 'cat-phones', count: 1 },
  ]);
});

test('store search escapes LIKE wildcards and validates input', async () => {
  const env = makeEnv();
  const wild = await get(env, `${base}&q=${encodeURIComponent('%')}`);
  assert.equal(wild.status, 200, wild.text);
  assert.equal(wild.json.total, 0);
  const badCat = await get(env, `${base}&category_id=${encodeURIComponent('a b')}`);
  assert.equal(badCat.status, 400);
  const longQ = await get(env, `${base}&q=${'x'.repeat(101)}`);
  assert.equal(longQ.status, 400);
});
