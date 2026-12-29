// Malformed-input regression tests for workers/src/phase4-trade.ts
// (2026-12-22). Malformed path/body ids and country switches fail
// closed before DB work; malformed DB rows are skipped/404, never
// echoed; valid flows keep working. Direct classifieds only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4TradeRoute } from '../src/phase4-trade.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase4trade-malformed';
const BIDI = '\u202e';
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
async function authHeaders(sub = 'buyer-eg') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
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
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql') && (f <= '0016_phase4_trade.sql' || f === '0021_phase6_notifications.sql'))
    .sort();
  for (const file of files) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES " +
    "('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,' +
    'created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg-cars', 'EG', 'cars', 'cars', now, now);
  ins("INSERT INTO locations (id,country_code,level,slug,name_ar," +
    "created_at,updated_at) VALUES (?,?, 'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'cairo', 'Cairo', now, now);
  for (const id of ['seller-eg', 'buyer-eg']) {
    ins('INSERT INTO users (id,country_code,display_name,email,' +
      'phone_e164,email_verified_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@example.invalid`,
      id === 'seller-eg' ? '+201000000501' : '+201000000502',
      now, now, now);
  }
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,' +
    'city_id,slug,title,description,title_norm,desc_norm,price_minor,' +
    'currency_code,price_type,status,attrs_json,condition,sort_at,' +
    'published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-1', 'EG', 'seller-eg', 'cat-eg-cars', 'city-cairo', 'lst-1',
    'Nice car', 'Good car', normalizeArabic('Nice car'),
    normalizeArabic('Good car'), 100000, 'EGP', 'fixed', 'active', '{}',
    'used', now, now, now + 30 * 86400000, now, now);
  return db;
}
const call = (db, method, path, headers, body) => {
  const url = new URL(`https://api.invalid${path}`);
  return handlePhase4TradeRoute(new Request(url, { method, headers,
    body: body === undefined ? undefined : JSON.stringify(body) }),
    envWith(db), url);
};
const answers = { papers_match: 'pass', engine_start: 'pass',
  gearbox: 'pass', body_paint: 'pass', tyres_brakes: 'pass',
  ac_electrics: 'pass' };

test('malformed path ids are 404 before auth/DB', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  for (const seg of ['%20abc', '%E2%80%AEabc', '..%2Fetc', 'ab%00cd',
      'x'.repeat(500)]) {
    const r = await call(db, 'GET', `/api/inspections/${seg}`, headers);
    assert.equal(r.status, 404, seg);
  }
  const preset = await call(db, 'GET',
    `/api/sellers/${'x'.repeat(500)}/bundle-preset?country_code=EG`, {});
  assert.equal(preset.status, 404);
  assert.ok((await preset.text()).length < 500);
});

test('malformed body ids and client ids are 422', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  const client = await call(db, 'POST', '/api/buy-requests', headers,
    { title: 'Want a car', category: 'cars',
      client_request_id: '../abcd1234' });
  assert.equal(client.status, 422);
  assert.ok((await client.json()).errors.includes('client_request_id'));
  const counterparty = await call(db, 'POST',
    '/api/listings/lst-1/inspections', headers,
    { counterparty_id: `sell${BIDI}er-eg`, answers });
  assert.equal(counterparty.status, 422);
  const bundle = await call(db, 'POST', '/api/bundle-offers', headers,
    { listing_ids: ['lst-1', `lst${BIDI}2`], discount_percent: 10 });
  assert.equal(bundle.status, 422);
  const category = await call(db, 'POST', '/api/buy-requests', headers,
    { title: 'Want a car', category: 'x'.repeat(5000) });
  assert.equal(category.status, 422);
});

test('country isolation: aliases, query on respond, huge echo', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  const alias = await call(db, 'POST', '/api/buy-requests', headers,
    { title: 'Want a car', category: 'cars', country: 'SA' });
  assert.equal(alias.status, 409);
  const respond = await call(db, 'POST',
    '/api/inspections/insp-1/respond?country_code=SA', headers,
    { action: 'reject' });
  assert.equal(respond.status, 409);
  const huge = await call(db, 'POST', '/api/buy-requests', headers,
    { title: 'Want a car', category: 'cars',
      country_code: 'x'.repeat(5000) });
  assert.equal(huge.status, 400);
  assert.ok((await huge.text()).length < 500);
});

