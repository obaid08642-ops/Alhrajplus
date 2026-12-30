// Malformed-input regression tests for workers/src/phase4-offers.ts
// (2026-12-22). Malformed path/body ids and country switches fail
// closed; spoof consent/confirmation keys never fake public display
// or a confirmation; valid offline-intent flows keep working.
// Direct classifieds only: no payment/escrow/shipping/guarantee.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4OffersRoute } from '../src/phase4-offers.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase4offers-malformed';
const BIDI = '\u202e';
const HUGE = 'x'.repeat(5000);
let currentDb = null;
function d1Shim(db) {
  const wrapStmt = (sql) => {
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
      _sql: sql, _values: values,
    });
    return wrap([]);
  };
  return { prepare: wrapStmt,
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const stmt of statements) out.push(await stmt.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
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
    .filter((f) => f.endsWith('.sql') &&
      (f <= '0015_phase4_offers_viewings_deals.sql' ||
        f === '0016_phase4_trade.sql' ||
        f === '0021_phase6_notifications.sql' ||
        f === '0063_s18_offers_complete.sql'))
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
    'cat-eg', 'EG', 'cars', 'cars', now, now);
  ins("INSERT INTO locations (id,country_code,level,slug,name_ar," +
    "created_at,updated_at) VALUES (?,?, 'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'cairo', 'Cairo', now, now);
  ['seller-eg', 'buyer-eg', 'toString'].forEach((id, i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,' +
      'phone_e164,email_verified_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `u${i}@example.invalid`,
      `+20100000060${i}`, now, now, now);
  });
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,' +
    'city_id,slug,title,description,title_norm,desc_norm,price_minor,' +
    'currency_code,price_type,status,attrs_json,sort_at,' +
    'published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-eg-1', 'EG', 'seller-eg', 'cat-eg', 'city-cairo', 'lst-eg-1',
    'Car lst-eg-1', 'desc', normalizeArabic('lst-eg-1'), 'desc',
    50000000, 'EGP', 'negotiable', 'active', '{}', now, now,
    now + 86400000, now, now);
  for (const user of ['buyer-eg', 'seller-eg']) {
    ins('INSERT INTO coins_ledger (id,user_id,country_code,delta,' +
      'balance_after,reason,idempotency_key,created_at) ' +
      'VALUES (?,?,?,?,?,?,?,?)',
      `coin-${user}`, user, 'EG', 100, 100, 'welcome_bonus',
      `welcome:${user}`, now);
  }
  return db;
}
const call = (env, path, init) => handlePhase4OffersRoute(
  new Request(`https://api.invalid${path}`, init), env,
  new URL(`https://api.invalid${path}`));
const jsonInit = (headers, body, method = 'POST') => ({
  method, headers, body: JSON.stringify(body) });

test('malformed path ids are family 404s; 405/null preserved', async () => {
  const env = envWith(makeDb());
  const headers = await authHeaders();
  for (const seg of ['%20abc', '%E2%80%AEabc', '..%2Fetc', 'ab%00cd',
      'x'.repeat(500), '%E0%A4%A']) {
    const res = await call(env, `/api/listings/${seg}/offers`, { headers });
    assert.equal(res.status, 404, seg);
    assert.equal((await res.json()).code, 'listing_not_found');
  }
  const res = await call(env, `/api/viewings/${HUGE}`, { headers });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'viewing_not_found');
  const wrong = await call(env, '/api/offers/mine',
    { method: 'DELETE', headers });
  assert.equal(wrong.status, 405);
  assert.equal(await call(env, '/api/unknown-thing', { headers }), null);
});

test('country values bounded; switch still 409', async () => {
  const env = envWith(makeDb());
  const headers = await authHeaders();
  let res = await call(env, '/api/listings/lst-eg-1/offers',
    jsonInit(headers, { amount: 900, country_code: HUGE }));
  assert.equal(res.status, 400);
  assert.ok((await res.text()).length < 500);
  res = await call(env, '/api/listings/lst-eg-1/offers',
    jsonInit(headers, { amount: 900, country_code: { x: HUGE } }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).country, null);
  res = await call(env, '/api/listings/lst-eg-1/offers',
    jsonInit(headers, { amount: 900, country_code: 'SA' }));
  assert.equal(res.status, 409);
  res = await call(env, `/api/deals/today?country=${HUGE}&cc=SA`, {});
  assert.equal(res.status, 400);
  assert.ok((await res.text()).length < 500);
});

test('malformed body ids and tiny amounts rejected', async () => {
  const env = envWith(makeDb());
  const headers = await authHeaders();
  for (const body of [
    { amount: 900, client_offer_id: `abc${BIDI}defgh` },
    { amount: 900, client_offer_id: '../etc/passwd' },
    { amount: 0.001 },
  ]) {
    const res = await call(env, '/api/listings/lst-eg-1/offers',
      jsonInit(headers, body));
    assert.equal(res.status, 422, JSON.stringify(body));
  }
  const seller = await authHeaders('seller-eg');
  const res = await call(env, '/api/listings/lst-eg-1/deal-confirmation',
    jsonInit(seller, { counterparty_id: `buyer${BIDI}eg`,
      final_price: 900 }));
  assert.equal(res.status, 422);
  const viewing = await call(env, '/api/viewings', jsonInit(headers, {
    listing_id: 'lst-eg-1', place_name: 'Mall gate',
    proposed_at: Date.now() + 86400000.5 }));
  assert.equal(viewing.status, 422);
});

