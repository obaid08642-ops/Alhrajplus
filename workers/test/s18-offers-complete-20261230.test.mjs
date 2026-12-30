// S18 offers completion (2026-12-30): buyer withdraw, multi-round
// counter negotiation with a cap and monotonic bounds, accept =
// temporary reservation + real cv_ conversation + other open offers
// superseded and notified + no double accept, expiry notification
// (sweep + lazy, exactly once), amount-limit warnings. Two real
// accounts per journey, real SQLite, ALL real migrations in lexical
// order (0063 included), real routes. No payment/escrow anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handlePhase4OffersRoute, sweepOfferExpiry,
  MAX_OFFER_COUNTER_ROUNDS,
} from '../src/phase4-offers.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-s18-offers-complete';
let currentDb = null;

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
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
    'region-eg', 'EG', 'adm1', 'region', 'المنطقة', now, now);
  ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'city-eg', 'EG', 'region-eg', 'adm2', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const id of ['seller-eg', 'buyer-eg', 'buyer-eg2', 'buyer-eg3']) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000002${seq++}`, now, now);
  }
  // Asking price 500,000 major on every listing.
  for (const id of ['lst-1', 'lst-2', 'lst-3', 'lst-4', 'lst-5', 'lst-6']) {
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
      'description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,' +
      'published_at,expires_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, 'EG', 'seller-eg', 'cat-eg', 'city-eg', id, `سيارة ${id}`,
      'وصف كافٍ للإعلان هنا', normalizeArabic(`سيارة ${id}`),
      normalizeArabic('وصف'), 50000000, 'EGP', 'active', now, now,
      now + 86_400_000, now, now);
  }
  return db;
}

async function token(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}
const makeEnv = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});
async function call(db, path, tok, body = {}, method = 'POST') {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${tok}`,
    },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
  const res = await handlePhase4OffersRoute(
    req, makeEnv(db), new URL(req.url));
  assert.notEqual(res, null, `route not handled: ${path}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}
const offer = (db, tok, listing, amount, extra = {}) =>
  call(db, `/api/listings/${listing}/offers`, tok, { amount, ...extra });
const decide = (db, tok, id, body) =>
  call(db, `/api/listing-offers/${id}`, tok, body, 'PATCH');
const notes = (db, userId, status) => db.prepare(
  'SELECT deep_link, params_json FROM notifications WHERE user_id = ?',
).all(userId).map((r) => ({ ...r }))
  .filter((r) => JSON.parse(r.params_json).status === status);

test('accept: temporary reserve + cv_ conversation + supersede others + no double accept', async () => {
  const db = makeDb();
  const seller = await token('seller-eg');
  const buyer = await token('buyer-eg');
  const buyer2 = await token('buyer-eg2');
  const buyer3 = await token('buyer-eg3');
  const o1 = await offer(db, buyer, 'lst-1', 450000,
    { message: 'جاد في الشراء', client_offer_id: 's18-offer-1' });
  assert.equal(o1.status, 200);
  assert.equal(o1.json.message, 'جاد في الشراء');
  const o2 = await offer(db, buyer2, 'lst-1', 440000);
  assert.equal(o2.json.status, 'pending');

  const accepted = await decide(db, seller, o1.json.id,
    { action: 'accept', client_action_id: 's18-accept-1' });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.json.status, 'accepted');
  assert.equal(accepted.json.accepted_amount, 450000);
  assert.equal(accepted.json.superseded_count, 1);
  assert.ok(accepted.json.reserve_until > Date.now());
  assert.ok(accepted.json.reserve_until <= Date.now() + 49 * 3600_000);
  // The conversation id is exactly the cv_ id chat-routes derives
  // for (country, listing, buyer): the same thread chat opens.
  const expectedCv = `cv_${(await sha256Hex('EG:lst-1:buyer-eg')).slice(0, 32)}`;
  assert.equal(accepted.json.conversation_id, expectedCv);
  const convo = db.prepare(
    'SELECT * FROM conversations WHERE id = ?').get(expectedCv);
  assert.equal(convo.listing_id, 'lst-1');
  assert.equal(convo.dedupe_key, 'EG:lst-1:buyer-eg');
  const parts = db.prepare(
    'SELECT user_id, role FROM conversation_participants ' +
    'WHERE conversation_id = ? ORDER BY user_id').all(expectedCv)
    .map((r) => ({ ...r }));
  assert.deepEqual(parts, [
    { user_id: 'buyer-eg', role: 'buyer' },
    { user_id: 'seller-eg', role: 'seller' },
  ]);
  // Temporary hold row, offline only.
  const hold = db.prepare(
    'SELECT * FROM listing_reservations WHERE id = ?',
  ).get(accepted.json.reservation_id);
  assert.equal(hold.status, 'reserved');
  assert.equal(hold.buyer_id, 'buyer-eg');
  assert.equal(hold.expires_at, accepted.json.reserve_until);
  // The other buyer: closed as superseded and notified.
  const other = db.prepare(
    'SELECT status, closed_reason FROM listing_offers WHERE id = ?',
  ).get(o2.json.id);
  assert.equal(other.status, 'superseded');
  assert.equal(other.closed_reason, 'another_offer_accepted');
  assert.equal(notes(db, 'buyer-eg2', 'superseded').length, 1);
  // The accepted buyer is notified into the chat thread.
  const accNotes = notes(db, 'buyer-eg', 'accepted');
  assert.equal(accNotes.length, 1);
  assert.equal(accNotes[0].deep_link, `/chat?convo=${expectedCv}`);
  // No double accept: the superseded offer is closed, a fresh offer
  // from a third buyer is blocked by the live hold, and the DB
  // itself refuses a second live hold on the listing.
  const again = await decide(db, seller, o2.json.id, { action: 'accept' });
  assert.equal(again.status, 409);
  const ownFresh = await offer(db, buyer, 'lst-1', 460000);
  assert.equal(ownFresh.status, 409);
  assert.equal(ownFresh.json.code, 'listing_reserved_for_you');
  const fresh = await offer(db, buyer3, 'lst-1', 470000);
  assert.equal(fresh.status, 409);
  assert.equal(fresh.json.code, 'listing_reserved_for_other');
  assert.throws(() => db.prepare(
    'INSERT INTO listing_reservations (id,country_code,listing_id,buyer_id,' +
    'seller_id,hold_hours,status,expires_at,created_at,updated_at) ' +
    "VALUES ('res-x','EG','lst-1','buyer-eg3','seller-eg',48,'reserved',?,?,?)",
  ).run(Date.now() + 3600_000, Date.now(), Date.now()), /UNIQUE/);
  // Idempotent replay of the accept returns the same thread/hold.
  const replay = await decide(db, seller, o1.json.id,
    { action: 'accept', client_action_id: 's18-accept-1' });
  assert.equal(replay.json.idempotent_replay, true);
  assert.equal(replay.json.conversation_id, expectedCv);
});

test('reserve lapse frees the listing for a new offer and accept', async () => {
  const db = makeDb();
  const seller = await token('seller-eg');
  const buyer = await token('buyer-eg');
  const buyer2 = await token('buyer-eg2');
  const o1 = await offer(db, buyer, 'lst-2', 450000);
  const accepted = await decide(db, seller, o1.json.id, { action: 'accept' });
  assert.equal(accepted.status, 200);
  // Hold lapses (buyer never showed): listing frees up.
  db.prepare("UPDATE listing_reservations SET expires_at = ? WHERE id = ?")
    .run(Date.now() - 1000, accepted.json.reservation_id);
  const o2 = await offer(db, buyer2, 'lst-2', 460000);
  assert.equal(o2.status, 200);
  const accepted2 = await decide(db, seller, o2.json.id, { action: 'accept' });
  assert.equal(accepted2.status, 200);
  assert.equal(accepted2.json.status, 'accepted');
  const lapsed = db.prepare(
    'SELECT status FROM listing_reservations WHERE id = ?',
  ).get(accepted.json.reservation_id);
  assert.equal(lapsed.status, 'expired');
});

test('multi-round counters alternate, must converge, and stop at the cap', async () => {
  const db = makeDb();
  const seller = await token('seller-eg');
  const buyer = await token('buyer-eg');
  const o = await offer(db, buyer, 'lst-3', 400000);
  const id = o.json.id;
  assert.equal(o.json.awaiting, 'seller');
  // Bounds: seller cannot counter at/below the buyer or above asking.
  assert.equal((await decide(db, seller, id,
    { action: 'counter', counter_amount: 400000 })).status, 422);
  assert.equal((await decide(db, seller, id,
    { action: 'counter', counter_amount: 510000 })).status, 422);
  // Buyer cannot move on the seller's turn.
  assert.equal((await decide(db, buyer, id,
    { action: 'counter', counter_amount: 420000 })).status, 403);
  let r = await decide(db, seller, id,
    { action: 'counter', counter_amount: 480000 });
  assert.equal(r.json.status, 'countered');
  assert.equal(r.json.awaiting, 'buyer');
  assert.equal(r.json.counter_rounds, 1);
  // Bounds: buyer must beat own last and stay below seller's last.
  assert.equal((await decide(db, buyer, id,
    { action: 'counter', counter_amount: 400000 })).status, 422);
  assert.equal((await decide(db, buyer, id,
    { action: 'counter', counter_amount: 480000 })).status, 422);
  r = await decide(db, buyer, id,
    { action: 'counter', counter_amount: 430000 });
  assert.equal(r.json.status, 'pending');
  assert.equal(r.json.awaiting, 'seller');
  assert.equal(r.json.last_buyer_amount, 430000);
  assert.equal(r.json.last_seller_amount, 480000);
  // Keep alternating to the cap: 460/445/455 then cap reached.
  r = await decide(db, seller, id, { action: 'counter', counter_amount: 460000 });
  assert.equal(r.json.counter_rounds, 3);
  r = await decide(db, buyer, id, { action: 'counter', counter_amount: 445000 });
  assert.equal(r.json.counter_rounds, 4);
  r = await decide(db, seller, id, { action: 'counter', counter_amount: 455000 });
  assert.equal(r.json.counter_rounds, MAX_OFFER_COUNTER_ROUNDS);
  assert.equal(r.json.counter_rounds_remaining, 0);
  const over = await decide(db, buyer, id,
    { action: 'counter', counter_amount: 450000 });
  assert.equal(over.status, 409);
  assert.equal(over.json.code, 'counter_rounds_exhausted');
  // Accept still works at the cap, at the seller's last number.
  const accepted = await decide(db, buyer, id, { action: 'accept' });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.json.accepted_amount, 455000);
  assert.ok(accepted.json.conversation_id.startsWith('cv_'));
});

test('buyer withdraws pending and countered; seller cannot; reject still works', async () => {
  const db = makeDb();
  const seller = await token('seller-eg');
  const buyer = await token('buyer-eg');
  const o = await offer(db, buyer, 'lst-4', 450000);
  assert.equal((await decide(db, seller, o.json.id,
    { action: 'withdraw' })).status, 403);
  const w = await decide(db, buyer, o.json.id, { action: 'withdraw' });
  assert.equal(w.status, 200);
  assert.equal(w.json.status, 'withdrawn');
  assert.equal(w.json.closed_reason, 'withdrawn_by_buyer');
  assert.equal(notes(db, 'seller-eg', 'withdrawn').length, 1);
  assert.equal((await decide(db, seller, o.json.id,
    { action: 'accept' })).status, 409);
  // A fresh offer after withdraw, countered, then withdrawn.
  const o2 = await offer(db, buyer, 'lst-4', 440000);
  assert.equal(o2.status, 200);
  assert.notEqual(o2.json.id, o.json.id);
  await decide(db, seller, o2.json.id,
    { action: 'counter', counter_amount: 470000 });
  const w2 = await decide(db, buyer, o2.json.id, { action: 'withdraw' });
  assert.equal(w2.json.status, 'withdrawn');
  // Reject path unchanged.
  const o3 = await offer(db, buyer, 'lst-4', 430000);
  const rej = await decide(db, seller, o3.json.id, { action: 'reject' });
  assert.equal(rej.json.status, 'rejected');
});

test('expiry: sweep notifies both parties once; lazy expiry on decide too', async () => {
  const db = makeDb();
  const seller = await token('seller-eg');
  const buyer = await token('buyer-eg');
  const o = await offer(db, buyer, 'lst-5', 450000,
    { expires_in_hours: 1 });
  db.prepare('UPDATE listing_offers SET expires_at = ? WHERE id = ?')
    .run(Date.now() - 1000, o.json.id);
  const env = makeEnv(db);
  const swept = await sweepOfferExpiry(env, env.DB, Date.now());
  assert.equal(swept.expired, 1);
  assert.equal(notes(db, 'buyer-eg', 'expired').length, 1);
  assert.equal(notes(db, 'seller-eg', 'expired').length, 1);
  // Second sweep + a read: no duplicate notifications.
  assert.equal((await sweepOfferExpiry(env, env.DB, Date.now())).expired, 0);
  const mine = await call(db, '/api/offers/mine', buyer, {}, 'GET');
  assert.equal(mine.json[0].status, 'expired');
  assert.equal(notes(db, 'buyer-eg', 'expired').length, 1);
  // Lazy path: deciding an elapsed offer 409s and notifies once.
  const o2 = await offer(db, buyer, 'lst-5', 440000);
  assert.equal(o2.status, 200); // fresh offer after expiry works
  db.prepare('UPDATE listing_offers SET expires_at = ? WHERE id = ?')
    .run(Date.now() - 1000, o2.json.id);
  const late = await decide(db, seller, o2.json.id, { action: 'accept' });
  assert.equal(late.status, 409);
  assert.equal(late.json.code, 'offer_expired');
  assert.equal(notes(db, 'buyer-eg', 'expired').length, 2);
  assert.equal(notes(db, 'seller-eg', 'expired').length, 2);
});

test('amount limits: above asking / far below need confirm; >2x asking hard-rejected', async () => {
  const db = makeDb();
  const buyer = await token('buyer-eg');
  const above = await offer(db, buyer, 'lst-6', 550000);
  assert.equal(above.status, 422);
  assert.equal(above.json.code, 'offer_amount_confirmation_required');
  assert.deepEqual(above.json.amount_warnings, ['above_asking']);
  assert.equal(above.json.asking_amount, 500000);
  const confirmed = await offer(db, buyer, 'lst-6', 550000,
    { confirm_above_asking: true });
  assert.equal(confirmed.status, 200);
  assert.deepEqual(confirmed.json.amount_warnings, ['above_asking']);
  const tooHigh = await offer(db, buyer, 'lst-6', 1100000,
    { confirm_above_asking: true });
  assert.equal(tooHigh.status, 422);
  assert.equal(tooHigh.json.code, 'offer_amount_too_high');
  // Far below asking (<25%): warning + confirm, on a fresh listing.
  const db2 = makeDb();
  const buyer2 = await token('buyer-eg');
  const low = await offer(db2, buyer2, 'lst-6', 100000);
  assert.equal(low.status, 422);
  assert.deepEqual(low.json.amount_warnings, ['far_below_asking']);
  const lowOk = await offer(db2, buyer2, 'lst-6', 100000,
    { confirm_far_below_asking: true });
  assert.equal(lowOk.status, 200);
  assert.deepEqual(lowOk.json.amount_warnings, ['far_below_asking']);
});
