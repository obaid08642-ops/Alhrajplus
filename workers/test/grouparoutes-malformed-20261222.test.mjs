// Malformed-input regression tests for workers/src/groupa-routes.ts
// (2026-12-22). Router-level rejects happen before any DB work;
// malformed DB rows are skipped/404, never echoed; throws contained.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleGroupARoute } from '../src/groupa-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-groupa-malformed';
let currentDb = null;
function d1Shim(db) {
  return { prepare(sql) {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() { return { results: stmt.all(
        ...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
      async first() { const row = stmt.get(
        ...values.map((v) => v ?? null));
        return row ? { ...row } : null; },
      async run() { const info = stmt.run(
        ...values.map((v) => v ?? null));
        return { meta: { changes: Number(info.changes) } }; },
    });
    return wrap([]);
  } };
}
const envWith = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
  DEFAULT_COUNTRY: 'EG' });
async function authHeaders(sub = 'user-eg', country = 'EG') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid },
    KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,' +
    'created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return { authorization: `Bearer ${tok}`,
    'content-type': 'application/json' };
}
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql', '0012_gap_review.sql',
    // CAR_COLUMNS selects share_expires_at (Phase3 review, U-099).
    '0070_phase3_review_car_share_expiry.sql',
  ]) db.exec(readFileSync(
    new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES " +
    "('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,' +
    'created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', 'cars', 'cars', now, now);
  ins("INSERT INTO locations (id,country_code,level,slug,name_ar," +
    "created_at,updated_at) VALUES (?,?, 'city',?,?,?,?)",
    'city-cairo', 'EG', 'cairo', 'cairo', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,' +
    'phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'user-eg', 'EG', 'User EG', 'user-eg@example.invalid',
    '+201000000100', now, now);
  currentDb = db;
  return db;
}
const call = (db, method, path, headers, body) => {
  const url = new URL(`https://api.invalid${path}`);
  return handleGroupARoute(new Request(url, { method, headers,
    body: body === undefined ? undefined : JSON.stringify(body) }),
    envWith(db), url);
};

test('whitespace/bidi/slash path ids rejected before DB', async () => {
  let prepares = 0;
  const env = { DB: { prepare() { prepares += 1;
    throw new Error('must not reach DB'); } },
    SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  for (const [method, path] of [['GET', '/api/users/me/cars/%20abc'],
      ['GET', '/api/users/me/cars/%E2%80%AEabc'],
      ['GET', '/api/users/me/cars/..%2Fetc'],
      ['POST', '/api/users/me/listing-drafts/ab%00cd/publish']]) {
    const url = new URL(`https://api.invalid${path}`);
    const r = await handleGroupARoute(
      new Request(url, { method }), env, url);
    assert.equal(r.status, 404, path);
    assert.ok((await r.text()).length < 300);
  }
  assert.equal(prepares, 0);
});

test('huge country echo bounded; client_id traversal rejected', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  const huge = 'x'.repeat(5000);
  let r = await call(db, 'GET',
    `/api/users/me/cars?country_code=${huge}`, headers);
  assert.equal(r.status, 400);
  assert.ok((await r.text()).length < 500);
  r = await call(db, 'POST', '/api/users/me/cars', headers,
    { client_id: '../../etc/passwd', brand: 'Toyota',
      model: 'Corolla', year: 2020 });
  assert.equal(r.status, 422);
  r = await call(db, 'GET',
    '/api/users/me/price-drop-schedules?limit=0x10', headers);
  assert.equal(r.status, 422);
});

test('malformed car row skipped in list, 404 on detail', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  const now = Date.now();
  const insCar = (id, plate) => db.prepare(
    'INSERT INTO user_cars (id,country_code,user_id,brand,model,year,' +
    'plate,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'user-eg', 'Toyota', 'Corolla', 2020, plate, now, now);
  insCar('car-good', 'ABC123');
  insCar('car-bad', 'P'.repeat(5000));
  let r = await call(db, 'GET', '/api/users/me/cars', headers);
  assert.equal(r.status, 200);
  const list = await r.json();
  assert.equal(list.cars.length, 1);
  assert.equal(list.cars[0].id, 'car-good');
  r = await call(db, 'GET', '/api/users/me/cars/car-bad', headers);
  assert.equal(r.status, 404);
  assert.ok(!(await r.text()).includes('PPPP'));
});

test('publish malformed payload ids fail closed, draft restored', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  const now = Date.now();
  db.prepare(
    'INSERT INTO listing_drafts (id,country_code,user_id,kind,status,' +
    'version,payload_json,created_at,updated_at,expires_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('draft-1', 'EG', 'user-eg', 'create', 'active', 1,
    JSON.stringify({ title: 'Nice car', category_id: 'x'.repeat(5000),
      city_id: 'city-cairo', price: 10 }),
    now, now, now + 86400000);
  const r = await call(db, 'POST',
    '/api/users/me/listing-drafts/draft-1/publish', headers, {});
  assert.equal(r.status, 422);
  assert.ok((await r.text()).length < 500);
  const row = db.prepare(
    'SELECT status FROM listing_drafts WHERE id = ?').get('draft-1');
  assert.equal(row.status, 'active');
});

test('absurd base_version and control imei rejected', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  let r = await call(db, 'PUT', '/api/users/me/listing-drafts/draft-1',
    headers, { base_version: 1e20, payload: {} });
  assert.equal(r.status, 422);
  r = await call(db, 'POST',
    '/api/users/me/listing-drafts/draft-1/publish', headers,
    { imei: '1234\u00005678' });
  assert.equal(r.status, 422);
});

test('db throw contained fail-closed (401 auth), no internal leak', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  const env = { DB: { prepare() { throw new Error('db boom secret'); } },
    SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  const url = new URL('https://api.invalid/api/users/me/cars');
  const r = await handleGroupARoute(
    new Request(url, { method: 'GET', headers }), env, url);
  // #385 auth hardening: DB throw during session check fails closed
  // as 401 before the handler runs; still contained, no leak.
  assert.equal(r.status, 401);
  assert.ok(!(await r.text()).includes('secret'));
});
