// S06: the economy config surface is removed — guest config and
// admin economy PUT both answer 410; stored rows stay frozen.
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

test('guest economy config is an explicit 410', async () => {
  const db = makeDb();
  const { status, json } = await guestConfig(db);
  assert.equal(status, 410);
  assert.equal(json.code, 'feature_removed');
  assert.equal(json.reason, 'no_payments_policy');
  assert.equal(json.free, true);
});

test('stored economy_config rows cannot resurrect the economy', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare(
    'INSERT INTO economy_config (country_code,key,value_json,updated_by,updated_at) VALUES (?,?,?,?,?)',
  ).run('EG', 'referral_enabled', 'true', 'admin-eg', now);
  const { status } = await guestConfig(db);
  assert.equal(status, 410);
  // Frozen, not deleted.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM economy_config').get().n, 1);
});

test('admin economy PUT is 410 even for a real admin', async () => {
  const db = makeDb();
  for (const body of [
    { config: { referral_enabled: true } },
    { config: { coin_price: 10 } },
    {},
  ]) {
    const res = await adminPut(db, body);
    assert.equal(res.status, 410, JSON.stringify(body));
    assert.equal(res.json.code, 'feature_removed');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM economy_config').get().n, 0);
});
