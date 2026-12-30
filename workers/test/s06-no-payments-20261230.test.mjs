// No-payments guard tests (S06 + owner amendment 2026-12-30):
// no payments/wallet/showcase/stake/wager/affiliate/paid banners
// anywhere; coins exist ONLY as referral-earned upgrade credit.
// Contract: every removed surface answers an explicit 410
// feature_removed/no_payments_policy (guest or member), the earned
// allowlist passes the gate, a live earned upgrade ranks first with
// a transparent badge and expires, notifications never route to a
// wallet, admin has no coin grant, legacy balances stay frozen and
// legacy meetup stakes are refunded exactly once — never burned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { isRemovedEconomyPath } from '../src/no-payments.ts';
import {
  handlePhase5CoinsRoute, awardPublishCoins, PHASE5_COINS_ROUTES,
} from '../src/phase5-coins.ts';
import { handlePhase4OffersRoute } from '../src/phase4-offers.ts';
import { rankFastestResponse } from '../src/responder-rank.mjs';
import { decodeCursor, encodeCursor } from '../src/listings.mjs';
import { renderNotificationText } from '../src/phase6-notifications.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-s06-no-payments';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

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

const REMOVED_PATHS = [
  '/api/coins', '/api/coins/balance',
  '/api/coins/boost', '/api/coins/claim-welcome-bonus', '/api/wallet',
  '/api/wallet/topup', '/api/wallet/balance',
  '/api/missions', '/api/missions/daily/claim', '/api/referral',
  '/api/referral/code', '/api/referral/leaderboard', '/api/ads',
  '/api/ads/home', '/api/ads/ad-1/impression', '/api/ads/ad-1/click',
  '/api/payments', '/api/payment/checkout', '/api/checkout',
  '/api/billing', '/api/subscription', '/api/subscriptions/upgrade',
  '/api/premium', '/api/affiliate', '/api/affiliate/click',
  '/api/wager', '/api/stakes', '/api/topup', '/api/top-up',
  '/api/seller/showcase', '/api/seller/coins', '/api/users/me/wallet',
  '/api/viewings/stake-config', '/api/viewings/v-1/stake',
  '/api/viewings/v-1/stake/code', '/api/viewings/v-1/stake/dispute',
  '/api/admin/coins/grant', '/api/admin/ads', '/api/admin/ads/ad-1',
  '/api/admin/referrals/config', '/api/admin/finance/summary',
  '/api/admin/controls/economy_config',
  '/api/admin/controls/referrals_config',
  '//api//coins//balance', '/api/coins/balance/',
];

test('contract: every removed payment surface is an explicit 410', async () => {
  for (const path of REMOVED_PATHS) {
    for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
      const res = await handleRequest(req(path, { method }), {});
      assert.equal(res.status, 410, `${method} ${path}`);
      const body = await res.json();
      assert.equal(body.code, 'feature_removed', `${method} ${path}`);
      assert.equal(body.reason, 'no_payments_policy', `${method} ${path}`);
      assert.equal(body.purchasable, false, `${method} ${path}`);
    }
  }
});

test('gate never swallows free or earned-coin surfaces', () => {
  for (const path of [
    '/api/listings', '/api/listings/lst-1', '/api/listings/lst-1/renew',
    '/api/viewings/v-1/check-in', '/api/viewings/safety-tips',
    '/api/admin/meetup-stake-disputes',
    '/api/admin/meetup-stake-disputes/v-1',
    '/api/tools/finance-calculator', '/api/site/banner',
    '/api/analytics/events', '/api/seller/dashboard',
    '/api/search/multi-location', '/api/users/me',
    '/api/coins/me', '/api/coins/ledger', '/api/coins/spend',
    '/api/economy/config', '/api/referral/me', '/api/referral/open',
    '/api/listings/lst-1/boost', '/api/listings/lst-1/boost/quote',
    '/api/admin/coins/users/u1', '/api/admin/referrals',
    '/api/admin/referrals/e1/review', '/api/admin/economy/config',
  ]) {
    assert.equal(isRemovedEconomyPath(path), false, path);
  }
});

