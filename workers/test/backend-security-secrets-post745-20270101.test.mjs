// Backend/security/secrets audit slice (post-745, 2027-01-01):
// 1. Sample (is_demo) listings and non-active sellers must not move
//    comparable-price statistics (valuation, price-position,
//    risk-preview percentile) -- owner law: samples never enter
//    market stats. Before the fix all three queries counted them.
// 2. Removed payment surfaces answer 410 for case/percent-encoded
//    spellings too, while the earned-coins allowlist stays exact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { isRemovedEconomyPath, isEarnedCoinsPath }
  from '../src/no-payments.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-backend-security-post745';
let currentDb = null;

function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() {
        return { results: stmt.all(...values.map((v) => v ?? null))
          .map((r) => ({ ...r })) };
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
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'cars', 'سيارات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'capital', 'العاصمة', now, now);
  let userSeq = 0;
  const user = (id, status = 'active') => ins(
    'INSERT INTO users (id,country_code,display_name,email,phone_e164,role,status,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', id, `${id}@eg.test`, `+2010${String(1000000 + userSeq++).slice(1)}`, 'user', status,
    now, now, now);
  // 9 active sellers (subject + 8 comparables), 1 banned seller.
  for (let i = 0; i < 9; i += 1) user(`seller-${i}`);
  user('seller-banned', 'banned');
  const listing = (id, seller, priceMinor, isDemo, expires = now + 86400000) => ins(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,published_at,expires_at,is_demo,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, 'EG', seller, 'cat-eg', 'city-eg', id, `سيارة ${id}`,
    'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة'),
    normalizeArabic('وصف'), priceMinor, 'EGP', 'fixed', 'active',
    now, now, expires, isDemo, now, now);
  listing('l-subject', 'seller-0', 100000, 0);
  // 8 real comparables at 1000 EGP each (100000 minor).
  for (let i = 1; i <= 8; i += 1) listing(`l-real-${i}`, `seller-${i}`, 100000, 0);
  // Poison: 5 samples + 1 banned-seller + 1 expired real, all at
  // 100x the real price. None may enter any comparable set.
  for (let i = 1; i <= 5; i += 1) listing(`l-demo-${i}`, 'seller-1', 10000000, 1);
  listing('l-banned', 'seller-banned', 10000000, 0);
  listing('l-expired', 'seller-2', 10000000, 0, now - 1000);
  const env = { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
  return { db, env, now };
}

async function mint(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(`${tok}:r`),
    now, now, now + 86400000);
  return { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
}
const call = (env, path, init) => handleRequest(
  new Request(`https://example.test${path}`, init), env);

test('valuation: samples/banned/expired do not move the estimate', async () => {
  const { env } = makeEnv();
  const res = await call(env, '/api/listings/l-subject/valuation?country=EG');
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.estimate_samples, 8);
  assert.equal(body.estimate.samples, 8);
  assert.equal(body.estimate.median, 1000);
  assert.equal(body.estimate.max ?? body.estimate.p75, 1000);
});

test('price-position: comparable set is real active listings only', async () => {
  const { env } = makeEnv();
  const res = await call(env, '/api/listings/l-subject/price-position?country=EG');
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.position.samples, 8);
  assert.equal(body.position.max, 1000);
  assert.equal(body.position.median, 1000);
});

test('risk-preview percentile: samples/banned/expired excluded', async () => {
  const { env } = makeEnv();
  const h = await mint('seller-0');
  const res = await call(env, '/api/listings/risk-preview', {
    method: 'POST', headers: h,
    body: JSON.stringify({
      title: 'سيارة للبيع بحالة ممتازة', description: 'وصف كافٍ للإعلان هنا بالتفصيل',
      category: 'cars', price: 1000, images: [],
    }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.ok(body.price_percentile, JSON.stringify(body));
  // 9 real active (subject included: preview has no exclude id);
  // poison rows would make samples 16 and the median explode.
  assert.equal(body.price_percentile.samples, 9);
  assert.equal(body.price_percentile.median, 1000);
});

test('no-payments gate: case/encoded spellings still 410, allowlist exact', () => {
  for (const p of ['/api/WALLET', '/api/%77allet', '/api/coins%2fgrant',
    '/api/Subscriptions', '/api/admin/coins/grant', '/api/COINS/ME']) {
    assert.equal(isRemovedEconomyPath(p), true, p);
  }
  for (const p of ['/api/coins/me', '/api/coins/spend',
    '/api/listings/l-1/boost', '/api/search', '/api/viewings/v-1/check-in']) {
    assert.equal(isRemovedEconomyPath(p), false, p);
  }
  assert.equal(isEarnedCoinsPath('/api/coins/me'), true);
  assert.equal(isEarnedCoinsPath('/api/COINS/ME'), false);
});
