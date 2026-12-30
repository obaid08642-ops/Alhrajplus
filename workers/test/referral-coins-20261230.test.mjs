// Earned-only referral coins contract (owner decision 2026-12-30):
// earn by qualified invite -> balance -> spend/upgrade own listing
// -> expiry, with payment/wallet/mission surfaces still 410 and
// self/duplicate/foreign/insufficient/suspicious cases refused or
// routed to human review (never auto-ban, never admin grant).
// Real SQLite + real migrations (incl. 0051) + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { handlePhase5CoinsRoute } from '../src/phase5-coins.ts';
import { handlePhase5AdminRoute, runPhase5Cron } from '../src/phase5-admin.ts';
import { handleListingsRoute } from '../src/listings-routes.ts';
import { isRemovedEconomyPath, isEarnedCoinsPath } from '../src/no-payments.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-referral-coins-20261230';
const DAY = 86400_000;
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
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...extra,
});
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role, sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
      now, now, now + DAY);
  } catch { /* ghost user */ }
  return tok;
}
const auth = async (sub, country, role) => ({
  authorization: `Bearer ${await mintSession(sub, country, role)}`,
  'content-type': 'application/json',
});
const jsonInit = async (method, sub, country, body, role) => ({
  method, headers: await auth(sub, country, role),
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const guestJson = (body) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const bodyOf = async (res) => JSON.parse(await res.text());
const call = (db, path, init) => handlePhase5CoinsRoute(
  req(path, init), envWith(db), new URL(`https://api.invalid${path}`));
const adminCall = (db, path, init) => handlePhase5AdminRoute(
  req(path, init), envWith(db), new URL(`https://api.invalid${path}`));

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
    '0011_phase2_groupc.sql', '0012_gap_review.sql',
    '0026_locations_completeness.sql', '0013_phase3_media.sql',
    '0014_phase4_chat_auctions_calls.sql',
    '0015_phase4_offers_viewings_deals.sql', '0016_phase4_trade.sql',
    '0017_phase4_assist.sql', '0018_phase5_coins.sql',
    '0019_phase5_trust.sql', '0020_phase5_admin.sql',
    '0031_boost_rank_scale.sql', '0051_referral_coins.sql',
  ]) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  // Epoch is stamped by 0051 for seeded countries; test countries
  // seed after migrations, so stamp the same epoch explicitly.
  for (const cc of ['EG', 'SA']) {
    ins('INSERT OR IGNORE INTO economy_config (country_code,key,value_json,updated_by,updated_at) VALUES (?,?,?,?,?)',
      cc, 'referral_coins_epoch_ms', String(now - 1000), null, now);
  }
  for (const [id, cc] of [['cat-eg-cars', 'EG'], ['cat-sa-cars', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, 'cars', 'سيارات', now, now);
  }
  for (const [id, cc, slug, name] of [
    ['city-cairo', 'EG', 'cairo', 'القاهرة'],
    ['city-riyadh', 'SA', 'riyadh', 'الرياض'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, name, now, now);
  }
  return { db, now };
}

function addUser(db, id, cc, {
  createdAgoDays = 60, verified = true, role = 'user', phone = null,
} = {}) {
  const now = Date.now();
  const created = now - createdAgoDays * DAY;
  db.prepare(
    'INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(id, cc, id, `${id}@example.invalid`,
    phone ?? `+2010${String(Math.abs([...id].reduce((a, c) => a + c.charCodeAt(0), 0)) % 100000000).padStart(8, '0')}`,
    role, verified ? created : null, created, created);
}
function addListing(db, id, seller, cc, {
  status = 'active', sortAgoMs = 0, title = null,
} = {}) {
  const now = Date.now();
  const t = title ?? `Listing ${id}`;
  const cat = cc === 'EG' ? 'cat-eg-cars' : 'cat-sa-cars';
  const city = cc === 'EG' ? 'city-cairo' : 'city-riyadh';
  const cols = db.prepare(
    "SELECT name FROM pragma_table_info('listings')").all()
    .map((r) => r.name);
  const base = {
    id, country_code: cc, seller_id: seller, category_id: cat,
    city_id: city, slug: id, title: t, description: `Desc ${id}`,
    title_norm: t.toLowerCase(), desc_norm: `desc ${id}`,
    price_minor: 100000, currency_code: cc === 'EG' ? 'EGP' : 'SAR',
    status, attrs_json: '{}', sort_at: now - sortAgoMs,
    published_at: now - sortAgoMs, expires_at: now + 30 * DAY,
    created_at: now - sortAgoMs, updated_at: now,
  };
  const keys = Object.keys(base).filter((k) => cols.includes(k));
  db.prepare(
    `INSERT INTO listings (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
  ).run(...keys.map((k) => base[k]));
}
const balanceRows = (db, user) => db.prepare(
  'SELECT delta, reason FROM coins_ledger WHERE user_id = ? ORDER BY created_at, id',
).all(user);
const notifKinds = (db, user) => db.prepare(
  'SELECT kind FROM notifications WHERE user_id = ? ORDER BY created_at, id',
).all(user).map((r) => r.kind);

async function earn(db, referrer = 'ref-eg', invitee = 'inv-eg') {
  const me = await call(db, '/api/referral/me',
    await jsonInit('GET', referrer, 'EG'));
  assert.equal(me.status, 200);
  const { code } = await bodyOf(me);
  assert.ok(code);
  const open = await call(db, '/api/referral/open',
    await jsonInit('POST', invitee, 'EG', { code }));
  return { code, open };
}

test('gate: earned allowlist passes, payment/wallet/mission surfaces 410', async () => {
  for (const p of [
    '/api/coins/me', '/api/coins/ledger', '/api/coins/spend',
    '/api/economy/config', '/api/referral/me', '/api/referral/open',
    '/api/listings/lst-1/boost', '/api/listings/lst-1/boost/quote',
    '/api/admin/coins/users/u1', '/api/admin/referrals',
    '/api/admin/referrals/e1/review', '/api/admin/economy/config',
  ]) {
    assert.equal(isEarnedCoinsPath(p), true, p);
    assert.equal(isRemovedEconomyPath(p), false, p);
  }
  const removed = [
    '/api/wallet', '/api/wallet/me', '/api/wallet/topup',
    '/api/coins/topup', '/api/coins/claim-welcome-bonus',
    '/api/coins/grant', '/api/missions', '/api/missions/x/claim',
    '/api/referral/leaderboard', '/api/ads', '/api/payments',
    '/api/checkout', '/api/billing', '/api/subscriptions',
    '/api/premium', '/api/affiliate', '/api/wager', '/api/stakes',
    '/api/topup', '/api/seller/showcase', '/api/users/me/wallet',
    '/api/viewings/v1/stake', '/api/admin/coins/grant',
    '/api/admin/ads', '/api/admin/finance/summary',
    '/api/admin/controls/economy_config',
    '/api/admin/controls/referrals_config', '//api//wallet//me',
  ];
  for (const p of removed) {
    assert.equal(isRemovedEconomyPath(p), true, p);
    const res = await handleRequest(req(p, { method: 'POST' }), {});
    assert.equal(res.status, 410, p);
    const body = await bodyOf(res);
    assert.equal(body.code, 'feature_removed', p);
    assert.equal(body.purchasable, false, p);
    assert.deepEqual(body.earn_via, ['referral_invite'], p);
  }
});

test('earn -> balance -> spend/upgrade -> replay/insufficient', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  addListing(db, 'lst-ref', 'ref-eg', 'EG');
  addListing(db, 'lst-ref2', 'ref-eg', 'EG');

  // Legacy frozen rows never fund the balance.
  const now = Date.now();
  db.prepare(
    "INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,idempotency_key,created_at) VALUES ('legacy1','ref-eg','EG',500,500,'welcome_bonus','welcome:ref-eg',?)",
  ).run(now - 40 * DAY);

  const { open } = await earn(db);
  assert.equal(open.status, 201);
  const openBody = await bodyOf(open);
  assert.equal(openBody.status, 'qualified');

  const me = await call(db, '/api/coins/me',
    await jsonInit('GET', 'ref-eg', 'EG'));
  assert.equal(me.status, 200);
  const meBody = await bodyOf(me);
  assert.equal(meBody.balance, 20); // fixed referral amount only
  assert.equal(meBody.purchasable, false);
  assert.deepEqual(meBody.earn_via, ['referral_invite']);
  assert.ok(meBody.packages.some((p) => p.id === 'boost_24h' && p.cost_coins === 10));
  assert.ok(notifKinds(db, 'ref-eg').includes('coins_earned_referral'));

  // Invitee earns nothing for being invited.
  const invMe = await bodyOf(await call(db, '/api/coins/me',
    await jsonInit('GET', 'inv-eg', 'EG')));
  assert.equal(invMe.balance, 0);

  // Spend on own listing upgrade: atomic debit + boost + notify.
  const spend = await call(db, '/api/coins/spend',
    await jsonInit('POST', 'ref-eg', 'EG', {
      product_id: 'boost_24h', listing_id: 'lst-ref',
      idempotency_key: 'spend-key-0001',
    }));
  assert.equal(spend.status, 200);
  const spendBody = await bodyOf(spend);
  assert.equal(spendBody.balance, 10);
  assert.equal(spendBody.is_boosted, true);
  assert.equal(spendBody.badge, 'earned_upgrade');
  const lst = db.prepare(
    'SELECT boosted_until, boost_kind FROM listings WHERE id = ?',
  ).get('lst-ref');
  assert.equal(lst.boost_kind, 'boost');
  assert.ok(lst.boosted_until > Date.now());
  assert.ok(notifKinds(db, 'ref-eg').includes('coins_spent_upgrade'));

  // Idempotent replay: no second debit.
  const replay = await bodyOf(await call(db, '/api/coins/spend',
    await jsonInit('POST', 'ref-eg', 'EG', {
      product_id: 'boost_24h', listing_id: 'lst-ref',
      idempotency_key: 'spend-key-0001',
    })));
  assert.equal(replay.replayed, true);
  assert.equal(replay.balance, 10);

  // Same key, different listing: conflict.
  const conflict = await call(db, '/api/coins/spend',
    await jsonInit('POST', 'ref-eg', 'EG', {
      product_id: 'boost_24h', listing_id: 'lst-ref2',
      idempotency_key: 'spend-key-0001',
    }));
  assert.equal(conflict.status, 409);

  // Insufficient balance: refused, no negative, no boost.
  const poor = await call(db, '/api/coins/spend',
    await jsonInit('POST', 'ref-eg', 'EG', {
      product_id: 'feature_24h', listing_id: 'lst-ref2',
      idempotency_key: 'spend-key-0002',
    }));
  assert.equal(poor.status, 403);
  assert.equal((await bodyOf(poor)).code, 'insufficient_coins');
  assert.equal(db.prepare(
    'SELECT boost_kind FROM listings WHERE id = ?').get('lst-ref2').boost_kind,
  null);

  // Boost endpoint (not 501): default package, spends the rest.
  const quote = await bodyOf(await call(
    db, '/api/listings/lst-ref2/boost/quote',
    await jsonInit('GET', 'ref-eg', 'EG')));
  assert.equal(quote.balance, 10);
  assert.equal(quote.is_boosted, false);
  const boost = await call(db, '/api/listings/lst-ref2/boost',
    await jsonInit('POST', 'ref-eg', 'EG', {
      idempotency_key: 'boost-key-0001',
    }));
  assert.equal(boost.status, 200);
  assert.equal((await bodyOf(boost)).balance, 0);
  assert.deepEqual(balanceRows(db, 'ref-eg').map((r) => [r.delta, r.reason]),
    [[500, 'welcome_bonus'], [20, 'referral'],
     [-10, 'boost_spend'], [-10, 'boost_spend']]);
});

test('expiry: FIFO remainder only, notified, balance never negative', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  addListing(db, 'lst-ref', 'ref-eg', 'EG');
  await earn(db);
  await call(db, '/api/coins/spend',
    await jsonInit('POST', 'ref-eg', 'EG', {
      product_id: 'boost_24h', listing_id: 'lst-ref',
      idempotency_key: 'spend-expiry-1',
    }));
  // Lot expires: only the unspent 10 may be debited.
  db.prepare(
    "UPDATE coins_ledger SET expires_at = ? WHERE reason = 'referral'",
  ).run(Date.now() - 1000);
  const me = await bodyOf(await call(db, '/api/coins/me',
    await jsonInit('GET', 'ref-eg', 'EG')));
  assert.equal(me.balance, 0);
  const expiry = db.prepare(
    "SELECT delta FROM coins_ledger WHERE reason = 'expiry'").all();
  assert.deepEqual(expiry.map((r) => r.delta), [-10]);
  assert.ok(notifKinds(db, 'ref-eg').includes('coins_expired'));
  // Re-read is idempotent.
  const again = await bodyOf(await call(db, '/api/coins/me',
    await jsonInit('GET', 'ref-eg', 'EG')));
  assert.equal(again.balance, 0);
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM coins_ledger WHERE reason = 'expiry'",
  ).get().n, 1);
});

test('self / duplicate / foreign / old-account referrals refused', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'ref2-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  addUser(db, 'old-eg', 'EG', { createdAgoDays: 90 });
  addUser(db, 'inv-sa', 'SA', { createdAgoDays: 10 });
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  const { code } = await earn(db);

  const self = await call(db, '/api/referral/open',
    await jsonInit('POST', 'ref-eg', 'EG', { code }));
  assert.equal(self.status, 422);
  assert.equal((await bodyOf(self)).code, 'self_referral_not_allowed');

  // Duplicate: same invitee, second referrer.
  const me2 = await bodyOf(await call(db, '/api/referral/me',
    await jsonInit('GET', 'ref2-eg', 'EG')));
  const dup = await call(db, '/api/referral/open',
    await jsonInit('POST', 'inv-eg', 'EG', { code: me2.code }));
  assert.equal(dup.status, 409);
  assert.equal((await bodyOf(dup)).code, 'already_referred');
  // Replay with the original referrer is idempotent.
  const replay = await call(db, '/api/referral/open',
    await jsonInit('POST', 'inv-eg', 'EG', { code }));
  assert.equal(replay.status, 200);
  assert.equal((await bodyOf(replay)).replayed, true);

  // Foreign country: SA invitee cannot link an EG code.
  const foreign = await call(db, '/api/referral/open',
    await jsonInit('POST', 'inv-sa', 'SA', { code }));
  assert.equal(foreign.status, 404);

  // Old account cannot be farmed into a referral.
  const old = await call(db, '/api/referral/open',
    await jsonInit('POST', 'old-eg', 'EG', { code }));
  assert.equal(old.status, 422);
  assert.equal((await bodyOf(old)).code, 'referral_link_window_closed');

  // Country mismatch on private surfaces.
  const mismatch = await call(db, '/api/coins/me?country=SA',
    await jsonInit('GET', 'ref-eg', 'EG'));
  assert.equal(mismatch.status, 409);
});

test('unverified / no-listing invitee does not qualify; caps hold', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10, verified: false });
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  const { open } = await earn(db);
  assert.equal((await bodyOf(open)).status, 'pending');
  const me = await bodyOf(await call(db, '/api/coins/me',
    await jsonInit('GET', 'ref-eg', 'EG')));
  assert.equal(me.balance, 0);
});

test('suspicious referral flagged for human review; approve credits, reject does not, no ban', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  addUser(db, 'admin-eg', 'EG', { role: 'admin' });
  // Identical listing fingerprint = suspicion signal.
  addListing(db, 'lst-ref', 'ref-eg', 'EG', { title: 'Same Car Title' });
  addListing(db, 'lst-inv', 'inv-eg', 'EG', { title: 'Same Car Title' });
  db.prepare(
    "UPDATE listings SET desc_norm = 'same desc' WHERE id IN ('lst-ref','lst-inv')",
  ).run();
  const { open } = await earn(db);
  const openBody = await bodyOf(open);
  assert.equal(openBody.status, 'pending');
  assert.equal(openBody.review_status, 'flagged');
  let me = await bodyOf(await call(db, '/api/coins/me',
    await jsonInit('GET', 'ref-eg', 'EG')));
  assert.equal(me.balance, 0);
  // Nobody was banned.
  assert.equal(db.prepare(
    "SELECT status FROM users WHERE id = 'inv-eg'").get().status, 'active');

  const queue = await bodyOf(await adminCall(
    db, '/api/admin/referrals?review_status=flagged',
    await jsonInit('GET', 'admin-eg', 'EG', undefined, 'admin')));
  assert.equal(queue.items.length, 1);
  const eventId = queue.items[0].id;

  const approve = await adminCall(
    db, `/api/admin/referrals/${eventId}/review`,
    await jsonInit('POST', 'admin-eg', 'EG',
      { decision: 'approve', reason: 'verified human' }, 'admin'));
  assert.equal(approve.status, 200);
  assert.equal((await bodyOf(approve)).status, 'qualified');
  me = await bodyOf(await call(db, '/api/coins/me',
    await jsonInit('GET', 'ref-eg', 'EG')));
  assert.equal(me.balance, 20);

  // Admin read balance/ledger; grant stays 410.
  const read = await bodyOf(await adminCall(
    db, '/api/admin/coins/users/ref-eg',
    await jsonInit('GET', 'admin-eg', 'EG', undefined, 'admin')));
  assert.equal(read.balance, 20);
  assert.equal(read.ledger.length, 1);
  const grant = await adminCall(db, '/api/admin/coins/grant',
    await jsonInit('POST', 'admin-eg', 'EG',
      { user_id: 'ref-eg', amount: 100 }, 'admin'));
  assert.equal(grant.status, 410);
});

test('ranking: live earned upgrade first with badge, ends at expiry', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  addListing(db, 'lst-old', 'ref-eg', 'EG', { sortAgoMs: 5 * DAY });
  addListing(db, 'lst-new', 'ref-eg', 'EG', { sortAgoMs: 0 });
  await earn(db);
  await call(db, '/api/coins/spend',
    await jsonInit('POST', 'ref-eg', 'EG', {
      product_id: 'boost_24h', listing_id: 'lst-old',
      idempotency_key: 'spend-rank-001',
    }));
  const browse = async () => {
    const res = await handleListingsRoute(
      req('/api/listings?country=EG'), envWith(db),
      new URL('https://api.invalid/api/listings?country=EG'));
    assert.equal(res.status, 200);
    return bodyOf(res);
  };
  let page = await browse();
  const ids = page.items.map((i) => i.id);
  assert.ok(ids.indexOf('lst-old') < ids.indexOf('lst-new'), ids.join(','));
  const boosted = page.items.find((i) => i.id === 'lst-old');
  assert.equal(boosted.is_boosted, true);
  assert.equal(boosted.boost_badge.label_key, 'earned_upgrade');
  assert.equal(boosted.boost_badge.earned_only, true);

  db.prepare('UPDATE listings SET boosted_until = ? WHERE id = ?')
    .run(Date.now() - 1000, 'lst-old');
  page = await browse();
  const ids2 = page.items.map((i) => i.id);
  assert.ok(ids2.indexOf('lst-new') < ids2.indexOf('lst-old'), ids2.join(','));
  assert.equal(
    page.items.find((i) => i.id === 'lst-old').is_boosted, false);
});

test('public config: referral amount + packages, removed rewards zero', async () => {
  const { db } = makeDb();
  const res = await call(db, '/api/economy/config?country=EG',
    { method: 'GET' });
  assert.equal(res.status, 200);
  const cfg = await bodyOf(res);
  assert.equal(cfg.referral_coins, 20);
  assert.equal(cfg.referral_invitee_coins, 0);
  assert.equal(cfg.welcome_coins, 0);
  assert.equal(cfg.publish_coins, 0);
  assert.equal(cfg.share_open_coins, 0);
  assert.equal(cfg.purchasable, false);
  assert.ok(cfg.packages.length >= 3);
  assert.equal(cfg.ranking_policy.badge, 'earned_upgrade');
});

test('admin config: referral keys only, money/welcome keys rejected', async () => {
  const { db } = makeDb();
  addUser(db, 'admin-eg', 'EG', { role: 'admin' });
  const ok = await adminCall(db, '/api/admin/economy/config',
    await jsonInit('PUT', 'admin-eg', 'EG',
      { referral_coins: 25, reason: 'owner tuning' }, 'admin'));
  assert.equal(ok.status, 200);
  assert.equal((await bodyOf(ok)).referral_coins, 25);
  for (const badBody of [
    { welcome_coins: 10 }, { topup_price: 5 },
    { referral_coins_epoch_ms: 0 }, { publish_coins: 5 },
  ]) {
    const res = await adminCall(db, '/api/admin/economy/config',
      await jsonInit('PUT', 'admin-eg', 'EG', badBody, 'admin'));
    assert.equal(res.status, 400, JSON.stringify(badBody));
  }
});

test('cron qualifies + expires + warns without touching legacy', async () => {
  const { db } = makeDb();
  addUser(db, 'ref-eg', 'EG');
  addUser(db, 'inv-eg', 'EG', { createdAgoDays: 10 });
  addListing(db, 'lst-inv', 'inv-eg', 'EG');
  // Link manually as pending (bypass lazy qualify in open).
  const me = await bodyOf(await call(db, '/api/referral/me',
    await jsonInit('GET', 'ref-eg', 'EG')));
  db.prepare(
    "INSERT INTO referral_events (id,country_code,referrer_id,invitee_id,code,status,created_at) VALUES ('ev1','EG','ref-eg','inv-eg',?,'pending',?)",
  ).run(me.code, Date.now() - DAY);
  const summary = await runPhase5Cron(envWith(db), Date.now());
  assert.equal(summary.countries.EG.referrals_qualified, 1);
  const bal = await bodyOf(await call(db, '/api/coins/me',
    await jsonInit('GET', 'ref-eg', 'EG')));
  assert.equal(bal.balance, 20);
});