test('analytics: earned-coin events ok, payment funnels refused', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE analytics_events (
    id TEXT PRIMARY KEY, country_code TEXT, user_id TEXT,
    event_name TEXT, props_json TEXT, created_at INTEGER)`);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  const call = (body) => handlePhase5CoinsRoute(
    req('/api/analytics/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env, new URL('https://api.invalid/api/analytics/events'));
  const ok = await call({ name: 'listing_view', props: { listing_id: 'lst-1' } });
  assert.equal(ok.status, 201);
  const earned = await call(
    { name: 'coins_spent', props: { amount: 10 } });
  assert.equal(earned.status, 201);
  for (const body of [
    { name: 'wallet_open', props: {} },
    { name: 'checkout_started', props: {} },
    { name: 'listing_view', props: { wallet_balance: 5 } },
  ]) {
    const res = await call(body);
    assert.equal(res.status, 422, JSON.stringify(body));
  }
  assert.ok(PHASE5_COINS_ROUTES.includes('POST /api/coins/spend'));
  assert.ok(PHASE5_COINS_ROUTES.includes('POST /api/referral/open'));
  assert.ok(!PHASE5_COINS_ROUTES.some((r) => /wallet|mission|ads/.test(r)));
  // Publish awards nothing, ever, and touches no ledger.
  const award = await awardPublishCoins(
    { prepare() { throw new Error('must not touch the ledger'); } },
    env, { sellerId: 'u-1', country: 'EG', listingId: 'lst-1' });
  assert.deepEqual(award,
    { awarded: 0, replayed: false, reason: 'referral_only' });
});

test('ordering: live earned upgrade first; legacy marker never ranks', () => {
  const medians = new Map([
    ['slow-boosted', { median_minutes: 600, samples: 10 }],
    ['fast', { median_minutes: 5, samples: 10 }],
  ]);
  const ranked = rankFastestResponse([
    { id: 'a', seller_id: 'slow-boosted', is_boosted: 1, sort_at: 9999 },
    { id: 'b', seller_id: 'fast', is_boosted: 0, sort_at: 1 },
  ], medians);
  assert.equal(ranked[0].id, 'b',
    'bare is_boosted flag without a live earned upgrade must not rank');
  const live = rankFastestResponse([
    { id: 'a', seller_id: 'slow-boosted', boost_kind: 'boost',
      boosted_until: Date.now() + 3600000, boost_strength: 1, sort_at: 9999 },
    { id: 'b', seller_id: 'fast', sort_at: 1 },
  ], medians);
  assert.equal(live[0].id, 'a', 'live earned upgrade ranks first');
  // Cursor carries the upgrade strength as part of the keyset tuple.
  const opts = { kind: 'browse', country: 'EG', sig: 'sig-1' };
  const legacy = Buffer.from(JSON.stringify(
    { v: 1, ...opts, boost: 1, key: 5, id: 'lst-1' })).toString('base64url');
  const decoded = decodeCursor(legacy, opts);
  assert.ok(decoded);
  assert.equal(decoded.boost, 1);
  const fresh = decodeCursor(
    encodeCursor({ ...opts, key: 5, id: 'lst-1', boost: 2 }), opts);
  assert.ok(fresh);
  assert.equal(fresh.boost, 2);
});

test('notifications: grant/stake kinds generic; earned kinds render', () => {
  for (const kind of ['coins_granted', 'viewing_stake']) {
    const { title, body } = renderNotificationText(
      kind, `notifications.${kind}.title`, { amount: 50 }, 'ar');
    assert.doesNotMatch(`${title} ${body}`,
      /عملات|رصيدك|تمييز إعلان|رهان|coins|balance/i, kind);
  }
  const earned = renderNotificationText(
    'coins_earned_referral',
    'notifications.coins_earned_referral.title', { amount: 20 }, 'ar');
  assert.match(`${earned.title} ${earned.body}`, /20/);
});

// --- legacy stake refund + free check-in (real migrations) ----------
let currentDb = null;
async function mintSession(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,' +
    'last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
    now, now, now + 86400000);
  return {
    authorization: `Bearer ${tok}`, 'content-type': 'application/json',
  };
}

function makeViewingDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql', '0012_gap_review.sql',
    '0026_locations_completeness.sql', '0013_phase3_media.sql',
    '0014_phase4_chat_auctions_calls.sql',
    '0015_phase4_offers_viewings_deals.sql',
    '0021_phase6_notifications.sql',
  ]) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'cars', 'سيارات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'cairo', now, now);
  ['seller-eg', 'buyer-eg'].forEach((id, i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@example.invalid`, `+20100000040${i}`, now, now, now);
  });
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
    'description,title_norm,desc_norm,price_minor,currency_code,price_type,status,' +
    'attrs_json,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-1', 'EG', 'seller-eg', 'cat-eg', 'city-cairo', 'lst-1', 'سيارة',
    'وصف', 'سيارة', 'وصف', 50000000, 'EGP', 'negotiable', 'active', '{}',
    now, now, now + 86400000, now, now);
  // Legacy balances: 100 granted, 10 held as stake for each party.
  for (const user of ['buyer-eg', 'seller-eg']) {
    ins('INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?)',
      `grant-${user}`, user, 'EG', 100, 100, 'welcome_bonus',
      `welcome:${user}`, now);
    ins('INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,ref_type,ref_id,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      `hold-${user}`, user, 'EG', -10, 90, 'meetup_stake_hold', 'viewing',
      'view-1', `meetup_stake_hold:view-1:${user}`, now);
  }
  ins('INSERT INTO viewing_appointments (id,country_code,listing_id,listing_title,' +
    'buyer_id,seller_id,proposer_id,proposed_at,place_name,status,stake_tier,' +
    'stake_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'view-1', 'EG', 'lst-1', 'سيارة', 'buyer-eg', 'seller-eg', 'buyer-eg',
    now + 5 * 60000, 'مول مصر، البوابة الرئيسية', 'accepted', 10,
    'disputed', now, now);
  // Buyer stake merely held; seller stake already burned pre-S06.
  // Both must come back exactly once.
  ins('INSERT INTO viewing_stakes (viewing_id,role,country_code,user_id,amount,status,placed_at) VALUES (?,?,?,?,?,?,?)',
    'view-1', 'buyer', 'EG', 'buyer-eg', 10, 'held', now);
  ins('INSERT INTO viewing_stakes (viewing_id,role,country_code,user_id,amount,status,placed_at) VALUES (?,?,?,?,?,?,?)',
    'view-1', 'seller', 'EG', 'seller-eg', 10, 'burned', now);
  return db;
}
const balance = (db, user) => db.prepare(
  'SELECT COALESCE(SUM(delta),0) AS b FROM coins_ledger WHERE user_id = ?',
).get(user).b;

