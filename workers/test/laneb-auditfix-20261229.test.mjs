// Lane B backend audit fixes (2026-12-29): guest-write abuse caps,
// cron retention for unbounded ledger tables, locations-admin N+1 /
// LIKE-wildcard / unbounded-input fixes, self-referral ordering.
// Real SQLite, all real migrations, real handlers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { abuseRateLimitFor } from '../src/rate-limit.ts';
import { handleRequest, handleScheduled } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-laneb-auditfix-20261229';
const DAY = 86_400_000;
let queries = 0;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          queries += 1;
          return { results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })) };
        },
        async first() {
          queries += 1;
          const row = stmt.get(...values.map((v) => v ?? null));
          return row ? { ...row } : null;
        },
        async run() {
          queries += 1;
          const info = stmt.run(...values.map((v) => v ?? null));
          return { meta: { changes: Number(info.changes) } };
        },
      });
      return wrap([]);
    },
    async batch(stmts) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins(`INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at)
       VALUES ('admin-eg','EG','Admin','admin','active',?,?),
              ('user-eg','EG','User','user','active',?,?)`,
    now, now, now, now);
  return db;
}

const envFor = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});

async function mint(db, sub, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  db.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(`${tok}:r`),
    now, now, now + DAY);
  return { authorization: `Bearer ${tok}`,
    'content-type': 'application/json' };
}

test('guest-write ledger surfaces carry burst caps', () => {
  assert.deepEqual(abuseRateLimitFor('POST', '/api/analytics/events'),
    { scope: 'analytics-write', limit: 30, windowMs: 60000 });
  // Ads writes are 410-gated; referral open is capped.
  assert.equal(abuseRateLimitFor('POST', '/api/ads/ad1/impression'), null);
  assert.equal(abuseRateLimitFor('POST', '/api/ads/ad1/click'), null);
  assert.deepEqual(abuseRateLimitFor('POST', '/api/search/event'),
    { scope: 'public-write', limit: 60, windowMs: 60000 });
  assert.deepEqual(abuseRateLimitFor('POST', '/api/search/log'),
    { scope: 'public-write', limit: 60, windowMs: 60000 });
  assert.deepEqual(abuseRateLimitFor('POST', '/api/referral/open'),
    { scope: 'referral-open', limit: 30, windowMs: 60000 });
  // Reads and unrelated writes stay uncapped here.
  assert.equal(abuseRateLimitFor('GET', '/api/analytics/events'), null);
  assert.equal(abuseRateLimitFor('POST', '/api/ads/ad1/view'), null);
  assert.equal(abuseRateLimitFor('POST', '/api/listings'), null);
});

test('daily cron retention bounds guest-write ledgers, keeps live rows', async () => {
  const db = makeDb();
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins(`INSERT INTO analytics_events (id,country_code,user_id,event_name,props_json,created_at)
       VALUES ('ae-old','EG',NULL,'page_view','{}',?),('ae-new','EG',NULL,'page_view','{}',?)`,
    now - 200 * DAY, now);
  ins(`INSERT INTO phase5_visitor_events (id,country_code,visitor_hash,event,path,created_at)
       VALUES ('ve-old','EG','0123456789abcdef','page_view','/',?),
              ('ve-new','EG','0123456789abcdef','page_view','/',?)`,
    now - 200 * DAY, now);
  ins(`INSERT INTO auth_rate_events (id,kind,key_hash,country_code,created_at)
       VALUES ('ar-old','login_fail','h1','EG',?),('ar-new','login_fail','h2','EG',?)`,
    now - 30 * DAY, now);
  ins(`INSERT INTO ads (id,country_code,title,placement,created_at,updated_at)
       VALUES ('ad1','EG','Ad','home',?,?)`, now, now);
  ins(`INSERT INTO ad_events (ad_id,kind,dedupe_key,country_code,user_id,counted,created_at)
       VALUES ('ad1','click','old-key','EG',NULL,1,?),('ad1','click','new-key','EG',NULL,1,?)`,
    now - 200 * DAY, now);
  ins(`INSERT INTO referral_opens (id,country_code,code,referrer_id,visitor_hash,user_id,created_at)
       VALUES ('ro-old','EG','CODE12','user-eg','vh1',NULL,?),
              ('ro-new','EG','CODE12','user-eg','vh2',NULL,?)`,
    now - 200 * DAY, now);
  ins(`INSERT INTO indexnow_submissions (id,country_code,url,url_hash,status,attempts,created_at,submitted_at)
       VALUES ('in-old','EG','https://www.shaary.net/a','ha','submitted',1,?,?),
              ('in-queued','EG','https://www.shaary.net/b','hb','queued',0,?,NULL),
              ('in-failed','EG','https://www.shaary.net/c','hc','failed',3,?,NULL),
              ('in-new','EG','https://www.shaary.net/d','hd','submitted',1,?,?)`,
    now - 120 * DAY, now - 120 * DAY, now - 120 * DAY,
    now - 120 * DAY, now, now);
  // Day-to-month retention windows run on the daily tier
  // since 2027-01-02 (usage reduction).
  await handleScheduled(envFor(db), '0 3 * * *');
  const ids = (t) => db.prepare(`SELECT id FROM ${t} ORDER BY id`).all()
    .map((r) => r.id);
  assert.deepEqual(ids('analytics_events'), ['ae-new']);
  assert.deepEqual(ids('phase5_visitor_events'), ['ve-new']);
  assert.deepEqual(ids('auth_rate_events'), ['ar-new']);
  assert.deepEqual(db.prepare('SELECT dedupe_key FROM ad_events').all()
    .map((r) => r.dedupe_key), ['new-key']);
  assert.deepEqual(ids('referral_opens'), ['ro-new']);
  assert.deepEqual(ids('indexnow_submissions'),
    ['in-failed', 'in-new', 'in-queued']);
});

