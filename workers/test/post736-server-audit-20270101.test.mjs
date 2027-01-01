// Post-#736 server audit (2027-01-01): publish paths that bypassed
// the taxonomy single-source gate or the sample guard.
//  - copy of a demo/sample listing minted an unlabeled real ad
//    (INSERT does not carry is_demo) -- now 403, real copy works.
//  - bulk import stored raw custom_fields (no canonicalize/prune/
//    required check), so imported listings never matched the
//    brand/model filters; a subcategory from another parent also
//    silently overrode the stated category.
//  - story create stored raw attrs (same canonicalize/prune gap).
// Real SQLite + every real migration + D1 shim, full dispatch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post736-server-audit';
let currentDb = null;

function d1Shim(db) {
  const wrapStmt = (sql) => {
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
  };
  return {
    prepare: wrapStmt,
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const stmt of statements) out.push(await stmt.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

async function mint(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,' +
    'created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return tok;
}

const CARS_SCHEMA = { fields: [
  { key: 'brand', type: 'select', required: true, filterable: true,
    subcategories: ['sedanx'],
    options_detail: [{ key: 'toyota', label_ar: 'تويوتا' }] },
  { key: 'model', type: 'text', required: true, filterable: true,
    subcategories: ['sedanx'] },
  { key: 'boat_type', type: 'select', filterable: true,
    subcategories: ['boatsx'],
    options_detail: [{ key: 'yacht', label_ar: 'يخت' }] },
] };

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  const cat = (id, parent, slug, schema) => ins(
    'INSERT INTO categories (id,country_code,parent_id,slug,name_ar,' +
    'attrs_schema_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    id, 'EG', parent, slug, slug,
    schema ? JSON.stringify(schema) : null, now, now);
  cat('cat-cars', null, 'vehiclesx', CARS_SCHEMA);
  cat('cat-cars-used', 'cat-cars', 'sedanx', { fields: [] });
  cat('cat-electronics', null, 'electronicsx', { fields: [] });
  cat('cat-phones', 'cat-electronics', 'phonesx', { fields: [] });
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'seller-eg', 'EG', 'بائع', 'seller@eg.test', '+201000000001',
    'user', now, now, now);
  const listing = (id, isDemo) => ins(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,sort_at,published_at,expires_at,is_demo,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', 'seller-eg', 'cat-cars-used', 'city-eg', id,
    'تويوتا كورولا', 'وصف كافٍ للإعلان هنا',
    normalizeArabic('تويوتا'), normalizeArabic('وصف'),
    500000, 'EGP', 'fixed', 'active',
    JSON.stringify({ brand: 'toyota', model: 'corolla' }),
    now, now, now + 86400000, isDemo, now, now);
  listing('l-real', 0);
  listing('l-demo', 1);
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    PUBLIC_SITE_URL: 'https://example.test',
  };
  return { db, env, now };
}

async function post(env, path, body) {
  const tok = await mint('seller-eg');
  return handleRequest(new Request(`https://example.test${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tok}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  }), env);
}

test('copy: demo refused, real listing copies', async () => {
  const { db, env } = makeEnv();
  const demo = await post(env, '/api/listings/l-demo/copy', {});
  assert.equal(demo.status, 403, await demo.clone().text());
  assert.equal((await demo.json()).code, 'demo_listing_not_for_sale');
  const copies = db.prepare(
    "SELECT COUNT(*) AS n FROM listings WHERE id NOT IN ('l-real','l-demo')",
  ).get().n;
  assert.equal(copies, 0);
  const real = await post(env, '/api/listings/l-real/copy', {});
  assert.equal(real.status, 201, await real.clone().text());
});

test('bulk import: attrs canonicalized+pruned, ' +
  'foreign subcategory rejected', async () => {
  const { db, env } = makeEnv();
  const row = (external_id, over = {}) => ({
    external_id, title: 'تويوتا كورولا مستعملة',
    description: 'وصف تفصيلي للحالة والمواصفات كاملة',
    price: 500000, category: 'vehiclesx', subcategory: 'sedanx',
    city: 'cairo',
    custom_fields: { brand: 'تويوتا', model: 'corolla',
      boat_type: 'yacht' },
    ...over,
  });
  // Preview names every defect before commit.
  let res = await post(env, '/api/seller/bulk-import/preview', {
    rows: [
      row('SKU-ok'),
      row('SKU-nomodel', { custom_fields: { brand: 'toyota' } }),
      row('SKU-foreign', { subcategory: 'phonesx' }),
    ],
  });
  assert.equal(res.status, 200, await res.clone().text());
  let data = await res.json();
  assert.equal(data.invalid, 1, JSON.stringify(data.rows));
  // pruneOnly: a feed row without the full spec set still imports
  // (dealer contract), with canonical values stored.
  assert.equal(data.rows[1].valid, true, JSON.stringify(data.rows[1]));
  assert.ok(data.rows[2].errors.includes('subcategory_not_in_category'),
    JSON.stringify(data.rows[2]));
  // Preview echoes the canonical values that will be stored.
  assert.equal(data.rows[0].custom_fields.brand, 'toyota');
  assert.equal(data.rows[0].custom_fields.boat_type, undefined);

  res = await post(env, '/api/seller/bulk-import/commit', {
    rows: [
      row('SKU-ok'),
      row('SKU-nomodel', { custom_fields: { brand: 'toyota' } }),
      row('SKU-foreign', { subcategory: 'phonesx' }),
    ],
  });
  assert.equal(res.status, 200, await res.clone().text());
  data = await res.json();
  assert.equal(data.created, 2, JSON.stringify(data).slice(0, 400));
  const stored = db.prepare(
    "SELECT attrs_json FROM listings WHERE bulk_external_id = 'SKU-ok'",
  ).get();
  const attrs = JSON.parse(stored.attrs_json);
  assert.equal(attrs.brand, 'toyota');
  assert.equal(attrs.model, 'corolla');
  assert.equal(attrs.boat_type, undefined);
});

test('story create: attrs canonicalized+pruned like posting', async () => {
  const { db, env } = makeEnv();
  const res = await post(env, '/api/listings/stories', {
    title: 'تويوتا كورولا للبيع',
    description: 'وصف كافٍ وواضح للإعلان المعروض',
    category_id: 'cat-cars-used', city_id: 'city-eg',
    price_minor: 500000,
    attrs: { brand: 'تويوتا', model: 'corolla', boat_type: 'yacht' },
  });
  assert.equal(res.status, 201, await res.clone().text());
  const body = await res.json();
  const stored = db.prepare(
    'SELECT attrs_json FROM listings WHERE id = ?').get(body.id);
  const attrs = JSON.parse(stored.attrs_json);
  assert.equal(attrs.brand, 'toyota');
  assert.equal(attrs.boat_type, undefined);
  assert.equal(attrs.listing_format, 'story');
});
