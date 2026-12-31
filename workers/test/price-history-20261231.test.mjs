// Listing price history / price insights (2026-12-31, migration
// 0074): trigger-recorded asking-price points + declared backfill
// starting point, served by GET /api/listings/:id/price-history.
// Pins: only real non-null price changes record; backfill covers
// active+priced only and is labelled; the endpoint is public for a
// publicly visible listing under its own country only, and a
// draft/deleted listing's history never leaks to non-owners.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleListingsRoute } from '../src/listings-routes.ts';
import { classifyGuestGate, signSessionJwt, sha256Hex }
  from '../src/auth.mjs';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'test-signing-key-price-history-suite';
const MIGRATION_0074 = '0074_listing_price_history.sql';
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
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
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

function applyMigrations(db, { include0074 = true } = {}) {
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql'))
    .filter((f) => include0074 || f !== MIGRATION_0074)
    .sort();
  for (const file of files) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
}

// Applying all migrations per test is the slow part; build each
// variant once, then clone the serialized template per test.
const templates = new Map();
function makeDb(opts = {}) {
  const key = opts.include0074 === false ? 'pre0074' : 'full';
  if (!templates.has(key)) {
    const tpl = new DatabaseSync(':memory:');
    applyMigrations(tpl, opts);
    templates.set(key, tpl.serialize());
    tpl.close();
  }
  const db = new DatabaseSync(':memory:');
  db.deserialize(templates.get(key));
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      `cat-${cc.toLowerCase()}`, cc, 'vehicles', 'مركبات', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc}`, cc, 'region', 'المنطقة', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${cc.toLowerCase()}`, cc, `region-${cc}`, 'capital', 'العاصمة', now, now);
  }
  for (const [id, cc, role] of [
    ['owner-eg', 'EG', 'user'],
    ['other-eg', 'EG', 'user'],
    ['mod-eg', 'EG', 'moderator'],
    ['owner-sa', 'SA', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, id, `${id}@test.example`, role, now, now);
  }
  return db;
}

function addListing(db, {
  id, seller = 'owner-eg', country = 'EG', price = 100000,
  status = 'active', createdAt = Date.now() - 86_400_000,
  deletedAt = null, expiresAt = null,
}) {
  const title = `إعلان ${id}`;
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, country, seller, `cat-${country.toLowerCase()}`,
    `city-${country.toLowerCase()}`, id, title, 'وصف',
    normalizeArabic(title), normalizeArabic('وصف'), price,
    country === 'SA' ? 'SAR' : 'EGP', status, createdAt, createdAt,
    expiresAt, createdAt, createdAt, deletedAt);
}

const historyOf = (db, id) => db.prepare(
  'SELECT price_minor, currency_code, source, recorded_at ' +
  'FROM listing_price_history WHERE listing_id = ? ' +
  'ORDER BY recorded_at ASC, id ASC',
).all(id).map((r) => ({ ...r }));

async function token(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY,
    { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}

async function call(db, path, { method = 'GET', tok = null } = {}) {
  const req = new Request(`https://api.test${path}`, {
    method,
    headers: tok ? { authorization: `Bearer ${tok}` } : {},
  });
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  };
  const res = await handleListingsRoute(req, env, new URL(req.url));
  return { res, body: res ? await res.json() : null };
}

test('0074 backfill: active+priced only, labelled, re-runnable', () => {
  const db = makeDb({ include0074: false });
  const before = Date.now();
  addListing(db, { id: 'bf-active', price: 500000 });
  addListing(db, { id: 'bf-null', price: null });
  addListing(db, { id: 'bf-draft', price: 400000, status: 'draft' });
  addListing(db, { id: 'bf-sold', price: 300000, status: 'sold' });
  addListing(db, {
    id: 'bf-deleted', price: 200000, status: 'deleted',
    deletedAt: before,
  });
  const sql = readFileSync(
    new URL(`../migrations/${MIGRATION_0074}`, import.meta.url), 'utf8');
  db.exec(sql);
  const rows = historyOf(db, 'bf-active');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].price_minor, 500000);
  assert.equal(rows[0].source, 'backfill');
  assert.ok(rows[0].recorded_at >= before - 1000);
  assert.ok(rows[0].recorded_at <= Date.now() + 1000);
  for (const id of ['bf-null', 'bf-draft', 'bf-sold', 'bf-deleted']) {
    assert.deepEqual(historyOf(db, id), [], id);
  }
  // Re-running the migration adds nothing (no rescale, no dupes).
  db.exec(sql);
  assert.equal(historyOf(db, 'bf-active').length, 1);
});

test('triggers: initial + real changes only, null-safe', () => {
  const db = makeDb();
  const createdAt = Date.now() - 3 * 86_400_000;
  addListing(db, { id: 'tr1', price: 100000, createdAt });
  let rows = historyOf(db, 'tr1');
  assert.deepEqual(rows.map((r) => [r.price_minor, r.source]),
    [[100000, 'initial']]);
  assert.equal(rows[0].recorded_at, createdAt);

  // Same-value rewrite (full-row edit) and unrelated update: nothing.
  db.prepare('UPDATE listings SET price_minor = 100000, title = ? WHERE id = ?')
    .run('عنوان جديد', 'tr1');
  db.prepare("UPDATE listings SET title = 'آخر' WHERE id = ?").run('tr1');
  assert.equal(historyOf(db, 'tr1').length, 1);

  // Real change records; removal to NULL does not; NULL->value does.
  db.prepare('UPDATE listings SET price_minor = 80000 WHERE id = ?').run('tr1');
  db.prepare('UPDATE listings SET price_minor = NULL WHERE id = ?').run('tr1');
  db.prepare('UPDATE listings SET price_minor = 90000 WHERE id = ?').run('tr1');
  rows = historyOf(db, 'tr1');
  assert.deepEqual(rows.map((r) => [r.price_minor, r.source]), [
    [100000, 'initial'], [80000, 'change'], [90000, 'change'],
  ]);
  assert.ok(rows[1].recorded_at >= rows[0].recorded_at);

  // Null-priced insert records nothing until a price appears.
  addListing(db, { id: 'tr2', price: null });
  assert.deepEqual(historyOf(db, 'tr2'), []);
  db.prepare('UPDATE listings SET price_minor = 5000 WHERE id = ?').run('tr2');
  assert.deepEqual(
    historyOf(db, 'tr2').map((r) => [r.price_minor, r.source]),
    [[5000, 'change']]);

  // Country guard: a direct cross-country point is refused.
  assert.throws(() => db.prepare(
    'INSERT INTO listing_price_history (listing_id,country_code,price_minor,currency_code,source,recorded_at) VALUES (?,?,?,?,?,?)',
  ).run('tr1', 'SA', 1, 'SAR', 'change', Date.now()),
  /country_isolation/);
});

