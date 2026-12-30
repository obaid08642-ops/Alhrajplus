// Earned-only referral coins (2026-12-30): wallet/missions/ads/
// welcome surfaces stay 410 for members and guests, legacy balances
// stay frozen (never spendable), publish awards nothing, and
// analytics keeps its bounded/no-PII/server-stamped-country rules.
// The full earn->spend->expiry contract lives in
// referral-coins-20261230.test.mjs. Real SQLite + migrations + shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  handlePhase5CoinsRoute, PHASE5_COINS_ROUTES, awardPublishCoins,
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
    '0031_boost_rank_scale.sql', '0051_referral_coins.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT OR IGNORE INTO economy_config (country_code,key,value_json,updated_by,updated_at) VALUES (?,?,?,?,?)',
      cc, 'referral_coins_epoch_ms', String(now - 1000), null, now);
  }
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


test('routes: earned-coin surface owned; unknown passes through', async () => {
  const { db } = makeDb();
  assert.ok(PHASE5_COINS_ROUTES.includes('GET /api/coins/me'));
  assert.ok(PHASE5_COINS_ROUTES.includes('POST /api/coins/spend'));
  assert.ok(PHASE5_COINS_ROUTES.includes('POST /api/referral/open'));
  assert.ok(!PHASE5_COINS_ROUTES.some((r) => /wallet|mission|ads/.test(r)));
  const unknown = await call(db, '/api/listings', { method: 'GET' });
  assert.equal(unknown, null);
  const wrongMethod = await call(db, '/api/analytics/events', { method: 'GET' });
  assert.equal(wrongMethod.status, 405);
});

test('removed surfaces are 410 for guest and member alike', async () => {
  const { db } = makeDb();
  const paths = [
    ['GET', '/api/coins/balance'],
    ['POST', '/api/coins/claim-welcome-bonus'],
    ['GET', '/api/wallet'],
    ['POST', '/api/wallet/topup'],
    ['GET', '/api/missions'], ['POST', '/api/missions/daily/claim'],
    ['GET', '/api/referral/leaderboard'],
    ['GET', '/api/ads'], ['POST', '/api/ads/ad-1/click'],
  ];
  for (const [method, path] of paths) {
    const guest = await call(db, path, { method });
    assert.equal(guest.status, 410, `guest ${method} ${path}`);
    const member = await call(db, path,
      await jsonInit(method, 'seller-eg', 'EG',
        method === 'GET' ? undefined : { amount: 100 }));
    assert.equal(member.status, 410, `member ${method} ${path}`);
    const body = await bodyOf(member);
    assert.equal(body.code, 'feature_removed');
    assert.equal(body.reason, 'no_payments_policy');
    assert.equal(body.purchasable, false);
  }
  assert.equal(ledgerCount(db, 'seller-eg'), 0, 'no credit/debit ever');
});

test('legacy balances stay frozen; publish awards nothing', async () => {
  const { db, now } = makeDb();
  db.prepare(
    'INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,' +
    'reason,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run('legacy-1', 'seller-eg', 'EG', 100, 100, 'welcome_bonus',
    'welcome:seller-eg', now - 400 * DAY);
  const env = envWith(db);
  const award = await awardPublishCoins(env.DB, env,
    { sellerId: 'seller-eg', country: 'EG', listingId: 'eg-1' });
  assert.deepEqual(award,
    { awarded: 0, replayed: false, reason: 'referral_only' });
  // Legacy welcome balance is not spendable: balance reads 0 and a
  // spend attempt is refused without touching the frozen row.
  const me = await bodyOf(await call(db, '/api/coins/me',
    await jsonInit('GET', 'seller-eg', 'EG')));
  assert.equal(me.balance, 0);
  const spend = await call(db, '/api/coins/spend',
    await jsonInit('POST', 'seller-eg', 'EG', {
      product_id: 'boost_24h', listing_id: 'eg-1',
      idempotency_key: 'legacy-spend-1',
    }));
  assert.equal(spend.status, 403);
  assert.equal(balance(db, 'seller-eg'), 100, 'frozen, never debited');
  assert.equal(ledgerCount(db, 'seller-eg'), 1, 'row kept for audit');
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
      name: 'listing.view', country: 'SA', props: {},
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
    [{ name: 'wallet.view', props: {} }, 'wallet event name'],
    [{ name: 'x.y', props: { wallet_balance: 5 } }, 'wallet prop'],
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
      authorization: 'Bearer not-a-real-token',
    },
    body: JSON.stringify({ name: 'a.b' }),
  });
  assert.equal(badToken.status, 401, 'invalid token never downgrades');
});

test('malformed analytics bodies and country conflicts rejected', async () => {
  const { db } = makeDb();
  const conflict = await call(db, '/api/analytics/events',
    guestJson({ name: 'app_open', country: 'SA', country_code: 'EG' }));
  assert.equal(conflict.status, 400);
  const malformed = await call(db, '/api/analytics/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json',
  });
  assert.equal(malformed.status, 400);
  // Removed paths stay 410 even with malformed bodies/countries.
  const economy = await call(db, '/api/wallet/topup?country=XX', {
    method: 'POST',
    headers: await auth('seller-eg', 'EG'),
    body: '{not json',
  });
  assert.equal(economy.status, 410);
  assert.equal(ledgerCount(db, 'seller-eg'), 0);
});