test('repeated limit garbage and oversize declared body rejected',
  async () => {
    const db = makeDb();
    const headers = await authHeaders();
    const limit = await call(db, 'GET',
      '/api/inspections/mine?limit=5&limit=0x10', headers);
    assert.equal(limit.status, 422);
    const url = new URL('https://api.invalid/api/buy-requests');
    const big = await handlePhase4TradeRoute(new Request(url, {
      method: 'POST',
      headers: { ...headers, 'content-length': '999999' },
      body: JSON.stringify({ title: 'Want a car', category: 'cars' }),
    }), envWith(db), url);
    assert.equal(big.status, 422);
  });

test('malformed DB rows are skipped, never echoed', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  // Valid own buy request.
  ins('INSERT INTO buy_requests (id,country_code,user_id,title,' +
    'category_slug,keywords_json,currency_code,expires_at,created_at,' +
    'updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'buy-good', 'EG', 'buyer-eg', 'Want a car', 'cars', '["car"]', 'EGP',
    now + 86400000, now, now);
  // Malformed: lowercase currency + text expiry (affinity stores text).
  ins('INSERT INTO buy_requests (id,country_code,user_id,title,' +
    'category_slug,keywords_json,currency_code,expires_at,created_at,' +
    'updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    'buy-bad', 'EG', 'buyer-eg', 'Want a car', 'cars',
    JSON.stringify(['x'.repeat(5000)]), 'egp', 'not-a-time', now, now);
  const mine = await call(db, 'GET', '/api/buy-requests/mine', headers);
  assert.equal(mine.status, 200);
  const rows = await mine.json();
  assert.deepEqual(rows.map((r) => r.id), ['buy-good']);
  // Preset tiers with absurd percent are sanitized on read.
  ins('INSERT INTO bundle_presets (user_id,country_code,tiers_json,' +
    'created_at,updated_at) VALUES (?,?,?,?,?)',
    'seller-eg', 'EG', JSON.stringify({ '2': 100000, '5': 20 }), now, now);
  const preset = await call(db, 'GET',
    '/api/sellers/seller-eg/bundle-preset?country_code=EG&items=5', {});
  assert.equal(preset.status, 200);
  const presetBody = await preset.json();
  assert.equal(presetBody.applicable_discount_pct, 20);
  assert.deepEqual(presetBody.tiers, { '5': 20 });
});

test('inspection signature spoof keys are not echoed', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  const now = Date.now();
  db.prepare('INSERT INTO inspection_checklists (id,country_code,' +
    'listing_id,listing_title,category_slug,seller_id,buyer_id,' +
    'creator_id,answers_json,notes,status,version,content_hash,' +
    'signatures_json,history_json,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    'insp-1', 'EG', 'lst-1', 'Nice car', 'cars', 'seller-eg', 'buyer-eg',
    'buyer-eg', JSON.stringify({ ...answers, evil: 'x'.repeat(500) }), '',
    'pending_signatures', 1, 'hash-1234567890abcdef',
    JSON.stringify({ ['x'.repeat(500)]: { signed_at: 'y'.repeat(500) },
      'buyer-eg': { signed_at: 'x', version: 1 } }),
    JSON.stringify([{ action: 'x'.repeat(500), by: 'x', at: 'x' }]),
    now + 86400000, now, now);
  const r = await call(db, 'GET', '/api/inspections/insp-1', headers);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(body.signed_by, ['buyer-eg']);
  assert.equal(body.answers.evil, undefined);
  assert.ok(JSON.stringify(body).length < 3000);
});

test('valid flows still work; rental date garbage rejected', async () => {
  const db = makeDb();
  const headers = await authHeaders();
  const buy = await call(db, 'POST', '/api/buy-requests', headers,
    { title: `Want${BIDI}car please`, category: 'cars',
      client_request_id: 'client-123' });
  assert.equal(buy.status, 201);
  const buyBody = await buy.json();
  assert.ok(!buyBody.title.includes(BIDI));
  const start = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const rental = await call(db, 'POST',
    '/api/listings/lst-1/rental-requests', headers,
    { start_date: `${start}garbage`, end_date: start });
  assert.equal(rental.status, 422);
  const barter = await call(db, 'GET',
    '/api/barter/listings?country_code=EG', {});
  assert.equal(barter.status, 200);
});
