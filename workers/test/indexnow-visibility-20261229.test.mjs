// IndexNow visibility-transition gate (2026-12-29 lane C audit):
// every transition that makes a listing public or removes it from
// public view must ping IndexNow with the canonical slug URL --
// admin approve (the main activation path: owner publish lands in
// pending_review), admin reject/delete, owner pause, moderator hide.
// Before this fix only moderator-approve / owner renew-resume-sold /
// owner delete / active edit pinged, so newly approved listings were
// never submitted and hidden/paused ones stayed stale in Bing/Yandex.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { handleListingsRoute } from '../src/listings-routes.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-indexnow-visibility-suite';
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

function seedListing(db, id, status) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,expires_at,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-eg', 'cat-eg', 'city-eg', `slug-${id}`,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'), normalizeArabic('وصف'),
    100000, 'EGP', status, now, now, now + 86_400_000, now, now);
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
  };
}

async function call(handler, db, path, tok, body = {}, method = 'POST') {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
    body: JSON.stringify(body),
  });
  const res = await handler(req, envWith(db), new URL(req.url));
  return { status: res.status, json: await res.json().catch(() => null) };
}

function submittedUrls(db) {
  return db.prepare('SELECT url, status FROM indexnow_submissions ORDER BY url').all()
    .map((r) => ({ ...r }));
}

test('admin approve/reject/delete each ping IndexNow with canonical slug URL', async () => {
  const db = makeDb();
  seedListing(db, 'l-pending', 'pending_review');
  seedListing(db, 'l-active', 'active');
  seedListing(db, 'l-doomed', 'active');
  const admin = await token('mod-eg', 'moderator'); // staff moderation path (admin role sits behind MFA gate)
  const seen = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push(JSON.parse(opts.body).urlList);
    return { ok: true, status: 200 };
  };
  try {
    const approve = await call(handlePhase5AdminRoute, db,
      '/api/admin/listings/l-pending/approve', admin, { reason: 'ok' });
    assert.equal(approve.status, 200);
    assert.equal(approve.json.status, 'active');
    const reject = await call(handlePhase5AdminRoute, db,
      '/api/admin/listings/l-active/reject', admin, { reason: 'bad' });
    assert.equal(reject.status, 200);
    const del = await call(handlePhase5AdminRoute, db,
      '/api/admin/listings/l-doomed', admin, { reason: 'spam' }, 'DELETE');
    assert.equal(del.status, 200);
  } finally {
    globalThis.fetch = origFetch;
  }
  const flat = seen.flat();
  for (const id of ['l-pending', 'l-active', 'l-doomed']) {
    assert.ok(flat.includes(`https://example.test/eg/listing/slug-${id}`),
      `missing IndexNow ping for ${id}: ${JSON.stringify(flat)}`);
  }
  const rows = submittedUrls(db);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.status === 'submitted'));
});

test('owner pause and moderator hide ping IndexNow (stale-index removal)', async () => {
  const db = makeDb();
  seedListing(db, 'l-pause', 'active');
  seedListing(db, 'l-hide', 'active');
  const owner = await token('u-eg', 'user');
  const mod = await token('mod-eg', 'moderator');
  const seen = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push(JSON.parse(opts.body).urlList);
    return { ok: true, status: 200 };
  };
  try {
    const pause = await call(handleListingsRoute, db,
      '/api/listings/l-pause/pause', owner);
    assert.equal(pause.status, 200);
    const hide = await call(handleListingsRoute, db,
      '/api/listings/l-hide/moderate', mod, { decision: 'hide', reason: 'check' });
    assert.equal(hide.status, 200);
  } finally {
    globalThis.fetch = origFetch;
  }
  const flat = seen.flat();
  assert.ok(flat.includes('https://example.test/eg/listing/slug-l-pause'),
    `missing pause ping: ${JSON.stringify(flat)}`);
  assert.ok(flat.includes('https://example.test/eg/listing/slug-l-hide'),
    `missing hide ping: ${JSON.stringify(flat)}`);
});
