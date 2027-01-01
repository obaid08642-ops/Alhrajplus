// S33b capacity layers: browse ordering merge + impression batch.
// The boost-CASE-first ORDER BY used to scan+sort every active
// listing of the country (temp b-tree); the union merge must return
// byte-identical pages (boosted first by strength, then the sort
// tuple) for cursor and offset paging, and impressions must land
// as ONE D1 batch instead of one awaited write per row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { flushImpressionBuffer } from '../src/listings-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'test-signing-key-s33b-capacity';
function d1Shim(db, counts) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
        },
        async first() {
          const row = stmt.get(...values.map((v) => v ?? null));
          return row ? { ...row } : null;
        },
        async run() {
          counts.runs += 1;
          const info = stmt.run(...values.map((v) => v ?? null));
          return { meta: { changes: Number(info.changes) } };
        },
      });
      return wrap([]);
    },
    async batch(stmts) {
      counts.batches += 1;
      counts.batchStmts += stmts.length;
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const migDir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','x','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES ('cat1','EG',NULL,'cars','cars',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('reg1','EG',NULL,'adm1','r','r',?,?)", now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES ('city1','EG','reg1','adm2','c','c',?,?)", now, now);
  ins("INSERT INTO users (id,country_code,display_name,role,status,created_at,updated_at) VALUES ('seller1','EG','s','user','active',?,?)", now, now);
  // 30 plain listings newest-first l0..l29, plus two live-boosted
  // old listings (strength 5 before 3) and one expired boost that
  // must rank as plain by sort_at.
  const stmt = db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,condition,status,attrs_json,sort_at,published_at,' +
    'expires_at,created_at,updated_at,boost_kind,boosted_until,boost_strength) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const add = (id, ageMs, price, boostKind, boostedUntil, strength) => {
    const t = `listing ${id}`;
    stmt.run(id, 'EG', 'seller1', 'cat1', 'city1', 'reg1', id, t, 'desc',
      normalizeArabic(t), 'desc', price, 'EGP', 'fixed', 'used', 'active', '{}',
      now - ageMs, now - ageMs, now + 86400000, now - ageMs, now,
      boostKind, boostedUntil, strength);
  };
  for (let i = 0; i < 30; i++) add(`l${i}`, i * 1000, 1000 + i, null, null, 0);
  add('boost5', 900000, 5, 'boost', now + 3600000, 5);
  add('boost3', 800000, 3, 'boost', now + 3600000, 3);
  add('expired-boost', 500, 7, 'boost', now - 1000, 9);
  return db;
}
const envWith = (db, counts) => ({
  DB: d1Shim(db, counts), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
});
const get = (env, path) => handleRequest(
  new Request(`https://api.invalid${path}`), env);

test('browse merge: boosted first, cursor + offset pages identical, buffered impression counter', async () => {
  const db = makeDb();
  const counts = { runs: 0, batches: 0, batchStmts: 0 };
  const env = envWith(db, counts);
  let res = await get(env, '/api/listings?country_code=EG&lang=ar&limit=10');
  assert.equal(res.status, 200, await res.clone().text());
  let body = await res.json();
  // expired-boost is 2nd newest plain (age 500ms, between l0/l1).
  assert.deepEqual(body.items.map((i) => i.id),
    ['boost5', 'boost3', 'l0', 'expired-boost', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6']);
  assert.ok(body.next_cursor);
  // Impressions (0083 counter): buffered during browse -- no write
  // batch in the request path; one flush = one batch of 10 upserts
  // (one per distinct listing), zero legacy per-viewer rows.
  assert.equal(counts.batches, 0);
  await flushImpressionBuffer(env.DB);
  assert.equal(counts.batches, 1);
  assert.equal(counts.batchStmts, 10);
  assert.equal(
    db.prepare('SELECT COALESCE(SUM(impressions),0) AS n FROM listing_impression_daily').get().n, 10);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM listing_impressions').get().n, 0);

  res = await get(env,
    `/api/listings?country_code=EG&lang=ar&limit=10&cursor=${encodeURIComponent(body.next_cursor)}`);
  assert.equal(res.status, 200, await res.clone().text());
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id),
    ['l7', 'l8', 'l9', 'l10', 'l11', 'l12', 'l13', 'l14', 'l15', 'l16']);

  // Legacy offset mode (limit capped at 20) merges the same way.
  res = await get(env, '/api/listings?country_code=EG&lang=ar&page=2&limit=20');
  assert.equal(res.status, 200, await res.clone().text());
  body = await res.json();
  assert.deepEqual(body.items.map((i) => i.id),
    ['l17', 'l18', 'l19', 'l20', 'l21', 'l22', 'l23', 'l24', 'l25', 'l26', 'l27', 'l28', 'l29']);
});

test('browse merge: price sort keeps boost priority then price', async () => {
  const db = makeDb();
  const counts = { runs: 0, batches: 0, batchStmts: 0 };
  const env = envWith(db, counts);
  const res = await get(env,
    '/api/listings?country_code=EG&lang=ar&limit=6&sort=price_asc');
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  // Boosted first by strength (boost5 price 5, boost3 price 3),
  // then cheapest plain: expired-boost 7, l0 1000, l1 1001, l2 1002.
  assert.deepEqual(body.items.map((i) => i.id),
    ['boost5', 'boost3', 'expired-boost', 'l0', 'l1', 'l2']);
});
