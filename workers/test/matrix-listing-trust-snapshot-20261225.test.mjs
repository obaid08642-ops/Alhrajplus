// Matrix 2026-12-25 last 3 listing-detail keys + admin bulk-delete:
// price_percentile snapshot (8-sample gate, per-seller cap),
// identifiers masked records, saved_search_alerts_dispatched_at
// stamp from the approve dispatch, bulk-delete dry_run contract.
// Real SQLite + every real migration (0036/0037 staged) + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  normalizeImei, normalizeVin, pricePercentileBlock,
  publicIdentifiers, savedSearchMatches,
} from '../src/listings.mjs';

const KEY = 'test-signing-key-trust-snapshot-suite';
let currentDb = null;

function d1Shim(db) {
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

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'cat-eg-vehicles', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const [id, role] of [
    ['admin-eg', 'admin'], ['u-eg', 'user'], ['u-eg2', 'user'],
    ['u-eg3', 'user'], ['u-eg4', 'user'], ['u-eg5', 'user'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `+2010000000${seq++}`, role, now, now);
  }
  return db;
}

async function token(sub, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}

async function call(db, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-country-code': 'EG',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handleRequest(req, {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

function seedComparable(db, id, seller, priceMinor, over = {}) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,published_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', seller, 'cat-eg-vehicles', 'city-cairo', id,
    'سيارة مقارنة', 'وصف', normalizeArabic('سيارة مقارنة'),
    normalizeArabic('وصف'), priceMinor, 'EGP', 'fixed',
    over.status ?? 'active', now, now, now + 3_600_000,
    over.created_at ?? now, now);
}

test('pure ports: percentile gate/figures, identifier validation, matching', () => {
  assert.equal(pricePercentileBlock(100, [1000] * 7, 'city_category', null), null);
  assert.equal(pricePercentileBlock(100, Array(7).fill(1000), 'x', null), null);
  const block = pricePercentileBlock(
    40000, Array(10).fill(100000), 'city_category', '2026-12-25T00:00:00.000Z');
  assert.equal(block.percentile, 0);
  assert.equal(block.cheaper_than_pct, 100);
  assert.equal(block.below_median_pct, 60);
  assert.equal(block.median, 100000);
  assert.equal(block.samples, 10);
  assert.equal(block.warning, true);
  assert.equal(normalizeImei('490154203237518'), '490154203237518');
  assert.equal(normalizeImei('490154203237519'), null);
  assert.equal(normalizeVin('1hgcm82633a004352'), '1HGCM82633A004352');
  assert.equal(normalizeVin('1HGCM82633A00435I'), null);
  assert.deepEqual(publicIdentifiers('{"imei":{"masked":"49•••••••••••18","hash":"x"}}'),
    { imei: { masked: '49•••••••••••18', source: 'seller_declared', verified: false } });
  assert.equal(savedSearchMatches(
    { category_id: 'c1', city_id: null, q_norm: 'سياره', min_price_minor: null, max_price_minor: 500 },
    { category_id: 'c1', city_id: 'x', price_minor: 400, search_text: 'سياره للبيع' }), true);
  assert.equal(savedSearchMatches(
    { category_id: 'c2', city_id: null, q_norm: '', min_price_minor: null, max_price_minor: null },
    { category_id: 'c1', city_id: 'x', price_minor: 400, search_text: '' }), false);
});

test('create stamps percentile snapshot + masked identifiers; detail serves all 3 keys', async () => {
  const db = makeDb();
  // 9 comparables from 3 sellers (cap 3 each) at 100000 EGP.
  const sellers = ['u-eg2', 'u-eg3', 'u-eg4'];
  for (let i = 0; i < 9; i += 1) {
    seedComparable(db, `cmp-${i}`, sellers[i % 3], 10_000_000);
  }
  const tok = await token('u-eg');
  const created = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: {
      title: 'سيارة بسعر لقطة', description: 'وصف كافٍ للإعلان',
      category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
      price_minor: 4_000_000, price_type: 'fixed',
      imei: '490154203237518', vin: '1HGCM82633A004352',
      attrs: {},
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const id = created.json.id;
  const stored = db.prepare(
    'SELECT price_percentile_json, identifiers_json, attrs_json, saved_search_alerts_dispatched_at FROM listings WHERE id = ?',
  ).get(id);
  assert.ok(!stored.identifiers_json.includes('490154203237518'));
  assert.ok(!stored.identifiers_json.includes('1HGCM82633A004352'));
  assert.ok(!stored.attrs_json.includes('1HGCM82633A004352'));
  assert.equal(stored.saved_search_alerts_dispatched_at, null);
  // Detail is owner-preview (pending_review) with the 3 keys.
  const detail = await call(db, `/api/listings/${id}`, { tok });
  assert.equal(detail.status, 200, JSON.stringify(detail.json));
  assert.equal(detail.json.price_percentile.samples, 9);
  assert.equal(detail.json.price_percentile.scope, 'city_category');
  assert.equal(detail.json.price_percentile.median, 100000);
  assert.equal(detail.json.price_percentile.warning, true);
  assert.equal(detail.json.identifiers.imei.masked, '49•••••••••••18');
  assert.equal(detail.json.identifiers.vin.masked, '1HG•••••••••••352');
  assert.equal(detail.json.identifiers.vin.verified, false);
  assert.equal(detail.json.saved_search_alerts_dispatched_at, null);
  // Invalid identifier is a 422, never silently dropped.
  const bad = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: {
      title: 'سيارة أخرى للبيع', description: 'وصف كافٍ للإعلان',
      category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
      price_minor: 4_000_000, price_type: 'fixed',
      imei: '490154203237519', attrs: {},
    },
  });
  assert.equal(bad.status, 422);
  // Below the 8-sample gate the snapshot is honestly null.
  const db2 = makeDb();
  const tok2 = await token('u-eg');
  const lone = await call(db2, '/api/listings', {
    method: 'POST', tok: tok2,
    body: {
      title: 'سيارة وحيدة للبيع', description: 'وصف كافٍ للإعلان',
      category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
      price_minor: 4_000_000, price_type: 'fixed', attrs: {},
    },
  });
  assert.equal(lone.status, 201, JSON.stringify(lone.json));
  const loneDetail = await call(db2, `/api/listings/${lone.json.id}`, { tok: tok2 });
  assert.equal(loneDetail.json.price_percentile, null);
  assert.deepEqual(loneDetail.json.identifiers, {});
});

