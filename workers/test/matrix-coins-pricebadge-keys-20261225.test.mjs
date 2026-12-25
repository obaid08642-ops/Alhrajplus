// watch-1342-next (LOCAL ONLY): coins/me 8 legacy keys + price-badge
// comparable law. Real SQLite + migrations 0001->0018 + D1 shim.
// Backend sources: server.py coins_me/_coins_recompute_level/
// _coins_spend_gate/_user_featured_count/price_badge and
// coins_economy.py compute_level/concurrent_limit/level_discount_pct.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5CoinsRoute } from '../src/phase5-coins.ts';
import { handleGroupCRoute } from '../src/groupc-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-watch1342-coins-badge';
const DAY = 86400_000;
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});
const callCoins = (db, path, init) => handlePhase5CoinsRoute(
  req(path, init), envWith(db), new URL(`https://api.invalid${path}`));
const callBadge = (db, path) => handleGroupCRoute(
  req(path), envWith(db), new URL(`https://api.invalid${path}`));
const bodyOf = async (res) => JSON.parse(await res.text());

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

let currentDb = null;
async function auth(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,' +
    'last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'),
    now, now, now + DAY);
  return { authorization: `Bearer ${tok}` };
}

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
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','Egypt','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','Saudi','Saudi','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc] of [['cat-eg-cars', 'EG'], ['cat-sa-cars', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      id, cc, 'cars', 'cars', now, now);
  }
  for (const [id, cc] of [['city-cairo', 'EG'], ['city-riyadh', 'SA']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, id, id, now, now);
  }
  const users = [
    ['seller-eg', 'EG', now, 'active'], ['buyer-eg', 'EG', null, 'active'],
    ['buyer-eg2', 'EG', null, 'active'], ['buyer-eg3', 'EG', null, 'active'],
    ['banned-eg', 'EG', null, 'banned'], ['seller-sa', 'SA', now, 'active'],
    ...[0, 1, 2, 3, 4].map((i) => [`inv-${i}`, 'EG', null, 'active']),
  ];
  users.forEach(([id, cc, verified, status], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,' +
      'email_verified_at,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`, `+20100000040${i}`,
      verified, status, now - 60 * DAY, now);
  });
  return { db, now };
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'eg-1', country_code: 'EG', seller_id: 'seller-eg',
    category_id: 'cat-eg-cars', city_id: 'city-cairo',
    price_minor: 100000, currency_code: 'EGP', price_type: 'fixed',
    status: 'active', expires_at: now + 7 * DAY, boosted_until: null,
    title: null, ...over,
  };
  const title = row.title ?? `listing ${row.id}`;
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,' +
    'title,description,title_norm,desc_norm,price_minor,currency_code,price_type,' +
    'status,attrs_json,sort_at,published_at,expires_at,boosted_until,' +
    'created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.id, title, 'desc', normalizeArabic(title), 'desc', row.price_minor,
    row.currency_code, row.price_type, row.status, '{}', now, now - DAY,
    row.expires_at, row.boosted_until, now - DAY, now,
  );
  return row;
}