test('endpoint: public points + summary, country isolation', async () => {
  const db = makeDb();
  addListing(db, { id: 'pub1', price: 100000 });
  db.prepare('UPDATE listings SET price_minor = 120000 WHERE id = ?').run('pub1');
  db.prepare('UPDATE listings SET price_minor = 90000 WHERE id = ?').run('pub1');

  const { res, body } = await call(
    db, '/api/listings/pub1/price-history?country=EG');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /public/);
  assert.equal(body.listing_id, 'pub1');
  assert.equal(body.country_code, 'EG');
  assert.equal(body.currency_code, 'EGP');
  assert.deepEqual(body.points.map((p) => p.price_minor),
    [100000, 120000, 90000]);
  assert.deepEqual(body.points.map((p) => p.source),
    ['initial', 'change', 'change']);
  assert.ok(body.points.every((p) => typeof p.recorded_at === 'string'));
  assert.equal(body.truncated, false);
  assert.equal(body.summary.count, 3);
  assert.equal(body.summary.first_price_minor, 100000);
  assert.equal(body.summary.first_source, 'initial');
  assert.equal(body.summary.lowest_price_minor, 90000);
  assert.equal(body.summary.highest_price_minor, 120000);
  assert.equal(body.summary.current_price_minor, 90000);
  assert.equal(body.summary.change_minor, -10000);
  assert.equal(body.summary.change_percent, -10);
  assert.equal(body.first_price_minor, 100000);
  assert.equal(body.lowest_price_minor, 90000);
  assert.equal(body.current_price_minor, 90000);
  assert.equal(body.change_percent, -10);

  // Same id under another country: indistinguishable from missing.
  const foreign = await call(
    db, '/api/listings/pub1/price-history?country=SA');
  assert.equal(foreign.res.status, 404);
  assert.equal(foreign.body.code, 'listing_not_found');

  // Unknown id and wrong method.
  assert.equal((await call(
    db, '/api/listings/nope/price-history?country=EG')).res.status, 404);
  assert.equal((await call(
    db, '/api/listings/pub1/price-history?country=EG',
    { method: 'POST' })).res.status, 405);

  // Guest gate allowlist: the read is public, mutations are not.
  assert.equal(classifyGuestGate(
    'GET', '/api/listings/pub1/price-history').access, 'guest');
  assert.equal(classifyGuestGate(
    'POST', '/api/listings/pub1/price-history').access, 'auth');
});

test('endpoint: draft/deleted hidden from non-owners, owner+mod see', async () => {
  const db = makeDb();
  addListing(db, { id: 'draft1', price: 70000, status: 'draft' });
  addListing(db, {
    id: 'del1', price: 60000, status: 'deleted',
    deletedAt: Date.now(),
  });
  const ownerTok = await token('owner-eg', 'EG');
  const otherTok = await token('other-eg', 'EG');
  const modTok = await token('mod-eg', 'EG', 'moderator');

  for (const id of ['draft1', 'del1']) {
    const path = `/api/listings/${id}/price-history?country=EG`;
    assert.equal((await call(db, path)).res.status, 404, `${id} guest`);
    assert.equal(
      (await call(db, path, { tok: otherTok })).res.status, 404,
      `${id} other`);
    const own = await call(db, path, { tok: ownerTok });
    assert.equal(own.res.status, 200, `${id} owner`);
    assert.equal(own.res.headers.get('cache-control'),
      'private, no-store');
    assert.equal(own.body.points.length, 1);
    assert.equal(
      (await call(db, path, { tok: modTok })).res.status, 200,
      `${id} moderator`);
  }
});

test('endpoint: removed price keeps points, current/change null', async () => {
  const db = makeDb();
  addListing(db, { id: 'gone-price', price: 50000 });
  db.prepare('UPDATE listings SET price_minor = NULL WHERE id = ?')
    .run('gone-price');
  const { res, body } = await call(
    db, '/api/listings/gone-price/price-history?country=EG');
  assert.equal(res.status, 200);
  assert.deepEqual(body.points.map((p) => p.price_minor), [50000]);
  assert.equal(body.summary.current_price_minor, null);
  assert.equal(body.summary.change_minor, null);
  assert.equal(body.summary.change_percent, null);
  assert.equal(body.summary.lowest_price_minor, 50000);
});

test('endpoint: pre-0074 D1 answers honest 503, never empty history', async () => {
  const db = makeDb({ include0074: false });
  addListing(db, { id: 'pre1', price: 1000 });
  const { res, body } = await call(
    db, '/api/listings/pre1/price-history?country=EG');
  assert.equal(res.status, 503);
  assert.equal(body.code, 'price_history_not_migrated');
});
