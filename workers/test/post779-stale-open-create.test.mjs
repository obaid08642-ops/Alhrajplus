// Post-778 audit: an expired-but-still-open row blocked fresh
// creation forever on three create paths that never ran the lazy
// expiry their list/respond paths have -- bundle (open_key unique
// index -> bundle_already_open), deal confirmation (one-pending
// unique index -> deal_pending_exists) and seller offer to
// interested users (one-pending unique index silently swallowed
// the recipient). Create paths now expire the stale row first;
// a still-live pending row keeps blocking exactly as before.
// Real SQLite + real migrations, route-level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase4OffersRoute } from '../src/phase4-offers.ts';
import { handlePhase4TradeRoute } from '../src/phase4-trade.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post779-stale-open';
const DAY = 86_400_000;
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
      for (const s of statements) out.push(await s.run());
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
    'region-eg', 'EG', 'adm1', 'region', 'المنطقة', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'city-eg', 'EG', 'region-eg', 'adm2', 'cairo', 'القاهرة', now, now);
  for (const [id, phone] of [['seller-eg', '+201000000779'],
    ['buyer-eg', '+201000000780'], ['buyer-eg2', '+201000000781']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@test.invalid`, phone, now, now, now);
  }
  for (const n of [1, 2]) {
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,expires_at,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `lst-eg-${n}`, 'EG', 'seller-eg', 'cat-eg', 'city-eg', `lst-eg-${n}`,
      'عربية للبيع', 'وصف كافٍ للإعلان هنا',
      normalizeArabic('عربية للبيع'), 'وصف', 50000000, 'EGP', 'active',
      now + 29 * DAY, now, now, now);
  }
  ins('INSERT INTO favorites (user_id,listing_id,country_code,created_at) VALUES (?,?,?,?)',
    'buyer-eg2', 'lst-eg-1', 'EG', now);
  return db;
}

const makeEnv = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});
async function auth(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + DAY);
  return {
    authorization: `Bearer ${tok}`,
    'content-type': 'application/json',
  };
}
const jsonInit = (headers, body) => ({
  method: 'POST', headers, body: JSON.stringify(body),
});
const bodyOf = async (res) => ({ status: res.status, body: await res.json() });
const callTrade = (env, path, init) => handlePhase4TradeRoute(
  new Request(`https://api.invalid${path}`, init), env,
  new URL(`https://api.invalid${path}`));
const callOffers = (env, path, init) => handlePhase4OffersRoute(
  new Request(`https://api.invalid${path}`, init), env,
  new URL(`https://api.invalid${path}`));
const statusOf = (db, table, id) =>
  db.prepare(`SELECT status FROM ${table} WHERE id = ?`).get(id).status;

test('expired bundle no longer blocks a fresh bundle on the same set',
  async () => {
    const db = makeDb(); const env = makeEnv(db);
    const buyer = await auth('buyer-eg');
    const first = await bodyOf(await callTrade(env, '/api/bundle-offers',
      jsonInit(buyer, {
        listing_ids: ['lst-eg-1', 'lst-eg-2'], discount_percent: 10,
      })));
    assert.equal(first.status, 201, JSON.stringify(first.body));
    // Live pending still blocks.
    assert.equal((await bodyOf(await callTrade(env, '/api/bundle-offers',
      jsonInit(buyer, {
        listing_ids: ['lst-eg-1', 'lst-eg-2'], discount_percent: 15,
      })))).status, 409);
    // Past expiry, untouched by list/respond: fresh create succeeds
    // and the stale row reads expired.
    db.prepare('UPDATE bundle_offers SET expires_at = ? WHERE id = ?')
      .run(Date.now() - 1000, first.body.id);
    const fresh = await bodyOf(await callTrade(env, '/api/bundle-offers',
      jsonInit(buyer, {
        listing_ids: ['lst-eg-1', 'lst-eg-2'], discount_percent: 15,
      })));
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    assert.notEqual(fresh.body.id, first.body.id);
    assert.equal(statusOf(db, 'bundle_offers', first.body.id), 'expired');
  });

test('expired pending deal no longer blocks a fresh confirmation',
  async () => {
    const db = makeDb(); const env = makeEnv(db);
    const seller = await auth('seller-eg');
    const first = await bodyOf(await callOffers(
      env, '/api/listings/lst-eg-1/deal-confirmation',
      jsonInit(seller, {
        counterparty_id: 'buyer-eg', final_price: 470000,
        client_deal_id: 'deal-779-a',
      })));
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.status, 'pending');
    // Live pending still blocks.
    assert.equal((await bodyOf(await callOffers(
      env, '/api/listings/lst-eg-1/deal-confirmation',
      jsonInit(seller, {
        counterparty_id: 'buyer-eg', final_price: 460000,
        client_deal_id: 'deal-779-b',
      })))).status, 409);
    db.prepare('UPDATE deal_confirmations SET expires_at = ? WHERE id = ?')
      .run(Date.now() - 1000, first.body.id);
    const fresh = await bodyOf(await callOffers(
      env, '/api/listings/lst-eg-1/deal-confirmation',
      jsonInit(seller, {
        counterparty_id: 'buyer-eg', final_price: 460000,
        client_deal_id: 'deal-779-c',
      })));
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
    assert.equal(fresh.body.status, 'pending');
    assert.notEqual(fresh.body.id, first.body.id);
    assert.equal(
      statusOf(db, 'deal_confirmations', first.body.id), 'expired');
  });

test('expired seller offer no longer swallows a fresh send', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const seller = await auth('seller-eg');
  const now = Date.now();
  // Stale pending offer to the only interested user, sent 8 days ago
  // (past the 7-day cooldown) and expired 1 day ago, never listed.
  db.prepare(
    'INSERT INTO seller_offers (id, country_code, listing_id, ' +
    'listing_title, seller_id, buyer_id, amount_minor, ' +
    'asking_price_minor, discount_percent, currency_code, message, ' +
    "status, source, history_json, expires_at, created_at, updated_at) " +
    "VALUES ('so-stale', 'EG', 'lst-eg-1', 'عربية للبيع', 'seller-eg', " +
    "'buyer-eg2', 45000000, 50000000, 10, 'EGP', '', 'pending', " +
    "'interested', '[]', ?, ?, ?)",
  ).run(now - DAY, now - 8 * DAY, now - 8 * DAY);
  const sent = await bodyOf(await callOffers(
    env, '/api/listings/lst-eg-1/offer-to-interested',
    jsonInit(seller, { discount_percent: 10 })));
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.recipients, 1);
  assert.equal(statusOf(db, 'seller_offers', 'so-stale'), 'expired');
  const fresh = db.prepare(
    "SELECT status FROM seller_offers WHERE listing_id = 'lst-eg-1' " +
    "AND buyer_id = 'buyer-eg2' AND id <> 'so-stale'").get();
  assert.equal(fresh.status, 'pending');
});
