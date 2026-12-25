// Matrix 2026-12-25 watch-1912: saved-search sweep fallback,
// duplicate-identifier signal, groupa-publish percentile snapshot,
// alerts_enabled opt-out store (migration 0038).
// Real SQLite + every real migration (0036/0037/0038 staged) + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest, handleScheduled } from '../src/index.ts';
import { sweepSavedSearchAlerts } from '../src/listings-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-sweep-risk-suite';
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

function env(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' };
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
  const res = await handleRequest(req, env(db));
  return { status: res.status, json: await res.json().catch(() => null) };
}

function seedListing(db, id, seller, over = {}) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,published_at,' +
    'expires_at,created_at,updated_at,saved_search_alerts_dispatched_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', seller, 'cat-eg-vehicles', 'city-cairo', id,
    'سيارة مقارنة', 'وصف', normalizeArabic('سيارة مقارنة'),
    normalizeArabic('وصف'), over.price_minor ?? 5_000_000, 'EGP', 'fixed',
    over.status ?? 'active', now, now,
    over.expires_at ?? now + 3_600_000,
    over.created_at ?? now, over.updated_at ?? now,
    over.stamp ?? null);
}

function seedSaved(db, id, user, alertsEnabled) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO saved_searches (id,user_id,country_code,name,q,q_norm,category_id,city_id,min_price_minor,max_price_minor,signature,created_at,updated_at,alerts_enabled) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, user, 'EG', '', 'سيارة', normalizeArabic('سيارة'),
    'cat-eg-vehicles', null, null, null, `sig-${id}`, now, now,
    alertsEnabled);
}

test('alerts_enabled: opt-out stored, listed, re-save updates, dispatch respects it', async () => {
  const db = makeDb();
  const tok2 = await token('u-eg2');
  const saved = await call(db, '/api/search/save', {
    method: 'POST', tok: tok2,
    body: { q: 'سيارة', category_id: 'cat-eg-vehicles', alerts_enabled: false },
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.json));
  assert.equal(saved.json.alerts_enabled, false);
  const listed = await call(db, '/api/search/saved', { tok: tok2 });
  assert.equal(listed.json.items[0].alerts_enabled, false);
  const bad = await call(db, '/api/search/save', {
    method: 'POST', tok: tok2,
    body: { q: 'دراجة', alerts_enabled: 'no' },
  });
  assert.equal(bad.status, 400);
  // A second, opted-in search for another user.
  seedSaved(db, 'ss-on', 'u-eg3', 1);
  seedListing(db, 'l-pending', 'u-eg', { status: 'pending_review' });
  const admin = await token('admin-eg', 'admin');
  const approve = await call(db, '/api/admin/listings/l-pending/approve', {
    method: 'POST', tok: admin, body: { reason: 'ok' },
  });
  assert.equal(approve.status, 200, JSON.stringify(approve.json));
  const notes = db.prepare(
    "SELECT user_id FROM notifications WHERE kind = 'saved_search'",
  ).all();
  assert.deepEqual(notes.map((n) => n.user_id), ['u-eg3']);
  // Re-save with alerts on updates the same row (backend law).
  const resaved = await call(db, '/api/search/save', {
    method: 'POST', tok: tok2,
    body: { q: 'سيارة', category_id: 'cat-eg-vehicles', alerts_enabled: true },
  });
  assert.equal(resaved.json.deduped, true);
  assert.equal(resaved.json.alerts_enabled, true);
  assert.equal(db.prepare(
    'SELECT alerts_enabled FROM saved_searches WHERE id = ?',
  ).get(saved.json.id).alerts_enabled, 1);
});

test('sweep: recent + reactivated null-stamp dispatch once; old/stamped/pending never', async () => {
  const db = makeDb();
  const now = Date.now();
  seedSaved(db, 'ss-1', 'u-eg2', 1);
  seedSaved(db, 'ss-off', 'u-eg3', 0);
  seedListing(db, 'l-recent', 'u-eg');
  // Old listing reactivated/renewed recently (updated_at bump).
  seedListing(db, 'l-reactivated', 'u-eg', {
    created_at: now - 10 * 86_400_000, updated_at: now - 60_000,
  });
  seedListing(db, 'l-old', 'u-eg', {
    created_at: now - 10 * 86_400_000,
    updated_at: now - 10 * 86_400_000,
  });
  seedListing(db, 'l-stamped', 'u-eg', { stamp: now - 60_000 });
  seedListing(db, 'l-pending', 'u-eg', { status: 'pending_review' });
  const totals = await sweepSavedSearchAlerts(env(db), d1Shim(db), now);
  assert.equal(totals.listings, 2, JSON.stringify(totals));
  assert.equal(totals.sent, 2);
  for (const id of ['l-recent', 'l-reactivated']) {
    assert.ok(typeof db.prepare(
      'SELECT saved_search_alerts_dispatched_at s FROM listings WHERE id = ?',
    ).get(id).s === 'number', id);
  }
  for (const id of ['l-old', 'l-pending']) {
    assert.equal(db.prepare(
      'SELECT saved_search_alerts_dispatched_at s FROM listings WHERE id = ?',
    ).get(id).s, null, id);
  }
  const notes = db.prepare(
    "SELECT dedupe_key FROM notifications WHERE kind = 'saved_search' ORDER BY dedupe_key",
  ).all();
  assert.deepEqual(notes.map((n) => n.dedupe_key),
    ['saved_search:ss-1:l-reactivated', 'saved_search:ss-1:l-recent']);
  // Second sweep is a no-op (stamp law), hourly cron wiring runs clean.
  const again = await sweepSavedSearchAlerts(env(db), d1Shim(db), now);
  assert.equal(again.listings, 0);
  const summary = await handleScheduled(env(db), '0 * * * *');
  assert.deepEqual(summary.errors, []);
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM notifications WHERE kind = 'saved_search'",
  ).get().n, 2);
});

