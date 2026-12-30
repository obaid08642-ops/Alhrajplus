// Legacy coin balances are frozen per-country audit data; the
// earned-only balance reads 0 for them and publishing awards nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5CoinsRoute, awardPublishCoins } from '../src/phase5-coins.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-groupc57-coins-coins';
function d1Shim(db) {
  return { prepare(sql) { const stmt = db.prepare(sql);
    const wrap = (v) => ({ bind: (...m) => wrap([...v, ...m]),
      async all() { return { results: stmt.all(...v.map((x) => x ?? null)).map((r) => ({ ...r })) }; },
      async first() { const r = stmt.get(...v.map((x) => x ?? null)); return r ? { ...r } : null; },
      async run() { const i = stmt.run(...v.map((x) => x ?? null)); return { meta: { changes: Number(i.changes) } }; } });
    return wrap([]); },
    async batch(s) { const o = []; db.exec('BEGIN');
      try { for (const x of s) o.push(await x.run()); db.exec('COMMIT'); }
      catch (e) { db.exec('ROLLBACK'); throw e; } return o; } };
}
function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).filter((x) => x.endsWith('.sql')).sort())
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const now = Date.now(); const ins = (s, ...v) => db.prepare(s).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,0,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-EG', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES (?,?,'city',?,?,?,?)",
    'city-EG', 'EG', 'capital', 'العاصمة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-EG', 'EG', 'EG', 'u@eg.test', '+201000000001', 'user', now, now);
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'l-EG', 'EG', 'u-EG', 'cat-EG', 'city-EG', 'car-eg', 'سيارة', 'وصف',
    normalizeArabic('سيارة'), normalizeArabic('وصف'),
    500000, 'EGP', 'active', now, now, now + 86400000, now, now);
  return { db, env: { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY } };
}
const ledger = (db, id, user, cc, delta, after, key) =>
  db.prepare('INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,ref_type,ref_id,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, user, cc, delta, after, 'welcome_bonus', 'test', id, key, Date.now());

test('legacy balance frozen: coins/me reads 0, rows untouched', async () => {
  const { db, env } = makeEnv();
  ledger(db, 'c1', 'u-EG', 'EG', 100, 100, 'k-eg-1');
  db.prepare("UPDATE users SET country_code='SA' WHERE id='u-EG'").run();
  ledger(db, 'c2', 'u-EG', 'SA', 7, 7, 'k-sa-1');
  const sid = crypto.randomUUID(); const now = Date.now();
  const tok = await signSessionJwt({ sub: 'u-EG', country: 'SA', role: 'user', sid }, KEY, { nowMs: now });
  db.prepare('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sid, 'u-EG', await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
  const req = new Request('https://example.test/api/coins/me',
    { headers: { authorization: `Bearer ${tok}` } });
  const res = await handlePhase5CoinsRoute(req, env, new URL(req.url));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.balance, 0);
  assert.equal(body.purchasable, false);
  // Frozen: neither country's legacy rows moved or vanished.
  assert.equal(db.prepare(
    "SELECT COALESCE(SUM(delta),0) AS b FROM coins_ledger WHERE country_code='EG'").get().b, 100);
  assert.equal(db.prepare(
    "SELECT COALESCE(SUM(delta),0) AS b FROM coins_ledger WHERE country_code='SA'").get().b, 7);
});

test('publish hook awards nothing and writes no ledger row', async () => {
  const { db, env } = makeEnv();
  for (let i = 0; i < 2; i += 1) {
    const out = await awardPublishCoins(env.DB, env,
      { sellerId: 'u-EG', country: 'EG', listingId: 'l-EG' });
    assert.deepEqual(out,
      { awarded: 0, replayed: false, reason: 'referral_only' });
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM coins_ledger').get().n, 0);
});
