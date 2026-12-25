// Matrix parity 2026-12-25: GET /api/economy/config missed 22 of the
// FastAPI ECONOMY_PUBLIC_KEYS (backend/coins_economy.py). Defaults must
// equal ECONOMY_DEFAULTS exactly, per-country economy_config rows must
// override them (int/bool/dict), malformed rows must fall back, and the
// admin PUT whitelist must accept the same keys (earned-only: money
// knobs still rejected). Real SQLite + every real migration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5CoinsRoute } from '../src/phase5-coins.ts';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-matrix-economy-config';
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
        async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}
const envWith = (db) => ({ DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' });

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)").run(now, now);
  db.prepare("INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES ('admin-eg','EG','admin-eg','admin@eg.test','+201000000000','admin',?,?)").run(now, now);
  return db;
}
async function guestConfig(db, path = '/api/economy/config?country=EG') {
  const req = new Request(`https://api.invalid${path}`);
  const res = await handlePhase5CoinsRoute(req, envWith(db), new URL(req.url));
  return { status: res.status, json: await res.json() };
}
async function adminPut(db, body) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub: 'admin-eg', country: 'EG', role: 'admin', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, 'admin-eg', await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  const req = new Request('https://api.invalid/api/admin/economy/config', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
    body: JSON.stringify(body),
  });
  const res = await handlePhase5AdminRoute(req, envWith(db), new URL(req.url));
  return { status: res.status, json: await res.json().catch(() => null) };
}

// The 22 keys the matrix found missing, with ECONOMY_DEFAULTS values.
const EXPECTED = {
  share_open_coins: 1, referral_enabled: true, share_rewards_enabled: true,
  concurrent_featured_limit: 1,
  level_concurrent_limits: { 1: 1, 2: 2, 3: 3, 4: 3 },
  inventory_cap_pct: 20, scarcity_threshold_pct: 15, scarcity_markup_pct: 50,
  coins_expiry_warning_days: 14, publish_daily_cap: 30, publish_hold_hours: 48,
  publish_clawback_days: 7,
  publish_milestones: { 5: 25, 10: 50, 25: 100, 50: 200, 100: 400, 250: 800 },
  referral_milestones: { 5: 50, 10: 120, 25: 300, 50: 700 },
  referral_monthly_cap: 200, share_daily_cap: 10,
  publish_network_daily_cap: 90, share_network_daily_cap: 20,
  share_visitor_daily_cap: 3, referral_network_monthly_cap: 200,
  welcome_network_daily_cap: 300, level_discounts: { 3: 10, 4: 15 },
};

test('guest config carries all 22 keys at FastAPI defaults', async () => {
  const db = makeDb();
  const { status, json } = await guestConfig(db);
  assert.equal(status, 200);
  for (const [k, v] of Object.entries(EXPECTED)) assert.deepEqual(json[k], v, k);
  assert.equal(json.purchasable, false);
  assert.equal(json.coins, 'earned_only_never_money');
});

test('economy_config rows override; malformed rows fall back to defaults', async () => {
  const db = makeDb();
  const now = Date.now();
  const ins = (k, v) => db.prepare(
    'INSERT INTO economy_config (country_code,key,value_json,updated_by,updated_at) VALUES (?,?,?,?,?)',
  ).run('EG', k, JSON.stringify(v), 'admin-eg', now);
  ins('publish_daily_cap', 45);
  ins('referral_enabled', false);
  ins('level_discounts', { 2: 5, 3: 12 }); // merges over defaults
  ins('publish_milestones', { 3: 15 }); // replaces wholesale
  ins('share_daily_cap', 999999); // out of range -> default
  ins('share_rewards_enabled', 'yes'); // not boolean -> default
  ins('level_concurrent_limits', { 1: 0 }); // value below min -> default
  ins('welcome_network_daily_cap', 12.5); // non-integer -> default
  const { json } = await guestConfig(db);
  assert.equal(json.publish_daily_cap, 45);
  assert.equal(json.referral_enabled, false);
  assert.deepEqual(json.level_discounts, { 2: 5, 3: 12, 4: 15 });
  assert.deepEqual(json.publish_milestones, { 3: 15 });
  assert.equal(json.share_daily_cap, 10);
  assert.equal(json.share_rewards_enabled, true);
  assert.deepEqual(json.level_concurrent_limits, EXPECTED.level_concurrent_limits);
  assert.equal(json.welcome_network_daily_cap, 300);
});

test('admin PUT accepts the new keys and config reflects them; bad input 400', async () => {
  const db = makeDb();
  const ok = await adminPut(db, { config: {
    coins_expiry_warning_days: 7, share_rewards_enabled: false,
    referral_milestones: { 5: 60 }, level_concurrent_limits: { 1: 2 },
  } });
  assert.equal(ok.status, 200);
  const { json } = await guestConfig(db);
  assert.equal(json.coins_expiry_warning_days, 7);
  assert.equal(json.share_rewards_enabled, false);
  assert.deepEqual(json.referral_milestones, { 5: 60 });
  assert.deepEqual(json.level_concurrent_limits, { 1: 2, 2: 2, 3: 3, 4: 3 });
  for (const badBody of [
    { config: { referral_enabled: 1 } },
    { config: { level_discounts: { 3: 95 } } },
    { config: { publish_milestones: { x: 5 } } },
    { config: { inventory_cap_pct: 101 } },
    { config: { coin_price: 10 } },
  ]) {
    assert.equal((await adminPut(db, badBody)).status, 400, JSON.stringify(badBody));
  }
});
