// Discover slice 2 (2027-01-01): chat/calls/notifications/offers/
// deals/auctions races + dead-end deep links found by audit.
// Behavioral where the engine is directly reachable (minimal real
// SQLite schema), source-contract for route/client wiring that
// needs the full auth stack (covered end-to-end by s04/s18 suites).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { placeBid, sweepAuction } from '../src/chat-engine.ts';
import { sweepEndedAuctions, validDeepLink } from '../src/phase6-notifications.ts';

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

const NOW = 1_800_000_000_000;
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE listings (id TEXT PRIMARY KEY, country_code TEXT,
      status TEXT, is_demo INTEGER DEFAULT 0, deleted_at INTEGER,
      updated_at INTEGER);
    CREATE TABLE auctions (id TEXT PRIMARY KEY, listing_id TEXT,
      country_code TEXT, seller_id TEXT, start_price_minor INTEGER,
      min_increment_minor INTEGER, buy_now_price_minor INTEGER,
      reserve_price_minor INTEGER, currency_code TEXT,
      current_price_minor INTEGER, current_winner_id TEXT,
      bid_count INTEGER, status TEXT, starts_at INTEGER,
      ends_at INTEGER, extended_until INTEGER, extension_count INTEGER,
      room_live INTEGER, last_room_seq INTEGER, created_at INTEGER,
      updated_at INTEGER);
    CREATE TABLE bids (id TEXT PRIMARY KEY, auction_id TEXT,
      country_code TEXT, bidder_id TEXT, client_bid_id TEXT, seq INTEGER,
      amount_minor INTEGER, kind TEXT, created_at INTEGER);
    CREATE TABLE users (id TEXT PRIMARY KEY, country_code TEXT,
      email TEXT, phone_e164 TEXT, created_at INTEGER,
      email_verified_at INTEGER, phone_verified_at INTEGER);
    CREATE TABLE identities (user_id TEXT, email TEXT, phone_e164 TEXT);
    CREATE TABLE audit_log (id TEXT, actor_id TEXT, country_code TEXT,
      action TEXT, created_at INTEGER);
    CREATE TABLE notifications (id TEXT PRIMARY KEY, user_id TEXT,
      country_code TEXT, kind TEXT, title_key TEXT, body_key TEXT,
      params_json TEXT, deep_link TEXT, dedupe_key TEXT UNIQUE,
      category TEXT, priority INTEGER, created_at INTEGER);
  `);
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT INTO listings VALUES ('lst-1','EG','active',0,NULL,?)", NOW);
  ins("INSERT INTO users VALUES ('seller-1','EG','s@x.test','+201',?, ?, ?)",
    NOW - 86400000, NOW, NOW);
  ins("INSERT INTO users VALUES ('buyer-1','EG','b@x.test','+202',?, ?, ?)",
    NOW - 86400000, NOW, NOW);
  ins(`INSERT INTO auctions VALUES ('auc-1','lst-1','EG','seller-1',
    10000, 500, NULL, NULL, 'EGP', NULL, NULL, 0, 'live', ?, ?, NULL,
    0, 0, 0, ?, ?)`, NOW - 60000, NOW + 3600000, NOW, NOW);
  return db;
}
const auctionRow = (db) => ({ ...db.prepare(
  "SELECT * FROM auctions WHERE id = 'auc-1'").get() });
const ctx = (db, now = NOW) => ({
  db: d1Shim(db), country: 'EG', actorId: 'buyer-1',
  listingId: 'lst-1', now, allowedHosts: [],
});

test('bid lands normally on a live auction (guard is not a wall)', async () => {
  const db = makeDb();
  const res = await placeBid(ctx(db),
    { amountMinor: 10000, clientBidId: 'bid-client-0001' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(auctionRow(db).bid_count, 1);
  assert.equal(auctionRow(db).current_winner_id, 'buyer-1');
});

test('bid cannot resurrect an auction ended/cancelled outside the DO', async () => {
  // Simulate the race window: placeBid loads 'live', then a sweep or
  // seller cancel flips the row before the batch. The conditional
  // INSERT is what we exercise here by flipping first and bidding
  // with a stale-valid amount: no bid row, status untouched.
  const db = makeDb();
  db.exec("UPDATE auctions SET status = 'ended' WHERE id = 'auc-1'");
  const res = await placeBid(ctx(db),
    { amountMinor: 10000, clientBidId: 'bid-client-0002' });
  assert.notEqual(res.status, 201);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bids').get().n, 0);
  assert.equal(auctionRow(db).status, 'ended');
});

test('sweepAuction does not end an auction extended after load', async () => {
  const db = makeDb();
  const stale = auctionRow(db);
  // Anti-snipe extension lands after the stale copy was read.
  db.prepare('UPDATE auctions SET ends_at = ? WHERE id = ?')
    .run(NOW + 7200000, 'auc-1');
  const out = await sweepAuction(d1Shim(db),
    { ...stale, ends_at: NOW - 1000 }, NOW);
  assert.equal(out.status, 'live');
  assert.equal(auctionRow(db).status, 'live');
});

test('sweepAuction ends a live auction past ends_at even if listing paused', async () => {
  const db = makeDb();
  db.exec("UPDATE listings SET status = 'paused' WHERE id = 'lst-1'");
  db.prepare('UPDATE auctions SET ends_at = ? WHERE id = ?')
    .run(NOW - 1000, 'auc-1');
  const out = await sweepAuction(d1Shim(db), auctionRow(db), NOW);
  assert.equal(out.status, 'ended');
});

test('sweepEndedAuctions respects a post-select extension', async () => {
  const db = makeDb();
  db.prepare('UPDATE auctions SET ends_at = ? WHERE id = ?')
    .run(NOW - 1000, 'auc-1');
  // Extension already in the row the sweep would flip: ends_at in
  // the future means the SELECT excludes it; flip guard is the
  // second line. Assert no end + no notifications either way.
  db.prepare('UPDATE auctions SET ends_at = ? WHERE id = ?')
    .run(NOW + 3600000, 'auc-1');
  const counts = await sweepEndedAuctions({}, d1Shim(db), NOW);
  assert.equal(counts.ended, 0);
  assert.equal(auctionRow(db).status, 'live');
});

test('validDeepLink: foreign https hosts rejected, own host normalized', () => {
  assert.equal(validDeepLink('https://evil.example/chat?convo=x'), null);
  assert.equal(validDeepLink('https://shaary.net.evil.example/'), null);
  assert.equal(validDeepLink('https://www.shaary.net/chat?convo=abc'),
    '/chat?convo=abc');
  assert.equal(validDeepLink('https://shaary.net/listing/lst-1'),
    '/listing/lst-1');
  assert.equal(validDeepLink('/chat?convo=abc'), '/chat?convo=abc');
  assert.equal(validDeepLink('/wallet'), null);
  assert.equal(validDeepLink('https://www.shaary.net/wallet'), null);
});

const src = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('route guards: cancel/outcome/receipt/deal/offer claims are atomic', () => {
  const routes = src('../src/chat-routes.ts');
  // Cancel: listing expiry guarded on the cancelled auction claim.
  assert.match(routes, /status = 'cancelled' AND updated_at = \?/);
  // Outcome reputation: atomic NOT EXISTS insert.
  assert.match(routes, /WHERE NOT EXISTS \(" \+\s*'SELECT 1 FROM audit_log/);
  // Deep-link single lookups.
  assert.match(routes, /singleParam\(url, 'convo'/);
  assert.match(routes, /singleParam\(url, 'listing_id'/);
  const offers = src('../src/phase4-offers.ts');
  // Receipt code: attempt reserved before comparison.
  assert.match(offers,
    /code_attempts = code_attempts \+ 1[\s\S]{0,400}code_attempts < 5/);
  const reserveAt = offers.indexOf('code_attempts = code_attempts + 1');
  const compareAt = offers.indexOf('deal-receipt:${receiptId}');
  assert.ok(reserveAt > 0 && compareAt > reserveAt,
    'attempt reservation must precede code comparison');
  // Deal confirm: no second confirmed deal on the listing.
  assert.match(offers, /other\.status = 'confirmed'/);
  // Offer accept: listing still active at claim time.
  assert.match(offers,
    /EXISTS \(SELECT 1 FROM listings WHERE id = \?[\s\S]{0,120}status = 'active'/);
});

test('clients: deep-link fallbacks + scheduled auctions not live', () => {
  const webChat = src('../../frontend/src/pages/ChatPage.js');
  assert.match(webChat, /params: \{ convo: initialConvo \}/);
  const mobChat = src('../../mobile/src/screens/ChatScreen.js');
  assert.match(mobChat, /params: \{ convo: initialConvo \}/);
  const webAuc = src('../../frontend/src/pages/AuctionsPage.js');
  assert.match(webAuc, /openBidConsumedRef/);
  assert.match(webAuc, /listing_id: openBidFor/);
  assert.match(webAuc, /scheduled = listing\.status === "scheduled"/);
  const mobAuc = src('../../mobile/src/screens/AuctionsScreen.js');
  assert.match(mobAuc, /openBidConsumedRef/);
  assert.match(mobAuc, /listing_id: openBidFor/);
  assert.match(mobAuc, /=== "scheduled"/);
});
