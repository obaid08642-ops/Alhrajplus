// Bulk IndexNow family (2026-12-29 inventory lane): mass visibility
// transitions must ping IndexNow with canonical slug URLs -- periodic
// cron expiry, bulk-import delete/update, vacation pause/resume.
// Sold-via-offers/deal/reservation/reconfirm share the single-listing
// hook; the bulk helper itself is deduped/capped and never throws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleScheduled } from '../src/index.ts';
import { handleGroupARoute } from '../src/groupa-routes.ts';
import { handleGroupCRoute } from '../src/groupc-routes.ts';
import { submitListingsIndexNowBulk } from '../src/phase7-seo.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-indexnow-bulk-suite';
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

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'capital', 'العاصمة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'u-eg', 'EG', 'u-eg', 'u-eg@eg.test', '+20100000000', 'user', now, now);
  return db;
}

function seedListing(db, id, status, extra = {}) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,bulk_external_id,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-eg', 'cat-eg', 'city-eg', `slug-${id}`,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'), normalizeArabic('وصف'),
    100000, 'EGP', status, now, now,
    extra.expires_at ?? (now + 86_400_000), extra.bulk_external_id ?? null, now, now);
}

async function token(sub) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}

function envWith(db) {
  return {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    PUBLIC_SITE_URL: 'https://example.test', INDEXNOW_KEY: 'testkey123456',
  };
}

async function call(handler, db, path, tok, body = {}, method = 'POST') {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
    body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body),
  });
  const res = await handler(req, envWith(db), new URL(req.url));
  return { status: res.status, json: await res.json().catch(() => null) };
}

function withFetch(seen, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push(JSON.parse(opts.body).urlList);
    return { ok: true, status: 200 };
  };
  return fn().finally(() => { globalThis.fetch = orig; });
}

test('bulk helper dedupes, skips garbage, one fetch for the batch', async () => {
  const db = makeDb();
  const seen = [];
  const out = await withFetch(seen, () => submitListingsIndexNowBulk(
    envWith(db), d1Shim(db), 'EG',
    [{ slug: 'a-1', id: 'x' }, { slug: 'a-1', id: 'x' }, { id: 'b-2' },
     null, { slug: '' }, 'junk', { slug: 'c-3' }]));
  assert.equal(out.queued, 3);
  assert.equal(out.submitted, 3);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].sort(), [
    'https://example.test/eg/listing/a-1',
    'https://example.test/eg/listing/b-2',
    'https://example.test/eg/listing/c-3',
  ]);
  const rows = db.prepare('SELECT status FROM indexnow_submissions').all();
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.status === 'submitted'));
});

test('cron expiry flips past-24h active listings and pings IndexNow', async () => {
  const db = makeDb();
  seedListing(db, 'l-old', 'active', { expires_at: Date.now() - 1000 });
  seedListing(db, 'l-live', 'active');
  const seen = [];
  await withFetch(seen, () => handleScheduled(envWith(db), '0 3 * * *'));
  const flat = seen.flat();
  assert.ok(flat.includes('https://example.test/eg/listing/slug-l-old'),
    `missing expiry ping: ${JSON.stringify(flat)}`);
  assert.ok(!flat.includes('https://example.test/eg/listing/slug-l-live'));
  assert.equal(db.prepare("SELECT status FROM listings WHERE id='l-old'").get().status, 'expired');
  assert.equal(db.prepare("SELECT status FROM listings WHERE id='l-live'").get().status, 'active');
});

test('vacation pause and resume ping every flipped listing', async () => {
  const db = makeDb();
  seedListing(db, 'l-v1', 'active');
  seedListing(db, 'l-v2', 'active');
  const tok = await token('u-eg');
  const seen = [];
  await withFetch(seen, async () => {
    const ends = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const set = await call(handleGroupARoute, db, '/api/users/me/vacation',
      tok, { ends_at: ends }, 'PUT');
    assert.equal(set.status, 200);
    assert.equal(db.prepare("SELECT status FROM listings WHERE id='l-v1'").get().status, 'paused');
    const end = await call(handleGroupARoute, db, '/api/users/me/vacation',
      tok, {}, 'DELETE');
    assert.equal(end.status, 200);
    assert.equal(db.prepare("SELECT status FROM listings WHERE id='l-v1'").get().status, 'active');
  });
  const flat = seen.flat();
  for (const id of ['l-v1', 'l-v2']) {
    const url = `https://example.test/eg/listing/slug-${id}`;
    assert.equal(flat.filter((u) => u === url).length, 2,
      `expected pause+resume pings for ${id}: ${JSON.stringify(flat)}`);
  }
});

test('bulk-import delete of a live listing pings IndexNow', async () => {
  const db = makeDb();
  seedListing(db, 'l-bulk', 'active', { bulk_external_id: 'ext-1' });
  const tok = await token('u-eg');
  const seen = [];
  await withFetch(seen, async () => {
    const res = await call(handleGroupCRoute, db,
      '/api/seller/bulk-import/commit', tok,
      { rows: [{ external_id: 'ext-1', action: 'delete' }] });
    assert.equal(res.status, 200);
    assert.equal(res.json.deleted, 1);
  });
  assert.ok(seen.flat().includes('https://example.test/eg/listing/slug-l-bulk'),
    `missing bulk-delete ping: ${JSON.stringify(seen)}`);
});