test('admin approve dispatches saved-search alerts once and stamps', async () => {
  const db = makeDb();
  seedComparable(db, 'l-pending', 'u-eg', 5_000_000, { status: 'pending_review' });
  const now = Date.now();
  db.prepare(
    'INSERT INTO saved_searches (id,user_id,country_code,name,q,q_norm,category_id,city_id,min_price_minor,max_price_minor,signature,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('ss-1', 'u-eg2', 'EG', '', 'سيارة', normalizeArabic('سيارة'),
    'cat-eg-vehicles', null, null, null, 'sig-1', now, now);
  db.prepare(
    'INSERT INTO saved_searches (id,user_id,country_code,name,q,q_norm,category_id,city_id,min_price_minor,max_price_minor,signature,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('ss-own', 'u-eg', 'EG', '', '', '', null, null, null, null,
    'sig-own', now, now);
  const admin = await token('admin-eg', 'admin');
  const approve = await call(db, '/api/admin/listings/l-pending/approve', {
    method: 'POST', tok: admin, body: { reason: 'ok' },
  });
  assert.equal(approve.status, 200, JSON.stringify(approve.json));
  const row = db.prepare(
    'SELECT saved_search_alerts_dispatched_at FROM listings WHERE id = ?',
  ).get('l-pending');
  assert.ok(typeof row.saved_search_alerts_dispatched_at === 'number');
  const notes = db.prepare(
    "SELECT user_id, dedupe_key FROM notifications WHERE kind = 'saved_search'",
  ).all();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].user_id, 'u-eg2');
  assert.equal(notes[0].dedupe_key, 'saved_search:ss-1:l-pending');
  const detail = await call(db, '/api/listings/l-pending');
  assert.equal(detail.status, 200);
  assert.ok(typeof detail.json.saved_search_alerts_dispatched_at === 'string');
});

test('bulk-delete: dry_run default previews without writes/audit; real delete needs confirm', async () => {
  const db = makeDb();
  seedComparable(db, 'l-a', 'u-eg', 5_000_000);
  seedComparable(db, 'l-b', 'u-eg2', 5_000_000);
  seedComparable(db, 'l-old', 'u-eg', 5_000_000,
    { created_at: Date.now() - 40 * 86_400_000 });
  const admin = await token('admin-eg', 'admin');
  const preview = await call(db, '/api/admin/listings/bulk-delete', {
    method: 'POST', tok: admin, body: { ids: ['l-a', 'l-a', 'l-b'] },
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.json.dry_run, true);
  assert.equal(preview.json.matched, 2);
  assert.deepEqual([...preview.json.ids].sort(), ['l-a', 'l-b']);
  assert.equal(preview.json.truncated, false);
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM listings WHERE deleted_at IS NOT NULL").get().n, 0);
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM audit_log WHERE action = 'admin.listings.bulk_delete'").get().n, 0);
  const noConfirm = await call(db, '/api/admin/listings/bulk-delete', {
    method: 'POST', tok: admin,
    body: { ids: ['l-a'], dry_run: false },
  });
  assert.equal(noConfirm.status, 400);
  const real = await call(db, '/api/admin/listings/bulk-delete', {
    method: 'POST', tok: admin,
    body: { ids: ['l-a'], dry_run: false, confirm: 'DELETE_LISTINGS' },
  });
  assert.equal(real.status, 200, JSON.stringify(real.json));
  assert.equal(real.json.dry_run, false);
  assert.equal(real.json.deleted, 1);
  assert.equal(real.json.matched, 1);
  assert.equal(real.json.media_queued, 0);
  assert.equal(real.json.related_deleted, 0);
  assert.ok(db.prepare(
    "SELECT deleted_at FROM listings WHERE id = 'l-a'").get().deleted_at);
  const agePreview = await call(db, '/api/admin/listings/bulk-delete', {
    method: 'POST', tok: admin,
    body: { older_than_days: 30, status: 'active', dry_run: true },
  });
  assert.equal(agePreview.json.matched, 1);
  assert.deepEqual(agePreview.json.ids, ['l-old']);
  const badDays = await call(db, '/api/admin/listings/bulk-delete', {
    method: 'POST', tok: admin,
    body: { older_than_days: 1.5, dry_run: true },
  });
  assert.equal(badDays.status, 400);
});
