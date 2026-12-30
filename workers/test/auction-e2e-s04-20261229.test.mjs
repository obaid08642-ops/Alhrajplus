// S04 auctions end-to-end contract: publish creates the auction row
// atomically, list/detail/bids speak one contract with no raw bidder
// ids, two accounts bid/outbid/buy-now, cancel-before-bids, archive
// after end, relist, report, shill block, reputation outcome.
// Real SQLite + real migrations + real DO classes, no mocks of logic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { ChatDO, AuctionDO } from '../src/chat-do.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { normalizeArabic } from '../src/logic.mjs';
import { parseAuctionTerms } from '../src/auction-terms.mjs';

const KEY = 'test-signing-key-s04-auctions-e2e-suite';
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
function doNamespace(Klass, envRef) {
  const instances = new Map();
  return {
    instances,
    idFromName: (name) => name,
    get(name) {
      if (!instances.has(name)) {
        const storage = new Map(); const tags = new Map();
        const state = {
          storage: {
            get: async (k) => storage.get(k),
            put: async (k, v) => { storage.set(k, v); },
          },
          acceptWebSocket: (ws, t) => { tags.set(ws, t ?? []); },
          getWebSockets: () => [...tags.keys()],
          getTags: (ws) => tags.get(ws) ?? [],
        };
        instances.set(name, new Klass(state, envRef.env));
      }
      const instance = instances.get(name);
      return { fetch: (request) => instance.fetch(request) };
    },
  };
}

