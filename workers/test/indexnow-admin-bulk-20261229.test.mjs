// IndexNow admin-bulk follow-up gate (2026-12-29): transitions the
// bulk family (#631) did not cover -- admin bulk-delete, demo delete,
// scheduled-renew return to public -- now ping IndexNow once per
// batch, never for never-active listings, dry_run pings nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { handleRemainingRoute } from '../src/remaining-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-indexnow-admin-bulk-suite';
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
  let seq = 0;
  for (const [id, role] of [['admin-eg', 'admin'], ['mod-eg', 'moderator'], ['u-eg', 'user']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, 'EG', id, `${id}@eg.test`, `+2010000000${seq++}`, role, now, now);
  }
  return db;
}

function seedListing(db, id, status, extra = {}) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at,is_demo) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-eg', 'cat-eg', 'city-eg', `slug-${id}`,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'), normalizeArabic('وصف'),
    100000, 'EGP', status, now,
    extra.published_at === undefined ? now : extra.published_at,
    extra.expires_at ?? now + 86_400_000, now, now, extra.is_demo ?? 0);
}

async function token(sub, role) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 86_400_000);
  return tok;
}

function envWith(db) {
  return {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    PUBLIC_SITE_URL: 'https://example.test', INDEXNOW_KEY: 'testkey123456',
    CRON_SECRET: 'cron-secret-test',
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

function stubFetch(seen) {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push(JSON.parse(opts.body).urlList);
    return { ok: true, status: 200 };
  };
  return () => { globalThis.fetch = orig; };
}

test('admin bulk delete pings was-public only; dry_run pings nothing', async () => {
  const db = makeDb();
  seedListing(db, 'l-active', 'active');
  seedListing(db, 'l-pending', 'pending_review', { published_at: null });
  seedListing(db, 'l-sold', 'sold');
  const mod = await token('mod-eg', 'moderator');
  const seen = [];
  const restore = stubFetch(seen);
  try {
    const preview = await call(handlePhase5AdminRoute, db,
      '/api/admin/listings/bulk-delete', mod,
      { ids: ['l-active', 'l-pending', 'l-sold'], reason: 'spam' });
    assert.equal(preview.json.dry_run, true);
    assert.equal(seen.length, 0);
    const bulk = await call(handlePhase5AdminRoute, db,
      '/api/admin/listings/bulk-delete', mod,
      { ids: ['l-active', 'l-pending', 'l-sold'], reason: 'spam',
        dry_run: false, confirm: 'DELETE_LISTINGS' });
    assert.equal(bulk.status, 200);
    assert.equal(bulk.json.deleted, 3);
  } finally { restore(); }
  assert.equal(seen.length, 1);
  assert.deepEqual([...seen[0]].sort(), [
    'https://example.test/eg/listing/slug-l-active',
    'https://example.test/eg/listing/slug-l-sold',
  ]);
});

test('demo delete pings active demo listings', async () => {
  const db = makeDb();
  seedListing(db, 'l-demo', 'active', { is_demo: 1 });
  seedListing(db, 'l-real', 'active');
  const admin = await token('admin-eg', 'admin');
  const seen = [];
  const restore = stubFetch(seen);
  try {
    const res = await call(handlePhase5AdminRoute, db,
      '/api/admin/demo-listings?confirm=true', admin, {}, 'DELETE');
    assert.equal(res.status, 200);
    assert.equal(res.json.deleted, 1);
  } finally { restore(); }
  assert.deepEqual(seen.flat(),
    ['https://example.test/eg/listing/slug-l-demo']);
});

test('scheduled renew returning listing to public pings IndexNow', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, 'l-expired', 'expired', { expires_at: now - 1000 });
  seedListing(db, 'l-active', 'active');
  for (const [job, listing] of [['sr-1', 'l-expired'], ['sr-2', 'l-active']]) {
    db.prepare(
      'INSERT INTO scheduled_renews (id,user_id,country_code,listing_id,run_at,status,created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(job, 'u-eg', 'EG', listing, now - 1000, 'scheduled', now);
  }
  const seen = [];
  const restore = stubFetch(seen);
  try {
    const req = new Request('https://api.invalid/api/cron/scheduled-renews', {
      method: 'POST', headers: { 'x-cron-secret': 'cron-secret-test' },
    });
    const res = await handleRemainingRoute(req, envWith(db), new URL(req.url));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.done, 2);
  } finally { restore(); }
  // only the expired->active return is pinged; already-active is not
  assert.deepEqual(seen.flat(),
    ['https://example.test/eg/listing/slug-l-expired']);
});
