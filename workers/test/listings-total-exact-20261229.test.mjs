// Listings total honesty (2026-12-29 next-slice): an empty/exhausted
// first page must report an explicit exact total (0 for an empty
// market), never total:null + total_approx:true, which clients read
// as "unknown". Deeper pages keep null/approx (no COUNT(*) per
// browse at scale). Stub-no-DB stays null (genuinely unknown).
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

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'العاصمة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-eg', 'EG', 'u-eg', 'u@eg.test', '+20100000001', 'user', now, now);
  return db;
}

function seedListing(db, id) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-eg', 'cat-eg', 'city-eg', `slug-${id}`,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'), normalizeArabic('وصف'),
    100000, 'EGP', 'active', now, now, now + 86_400_000, now, now);
}

async function browse(db, path) {
  const req = new Request(`https://api.invalid${path}`);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-total-exact', DEFAULT_COUNTRY: 'EG' };
  const res = await handleListingsRoute(req, env, new URL(req.url));
  return { status: res.status, json: await res.json() };
}

test('empty market: explicit total 0, not null/approx', async () => {
  const db = makeDb();
  const { status, json } = await browse(db, '/api/listings?country=EG&limit=5');
  assert.equal(status, 200);
  assert.deepEqual(json.items, []);
  assert.equal(json.total, 0);
  assert.equal(json.total_approx, false);
  assert.equal(json.next_cursor, null);
});

test('exhausted first page: exact total equals match count', async () => {
  const db = makeDb();
  seedListing(db, 'l-1'); seedListing(db, 'l-2');
  const { json } = await browse(db, '/api/listings?country=EG&limit=24');
  assert.equal(json.items.length, 2);
  assert.equal(json.total, 2);
  assert.equal(json.total_approx, false);
});

test('full first page (more exist): total stays null/approx, cursor present', async () => {
  const db = makeDb();
  seedListing(db, 'l-1'); seedListing(db, 'l-2'); seedListing(db, 'l-3');
  const { json } = await browse(db, '/api/listings?country=EG&limit=2');
  assert.equal(json.items.length, 2);
  assert.equal(json.total, null);
  assert.equal(json.total_approx, true);
  assert.ok(json.next_cursor);
  // Cursor page: still honestly unknown, never a fabricated exact.
  const page2 = await browse(db,
    `/api/listings?country=EG&limit=2&cursor=${encodeURIComponent(json.next_cursor)}`);
  assert.equal(page2.json.items.length, 1);
  assert.equal(page2.json.total, null);
  assert.equal(page2.json.total_approx, true);
});

test('offset page beyond first: total stays null/approx', async () => {
  const db = makeDb();
  seedListing(db, 'l-1');
  const { json } = await browse(db, '/api/listings?country=EG&limit=20&page=2');
  assert.deepEqual(json.items, []);
  assert.equal(json.total, null);
  assert.equal(json.total_approx, true);
});
