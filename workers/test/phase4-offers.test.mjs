// Phase 4 group A gate tests: offers/haggle, viewings, deals/receipts/
// stories (33 routes). Real SQLite + real migrations 0001->0014 + D1
// shim. Adversarial EG+SA isolation, guest 401, client-id dedupe,
// hidden haggle floor, earned-coin stake lifecycle, blind ratings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handlePhase4OffersRoute, PHASE4_OFFERS_ROUTE_COUNT,
} from '../src/phase4-offers.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase4-offers-offers';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

function d1Shim(db) {
  const wrapStmt = (sql) => {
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
      _sql: sql, _values: values,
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

// Real sessions only (main #337): sid claim backed by a live
// sessions row, exactly like login; ghost users fail closed.
let currentDb = null;
async function mintSession(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok),
      await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user: no session row, auth must fail closed */ }
  return tok;
}
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const jsonInit = (headers, body, method = 'POST') => ({
  method, headers, body: JSON.stringify(body),
});
const call = (env, path, init) =>
  handlePhase4OffersRoute(req(path, init), env, new URL(`https://api.invalid${path}`));
const bodyOf = async (res) => {
  assert.notEqual(res, null, 'route must be handled by this dispatcher');
  return { status: res.status, body: await res.json() };
};

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql', '0012_gap_review.sql', '0026_locations_completeness.sql', '0013_phase3_media.sql',
    '0014_phase4_chat_auctions_calls.sql',
    '0015_phase4_offers_viewings_deals.sql',
    // Offers notify via the unified Phase 6 path (inbox + push),
    // which needs the 0021 notification tables.
    '0021_phase6_notifications.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc] of [['cat-eg', 'EG'], ['cat-sa', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, 'cars', 'سيارات', now, now);
  }
  for (const [id, cc, slug] of [['city-cairo', 'EG', 'cairo'], ['city-riyadh', 'SA', 'riyadh']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  const users = [
    ['seller-eg', 'EG'], ['buyer-eg', 'EG'], ['buyer-eg2', 'EG'],
    ['seller-sa', 'SA'], ['buyer-sa', 'SA'],
  ];
  users.forEach(([id, cc], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`, `+20100000040${i}`, now, now, now);
  });
  const listing = (id, cc, seller, cat, city, currency, attrs = '{}') => {
    ins(
      'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
      'description,title_norm,desc_norm,price_minor,currency_code,price_type,status,' +
      'attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, cc, seller, cat, city, id, `سيارة ${id}`, 'وصف', normalizeArabic(id), 'وصف',
      50000000, currency, 'negotiable', 'active', attrs, now, now,
      now + 86400_000, now, now,
    );
  };
  for (const n of [1, 2, 3, 4, 5, 6]) {
    listing(`lst-eg-${n}`, 'EG', 'seller-eg', 'cat-eg', 'city-cairo', 'EGP');
  }
  listing('lst-sa-1', 'SA', 'seller-sa', 'cat-sa', 'city-riyadh', 'SAR');
  // Earned coins for stake tests (never money).
  for (const [id, user] of [['coin-1', 'buyer-eg'], ['coin-2', 'seller-eg']]) {
    ins('INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?)',
      id, user, 'EG', 100, 100, 'welcome_bonus', `welcome:${user}`, now);
  }
  ins('INSERT INTO favorites (user_id,listing_id,country_code,created_at) VALUES (?,?,?,?)',
    'buyer-eg2', 'lst-eg-1', 'EG', now);
  ins('INSERT INTO follows (follower_id,target_type,target_id,country_code,created_at) VALUES (?,?,?,?,?)',
    'buyer-eg2', 'seller', 'seller-eg', 'EG', now);
  return db;
}
const makeEnv = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});
const balance = (db, user) => db.prepare(
  'SELECT COALESCE(SUM(delta),0) AS b FROM coins_ledger WHERE user_id = ?',
).get(user).b;

test('dispatcher owns exactly 36 routes, passes through neighbours', async () => {
  assert.equal(PHASE4_OFFERS_ROUTE_COUNT, 36);
  const env = makeEnv(makeDb());
  for (const path of ['/api/inspections/mine', '/api/chat/send',
    '/api/ai/assistant', '/api/seller/bundle-preset']) {
    assert.equal(await call(env, path, { method: 'GET' }), null, path);
  }
  const wrong = await bodyOf(await call(env, '/api/offers/mine',
    jsonInit({ 'content-type': 'application/json' }, {})));
  assert.equal(wrong.status, 405);
});

test('guest 401 on private routes; country switch 409; cross-country 404', async () => {
  const env = makeEnv(makeDb());
  const guest = await bodyOf(await call(env, '/api/offers/mine', { method: 'GET' }));
  assert.equal(guest.status, 401);
  assert.equal(guest.body.code, 'auth_required');
  const guestDeal = await bodyOf(await call(env, '/api/deal-stories', { method: 'GET' }));
  assert.equal(guestDeal.status, 401);
  const buyer = await auth('buyer-eg', 'EG');
  const switched = await bodyOf(await call(env, '/api/offers/mine?country_code=SA',
    { method: 'GET', headers: buyer }));
  assert.equal(switched.status, 409);
  assert.equal(switched.body.code, 'country_switch_required');
  // EG buyer cannot offer on the SA listing, nor see its haggle rule.
  const cross = await bodyOf(await call(env, '/api/listings/lst-sa-1/offers',
    jsonInit(buyer, { amount: 1000 })));
  assert.equal(cross.status, 404);
  const crossRule = await bodyOf(await call(env, '/api/listings/lst-sa-1/haggle-rule',
    { method: 'GET', headers: buyer }));
  assert.equal(crossRule.status, 404);
});

test('offers: haggle auto-counter hides floor, dedupe, accept, lists', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const seller = await auth('seller-eg', 'EG');
  const buyer = await auth('buyer-eg', 'EG');
  const rule = await bodyOf(await call(env, '/api/listings/lst-eg-1/haggle-rule',
    jsonInit(seller, { max_discount_pct: 20 }, 'PUT')));
  assert.equal(rule.status, 200);
  assert.equal(rule.body.floor_price, 400000);
  const buyerView = await bodyOf(await call(env, '/api/listings/lst-eg-1/haggle-rule',
    { method: 'GET', headers: buyer }));
  assert.equal(buyerView.body.enabled, true);
  assert.equal('floor_price' in buyerView.body, false);
  assert.equal('max_discount_pct' in buyerView.body, false);

  const offer = await bodyOf(await call(env, '/api/listings/lst-eg-1/offers',
    jsonInit(buyer, { amount: 300000, message: 'نهائي؟', client_offer_id: 'offer-0001' })));
  assert.equal(offer.status, 200);
  assert.equal(offer.body.status, 'countered');
  assert.equal(offer.body.haggle.outcome, 'counter');
  assert.equal(offer.body.counter_amount, 400000);
  assert.equal(JSON.stringify(offer.body).includes('floor'), false);
  // Replay same client id + payload; conflict on different amount.
  const replay = await bodyOf(await call(env, '/api/listings/lst-eg-1/offers',
    jsonInit(buyer, { amount: 300000, message: 'نهائي؟', client_offer_id: 'offer-0001' })));
  assert.equal(replay.body.idempotent_replay, true);
  assert.equal(replay.body.id, offer.body.id);
  const conflict = await bodyOf(await call(env, '/api/listings/lst-eg-1/offers',
    jsonInit(buyer, { amount: 310000, client_offer_id: 'offer-0001' })));
  assert.equal(conflict.status, 409);
  // Seller cannot decide the counter; buyer accepts.
  const sellerDecide = await bodyOf(await call(env,
    `/api/listing-offers/${offer.body.id}`,
    jsonInit(seller, { action: 'accept' }, 'PATCH')));
  assert.equal(sellerDecide.status, 403);
  const accepted = await bodyOf(await call(env,
    `/api/listing-offers/${offer.body.id}`,
    jsonInit(buyer, { action: 'accept', client_action_id: 'action-001' }, 'PATCH')));
  assert.equal(accepted.body.status, 'accepted');
  assert.equal(accepted.body.accepted_amount, 400000);
  const acceptedReplay = await bodyOf(await call(env,
    `/api/listing-offers/${offer.body.id}`,
    jsonInit(buyer, { action: 'accept', client_action_id: 'action-001' }, 'PATCH')));
  assert.equal(acceptedReplay.body.idempotent_replay, true);
  // SA user cannot see/decide the EG offer.
  const sa = await auth('buyer-sa', 'SA');
  const cross = await bodyOf(await call(env, `/api/listing-offers/${offer.body.id}`,
    jsonInit(sa, { action: 'reject' }, 'PATCH')));
  assert.equal(cross.status, 404);
  const mine = await bodyOf(await call(env, '/api/offers/mine?role=buyer',
    { method: 'GET', headers: buyer }));
  assert.equal(mine.body.length, 1);
  assert.equal(mine.body[0].listing.id, 'lst-eg-1');
  const onListing = await bodyOf(await call(env, '/api/listings/lst-eg-1/offers',
    { method: 'GET', headers: seller }));
  assert.equal(onListing.body.length, 1);
  const notOwner = await bodyOf(await call(env, '/api/listings/lst-eg-1/offers',
    { method: 'GET', headers: buyer }));
  assert.equal(notOwner.status, 404);
  // Delete rule.
  const del = await bodyOf(await call(env, '/api/listings/lst-eg-1/haggle-rule',
    { method: 'DELETE', headers: seller }));
  assert.equal(del.body.enabled, false);
});

test('offers: plain pending -> seller counter -> buyer reject; own listing 400', async () => {
  const env = makeEnv(makeDb());
  const seller = await auth('seller-eg', 'EG');
  const buyer = await auth('buyer-eg', 'EG');
  const own = await bodyOf(await call(env, '/api/listings/lst-eg-2/offers',
    jsonInit(seller, { amount: 1000 })));
  assert.equal(own.status, 400);
  const offer = await bodyOf(await call(env, '/api/listings/lst-eg-2/offers',
    jsonInit(buyer, { amount: 450000 })));
  assert.equal(offer.body.status, 'pending');
  // Revise pending instead of a second row.
  const revised = await bodyOf(await call(env, '/api/listings/lst-eg-2/offers',
    jsonInit(buyer, { amount: 460000 })));
  assert.equal(revised.body.id, offer.body.id);
  assert.equal(revised.body.amount, 460000);
  const counter = await bodyOf(await call(env, `/api/listing-offers/${offer.body.id}`,
    jsonInit(seller, { action: 'counter', counter_amount: 480000 }, 'PATCH')));
  assert.equal(counter.body.status, 'countered');
  const rejected = await bodyOf(await call(env, `/api/listing-offers/${offer.body.id}`,
    jsonInit(buyer, { action: 'reject' }, 'PATCH')));
  assert.equal(rejected.body.status, 'rejected');
});

test('offer-to-interested + follower-offer notify same-country users only', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const seller = await auth('seller-eg', 'EG');
  const sent = await bodyOf(await call(env, '/api/listings/lst-eg-1/offer-to-interested',
    jsonInit(seller, { discount_percent: 10, message: 'خصم خاص' })));
  assert.equal(sent.status, 200);
  assert.equal(sent.body.amount, 450000);
  assert.equal(sent.body.recipients, 1); // buyer-eg2 favorited it
  const again = await bodyOf(await call(env, '/api/listings/lst-eg-1/offer-to-interested',
    jsonInit(seller, { discount_percent: 12 })));
  assert.equal(again.status, 429); // 7-day cooldown
  const follower = await bodyOf(await call(env, '/api/listings/lst-eg-1/follower-offer',
    jsonInit(seller, { discount_pct: 10, hours: 24, client_offer_id: 'follower-01' })));
  assert.equal(follower.body.followers_notified, 1);
  const replay = await bodyOf(await call(env, '/api/listings/lst-eg-1/follower-offer',
    jsonInit(seller, { discount_pct: 10, hours: 24, client_offer_id: 'follower-01' })));
  assert.equal(replay.body.idempotent_replay, true);
  const notes = db.prepare(
    "SELECT COUNT(*) AS n FROM notifications WHERE user_id = 'buyer-eg2'",
  ).get().n;
  assert.equal(notes, 2);
});

test('viewings: propose/respond/stake/check-in mutual refund', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const seller = await auth('seller-eg', 'EG');
  const buyer = await auth('buyer-eg', 'EG');
  const proposedAt = Date.now() + 2 * 3600_000;
  const viewing = await bodyOf(await call(env, '/api/viewings',
    jsonInit(buyer, {
      listing_id: 'lst-eg-1', proposed_at: new Date(proposedAt).toISOString(),
      place_name: 'مول مصر، البوابة الرئيسية', client_viewing_id: 'viewing-001',
    })));
  assert.equal(viewing.status, 200, JSON.stringify(viewing.body));
  assert.equal(viewing.body.status, 'proposed');
  const replay = await bodyOf(await call(env, '/api/viewings',
    jsonInit(buyer, {
      listing_id: 'lst-eg-1', proposed_at: proposedAt,
      place_name: 'مول مصر، البوابة الرئيسية', client_viewing_id: 'viewing-001',
    })));
  assert.equal(replay.body.idempotent_replay, true);
  // Proposer cannot respond; seller accepts.
  const self = await bodyOf(await call(env, `/api/viewings/${viewing.body.id}/respond`,
    jsonInit(buyer, { action: 'accept' })));
  assert.equal(self.status, 409);
  const accepted = await bodyOf(await call(env, `/api/viewings/${viewing.body.id}/respond`,
    jsonInit(seller, { action: 'accept' })));
  assert.equal(accepted.body.status, 'accepted');
  // Both stake the same earned-coin tier.
  const stakeBuyer = await bodyOf(await call(env, `/api/viewings/${viewing.body.id}/stake`,
    jsonInit(buyer, { tier: 10 })));
  assert.equal(stakeBuyer.status, 200, JSON.stringify(stakeBuyer.body));
  assert.equal(stakeBuyer.body.stake.balance, 90);
  const buyerCode = stakeBuyer.body.stake.my_checkin_code;
  assert.match(buyerCode, /^\d{6}$/);
  const mismatch = await bodyOf(await call(env, `/api/viewings/${viewing.body.id}/stake`,
    jsonInit(seller, { tier: 20 })));
  assert.equal(mismatch.status, 422);
  const stakeSeller = await bodyOf(await call(env, `/api/viewings/${viewing.body.id}/stake`,
    jsonInit(seller, { tier: 10 })));
  assert.equal(stakeSeller.status, 200);
  const sellerCode = stakeSeller.body.stake.my_checkin_code;
  const regen = await bodyOf(await call(env, `/api/viewings/${viewing.body.id}/stake/code`,
    jsonInit(seller, {})));
  assert.match(regen.body.my_checkin_code, /^\d{6}$/);
  // Move appointment into the check-in window; buyer enters seller code.
  db.prepare('UPDATE viewing_appointments SET proposed_at = ? WHERE id = ?')
    .run(Date.now() + 5 * 60_000, viewing.body.id);
  const wrong = await bodyOf(await call(env, `/api/viewings/${viewing.body.id}/check-in`,
    jsonInit(buyer, { code: sellerCode === '000000' ? '111111' : '000000' })));
  assert.equal(wrong.status, 422); // regenerated code invalidated the old one
  const checked = await bodyOf(await call(env, `/api/viewings/${viewing.body.id}/check-in`,
    jsonInit(buyer, { code: regen.body.my_checkin_code })));
  assert.equal(checked.status, 200, JSON.stringify(checked.body));
  assert.equal(checked.body.stake.status, 'settled');
  assert.equal(balance(db, 'buyer-eg'), 100); // refunded in full
  assert.equal(balance(db, 'seller-eg'), 100);
  const mine = await bodyOf(await call(env, '/api/viewings/mine',
    { method: 'GET', headers: buyer }));
  assert.equal(mine.body.items.length, 1);
  const one = await bodyOf(await call(env, `/api/viewings/${viewing.body.id}`,
    { method: 'GET', headers: seller }));
  assert.equal(one.body.id, viewing.body.id);
  const sa = await auth('buyer-sa', 'SA');
  const cross = await bodyOf(await call(env, `/api/viewings/${viewing.body.id}`,
    { method: 'GET', headers: sa }));
  assert.equal(cross.status, 404);
});

test('viewings: cancel refunds stake; no-show + dispute + pool burn', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const seller = await auth('seller-eg', 'EG');
  const buyer = await auth('buyer-eg', 'EG');
  const mk = async (listing) => {
    const v = await bodyOf(await call(env, '/api/viewings', jsonInit(buyer, {
      listing_id: listing, proposed_at: Date.now() + 3 * 3600_000,
      place_name: 'محطة مترو المعادي',
    })));
    assert.equal(v.status, 200, JSON.stringify(v.body));
    await call(env, `/api/viewings/${v.body.id}/respond`,
      jsonInit(seller, { action: 'accept' }));
    return v.body.id;
  };
  const cancelId = await mk('lst-eg-3');
  await call(env, `/api/viewings/${cancelId}/stake`, jsonInit(buyer, { tier: 5 }));
  assert.equal(balance(db, 'buyer-eg'), 95);
  const cancelled = await bodyOf(await call(env, `/api/viewings/${cancelId}/cancel`,
    jsonInit(buyer, {})));
  assert.equal(cancelled.body.status, 'cancelled');
  assert.equal(balance(db, 'buyer-eg'), 100);

  const noShowId = await mk('lst-eg-4');
  await call(env, `/api/viewings/${noShowId}/stake`, jsonInit(buyer, { tier: 5 }));
  await call(env, `/api/viewings/${noShowId}/stake`, jsonInit(seller, { tier: 5 }));
  // Appointment + grace pass with nobody checked in.
  db.prepare('UPDATE viewing_appointments SET proposed_at = ? WHERE id = ?')
    .run(Date.now() - 2 * 3600_000, noShowId);
  const settled = await bodyOf(await call(env, `/api/viewings/${noShowId}`,
    { method: 'GET', headers: buyer }));
  assert.equal(settled.body.stake.status, 'pending_settlement');
  assert.equal(settled.body.stake.mine.status, 'pending_burn');
  const report = await bodyOf(await call(env, `/api/viewings/${noShowId}/report-no-show`,
    jsonInit(buyer, { note: 'لم يحضر' })));
  assert.equal(report.body.status, 'no_show_reported');
  const dispute = await bodyOf(await call(env, `/api/viewings/${noShowId}/stake/dispute`,
    jsonInit(buyer, { reason: 'كنت موجودًا عند البوابة' })));
  assert.equal(dispute.body.stake.status, 'disputed');
  // Dispute window closes: undisputed seller stake burns to the pool,
  // buyer stake stays frozen for the Phase 5 admin decision.
  db.prepare('UPDATE viewing_appointments SET stake_dispute_until = ? WHERE id = ?')
    .run(Date.now() - 1000, noShowId);
  await call(env, `/api/viewings/${noShowId}`, { method: 'GET', headers: buyer });
  const pool = db.prepare(
    "SELECT burned_total FROM coins_community_pool WHERE country_code = 'EG'",
  ).get();
  assert.equal(pool.burned_total, 5);
  assert.equal(balance(db, 'seller-eg'), 95); // burned, not paid to buyer
  assert.equal(balance(db, 'buyer-eg'), 95); // still held pending admin
  const complete = await bodyOf(await call(env, `/api/viewings/${noShowId}/complete`,
    jsonInit(seller, {})));
  assert.equal(complete.status, 409); // no_show_reported is terminal here
});

test('deals: confirm same price, delivery PIN, blind ratings, story', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const seller = await auth('seller-eg', 'EG');
  const buyer = await auth('buyer-eg', 'EG');
  const deal = await bodyOf(await call(env, '/api/listings/lst-eg-2/deal-confirmation',
    jsonInit(seller, {
      counterparty_id: 'buyer-eg', final_price: 470000,
      consent_public: true, client_deal_id: 'deal-00001',
    })));
  assert.equal(deal.status, 200, JSON.stringify(deal.body));
  assert.equal(deal.body.status, 'pending');
  const replay = await bodyOf(await call(env, '/api/listings/lst-eg-2/deal-confirmation',
    jsonInit(seller, {
      counterparty_id: 'buyer-eg', final_price: 470000, client_deal_id: 'deal-00001',
    })));
  assert.equal(replay.body.idempotent_replay, true);
  // Initiator cannot confirm own deal; wrong price rejected.
  const self = await bodyOf(await call(env,
    `/api/deal-confirmations/${deal.body.id}/respond`,
    jsonInit(seller, { action: 'confirm', final_price: 470000 })));
  assert.equal(self.status, 403);
  const wrongPrice = await bodyOf(await call(env,
    `/api/deal-confirmations/${deal.body.id}/respond`,
    jsonInit(buyer, { action: 'confirm', final_price: 460000 })));
  assert.equal(wrongPrice.status, 422);
  const confirmed = await bodyOf(await call(env,
    `/api/deal-confirmations/${deal.body.id}/respond`,
    jsonInit(buyer, { action: 'confirm', final_price: 470000, consent_public: true })));
  assert.equal(confirmed.body.status, 'confirmed');
  assert.equal(confirmed.body.public_display, true);
  assert.equal(db.prepare("SELECT status FROM listings WHERE id = 'lst-eg-2'").get().status,
    'sold');
  const mine = await bodyOf(await call(env, '/api/deal-confirmations/mine',
    { method: 'GET', headers: buyer }));
  assert.equal(mine.body.items.length, 1);
  // Delivery PIN: seller mints, buyer confirms.
  const pin = await bodyOf(await call(env,
    `/api/deal-confirmations/${deal.body.id}/delivery-pin`, jsonInit(seller, {})));
  assert.match(pin.body.pin, /^\d{6}$/);
  const selfConfirm = await bodyOf(await call(env,
    `/api/deal-confirmations/${deal.body.id}/delivery-confirm`,
    jsonInit(seller, { pin: pin.body.pin })));
  assert.equal(selfConfirm.status, 403);
  const delivered = await bodyOf(await call(env,
    `/api/deal-confirmations/${deal.body.id}/delivery-confirm`,
    jsonInit(buyer, { pin: pin.body.pin })));
  assert.equal(delivered.body.delivered, true);
  // Blind ratings: hidden until both submit, then revealed + published.
  const r1 = await bodyOf(await call(env,
    `/api/deal-confirmations/${deal.body.id}/blind-rating`,
    jsonInit(buyer, { stars: 5, comment: 'بائع محترم', would_deal_again: true })));
  assert.equal(r1.body.status, 'hidden');
  assert.equal(r1.body.revealed_now, false);
  const awaiting = await bodyOf(await call(env, '/api/deal-ratings/mine',
    { method: 'GET', headers: seller }));
  assert.equal(awaiting.body.awaiting_my_rating.length, 1);
  assert.equal('stars' in (awaiting.body.items[0] ?? {}), false);
  const r2 = await bodyOf(await call(env,
    `/api/deal-confirmations/${deal.body.id}/blind-rating`,
    jsonInit(seller, { stars: 4, comment: 'مشتري جاد' })));
  assert.equal(r2.body.revealed_now, true);
  assert.equal(r2.body.status, 'revealed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM seller_ratings').get().n, 1);
  const dup = await bodyOf(await call(env,
    `/api/deal-confirmations/${deal.body.id}/blind-rating`,
    jsonInit(buyer, { stars: 1 })));
  assert.equal(dup.status, 409);
  // Story: both consented already, anonymised.
  const story = await bodyOf(await call(env,
    `/api/deal-confirmations/${deal.body.id}/story`,
    jsonInit(buyer, { note: 'اشتريتها بعد معاينة', consent_public: true })));
  assert.equal(story.body.published, true);
  assert.equal(story.body.story.anonymised, true);
  assert.equal('seller_id' in story.body.story, false);
  const stories = await bodyOf(await call(env, '/api/deal-stories',
    { method: 'GET', headers: buyer }));
  assert.equal(stories.body.items.length, 1);
  const sa = await auth('buyer-sa', 'SA');
  const saStories = await bodyOf(await call(env, '/api/deal-stories',
    { method: 'GET', headers: sa }));
  assert.equal(saStories.body.items.length, 0); // total isolation
});

test('receipts: code confirm feeds sold price; cancel; cross-country 404', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const seller = await auth('seller-eg', 'EG');
  const buyer = await auth('buyer-eg', 'EG');
  const receipt = await bodyOf(await call(env, '/api/listings/lst-eg-5/deal-receipt',
    jsonInit(buyer, {
      counterparty_id: 'seller-eg', final_price: 480000, condition: 'good',
      consent_public: true, client_receipt_id: 'receipt-001',
    })));
  assert.equal(receipt.status, 200, JSON.stringify(receipt.body));
  assert.match(receipt.body.code, /^[A-Z2-9]{8}$/);
  assert.ok(receipt.body.qr_payload.includes(receipt.body.code));
  const replay = await bodyOf(await call(env, '/api/listings/lst-eg-5/deal-receipt',
    jsonInit(buyer, {
      counterparty_id: 'seller-eg', final_price: 480000, condition: 'good',
      client_receipt_id: 'receipt-001',
    })));
  assert.equal(replay.body.idempotent_replay, true);
  assert.equal('code' in replay.body, false); // never re-served
  const wrongCode = await bodyOf(await call(env,
    `/api/deal-receipts/${receipt.body.id}/confirm`,
    jsonInit(seller, { code: 'ZZZZZZZZ', final_price: 480000, condition: 'good' })));
  assert.equal(wrongCode.status, 422);
  const buyerConfirm = await bodyOf(await call(env,
    `/api/deal-receipts/${receipt.body.id}/confirm`,
    jsonInit(buyer, { final_price: 480000, condition: 'good', consent_public: true })));
  assert.equal(buyerConfirm.body.status, 'pending');
  const sellerConfirm = await bodyOf(await call(env,
    `/api/deal-receipts/${receipt.body.id}/confirm`,
    jsonInit(seller, {
      code: receipt.body.code, final_price: 480000, condition: 'good',
      consent_public: true,
    })));
  assert.equal(sellerConfirm.body.status, 'confirmed');
  assert.ok(sellerConfirm.body.deal_confirmation_id);
  assert.equal(db.prepare("SELECT status FROM listings WHERE id = 'lst-eg-5'").get().status,
    'sold');
  const mine = await bodyOf(await call(env, '/api/deal-receipts/mine',
    { method: 'GET', headers: seller }));
  assert.equal(mine.body.items.length, 1);
  // Cancel path on another listing.
  const receipt2 = await bodyOf(await call(env, '/api/listings/lst-eg-6/deal-receipt',
    jsonInit(seller, {
      counterparty_id: 'buyer-eg', final_price: 490000, condition: 'excellent',
    })));
  const cancelled = await bodyOf(await call(env,
    `/api/deal-receipts/${receipt2.body.id}/cancel`, jsonInit(buyer, {})));
  assert.equal(cancelled.body.status, 'cancelled');
  const sa = await auth('seller-sa', 'SA');
  const cross = await bodyOf(await call(env,
    `/api/deal-receipts/${receipt.body.id}/cancel`, jsonInit(sa, {})));
  assert.equal(cross.status, 404);
});

test('migration triggers reject cross-country rows directly', () => {
  const db = makeDb();
  const now = Date.now();
  assert.throws(() => db.prepare(
    'INSERT INTO listing_offers (id,country_code,listing_id,seller_id,buyer_id,' +
    'amount_minor,original_amount_minor,currency_code,expires_at,created_at,updated_at) ' +
    "VALUES ('x1','EG','lst-sa-1','seller-sa','buyer-eg',100,100,'SAR',?,?,?)",
  ).run(now, now, now), /country_isolation/);
  assert.throws(() => db.prepare(
    'INSERT INTO viewing_appointments (id,country_code,listing_id,buyer_id,seller_id,' +
    'proposer_id,proposed_at,place_name,created_at,updated_at) ' +
    "VALUES ('x2','SA','lst-eg-1','buyer-sa','seller-eg','buyer-sa',?,'مكان عام',?,?)",
  ).run(now, now, now), /country_isolation/);
  // Coins ledger rebuild kept rows + accepts stake reasons only via handler keys.
  assert.equal(balance(db, 'buyer-eg'), 100);
  const integrity = db.prepare('PRAGMA integrity_check').get();
  assert.equal(Object.values(integrity)[0], 'ok');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('safety-tips + stake-config: legacy payloads, auth, country switch', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const guest = await bodyOf(await call(env, '/api/viewings/safety-tips',
    { method: 'GET' }));
  assert.equal(guest.status, 401);
  const buyer = await auth('buyer-eg', 'EG');
  const tips = await bodyOf(await call(env, '/api/viewings/safety-tips',
    { method: 'GET', headers: buyer }));
  assert.equal(tips.status, 200);
  assert.equal(tips.body.country_code, 'EG');
  assert.equal(tips.body.safety_url, '/safety');
  assert.equal(tips.body.tips.length, 10);
  assert.equal(tips.body.tips[0].code, 'meet_public_place');
  assert.ok(tips.body.tips.every((t) => t.code && t.text_ar));
  assert.equal(tips.body.notice.code, 'intermediary_safety_notice');
  assert.ok(tips.body.legal_ar.length > 50 && tips.body.legal_en.length > 50);
  const switched = await bodyOf(await call(env,
    '/api/viewings/safety-tips?country_code=SA',
    { method: 'GET', headers: buyer }));
  assert.equal(switched.status, 409);
  const cfg = await bodyOf(await call(env, '/api/viewings/stake-config',
    { method: 'GET', headers: buyer }));
  assert.equal(cfg.status, 200);
  assert.deepEqual(cfg.body.tiers, [5, 10, 20]);
  assert.equal(cfg.body.checkin_early_minutes, 30);
  assert.equal(cfg.body.checkin_grace_minutes, 60);
  assert.equal(cfg.body.dispute_window_hours, 48);
  assert.equal(cfg.body.burn_destination, 'community_pool');
  assert.equal(cfg.body.community_pool_burned_total, 0);
  assert.equal(cfg.body.country_code, 'EG');
  assert.equal(cfg.body.balance, 100);
});

test('deals/today: public median deals, isolation, blocked, limit', async () => {
  const db = makeDb(); const env = makeEnv(db);
  const now = Date.now();
  // EG cars: prices 100k,100k,100k,50k (major) -> median 100k, 50k is a deal.
  db.prepare("UPDATE listings SET price_minor = 10000000 WHERE id IN ('lst-eg-1','lst-eg-2','lst-eg-3')").run();
  db.prepare("UPDATE listings SET price_minor = 5000000 WHERE id = 'lst-eg-4'").run();
  db.prepare("UPDATE listings SET status = 'paused' WHERE id IN ('lst-eg-5','lst-eg-6')").run();
  const guest = await bodyOf(await call(env,
    '/api/deals/today?country_code=EG', { method: 'GET' }));
  assert.equal(guest.status, 200);
  assert.equal(guest.body.length, 1);
  assert.equal(guest.body[0].id, 'lst-eg-4');
  assert.equal(guest.body[0].discount_pct, 50);
  assert.equal(guest.body[0].market_median, 100000);
  assert.equal(guest.body[0].savings, 50000);
  assert.equal('phone_e164' in guest.body[0], false);
  assert.equal('lat' in guest.body[0], false);
  // SA has one listing only: no median group, no deals, no EG leakage.
  const sa = await bodyOf(await call(env,
    '/api/deals/today?country_code=SA', { method: 'GET' }));
  assert.deepEqual(sa.body, []);
  const bad = await bodyOf(await call(env,
    '/api/deals/today?country_code=XX', { method: 'GET' }));
  assert.equal(bad.status, 400);
  const conflict = await bodyOf(await call(env,
    '/api/deals/today?country_code=EG&cc=SA', { method: 'GET' }));
  assert.equal(conflict.status, 400);
  // Blocked seller disappears for the signed-in viewer only.
  db.prepare('INSERT INTO blocks VALUES (?,?,?,?,?)')
    .run('buyer-eg', 'seller-eg', 'EG', null, now);
  const buyer = await auth('buyer-eg', 'EG');
  const blocked = await bodyOf(await call(env,
    '/api/deals/today?country_code=EG', { method: 'GET', headers: buyer }));
  assert.deepEqual(blocked.body, []);
  const badCreds = await bodyOf(await call(env, '/api/deals/today',
    { method: 'GET', headers: { authorization: 'Bearer <redacted>' } }));
  assert.equal(badCreds.status, 401);
  const wrong = await bodyOf(await call(env, '/api/deals/today',
    jsonInit({ 'content-type': 'application/json' }, {})));
  assert.equal(wrong.status, 405);
});

test('index wiring: offers/trade/assist before listings, one owner each', async () => {
  const { handleRequest } = await import('../src/index.ts');
  const env = makeEnv(makeDb());
  const hit = (path, init) => handleRequest(req(path, init), env);
  // Public deals/today reaches group A (not guest gate / 404).
  assert.equal((await hit('/api/deals/today?country_code=EG')).status, 200);
  // Private A/B routes answer 401 auth_required, proving ownership
  // before listings (listings would 404 these sub-resources).
  for (const [path, init] of [
    ['/api/viewings/safety-tips', {}],
    ['/api/viewings/stake-config', {}],
    ['/api/listings/lst-eg-1/follower-offer',
      jsonInit({ 'content-type': 'application/json' }, {})],
    ['/api/listings/lst-eg-1/deal-receipt',
      jsonInit({ 'content-type': 'application/json' }, {})],
    ['/api/seller/bundle-preset',
      jsonInit({ 'content-type': 'application/json' }, {}, 'PUT')],
    ['/api/listings/lst-eg-1/inspection-template', {}],
  ]) {
    const res = await hit(path, init);
    assert.equal(res.status, 401, path);
    assert.equal((await res.json()).code, 'auth_required', path);
  }
  // AI reaches group C: honest 501, never invented output.
  const ai = await hit('/api/ai/assistant',
    jsonInit({ 'content-type': 'application/json' }, { message: 'hi' }));
  assert.equal(ai.status, 501);
  assert.equal((await ai.json()).code, 'provider_not_configured');
});
