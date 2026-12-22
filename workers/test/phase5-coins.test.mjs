// Phase 5 group A gate tests: coins/economy (19 routes). Real SQLite +
// real migrations 0001->0018 + D1 shim (batch = transaction). Covers
// earned-only rules (topup always refused, never credits), ledger
// idempotency (replay = same row, different payload = 409), atomic
// spend (balance never negative, boost extends), monthly earn cap,
// missions from real progress, qualified referral crediting both
// parties, country-scoped house ads with deduped counters, bounded
// no-PII analytics with server-stamped country, guest 401s, total
// country isolation (foreign = 404) and malformed/bool/huge inputs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handlePhase5CoinsRoute, PHASE5_COINS_ROUTES,
} from '../src/phase5-coins.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-phase5-coins-coins-suite';
const DAY = 86400_000;
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const call = (db, path, init, extraEnv = {}) => handlePhase5CoinsRoute(
  req(path, init), envWith(db, extraEnv),
  new URL(`https://api.invalid${path}`));

function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() {
        return {
          results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })),
        };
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
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
  };
}
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...extra,
});
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
      now, now, now + DAY);
  } catch { /* ghost user: no session row, auth must fail closed */ }
  return tok;
}
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const jsonInit = async (method, sub, country, body) => ({
  method, headers: await auth(sub, country),
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const guestJson = (body) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const bodyOf = async (res) => JSON.parse(await res.text());
const ledgerCount = (db, user) => db.prepare(
  'SELECT COUNT(*) AS n FROM coins_ledger WHERE user_id = ?',
).get(user).n;
const balance = (db, user) => db.prepare(
  'SELECT COALESCE(SUM(delta),0) AS b FROM coins_ledger WHERE user_id = ?',
).get(user).b;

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
    '0015_phase4_offers_viewings_deals.sql', '0016_phase4_trade.sql',
    '0017_phase4_assist.sql', '0018_phase5_coins.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc] of [['cat-eg-cars', 'EG'], ['cat-sa-cars', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, 'cars', 'سيارات', now, now);
  }
  for (const [id, cc, slug, name] of [
    ['city-cairo', 'EG', 'cairo', 'القاهرة'], ['city-riyadh', 'SA', 'riyadh', 'الرياض'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, name, now, now);
  }
  const old = now - 60 * DAY;
  const users = [
    ['seller-eg', 'EG'], ['buyer-eg', 'EG'], ['buyer-eg2', 'EG'],
    ['seller-sa', 'SA'], ['buyer-sa', 'SA'],
  ];
  users.forEach(([id, cc], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`, `+20100000030${i}`, old, old);
  });
  return { db, now };
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'eg-1', country_code: 'EG', seller_id: 'seller-eg',
    category_id: 'cat-eg-cars', city_id: 'city-cairo',
    currency_code: 'EGP', status: 'active', published_at: now - DAY,
    expires_at: now + 7 * DAY, boosted_until: null, ...over,
  };
  const title = `إعلان ${row.id}`;
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,' +
    'title,description,title_norm,desc_norm,price_minor,currency_code,price_type,' +
    'status,attrs_json,sort_at,published_at,expires_at,boosted_until,' +
    'created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.id, title, 'وصف', normalizeArabic(title), 'وصف', 100000,
    row.currency_code, 'fixed', row.status, '{}', now, row.published_at,
    row.expires_at, row.boosted_until, now - DAY, now,
  );
  return row;
}
const seedSaListing = (db, over = {}) => seedListing(db, {
  id: 'sa-1', country_code: 'SA', seller_id: 'seller-sa',
  category_id: 'cat-sa-cars', city_id: 'city-riyadh',
  currency_code: 'SAR', ...over,
});

test('routes: 19 owned, unknown passes through, wrong method 405', async () => {
  const { db } = makeDb();
  assert.equal(PHASE5_COINS_ROUTES.length, 19);
  assert.equal(await call(db, '/api/admin/coins/grant', { method: 'POST' }), null);
  assert.equal(await call(db, '/api/coins/nope'), null);
  const res = await call(db, '/api/coins/me', { method: 'DELETE' });
  assert.equal(res.status, 405);
});

test('guest gates: private 401, economy public, topup refused for all', async () => {
  const { db } = makeDb();
  for (const path of ['/api/coins/me', '/api/wallet/me', '/api/coins/ledger',
    '/api/missions', '/api/referral/me']) {
    const res = await call(db, path);
    assert.equal(res.status, 401, path);
    assert.equal((await bodyOf(res)).code, 'auth_required');
  }
  for (const path of ['/api/coins/claim-welcome-bonus', '/api/coins/spend',
    '/api/missions/publish_first_listing/claim']) {
    const res = await call(db, path, guestJson({}));
    assert.equal(res.status, 401, path);
  }
  const cfg = await call(db, '/api/economy/config');
  assert.equal(cfg.status, 200);
  const cfgBody = await bodyOf(cfg);
  assert.equal(cfgBody.welcome_coins, 30);
  assert.equal(cfgBody.purchasable, false);
  assert.equal(cfgBody.coins, 'earned_only_never_money');
  assert.ok(cfgBody.boost_products.length >= 2);
  // Topup: guest and member alike, never credits.
  for (const init of [guestJson({ amount: 100 }),
    await jsonInit('POST', 'seller-eg', 'EG', { amount: 100 })]) {
    const res = await call(db, '/api/wallet/topup', init);
    assert.equal(res.status, 403);
    assert.equal((await bodyOf(res)).code, 'coins_not_for_sale');
  }
  assert.equal(ledgerCount(db, 'seller-eg'), 0);
});

test('welcome bonus: claim once, replay same row, wallet alias, audit', async () => {
  const { db } = makeDb();
  const first = await call(db, '/api/coins/claim-welcome-bonus',
    await jsonInit('POST', 'seller-eg', 'EG', {}));
  assert.equal(first.status, 200);
  const firstBody = await bodyOf(first);
  assert.equal(firstBody.amount, 30);
  assert.equal(firstBody.balance, 30);
  assert.equal(firstBody.already_claimed, false);
  const replay = await call(db, '/api/wallet/claim-welcome-bonus',
    await jsonInit('POST', 'seller-eg', 'EG', {}));
  const replayBody = await bodyOf(replay);
  assert.equal(replayBody.already_claimed, true);
  assert.equal(replayBody.ledger.id, firstBody.ledger.id);
  assert.equal(ledgerCount(db, 'seller-eg'), 1);
  assert.equal(balance(db, 'seller-eg'), 30);
  const audit = db.prepare(
    "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'coins.welcome_bonus_claim'",
  ).get().n;
  assert.equal(audit, 1);
  const me = await bodyOf(await call(db, '/api/wallet/me',
    { headers: await auth('seller-eg', 'EG') }));
  assert.equal(me.balance, 30);
  assert.equal(me.welcome_claimed, true);
  assert.equal(me.purchasable, false);
});

test('config overrides: table beats env beats default, invalid ignored', async () => {
  const { db, now } = makeDb();
  db.prepare(
    'INSERT INTO economy_config (country_code,key,value_json,updated_at) VALUES (?,?,?,?)',
  ).run('SA', 'welcome_coins', '50', now);
  db.prepare(
    'INSERT INTO economy_config (country_code,key,value_json,updated_at) VALUES (?,?,?,?)',
  ).run('EG', 'welcome_coins', '"lots"', now);
  const sa = await bodyOf(await call(db, '/api/economy/config?country=SA'));
  assert.equal(sa.welcome_coins, 50);
  assert.equal(sa.country_code, 'SA');
  const eg = await bodyOf(await call(db, '/api/economy/config?country=EG',
    undefined, { WELCOME_COINS_BONUS: '45' }));
  assert.equal(eg.welcome_coins, 45, 'invalid override falls back to env');
  const claim = await bodyOf(await call(db, '/api/coins/claim-welcome-bonus',
    await jsonInit('POST', 'seller-sa', 'SA', {})));
  assert.equal(claim.amount, 50);
});

test('spend: atomic debit + boost, replay, conflict, never negative', async () => {
  const { db, now } = makeDb();
  seedListing(db);
  seedSaListing(db);
  await call(db, '/api/coins/claim-welcome-bonus',
    await jsonInit('POST', 'seller-eg', 'EG', {}));
  const spend = async (body, sub = 'seller-eg', cc = 'EG') => call(
    db, '/api/coins/spend', await jsonInit('POST', sub, cc, body));

  // Validation gates.
  assert.equal((await spend({ purpose: 'boost', listing_id: 'eg-1' })).status,
    422, 'idempotency_key required');
  assert.equal((await spend({
    purpose: 'boost', listing_id: 'eg-1', idempotency_key: 'key-bool-1',
    amount: true,
  })).status, 422, 'bool amount rejected');
  assert.equal((await spend({
    purpose: 'boost', listing_id: 'eg-1', idempotency_key: 'key-huge-1',
    amount: 1e15,
  })).status, 422, 'huge amount rejected');
  const mismatch = await spend({
    purpose: 'boost', listing_id: 'eg-1', idempotency_key: 'key-mis-01',
    amount: 1,
  });
  assert.equal(mismatch.status, 422);
  assert.equal((await bodyOf(mismatch)).code, 'amount_mismatch');
  assert.equal((await spend({
    purpose: 'gift', listing_id: 'eg-1', idempotency_key: 'key-gift-1',
  })).status, 422, 'only boost/feature purposes');
  // Foreign-country and non-owner listings are indistinguishable 404s.
  assert.equal((await spend({
    purpose: 'boost', listing_id: 'sa-1', idempotency_key: 'key-sa-001',
  })).status, 404);
  assert.equal((await spend({
    purpose: 'boost', listing_id: 'eg-1', idempotency_key: 'key-oth-01',
  }, 'buyer-eg')).status, 404);
  assert.equal(balance(db, 'seller-eg'), 30, 'no debit on rejected spends');

  const ok = await spend({
    product_id: 'boost_24h', listing_id: 'eg-1',
    idempotency_key: 'spend-key-0001',
  });
  assert.equal(ok.status, 200);
  const okBody = await bodyOf(ok);
  assert.equal(okBody.amount, 10);
  assert.equal(okBody.balance, 20);
  assert.ok(okBody.boosted_until_ms >= now + DAY - 5000);
  const listing = db.prepare(
    'SELECT boosted_until FROM listings WHERE id = ?',
  ).get('eg-1');
  assert.equal(listing.boosted_until, okBody.boosted_until_ms);

  // Replay same key+payload: same row, no second debit, no re-boost.
  const replay = await bodyOf(await spend({
    product_id: 'boost_24h', listing_id: 'eg-1',
    idempotency_key: 'spend-key-0001',
  }));
  assert.equal(replay.replayed, true);
  assert.equal(replay.ledger.id, okBody.ledger.id);
  assert.equal(balance(db, 'seller-eg'), 20);
  assert.equal(db.prepare('SELECT boosted_until FROM listings WHERE id = ?')
    .get('eg-1').boosted_until, listing.boosted_until);
  // Same key, different payload: 409.
  const conflict = await spend({
    product_id: 'feature_1h', listing_id: 'eg-1',
    idempotency_key: 'spend-key-0001',
  });
  assert.equal(conflict.status, 409);
  assert.equal((await bodyOf(conflict)).code, 'idempotency_conflict');
  // Insufficient balance: refused, balance untouched, no boost change.
  const poor = await spend({
    product_id: 'feature_24h', listing_id: 'eg-1',
    idempotency_key: 'spend-key-0002',
  });
  assert.equal(poor.status, 403);
  assert.equal((await bodyOf(poor)).code, 'insufficient_coins');
  assert.equal(balance(db, 'seller-eg'), 20);
  const audit = db.prepare(
    "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'coins.spend'",
  ).get().n;
  assert.equal(audit, 1);
});

test('spend on inactive listing 409; ledger paging + reason filter', async () => {
  const { db } = makeDb();
  seedListing(db, { id: 'eg-paused', status: 'paused' });
  await call(db, '/api/coins/claim-welcome-bonus',
    await jsonInit('POST', 'seller-eg', 'EG', {}));
  const res = await call(db, '/api/wallet/spend',
    await jsonInit('POST', 'seller-eg', 'EG', {
      purpose: 'feature', listing_id: 'eg-paused',
      idempotency_key: 'spend-paused-1',
    }));
  assert.equal(res.status, 409);
  assert.equal(balance(db, 'seller-eg'), 30);
  const page = await bodyOf(await call(
    db, '/api/wallet/transactions?limit=1&offset=0&reason=welcome_bonus',
    { headers: await auth('seller-eg', 'EG') }));
  assert.equal(page.total, 1);
  assert.equal(page.items[0].reason, 'welcome_bonus');
  assert.equal(page.balance, 30);
  const bad = await call(db, '/api/coins/ledger?limit=abc',
    { headers: await auth('seller-eg', 'EG') });
  assert.equal(bad.status, 422);
  const badReason = await call(db, '/api/coins/ledger?reason=topup',
    { headers: await auth('seller-eg', 'EG') });
  assert.equal(badReason.status, 422, 'no topup reason exists');
});

test('monthly earn cap blocks credit without consuming the claim', async () => {
  const { db, now } = makeDb();
  db.prepare(
    'INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,' +
    'reason,ref_type,ref_id,idempotency_key,created_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('seed-1', 'seller-eg', 'EG', 595, 595, 'publish_listing',
    'listing', 'eg-x', 'seed:publish:1', now);
  const res = await call(db, '/api/coins/claim-welcome-bonus',
    await jsonInit('POST', 'seller-eg', 'EG', {}));
  assert.equal(res.status, 403);
  assert.equal((await bodyOf(res)).code, 'monthly_earn_cap_reached');
  assert.equal(ledgerCount(db, 'seller-eg'), 1, 'no partial credit');
});

test('missions: real progress, claim once, incomplete 422, unknown 404', async () => {
  const { db } = makeDb();
  const before = await bodyOf(await call(db, '/api/missions',
    { headers: await auth('seller-eg', 'EG') }));
  const first = before.items.find((m) => m.key === 'publish_first_listing');
  assert.equal(first.progress, 0);
  assert.equal(first.available, false);
  const early = await call(db, '/api/missions/publish_first_listing/claim',
    await jsonInit('POST', 'seller-eg', 'EG', {}));
  assert.equal(early.status, 422);
  assert.equal((await call(db, '/api/missions/nope/claim',
    await jsonInit('POST', 'seller-eg', 'EG', {}))).status, 404);

  seedListing(db);
  const claim = await bodyOf(await call(
    db, '/api/missions/publish_first_listing/claim',
    await jsonInit('POST', 'seller-eg', 'EG', {})));
  assert.equal(claim.amount, 10);
  assert.equal(claim.balance, 10);
  const replay = await bodyOf(await call(
    db, '/api/missions/publish_first_listing/claim',
    await jsonInit('POST', 'seller-eg', 'EG', {})));
  assert.equal(replay.already_claimed, true);
  assert.equal(balance(db, 'seller-eg'), 10);
  const after = await bodyOf(await call(db, '/api/missions',
    { headers: await auth('seller-eg', 'EG') }));
  assert.equal(
    after.items.find((m) => m.key === 'publish_first_listing').claimed, true);
  assert.equal(
    after.items.find((m) => m.key === 'complete_profile').available, true);
});

test('referral: code, guest open dedupe, qualify credits both, isolation', async () => {
  const { db } = makeDb();
  const me = await bodyOf(await call(db, '/api/referral/me',
    { headers: await auth('seller-eg', 'EG') }));
  assert.match(me.code, /^[A-Z0-9]{8}$/);
  const meAgain = await bodyOf(await call(db, '/api/referral/me',
    { headers: await auth('seller-eg', 'EG') }));
  assert.equal(meAgain.code, me.code, 'stable code');

  const open1 = await bodyOf(await call(db, '/api/referral/open',
    guestJson({ code: me.code, visitor_id: 'visitor-0001' })));
  assert.equal(open1.recorded, true);
  const open2 = await bodyOf(await call(db, '/api/referral/open',
    guestJson({ code: me.code, visitor_id: 'visitor-0001' })));
  assert.equal(open2.recorded, false, 'deduped open');
  assert.equal((await call(db, '/api/referral/open',
    guestJson({ code: me.code }))).status, 422, 'guest needs visitor_id');
  assert.equal((await call(db, '/api/referral/open',
    guestJson({ code: 'ZZZZZZZZ', visitor_id: 'visitor-0002' }))).status, 404);
  // Self-referral and cross-country code are refused.
  assert.equal((await call(db, '/api/referral/open',
    await jsonInit('POST', 'seller-eg', 'EG', { code: me.code }))).status, 422);
  assert.equal((await call(db, '/api/referral/open',
    await jsonInit('POST', 'buyer-sa', 'SA', { code: me.code }))).status, 404);

  // Invitee links (old account), publishes -> qualified on next read.
  const link = await call(db, '/api/referral/open',
    await jsonInit('POST', 'buyer-eg', 'EG', { code: me.code }));
  assert.equal(link.status, 201);
  assert.equal((await bodyOf(link)).status, 'pending');
  assert.equal(balance(db, 'seller-eg'), 0, 'not qualified yet');
  seedListing(db, { id: 'eg-buyer-1', seller_id: 'buyer-eg' });
  const after = await bodyOf(await call(db, '/api/referral/me',
    { headers: await auth('seller-eg', 'EG') }));
  assert.equal(after.qualified_count, 1);
  assert.equal(after.reward_coins, 20);
  assert.equal(balance(db, 'seller-eg'), 20);
  assert.equal(balance(db, 'buyer-eg'), 20, 'invitee credited too');
  // Re-reading never double-credits.
  await call(db, '/api/referral/me', { headers: await auth('seller-eg', 'EG') });
  assert.equal(balance(db, 'seller-eg'), 20);
  // Already referred by someone else -> 409.
  const other = await bodyOf(await call(db, '/api/referral/me',
    { headers: await auth('buyer-eg2', 'EG') }));
  assert.equal((await call(db, '/api/referral/open',
    await jsonInit('POST', 'buyer-eg', 'EG', { code: other.code }))).status, 409);

  // Leaderboard is country-scoped: EG shows seller-eg, SA is empty.
  const board = await bodyOf(await call(db, '/api/referral/leaderboard?country=EG'));
  assert.equal(board.items.length, 1);
  assert.equal(board.items[0].user_id, 'seller-eg');
  assert.equal(board.items[0].qualified_count, 1);
  const boardSa = await bodyOf(await call(
    db, '/api/referral/leaderboard?country=SA'));
  assert.equal(boardSa.items.length, 0);
});

test('ads: country-scoped list, deduped counters, foreign/inactive 404', async () => {
  const { db, now } = makeDb();
  const insAd = (id, cc, active = 1, placement = 'home') => db.prepare(
    'INSERT INTO ads (id,country_code,title,ad_type,image_url,link_url,' +
    'placement,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(id, cc, `ad ${id}`, 'image', 'https://example.invalid/a.jpg',
    'https://example.invalid/', placement, active, now, now);
  insAd('ad-eg-1', 'EG');
  insAd('ad-eg-off', 'EG', 0);
  insAd('ad-sa-1', 'SA');
  insAd('ad-eg-search', 'EG', 1, 'search');

  const list = await bodyOf(await call(db, '/api/ads?country=EG'));
  assert.deepEqual(list.items.map((a) => a.id).sort(),
    ['ad-eg-1', 'ad-eg-search']);
  const search = await bodyOf(await call(
    db, '/api/ads?country=EG&placement=search'));
  assert.deepEqual(search.items.map((a) => a.id), ['ad-eg-search']);
  const saList = await bodyOf(await call(db, '/api/ads',
    { headers: await auth('seller-sa', 'SA') }));
  assert.deepEqual(saList.items.map((a) => a.id), ['ad-sa-1'],
    'signed-in defaults to account country');

  const imp = (id, body, init) => call(
    db, `/api/ads/${id}/impression`, init ?? guestJson(body));
  const first = await bodyOf(await imp('ad-eg-1',
    { client_event_id: 'evt-00000001', country: 'EG' }));
  assert.equal(first.counted, true);
  const replay = await bodyOf(await imp('ad-eg-1',
    { client_event_id: 'evt-00000001', country: 'EG' }));
  assert.equal(replay.counted, false);
  assert.equal(replay.deduped, true);
  assert.equal(db.prepare('SELECT impression_count FROM ads WHERE id = ?')
    .get('ad-eg-1').impression_count, 1);
  const click = await bodyOf(await call(db, '/api/ads/ad-eg-1/click',
    guestJson({ client_event_id: 'evt-00000001', country: 'EG' })));
  assert.equal(click.counted, true, 'click dedupes separately');
  assert.equal(click.link_url, 'https://example.invalid/');
  assert.equal((await imp('ad-sa-1',
    { client_event_id: 'evt-00000002', country: 'EG' })).status, 404,
  'foreign-country ad is 404');
  assert.equal((await imp('ad-eg-off',
    { client_event_id: 'evt-00000003', country: 'EG' })).status, 404);
  assert.equal((await imp('ad-eg-1',
    { client_event_id: true, country: 'EG' })).status, 422);
});

test('analytics: bounded, no PII, country stamped server-side', async () => {
  const { db } = makeDb();
  const ok = await call(db, '/api/analytics/events?country=SA', guestJson({
    events: [
      { name: 'listing.view', props: { category: 'cars', price_band: 3 } },
      { name: 'search.submit', props: { has_query: true } },
    ],
    country: 'SA',
  }));
  assert.equal(ok.status, 201);
  const okBody = await bodyOf(ok);
  assert.equal(okBody.accepted, 2);
  assert.equal(okBody.country_code, 'SA', 'guest browse country');
  // Signed-in: account country wins over client input.
  const authed = await bodyOf(await call(db, '/api/analytics/events',
    await jsonInit('POST', 'seller-eg', 'EG', {
      name: 'coins.view', country: 'SA', props: {},
    })));
  assert.equal(authed.country_code, 'EG');
  const rows = db.prepare(
    'SELECT country_code, user_id FROM analytics_events ORDER BY created_at, event_name',
  ).all();
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.country_code === 'SA' || r.user_id === 'seller-eg'));

  for (const [body, label] of [
    [{ name: 'x.y', props: { email: 'a@b.invalid' } }, 'PII key'],
    [{ name: 'x.y', props: { note: 'mail me a@b.invalid' } }, 'email value'],
    [{ name: 'x.y', props: { note: 'x'.repeat(200) } }, 'huge prop'],
    [{ name: 'x.y', props: { nested: { a: 1 } } }, 'nested prop'],
    [{ name: true }, 'bool name'],
    [{ events: Array.from({ length: 21 }, () => ({ name: 'a.b' })) }, 'too many'],
    [{ events: [] }, 'empty batch'],
  ]) {
    const res = await call(db, '/api/analytics/events', guestJson(body));
    assert.equal(res.status, 422, label);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM analytics_events')
    .get().n, 3, 'rejected batches write nothing');
  const badToken = await call(db, '/api/analytics/events', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer not-a-token',
    },
    body: JSON.stringify({ name: 'a.b' }),
  });
  assert.equal(badToken.status, 401, 'invalid token never downgrades');
});

test('country mismatch 409/400 and malformed bodies rejected', async () => {
  const { db } = makeDb();
  const mismatch = await call(db, '/api/coins/me?country=SA',
    { headers: await auth('seller-eg', 'EG') });
  assert.equal(mismatch.status, 409);
  assert.equal((await bodyOf(mismatch)).code, 'country_switch_required');
  const unsupported = await call(db, '/api/coins/me?country=XX',
    { headers: await auth('seller-eg', 'EG') });
  assert.equal(unsupported.status, 400);
  const malformed = await call(db, '/api/coins/spend', {
    method: 'POST',
    headers: await auth('seller-eg', 'EG'),
    body: '{not json',
  });
  assert.equal(malformed.status, 400);
  const unknown = await call(db, '/api/coins/claim-welcome-bonus',
    await jsonInit('POST', 'seller-eg', 'EG', { amount: 9999 }));
  assert.equal(unknown.status, 422, 'client cannot set bonus amount');
  assert.equal(ledgerCount(db, 'seller-eg'), 0);
});