test('coins/me: level_state, discount, gate, concurrent, warning, pending', async () => {
  const { db, now } = makeDb();
  // 49 active + 1 sold = 50 approved; an exact repost collapses.
  for (let i = 0; i < 49; i++) {
    seedListing(db, {
      id: `eg-a${i}`,
      boosted_until: i < 2 ? now + DAY : (i === 2 ? now - DAY : null),
    });
  }
  seedListing(db, { id: 'eg-sold', status: 'sold', boosted_until: now + DAY });
  seedListing(db, { id: 'eg-dupe', title: 'listing eg-a0' });
  for (const [buyer, stars] of [['buyer-eg', 5], ['buyer-eg2', 4], ['buyer-eg3', 4]]) {
    db.prepare(
      'INSERT INTO seller_ratings (id,country_code,seller_id,buyer_id,' +
      'listing_id,stars,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(`rate-${buyer}`, 'EG', 'seller-eg', buyer, 'eg-a0', stars, now, now);
  }
  // Admin overrides merge over defaults (warning window, L3 discount/limit).
  for (const [key, value] of [
    ['coins_expiry_warning_days', 7],
    ['level_discounts', { 3: 12 }],
    ['level_concurrent_limits', { 3: 5 }],
  ]) {
    db.prepare(
      'INSERT INTO economy_config (country_code,key,value_json,updated_at) ' +
      'VALUES (?,?,?,?)',
    ).run('EG', key, JSON.stringify(value), now);
  }
  let res = await callCoins(db, '/api/coins/me',
    { headers: await auth('seller-eg', 'EG') });
  assert.equal(res.status, 200);
  let body = await bodyOf(res);
  assert.equal(body.level, 3);
  assert.deepEqual(body.level_state, {
    level: 3, approved_listings: 50, qualified_invites: 0,
    rating_avg: 4.33, rating_count: 3, open_reports: 0, verified: true,
  });
  assert.equal(body.level_discount_pct, 12);
  assert.deepEqual(body.spend_gate, {
    allowed: true, verified: true, approved_listings: 50, reasons: [],
  });
  assert.equal(body.concurrent_featured_limit, 5);
  // 2 running boosts; the lapsed boost and the sold listing do not count.
  assert.equal(body.concurrent_featured_current, 2);
  assert.equal(body.warning_days, 7);
  assert.deepEqual(body.pending_publish, []);
  assert.deepEqual(body.pending_rollover, []);
  assert.equal(body.pending_coins, 0);

  // An open report breaks L3 (backend compute_level) -> L2, no discount.
  db.prepare(
    'INSERT INTO reports (id,country_code,reporter_id,target_type,target_id,' +
    'reason,created_at) VALUES (?,?,?,?,?,?,?)',
  ).run('rep-1', 'EG', 'buyer-eg', 'user', 'seller-eg', 'spam', now);
  res = await callCoins(db, '/api/coins/me',
    { headers: await auth('seller-eg', 'EG') });
  body = await bodyOf(res);
  assert.equal(body.level, 2);
  assert.equal(body.level_state.open_reports, 1);
  assert.equal(body.level_discount_pct, 0);
  assert.equal(body.concurrent_featured_limit, 2);
});

test('coins/me: unverified newcomer gate + invites raise level', async () => {
  const { db, now } = makeDb();
  let res = await callCoins(db, '/api/coins/me',
    { headers: await auth('buyer-eg', 'EG') });
  assert.equal(res.status, 200);
  let body = await bodyOf(res);
  assert.equal(body.level, 1);
  assert.equal(body.level_discount_pct, 0);
  assert.equal(body.concurrent_featured_limit, 1);
  assert.equal(body.concurrent_featured_current, 0);
  assert.equal(body.warning_days, 14);
  assert.deepEqual(body.spend_gate, {
    allowed: false, verified: false, approved_listings: 0,
    reasons: ['not_verified', 'no_approved_listing'],
  });
  assert.deepEqual(body.pending_publish, []);
  assert.deepEqual(body.pending_rollover, []);

  for (let i = 0; i < 5; i++) {
    db.prepare(
      'INSERT INTO referral_events (id,country_code,referrer_id,invitee_id,' +
      'code,status,created_at,qualified_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(`ref-${i}`, 'EG', 'buyer-eg', `inv-${i}`, 'CODE1234',
      'qualified', now - DAY, now);
  }
  res = await callCoins(db, '/api/coins/me',
    { headers: await auth('buyer-eg', 'EG') });
  body = await bodyOf(res);
  assert.equal(body.level, 2);
  assert.equal(body.level_state.qualified_invites, 5);
  assert.equal(body.concurrent_featured_limit, 2);
  // Level does not open the spend gate: still unverified, no listing.
  assert.equal(body.spend_gate.allowed, false);
});

test('price-badge: legacy keys on pass, comparable law excludes junk', async () => {
  const { db } = makeDb();
  seedListing(db, { id: 'sub-1', price_minor: 10000 });
  for (let i = 0; i < 4; i++) {
    seedListing(db, { id: `cmp-${i}`, price_minor: 20000 + i * 1000 });
  }
  // Junk that must not enter the sample: symbolic 1.00, foreign
  // currency, free, banned seller.
  seedListing(db, { id: 'cmp-symbolic', price_minor: 100 });
  seedListing(db, { id: 'cmp-usd', price_minor: 20000, currency_code: 'USD' });
  seedListing(db, { id: 'cmp-free', price_minor: 20000, price_type: 'free' });
  seedListing(db, { id: 'cmp-banned', price_minor: 20000, seller_id: 'banned-eg' });

  let res = await callBadge(db, '/api/ai/price-badge/sub-1?country_code=EG');
  assert.equal(res.status, 200);
  let body = await bodyOf(res);
  assert.equal(body.badge, 'deal');
  assert.equal(body.samples, 4);
  for (const key of ['label', 'sub', 'color', 'icon']) {
    assert.equal(typeof body[key], 'string', key);
    assert.ok(body[key].length > 0, key);
  }
  assert.equal(body.color, 'emerald');

  // Symbolic subject price and foreign-currency subject: no badge.
  seedListing(db, { id: 'sub-symbolic', price_minor: 100 });
  body = await bodyOf(await callBadge(
    db, '/api/ai/price-badge/sub-symbolic?country_code=EG'));
  assert.deepEqual(body, { badge: null });
  seedListing(db, { id: 'sub-usd', price_minor: 10000, currency_code: 'USD' });
  body = await bodyOf(await callBadge(
    db, '/api/ai/price-badge/sub-usd?country_code=EG'));
  assert.deepEqual(body, { badge: null });
  // Banned seller's listing is not publicly visible: no badge.
  seedListing(db, { id: 'sub-banned', price_minor: 10000, seller_id: 'banned-eg' });
  body = await bodyOf(await callBadge(
    db, '/api/ai/price-badge/sub-banned?country_code=EG'));
  assert.deepEqual(body, { badge: null });

  // Insufficient sample keeps the native reason shape, no fake label.
  const sa = {
    country_code: 'SA', seller_id: 'seller-sa',
    category_id: 'cat-sa-cars', city_id: 'city-riyadh', currency_code: 'SAR',
  };
  seedListing(db, { id: 'sa-sub', price_minor: 10000, ...sa });
  seedListing(db, { id: 'sa-cmp-0', price_minor: 20000, ...sa });
  seedListing(db, { id: 'sa-cmp-1', price_minor: 21000, ...sa });
  body = await bodyOf(await callBadge(
    db, '/api/ai/price-badge/sa-sub?country_code=SA'));
  assert.equal(body.badge, null);
  assert.equal(body.reason, 'insufficient_samples');
  assert.equal(body.samples, 2);
  assert.equal(body.label, undefined);
});