test('legacy stakes refund once (incl. burned); check-in is free', async () => {
  const db = makeViewingDb();
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  const buyer = await mintSession('buyer-eg', 'EG');
  const call = (path, init) => handlePhase4OffersRoute(
    req(path, init), env, new URL(`https://api.invalid${path}`));
  assert.equal(balance(db, 'buyer-eg'), 90);
  assert.equal(balance(db, 'seller-eg'), 90);
  // Reading the viewing settles legacy stakes by refund only.
  const view = await call('/api/viewings/view-1',
    { method: 'GET', headers: buyer });
  assert.equal(view.status, 200);
  const viewBody = await view.json();
  assert.equal(viewBody.stake, null);
  assert.equal(balance(db, 'buyer-eg'), 100, 'held stake refunded');
  assert.equal(balance(db, 'seller-eg'), 100, 'burned stake restored');
  // Idempotent: a second read never double-refunds; rows are kept.
  const again = await call('/api/viewings/view-1',
    { method: 'GET', headers: buyer });
  assert.equal(again.status, 200);
  assert.equal(balance(db, 'buyer-eg'), 100);
  assert.equal(balance(db, 'seller-eg'), 100);
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM viewing_stakes WHERE status = 'refunded'",
  ).get().n, 2);
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS n FROM coins_ledger',
  ).get().n, 6, 'no ledger row deleted, only refund rows appended');
  // Stake routes are 410 even for a member.
  const stake = await call('/api/viewings/view-1/stake', {
    method: 'POST', headers: buyer, body: JSON.stringify({ tier: 10 }),
  });
  assert.equal(stake.status, 410);
  // Check-in needs no code/stake/balance; a code is refused explicitly.
  const coded = await call('/api/viewings/view-1/check-in', {
    method: 'POST', headers: buyer, body: JSON.stringify({ code: '123456' }),
  });
  assert.equal(coded.status, 422);
  const checked = await call('/api/viewings/view-1/check-in', {
    method: 'POST', headers: buyer, body: JSON.stringify({}),
  });
  assert.equal(checked.status, 200);
  const checkedBody = await checked.json();
  assert.ok(checkedBody.checkin.buyer_checked_in_at > 0);
  assert.equal(balance(db, 'buyer-eg'), 100, 'check-in moves no coins');
});

// --- source scan guard -------------------------------------------------
test('source scan: no payment surface survives in workers/src', () => {
  const srcDir = new URL('../src/', import.meta.url);
  const files = readdirSync(srcDir)
    .filter((f) => /\.(ts|mjs|mts)$/.test(f));
  assert.ok(files.length > 40);
  const read = (f) => readFileSync(new URL(f, srcDir), 'utf8');
  for (const file of files) {
    const text = read(file);
    // No ordering by showcase/paid featured anywhere; earned
    // upgrade ordering must require boost_kind (live spend marker).
    assert.doesNotMatch(text,
      /ORDER BY[^'"]*(showcase|paid)/i, file);
    // Ledger writes: refund-only legacy files + the referral-coins
    // core. No other file may mint or debit coins.
    if (/INSERT( OR IGNORE)? INTO coins_ledger/.test(text)) {
      assert.ok(
        ['phase4-offers.ts', 'remaining-routes.ts',
          'phase5-coins.ts'].includes(file),
        `${file} writes coins_ledger`);
      if (file !== 'phase5-coins.ts') {
        assert.match(text, /meetup_stake_refund/, file);
      }
    }
    // No grant / finance / ads / showcase handlers.
    assert.doesNotMatch(text,
      /function (coinsGrant|financeSummary|adsRoute|sellerShowcase|stakeOnViewing)\b/,
      file);
    // No economy notification templates.
    assert.doesNotMatch(text, /^\s*(coins_granted|viewing_stake):\s*\{/m, file);
  }
  // Admin flags: removed flags forced off; coins/referrals are the
  // earned system only.
  const admin = read('phase5-admin.ts');
  assert.match(admin, /coins: true, referrals: true/);
  assert.match(admin, /meetup_stakes: false/);
  assert.match(admin, /ads: false/);
  // Meta contract declares the no-payments law.
  assert.match(admin, /payments: false, wallet: false/);
  assert.match(admin, /coins: 'earned_referral_only'/);
});
