// Earned-only config: guest config exposes referral/packages with
// removed rewards pinned to 0; admin PUT accepts referral keys only
// and rejects money keys; stored legacy rows cannot resurrect them.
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

test('guest economy config is referral-only and purchasable=false', async () => {
  const db = makeDb();
  const { status, json } = await guestConfig(db);
  assert.equal(status, 200);
  assert.equal(json.purchasable, false);
  assert.equal(json.referral_coins, 20);
  assert.equal(json.welcome_coins, 0);
  assert.equal(json.missions_enabled, false);
});

test('stored legacy rows cannot resurrect removed rewards', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare(
    'INSERT INTO economy_config (country_code,key,value_json,updated_by,updated_at) VALUES (?,?,?,?,?)',
  ).run('EG', 'welcome_coins', '500', 'admin-eg', now);
  const { status, json } = await guestConfig(db);
  assert.equal(status, 200);
  assert.equal(json.welcome_coins, 0, 'stored welcome row stays inert');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM economy_config WHERE key='welcome_coins'").get().n, 1);
});

test('admin economy PUT: referral keys ok, money keys rejected', async () => {
  const db = makeDb();
  const ok = await adminPut(db, { config: { referral_coins: 25 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  for (const body of [
    { config: { coin_price: 10 } },
    { config: { welcome_coins: 10 } },
    {},
  ]) {
    const res = await adminPut(db, body);
    assert.ok([400, 422].includes(res.status), JSON.stringify(body));
  }
  const bad = db.prepare(
    "SELECT key FROM economy_config WHERE key IN ('coin_price','welcome_coins')").all();
  assert.deepEqual(bad, []);
});