test('locations admin: one grouped children query, literal LIKE, bounded input', async () => {
  const db = makeDb();
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins(`INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at)
       VALUES ('eg-gov','EG',NULL,'adm1','eg-gov','القاهرة','Cairo Gov',?,?)`,
    now, now);
  for (let i = 0; i < 30; i += 1) {
    ins(`INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at)
         VALUES (?,'EG','eg-gov','adm2',?,?,?, ?,?)`,
      `city-${i}`, `city-${i}`, `مدينة ${i}`, `City ${i}`, now, now);
  }
  ins(`INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,created_at,updated_at)
       VALUES ('pct','EG',NULL,'adm1','pct','خصم 100%','100% Off',?,?)`,
    now, now);
  const admin = await mint(db, 'admin-eg', 'admin');
  const call = (path) => handleRequest(
    new Request(`https://api.invalid${path}`, { headers: admin }),
    envFor(db));

  queries = 0;
  let res = await call(
    '/api/locations/admin/nodes?country=EG&level=adm1,adm2&limit=2000');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.items.length, 32);
  const gov = data.items.find((i) => i.id === 'eg-gov');
  assert.equal(gov.children_count, 30);
  // Auth + count + page + ONE grouped children query (+ small slack):
  // the old N+1 needed 32 extra queries for this page alone.
  assert.ok(queries <= 10, `expected bounded queries, got ${queries}`);

  // '%' searches literally now, not as a match-all wildcard.
  res = await call('/api/locations/admin/nodes?country=EG&q=%25');
  assert.equal(res.status, 200);
  const pct = await res.json();
  assert.deepEqual(pct.items.map((i) => i.id), ['pct']);

  res = await call(
    `/api/locations/admin/nodes?country=EG&q=${'x'.repeat(121)}`);
  assert.equal(res.status, 422);
  res = await call('/api/locations/admin/nodes?country=EG&level=bogus');
  assert.equal(res.status, 422);
  res = await call(
    '/api/locations/admin/nodes?country=EG&level=adm1,adm2,adm3,city,adm1');
  assert.equal(res.status, 422);
  res = await call('/api/locations/admin/nodes?country=EG&level=adm1,adm2');
  assert.equal(res.status, 200);
});

test('self referral open rejected 422 without recording an open', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare(`INSERT INTO referral_profiles (user_id,country_code,code,created_at)
              VALUES ('user-eg','EG','SELF12',?)`).run(now);
  const h = await mint(db, 'user-eg');
  const res = await handleRequest(new Request(
    'https://api.invalid/api/referral/open',
    { method: 'POST', headers: h,
      body: JSON.stringify({ code: 'SELF12' }) }), envFor(db));
  assert.equal(res.status, 422);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM referral_opens')
    .get().n, 0);
});