test('duplicate identifier signal: other seller flagged, first declarer not, admin-only', async () => {
  const db = makeDb();
  const tok = await token('u-eg');
  const tok2 = await token('u-eg2');
  const body = {
    title: 'هاتف للبيع بحالة ممتازة', description: 'وصف كافٍ للإعلان',
    category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
    price_minor: 4_000_000, price_type: 'fixed',
    imei: '490154203237518', attrs: {},
  };
  const first = await call(db, '/api/listings', {
    method: 'POST', tok, body,
  });
  assert.equal(first.status, 201, JSON.stringify(first.json));
  assert.equal(JSON.stringify(first.json).includes('490154203237518'), false);
  const signalOf = (id) => db.prepare(
    'SELECT duplicate_identifier_other_seller s FROM listings WHERE id = ?',
  ).get(id).s;
  assert.equal(signalOf(first.json.id), 0);
  const copy = await call(db, '/api/listings', {
    method: 'POST', tok: tok2, body: { ...body, title: 'هاتف آخر للبيع' },
  });
  assert.equal(copy.status, 201, JSON.stringify(copy.json));
  assert.equal(signalOf(copy.json.id), 1);
  // Editing the first declaration: the copy is later, so still 0.
  const edited = await call(db, `/api/listings/${first.json.id}`, {
    method: 'PUT', tok, body: { title: 'هاتف للبيع بحالة ممتازة جدا' },
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(signalOf(first.json.id), 0);
  // No identifiers declared = observed 0, never null-fabricated.
  const plain = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: { ...body, imei: undefined, title: 'شيء بلا معرفات للبيع' },
  });
  assert.equal(signalOf(plain.json.id), 0);
  // Admin lifecycle exposes the boolean only (no hash / full IMEI).
  const admin = await token('admin-eg', 'admin');
  const life = await call(db, '/api/admin/listings/lifecycle', { tok: admin });
  assert.equal(life.status, 200, JSON.stringify(life.json));
  const byId = new Map(life.json.items.map((i) => [i.id, i]));
  assert.equal(byId.get(copy.json.id).duplicate_identifier_other_seller, true);
  assert.equal(byId.get(first.json.id).duplicate_identifier_other_seller, false);
  assert.equal(JSON.stringify(life.json).includes('490154203237518'), false);
  assert.equal(/"hash"/.test(JSON.stringify(life.json)), false);
});

test('groupa draft-publish stamps percentile snapshot + duplicate signal', async () => {
  const db = makeDb();
  const sellers = ['u-eg2', 'u-eg3', 'u-eg4'];
  for (let i = 0; i < 9; i += 1) {
    seedListing(db, `cmp-${i}`, sellers[i % 3],
      { price_minor: 10_000_000 });
  }
  // Earlier other-seller VIN declaration for the signal.
  const tok2 = await token('u-eg2');
  const earlier = await call(db, '/api/listings', {
    method: 'POST', tok: tok2,
    body: {
      title: 'سيارة بمعرف معلن', description: 'وصف كافٍ للإعلان',
      category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
      price_minor: 9_000_000, price_type: 'fixed',
      vin: '1HGCM82633A004352', attrs: {},
    },
  });
  assert.equal(earlier.status, 201, JSON.stringify(earlier.json));
  const tok = await token('u-eg');
  const draft = await call(db, '/api/users/me/listing-drafts', {
    method: 'POST', tok,
    body: {
      payload: {
        title: 'سيارة بسعر لقطة', description: 'وصف كافٍ للإعلان',
        category_id: 'cat-eg-vehicles', city_id: 'city-cairo',
        price_minor: 4_000_000, price_type: 'fixed', attrs: {},
      },
    },
  });
  assert.equal(draft.status, 201, JSON.stringify(draft.json));
  const publish = await call(db,
    `/api/users/me/listing-drafts/${draft.json.id}/publish`, {
      method: 'POST', tok,
      body: { idempotency_key: 'pub-1912', vin: '1HGCM82633A004352' },
    });
  assert.equal(publish.status, 200, JSON.stringify(publish.json));
  const row = db.prepare(
    'SELECT price_percentile_json, duplicate_identifier_other_seller ' +
    'FROM listings WHERE id = ?',
  ).get(publish.json.listing_id);
  const block = JSON.parse(row.price_percentile_json);
  assert.equal(block.samples, 9);
  assert.equal(block.scope, 'city_category');
  assert.equal(block.median, 100000);
  assert.equal(block.warning, true);
  assert.equal(row.duplicate_identifier_other_seller, 1);
  // Detail serves the snapshot (owner preview, pending_review).
  const detail = await call(db, `/api/listings/${publish.json.listing_id}`,
    { tok });
  assert.equal(detail.json.price_percentile.samples, 9);
});