async function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'cars', 'سيارات', now, now);
  ins("INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES ('city-eg','EG','adm2','cairo','القاهرة',?,?)", now, now);
  const user = (id, name, email, phone, created = now - 86400_000) => ins(
    'INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,phone_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, 'EG', name, email, phone, now, now, created, now);
  user('seller-eg', 'بائع المزاد', 'seller@example.invalid', '+201000000101');
  user('buyer-eg', 'مشتري أول', 'buyer@example.invalid', '+201000000102');
  user('buyer2-eg', 'مشتري ثان', 'buyer2@example.invalid', '+201000000103');
  user('shill-eg', 'حساب صوري', 'shill@example.invalid', '+201000000104');
  // Shill shares an identity subject with the seller.
  ins('INSERT INTO identities (id,user_id,provider,provider_subject,email,linked_at) VALUES (?,?,?,?,?,?)',
    'idn-seller', 'seller-eg', 'google', 'seller-subject', 'shared@example.invalid', now);
  ins('INSERT INTO identities (id,user_id,provider,provider_subject,email,linked_at) VALUES (?,?,?,?,?,?)',
    'idn-shill', 'shill-eg', 'x', 'shill-subject', 'shared@example.invalid', now);
  const envRef = { env: null };
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    CHAT_DO: doNamespace(ChatDO, envRef),
    AUCTION_DO: doNamespace(AuctionDO, envRef),
  };
  envRef.env = env;
  const auth = async (sub) => {
    const sid = crypto.randomUUID();
    const tok = await signSessionJwt(
      { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
    ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
      sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
      now, now, now + 86400_000);
    return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
  };
  const call = async (path, headers, body, method = 'POST') => {
    const res = await handleRequest(new Request(`https://api.invalid${path}`, {
      method,
      headers: headers ?? {},
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const seller = await auth('seller-eg');
  const buyer = await auth('buyer-eg');
  const buyer2 = await auth('buyer2-eg');
  const shill = await auth('shill-eg');
  const publishAuction = async (title, auction) => call('/api/listings', seller, {
    title, description: 'وصف المزاد', category_id: 'cat-eg',
    city_id: 'city-eg', price_type: 'auction',
    price_minor: auction.start_price_minor, auction,
    custom_fields: { is_auction: true },
  });
  return { db, env, call, seller, buyer, buyer2, shill, publishAuction, now };
}

test('terms parser: canonical, legacy aliases, malformed rejected', () => {
  const now = Date.now();
  const legacy = parseAuctionTerms(
    { custom_fields: { is_auction: true, starting_bid: 1000,
      min_increment: 50, buy_now_price: 5000, reserve_price: 2000,
      auction_duration: '3_days' } }, {}, now, null);
  assert.equal(legacy.terms.start_price_minor, 100000);
  assert.equal(legacy.terms.min_increment_minor, 5000);
  assert.equal(legacy.terms.ends_at - legacy.terms.starts_at, 3 * 86400_000);
  assert.equal(parseAuctionTerms(
    { auction: { start_price_minor: 100, ends_at: now + 0.5 } },
    {}, now, null).error, 'auction_terms_invalid');
  assert.equal(parseAuctionTerms(
    { auction: { start_price_minor: 1000, buy_now_price_minor: 500 } },
    {}, now, null).error, 'auction_terms_invalid');
  assert.equal(parseAuctionTerms({ title: 'عادي' }, {}, now, 100), null);
});

test('publish is atomic; list/detail/bids contract; two-account bidding', async () => {
  const { db, call, seller, buyer, buyer2, shill, publishAuction, now } =
    await setup();
  const ends = now + 3600_000;
  const created = await publishAuction('سيارة مزاد', {
    start_price_minor: 100000, min_increment_minor: 5000,
    buy_now_price_minor: 500000, reserve_price_minor: 150000,
    starts_at: now, ends_at: ends,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const listingId = created.body.id;
  assert.ok(listingId);
  assert.equal(created.body.auction_state.start_price_minor, 100000);
  assert.equal(created.body.auction_state.starting_bid, 1000);
  const auctionRow = db.prepare(
    'SELECT * FROM auctions WHERE listing_id = ?').get(listingId);
  assert.ok(auctionRow, 'auction row created with the listing');
  // Listing is pending_review: auction scheduled, not yet biddable.
  assert.equal(auctionRow.status, 'scheduled');
  const earlyBid = await call(`/api/auctions/${listingId}/bid`, buyer,
    { amount_minor: 100000, client_bid_id: 'cb-early-001' });
  assert.equal(earlyBid.status, 422);
  // Approve the listing: sweep activates and shifts the window.
  db.prepare("UPDATE listings SET status = 'active', published_at = ? WHERE id = ?")
    .run(now, listingId);
  const state = await call(`/api/auctions/${listingId}/state?country=EG`,
    null, undefined, 'GET');
  assert.equal(state.body.auction.status, 'live');
  assert.equal(state.body.auction.has_reserve, true);
  assert.equal(state.body.auction.reserve_met, false);
  assert.equal(state.body.auction.current_winner_id, undefined);

  const active = await call('/api/auctions/active?country=EG',
    null, undefined, 'GET');
  assert.equal(active.status, 200);
  assert.ok(Array.isArray(active.body.items));
  const card = active.body.items.find((i) => i.listing_id === listingId);
  assert.ok(card, 'card present');
  assert.equal(card.id, listingId);
  assert.equal(card.title, 'سيارة مزاد');
  assert.equal(card.price, 1000);
  assert.ok(Array.isArray(card.images));
  assert.ok(card.auction_end_at);

  const detail = await call(`/api/listings/${listingId}?country=EG`,
    null, undefined, 'GET');
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.auction_state.status, 'live');
  assert.equal(detail.body.is_auction, true);

  // Shill identity overlap blocks outright.
  const shillBid = await call(`/api/auctions/${listingId}/bid`, shill,
    { amount_minor: 100000, client_bid_id: 'cb-shill-001' });
  assert.equal(shillBid.status, 403);
  assert.match(JSON.stringify(shillBid.body), /shill_bid_blocked/);
  const alert = db.prepare(
    "SELECT * FROM fraud_alerts WHERE user_id = 'shill-eg'").get();
  assert.ok(alert, 'fraud alert raised for human review');

  const tooLow = await call(`/api/auctions/${listingId}/bid`, buyer,
    { amount_minor: 90000, client_bid_id: 'cb-low-00001' });
  assert.equal(tooLow.status, 422);
  assert.equal(tooLow.body.minimum_minor, 100000);
  const bid1 = await call(`/api/auctions/${listingId}/bid`, buyer,
    { amount_minor: 100000, client_bid_id: 'cb-bid-00001' });
  assert.equal(bid1.status, 201, JSON.stringify(bid1.body));
  const bid2 = await call(`/api/auctions/${listingId}/bid`, buyer2,
    { amount_minor: 160000, client_bid_id: 'cb-bid-00002' });
  assert.equal(bid2.status, 201);
  // Outbid notification for buyer, new-bid for seller.
  const notifs = db.prepare(
    'SELECT user_id, kind FROM notifications').all();
  assert.ok(notifs.some((n) => n.user_id === 'buyer-eg'
    && n.kind === 'auction_outbid'));
  assert.ok(notifs.some((n) => n.user_id === 'seller-eg'));

  const bids = await call(`/api/auctions/${listingId}/bids?country=EG`,
    null, undefined, 'GET');
  assert.equal(bids.body.bids.length, 2);
  assert.equal(bids.body.bids[0].amount, 1600);
  assert.equal(bids.body.bids[0].bidder_id, undefined);
  assert.ok(bids.body.bids[0].bidder_name.includes('***'));
  assert.equal(bids.body.auction.reserve_met, true);
  assert.ok(bids.body.auction.winner_masked_name.includes('***'));

  // Cancel under bids is refused; report lands in the queue.
  const cancel = await call(`/api/auctions/${listingId}/cancel`, seller, {});
  assert.equal(cancel.status, 409);
  const report = await call(`/api/auctions/${listingId}/report`, buyer,
    { reason: 'scam', details: 'مزايدة مشبوهة' });
  assert.equal(report.status, 201);
  assert.ok(db.prepare('SELECT * FROM reports WHERE reporter_id = ?')
    .get('buyer-eg'));
  // Reporter gets a receipt notice; the seller is not told.
  const reportNotifs = db.prepare(
    "SELECT user_id FROM notifications WHERE kind = 'report_received'")
    .all();
  assert.deepEqual(reportNotifs.map((n) => n.user_id), ['buyer-eg']);

  // Buy-now ends it, archives the listing as sold, outcome records.
  const buyNow = await call(`/api/auctions/${listingId}/buy-now`, buyer,
    { client_bid_id: 'cb-buy-00001' });
  assert.equal(buyNow.status, 201, JSON.stringify(buyNow.body));
  assert.equal(buyNow.body.auction.status, 'sold');
  assert.equal(db.prepare('SELECT status FROM listings WHERE id = ?')
    .get(listingId).status, 'sold');
  const outcome = await call(`/api/auctions/${listingId}/outcome`, seller,
    { outcome: 'completed' });
  assert.equal(outcome.status, 200);
  const rep = db.prepare(
    "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auction_reputation.completed'")
    .get();
  assert.equal(rep.n, 2);
  // Archived detail still opens; relist clones into a fresh auction.
  const archived = await call(`/api/listings/${listingId}?country=EG`,
    null, undefined, 'GET');
  assert.equal(archived.status, 200);
  assert.equal(archived.body.auction_state.status, 'sold');
  const relist = await call(`/api/auctions/${listingId}/relist`, seller, {
    start_price_minor: 200000, min_increment_minor: 10000,
    ends_at: now + 7 * 86400_000,
  });
  assert.equal(relist.status, 201, JSON.stringify(relist.body));
  assert.notEqual(relist.body.listing_id, listingId);
  assert.ok(db.prepare('SELECT * FROM auctions WHERE listing_id = ?')
    .get(relist.body.listing_id));
  // Original history intact.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bids WHERE auction_id = ?')
    .get(auctionRow.id).n, 3);
  // Previous bidders are notified of the relist.
  const relistNotifs = db.prepare(
    "SELECT user_id FROM notifications WHERE kind = 'auction_relisted'")
    .all().map((n) => n.user_id).sort();
  assert.deepEqual(relistNotifs, ['buyer-eg', 'buyer2-eg']);
});

test('cancel before first bid; ended without winner archives + relists', async () => {
  const { db, call, seller, buyer, publishAuction, now } = await setup();
  const created = await publishAuction('مزاد للإلغاء', {
    start_price_minor: 50000, min_increment_minor: 1000,
    starts_at: now, ends_at: now + 3600_000,
  });
  const listingId = created.body.id;
  db.prepare("UPDATE listings SET status = 'active' WHERE id = ?")
    .run(listingId);
  db.prepare(
    'INSERT INTO favorites (user_id, listing_id, country_code, created_at) ' +
    'VALUES (?, ?, ?, ?)').run('buyer-eg', listingId, 'EG', now);
  const notSeller = await call(`/api/auctions/${listingId}/cancel`, buyer, {});
  assert.equal(notSeller.status, 403);
  const cancel = await call(`/api/auctions/${listingId}/cancel`, seller, {});
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.auction.status, 'cancelled');
  assert.equal(db.prepare('SELECT status FROM listings WHERE id = ?')
    .get(listingId).status, 'expired');
  // Favoriters are notified of the cancellation.
  const cancelNotifs = db.prepare(
    "SELECT user_id FROM notifications WHERE kind = 'auction_cancelled'")
    .all();
  assert.deepEqual(cancelNotifs.map((n) => n.user_id), ['buyer-eg']);

  const created2 = await publishAuction('مزاد ينتهي بلا فائز', {
    start_price_minor: 50000, min_increment_minor: 1000,
    reserve_price_minor: 90000,
    starts_at: now, ends_at: now + 3600_000,
  });
  const id2 = created2.body.id;
  db.prepare("UPDATE listings SET status = 'active' WHERE id = ?").run(id2);
  await call(`/api/auctions/${id2}/state?country=EG`, null, undefined, 'GET');
  const bid = await call(`/api/auctions/${id2}/bid`, buyer,
    { amount_minor: 50000, client_bid_id: 'cb-end-00001' });
  assert.equal(bid.status, 201);
  db.prepare('UPDATE auctions SET starts_at = ?, ends_at = ? WHERE listing_id = ?')
    .run(now - 7200_000, now - 1000, id2);
  const ended = await call(`/api/auctions/${id2}/state?country=EG`,
    null, undefined, 'GET');
  assert.equal(ended.body.auction.status, 'ended');
  assert.equal(ended.body.auction.reserve_met, false);
  // Reserve unmet: archived expired, no winner outcome.
  assert.equal(db.prepare('SELECT status FROM listings WHERE id = ?')
    .get(id2).status, 'expired');
  const outcome = await call(`/api/auctions/${id2}/outcome`, seller,
    { outcome: 'winner_no_show' });
  assert.equal(outcome.status, 409);
  const relist = await call(`/api/auctions/${id2}/relist`, seller, {});
  assert.equal(relist.status, 201, JSON.stringify(relist.body));
});

test('malformed auction publish fails closed, no orphan listing', async () => {
  const { db, publishAuction, now } = await setup();
  const bad = await publishAuction('مزاد مشوه', {
    start_price_minor: 100000, buy_now_price_minor: 50000,
    starts_at: now, ends_at: now + 3600_000,
  });
  assert.equal(bad.status, 400);
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM listings WHERE title = 'مزاد مشوه'")
    .get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM auctions').get().n, 0);
});

test('draft publish creates listing + auction atomically', async () => {
  const { db, call, seller, now } = await setup();
  const draftRes = await call('/api/users/me/listing-drafts', seller, {
    client_draft_id: 'draft-auction-1',
    payload: {
      title: 'مزاد من مسودة', description: 'وصف',
      category_id: 'cat-eg', city_id: 'city-eg', price: 1000,
      currency: 'EGP',
      custom_fields: { is_auction: true, starting_bid: 1000,
        min_increment: 50, auction_duration: '7_days' },
    },
  });
  assert.equal(draftRes.status, 201, JSON.stringify(draftRes.body));
  const publish = await call(
    `/api/users/me/listing-drafts/${draftRes.body.id}/publish`, seller, {
      idempotency_key: 'publish-auction-1',
      auction: { start_price_minor: 100000, min_increment_minor: 5000,
        starts_at: now, ends_at: now + 7 * 86400_000 },
    });
  assert.equal(publish.status, 200, JSON.stringify(publish.body));
  const listingId = publish.body.listing_id;
  assert.ok(listingId);
  assert.equal(publish.body.listing.auction_state.start_price_minor, 100000);
  assert.ok(db.prepare('SELECT * FROM auctions WHERE listing_id = ?')
    .get(listingId), 'auction row from draft publish');
  assert.equal(db.prepare('SELECT price_type FROM listings WHERE id = ?')
    .get(listingId).price_type, 'auction');
});
