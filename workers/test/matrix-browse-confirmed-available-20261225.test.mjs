// Matrix 2026-12-25 watch-2257: browse/card confirmed-
// available parity. Backend CARD_PROJECTION projects
// availability_confirmed_at (server.py 14668) and
// _attach_card_extras stamps confirmed_available_at via
// seller_ops.confirmed_available_at (fresh <=14 days,
// active, unexpired, never future, else null). Detail got
// both keys in watch-1842; browse/search/similar/mine
// cards (LISTING_COLUMNS + publicListing) never selected
// or emitted them, so ListingCard's badge could never
// render from workers. Real SQLite + every real migration
// + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { publicListing } from '../src/listings.mjs';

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
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: 'test-key-2257',
    DEFAULT_COUNTRY: 'EG', MEDIA: null };
}

async function call(db, path) {
  const req = new Request(`https://api.invalid${path}`, {
    headers: { 'x-country-code': 'EG' },
  });
  const res = await handleRequest(req, env(db));
  return { status: res.status, json: await res.json().catch(() => null) };
}

function seed(db, id, confirmedAt, status = 'active') {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
    'expires_at,created_at,updated_at,availability_confirmed_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-a', 'eg-cat-furniture', 'city-cairo', id,
    'كنبة للبيع', 'وصف كافٍ للإعلان', normalizeArabic('كنبة للبيع'),
    normalizeArabic('وصف كافٍ للإعلان'), 1_000_000, 'EGP', 'fixed', status,
    now, now + 30 * DAY, now - DAY, now, confirmedAt);
}

test('browse cards: fresh stamp confirms, stale/future/null do not', async () => {
  const db = makeDb();
  const now = Date.now();
  seed(db, 'lst-fresh', now - 13 * DAY);
  seed(db, 'lst-stale', now - 15 * DAY);
  seed(db, 'lst-future', now + DAY);
  seed(db, 'lst-null', null);
  const res = await call(db, '/api/listings?country=EG&limit=24');
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const byId = Object.fromEntries(res.json.items.map((i) => [i.id, i]));
  assert.equal(byId['lst-fresh'].confirmed_available_at,
    new Date(now - 13 * DAY).toISOString());
  assert.equal(byId['lst-fresh'].availability_confirmed_at,
    new Date(now - 13 * DAY).toISOString());
  // Raw stamp still rides the card (backend projection);
  // only the derived badge stamp goes null when stale.
  assert.equal(byId['lst-stale'].confirmed_available_at, null);
  assert.equal(byId['lst-stale'].availability_confirmed_at,
    new Date(now - 15 * DAY).toISOString());
  assert.equal(byId['lst-future'].confirmed_available_at, null);
  assert.equal(byId['lst-null'].confirmed_available_at, null);
  assert.equal(byId['lst-null'].availability_confirmed_at, null);
});

test('similar + detail agree with the card stamp', async () => {
  const db = makeDb();
  const now = Date.now();
  seed(db, 'lst-base', now - DAY);
  seed(db, 'lst-sim', now - 2 * DAY);
  const sim = await call(db, '/api/listings/lst-base/similar?country=EG');
  assert.equal(sim.status, 200, JSON.stringify(sim.json));
  const item = sim.json.items.find((i) => i.id === 'lst-sim');
  assert.equal(item.confirmed_available_at,
    new Date(now - 2 * DAY).toISOString());
  const det = await call(db, '/api/listings/lst-sim?country=EG');
  assert.equal(det.status, 200, JSON.stringify(det.json));
  assert.equal(det.json.confirmed_available_at,
    item.confirmed_available_at);
  assert.equal(det.json.availability_confirmed_at,
    item.availability_confirmed_at);
});

test('publicListing: unselected column stays absent, demo/paused null', () => {
  const now = Date.now();
  const row = {
    id: 'x', country_code: 'EG', seller_id: 'u-a',
    category_id: 'c', city_id: 'city-cairo', slug: 'x',
    title: 't', description: 'd', price_minor: 100,
    currency_code: 'EGP', price_type: 'fixed', status: 'active',
    attrs_json: '{}', expires_at: now + DAY,
    created_at: now - DAY, updated_at: now,
  };
  const bare = publicListing({ ...row });
  assert.equal('confirmed_available_at' in bare, false);
  assert.equal('availability_confirmed_at' in bare, false);
  const demo = publicListing({ ...row, is_demo: 1,
    availability_confirmed_at: now - DAY });
  assert.equal(demo.confirmed_available_at, null);
  const paused = publicListing({ ...row, status: 'paused',
    availability_confirmed_at: now - DAY });
  assert.equal(paused.confirmed_available_at, null);
  assert.equal(paused.availability_confirmed_at,
    new Date(now - DAY).toISOString());
});
