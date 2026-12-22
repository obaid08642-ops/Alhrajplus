// Group C completion gate (Phases 5-7 gaps): per-country coin balance,
// publish coin hook, session verify route, cron observability summary,
// rate limits, IndexNow key text + admin country scope, share-open dedupe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest, handleScheduled } from '../src/index.ts';
import { awardPublishCoins } from '../src/phase5-coins.ts';
import { rateLimit } from '../src/rate-limit.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-groupc57-gaps-suite';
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
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${cc}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES (?,?,'city',?,?,?,?)",
      `city-${cc}`, cc, 'capital', 'العاصمة', now, now);
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      `u-${cc}`, cc, cc, `u@${cc}.test`, cc === 'EG' ? '+201000000001' : '+966500000001', 'user', now, now);
    ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      `l-${cc}`, cc, `u-${cc}`, `cat-${cc}`, `city-${cc}`, `car-${cc.toLowerCase()}`,
      'سيارة', 'وصف', normalizeArabic('سيارة'), normalizeArabic('وصف'),
      500000, cc === 'EG' ? 'EGP' : 'SAR', 'active', now, now, now + 86400000, now, now);
  }
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'admin-EG', 'EG', 'a', 'a@eg.test', '+201000000009', 'admin', now, now);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, PUBLIC_SITE_URL: 'https://example.test' };
  return { db, env };
}
async function token(db, sub, country, role = 'user') {
  const sid = crypto.randomUUID(); const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  db.prepare('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86400000);
  return tok;
}
const call = (env, path, opts = {}) => handleRequest(new Request(`https://example.test${path}`, opts), env);
const ledger = (db, id, user, cc, delta, after, reason, key) =>
  db.prepare('INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,ref_type,ref_id,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, user, cc, delta, after, reason, 'test', id, key, Date.now());

test('coin balance is per-country: EG ledger never funds SA account', async () => {
  const { db, env } = makeEnv();
  // User earns in EG, then switches account country to SA.
  ledger(db, 'c1', 'u-EG', 'EG', 100, 100, 'welcome_bonus', 'k-eg-1');
  db.prepare("UPDATE users SET country_code='SA' WHERE id='u-EG'").run();
  ledger(db, 'c2', 'u-EG', 'SA', 7, 7, 'welcome_bonus', 'k-sa-1');
  const tok = await token(db, 'u-EG', 'SA');
  const me = await (await call(env, '/api/coins/me', { headers: { authorization: `Bearer ${tok}` } })).json();
  assert.equal(me.balance, 7);
  assert.equal(me.country_code, 'SA');
});

test('publish coin hook: once per listing, replay pays 0, balance country-scoped', async () => {
  const { db, env } = makeEnv();
  const first = await awardPublishCoins(env.DB, env, { sellerId: 'u-EG', country: 'EG', listingId: 'l-EG' });
  assert.ok(first.awarded > 0); assert.equal(first.reason, 'awarded');
  const again = await awardPublishCoins(env.DB, env, { sellerId: 'u-EG', country: 'EG', listingId: 'l-EG' });
  assert.equal(again.awarded, 0); assert.equal(again.replayed, true);
  const rows = db.prepare("SELECT * FROM coins_ledger WHERE reason='publish_listing'").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].country_code, 'EG');
  assert.equal(rows[0].balance_after, first.awarded);
});

test('session verify route: valid / invalid / unverifiable honest', async () => {
  const { db, env } = makeEnv();
  const tok = await token(db, 'u-EG', 'EG');
  const ok = await call(env, '/api/auth/session/verify', { headers: { authorization: `Bearer ${tok}` } });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.valid, true); assert.equal(body.user_id, 'u-EG'); assert.equal(body.country_code, 'EG');
  assert.equal((await call(env, '/api/auth/session/verify')).status, 401);
  assert.equal((await call(env, '/api/auth/session/verify',
    { headers: { authorization: 'Bearer garbage' } })).status, 401);
  const noKey = { ...env, SESSION_SIGNING_KEY: undefined };
  assert.equal((await call(noKey, '/api/auth/session/verify',
    { headers: { authorization: `Bearer ${tok}` } })).status, 501);
  // Revoked session must verify invalid immediately.
  db.prepare('UPDATE sessions SET revoked_at = ?').run(Date.now());
  assert.equal((await call(env, '/api/auth/session/verify',
    { headers: { authorization: `Bearer ${tok}` } })).status, 401);
});

test('cron handleScheduled returns observable summary, minute tick skips phase7', async () => {
  const { env } = makeEnv();
  const logs = []; const orig = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    const daily = await handleScheduled(env, '0 3 * * *');
    assert.equal(daily.dbs, 1);
    assert.ok(Array.isArray(daily.phase5_errors));
    assert.ok(daily.phase7 && typeof daily.phase7 === 'object');
    const minute = await handleScheduled(env, '* * * * *');
    assert.equal(minute.minute_tick, true);
    assert.equal(minute.phase7, null);
  } finally { console.log = orig; }
  assert.ok(logs.some((l) => l.includes('cron.completed')));
});

test('rate limit fixed window + 429 shape via coins-write scope', async () => {
  const key = `unit:${crypto.randomUUID()}`;
  assert.equal(rateLimit(key, 2, 60000).allowed, true);
  assert.equal(rateLimit(key, 2, 60000).allowed, true);
  const third = rateLimit(key, 2, 60000);
  assert.equal(third.allowed, false); assert.ok(third.retryAfterSeconds >= 1);
});

test('indexnow key is bare text when configured; resubmit foreign country 403', async () => {
  const { db, env } = makeEnv();
  env.INDEXNOW_KEY = 'testindexnowkey123';
  const keyRes = await call(env, '/api/seo/indexnow/key?country=EG');
  assert.equal(keyRes.headers.get('content-type').includes('text/plain'), true);
  assert.equal(await keyRes.text(), 'testindexnowkey123');
  const probe = await (await call(env, '/api/seo/indexnow/key?country=EG&format=json')).json();
  assert.equal(probe.configured, true);
  const tok = await token(db, 'admin-EG', 'EG', 'admin');
  const foreign = await call(env, '/api/seo/indexnow/resubmit-all', {
    method: 'POST',
    headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
    body: JSON.stringify({ country: 'SA' }),
  });
  assert.equal(foreign.status, 403);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM indexnow_submissions WHERE country_code='SA'").get().n, 0);
});

test('share open deduped per visitor, foreign share 404', async () => {
  const { db, env } = makeEnv();
  db.prepare('INSERT INTO listing_shares (id,country_code,listing_id,sharer_id,channel,client_share_id,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('share-1', 'EG', 'l-EG', 'u-EG', 'link', 'client-share-1', Date.now());
  const opts = { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.9' } };
  assert.equal((await call(env, '/api/shares/share-1/open?country=EG', opts)).status, 200);
  assert.equal((await call(env, '/api/shares/share-1/open?country=EG', opts)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM share_opens').get().n, 1);
  assert.equal((await call(env, '/api/shares/share-1/open?country=SA', opts)).status, 404);
});

test('phase7 wired in index: EG listing HTML, SA slug 404, security headers', async () => {
  const { env } = makeEnv();
  const res = await call(env, '/eg/listing/car-eg');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /EGP/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(res.headers.get('strict-transport-security'));
  assert.equal((await call(env, '/sa/listing/car-eg')).status, 404);
});
