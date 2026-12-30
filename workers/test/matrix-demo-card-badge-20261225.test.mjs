// Matrix 2026-12-25 watch-2312: demo-card freshness-badge
// parity. Backend public cards project is_demo
// (CARD_PROJECTION, server.py 14655) and seller_ops.
// confirmed_available_at nulls the badge for demo rows;
// workers browse/similar selected availability_confirmed_at
// (watch-2257) but never is_demo (0020), so a demo card
// with a fresh stamp derived the badge. Detail already
// nulled it. Real SQLite + every real migration + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';

const DAY = 86_400_000;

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
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'eg-cat-furniture', 'EG', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'u-a', 'EG', 'u-a', '+201100000700', 'user', now - 90 * DAY, now);
  return db;
}

function env(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-2312',
    DEFAULT_COUNTRY: 'EG', MEDIA: null };
}

async function call(db, path) {
  const req = new Request(`https://api.invalid${path}`, {
    headers: { 'x-country-code': 'EG' },
  });
  const res = await handleRequest(req, env(db));
  return { status: res.status, json: await res.json().catch(() => null) };
}

function seed(db, id, confirmedAt, isDemo = 0) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
    'expires_at,created_at,updated_at,availability_confirmed_at,is_demo) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-a', 'eg-cat-furniture', 'city-cairo', id,
    'كنبة للبيع', 'وصف كافٍ للإعلان', normalizeArabic('كنبة للبيع'),
    normalizeArabic('وصف كافٍ للإعلان'), 1_000_000, 'EGP', 'fixed', 'active',
    now, now + 30 * DAY, now - DAY, now, confirmedAt, isDemo);
}

test('browse: demo card badge null, real card badge confirms', async () => {
  const db = makeDb();
  const now = Date.now();
  seed(db, 'lst-demo', now - DAY, 1);
  seed(db, 'lst-real', now - DAY, 0);
  const res = await call(db, '/api/listings?country=EG&limit=24');
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const byId = Object.fromEntries(res.json.items.map((i) => [i.id, i]));
  // Raw stamp still rides the demo card (backend projection);
  // only the derived badge stamp goes null.
  assert.equal(byId['lst-demo'].confirmed_available_at, null);
  assert.equal(byId['lst-demo'].availability_confirmed_at,
    new Date(now - DAY).toISOString());
  assert.equal(byId['lst-real'].confirmed_available_at,
    new Date(now - DAY).toISOString());
});

test('similar excludes demo, real confirms; detail demo badge null', async () => {
  const db = makeDb();
  const now = Date.now();
  seed(db, 'lst-base', now - DAY, 0);
  seed(db, 'lst-sim-demo', now - 2 * DAY, 1);
  seed(db, 'lst-sim-real', now - 2 * DAY, 0);
  const sim = await call(db, '/api/listings/lst-base/similar?country=EG');
  assert.equal(sim.status, 200, JSON.stringify(sim.json));
  const byId = Object.fromEntries(sim.json.items.map((i) => [i.id, i]));
  assert.equal(byId['lst-sim-demo'], undefined); // S15: demo never recommended
  assert.equal(byId['lst-sim-real'].confirmed_available_at,
    new Date(now - 2 * DAY).toISOString());
  const det = await call(db, '/api/listings/lst-sim-demo?country=EG');
  assert.equal(det.status, 200, JSON.stringify(det.json));
  assert.equal(det.json.confirmed_available_at, null);
});

test('pre-0020 D1 (no is_demo column): browse still serves', async () => {
  const db = makeDb();
  const now = Date.now();
  seed(db, 'lst-real', now - DAY, 0);
  db.exec('DROP INDEX IF EXISTS idx_listings_demo;');
  db.exec('ALTER TABLE listings DROP COLUMN is_demo;');
  const res = await call(db, '/api/listings?country=EG&limit=24');
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const item = res.json.items.find((i) => i.id === 'lst-real');
  // No demo marking exists pre-0020, so the fresh badge
  // derives exactly as before this slice -- never a 500.
  assert.equal(item.confirmed_available_at,
    new Date(now - DAY).toISOString());
});