test('repeated query values and oversize body rejected', async () => {
  const env = envWith(makeDb());
  const headers = await authHeaders();
  let res = await call(env,
    '/api/deal-confirmations/mine?limit=10&limit=garbage', { headers });
  assert.equal(res.status, 400);
  res = await call(env, '/api/offers/mine?role=buyer&role=garbage',
    { headers });
  assert.equal(res.status, 400);
  res = await call(env, `/api/deal-stories?category=${HUGE}`, { headers });
  assert.equal(res.status, 400);
  res = await call(env, '/api/listings/lst-eg-1/offers',
    { method: 'POST',
      headers: { ...headers, 'content-length': '999999' },
      body: JSON.stringify({ amount: 900 }) });
  assert.equal(res.status, 422);
});

test('valid offer counter/accept flow still works', async () => {
  const db = makeDb();
  const env = envWith(db);
  const buyer = await authHeaders();
  let res = await call(env, '/api/listings/lst-eg-1/offers',
    jsonInit(buyer, { amount: 450000, message: `hi${BIDI}there`,
      client_offer_id: 'client-offer-1' }));
  assert.equal(res.status, 200);
  const offer = await res.json();
  assert.equal(offer.status, 'pending');
  assert.equal(offer.payment, 'offline_between_parties');
  const stored = db.prepare(
    'SELECT message FROM listing_offers WHERE id = ?').get(offer.id);
  assert.ok(!stored.message.includes(BIDI));
  const seller = await authHeaders('seller-eg');
  res = await call(env, `/api/listing-offers/${offer.id}`,
    jsonInit(seller, { action: 'counter', counter_amount: 480000 },
      'PATCH'));
  assert.equal(res.status, 200);
  res = await call(env, `/api/listing-offers/${offer.id}`,
    jsonInit(buyer, { action: 'accept' }, 'PATCH'));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'accepted');
});

test('valid viewing works; stake removed (410) (S06)', async () => {
  const env = envWith(makeDb());
  const buyer = await authHeaders();
  let res = await call(env, '/api/viewings', jsonInit(buyer, {
    listing_id: 'lst-eg-1', place_name: 'Mall gate',
    proposed_at: Date.now() + 86400000,
    client_viewing_id: 'client-view-1' }));
  assert.equal(res.status, 200);
  const viewing = await res.json();
  const seller = await authHeaders('seller-eg');
  res = await call(env, `/api/viewings/${viewing.id}/respond`,
    jsonInit(seller, { action: 'accept' }));
  assert.equal(res.status, 200);
  res = await call(env, `/api/viewings/${viewing.id}/stake`,
    jsonInit(buyer, { tier: 10 }));
  assert.equal(res.status, 410);
  const body = await res.json();
  assert.equal(body.code, 'feature_removed');
});

test('spoof consent keys never make a deal public', async () => {
  const db = makeDb();
  const env = envWith(db);
  const now = Date.now();
  db.prepare('INSERT INTO deal_confirmations (id,country_code,' +
    'listing_id,listing_title,category_id,city_id,seller_id,buyer_id,' +
    'initiator_id,asking_price_minor,final_price_minor,currency_code,' +
    'status,consent_json,history_json,confirmed_at,expires_at,' +
    'created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('deal-spoof', 'EG', 'lst-eg-1', 'Car', 'cat-eg', 'city-cairo',
      'seller-eg', 'buyer-eg', 'seller-eg', 50000000, 45000000, 'EGP',
      'confirmed', JSON.stringify({ x: true, y: true }), '[]',
      now - 1000, now + 86400000, now - 1000, now - 500);
  const headers = await authHeaders();
  const res = await call(env, '/api/deal-confirmations/mine', { headers });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].public_display, false);
  assert.deepEqual(body.items[0].consent_public, {});
});

test('prototype id is not already confirmed on a receipt', async () => {
  const db = makeDb();
  const env = envWith(db);
  const now = Date.now();
  db.prepare('INSERT INTO deal_receipts (id,country_code,listing_id,' +
    'listing_title,category_id,city_id,seller_id,buyer_id,initiator_id,' +
    'asking_price_minor,final_price_minor,condition,currency_code,' +
    'status,code_hash,confirmations_json,consent_json,history_json,' +
    'expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('rec-proto', 'EG', 'lst-eg-1', 'Car', 'cat-eg', 'city-cairo',
      'seller-eg', 'toString', 'seller-eg', 50000000, 45000000, 'good',
      'EGP', 'pending', 'b'.repeat(64), '{}', '{}', '[]',
      now + 86400000, now - 1000, now - 500);
  const headers = await authHeaders('toString');
  const res = await call(env, '/api/deal-receipts/rec-proto/confirm',
    jsonInit(headers, { final_price: 1, condition: 'good',
      code: 'ABCD1234' }));
  assert.equal(res.status, 422);
});
