// Renew gate (2026-12-29): free listings renew every 24h; renew /
// pause-resume / scheduled-renew used to restamp sort_at on every
// call, pinning a listing at the top for free forever and defeating
// the earned-coins featured distinction. Scheduled renew also
// reactivated risk-held listings the owner path routes to review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { renewGate } from '../src/listings.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-renew-gate-suite';
const HOUR = 3600_000;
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
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    'cat-eg', 'EG', 'vehicles', 'مركبات', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-EG', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-EG', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const [id, cc] of [['u-eg', 'EG'], ['u-sa', 'SA']]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@test`, `+2010000000${seq++}`, 'user', now, now);
  }
  return db;
}

function seedListing(db, id, status, extra = {}) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,' +
    'price_minor,currency_code,status,sort_at,published_at,renewed_at,expires_at,renew_count,moderation_flags_json,created_at,updated_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-eg', 'cat-eg', 'city-eg', `slug-${id}`,
    'سيارة للبيع', 'وصف كافٍ للإعلان هنا', normalizeArabic('سيارة للبيع'), normalizeArabic('وصف'),
    100000, 'EGP', status,
    extra.sort_at ?? now, now, extra.renewed_at ?? null,
    extra.expires_at ?? now + 24 * HOUR, extra.renew_count ?? 0,
    extra.moderation_flags_json ?? null, now, now);
}

async function token(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'), now, now, now + 24 * HOUR);
  return tok;
}

function envWith(db) {
  return {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    CRON_SECRET: 'cron-secret-test',
  };
}

async function act(db, path, tok) {
  const req = new Request(`https://api.invalid${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
    body: '{}',
  });
  const res = await handleRequest(req, envWith(db));
  return { status: res.status, json: await res.json().catch(() => null) };
}

const rowOf = (db, id) => db.prepare(
  'SELECT status, sort_at, expires_at, renewed_at, renew_count, version FROM listings WHERE id = ?',
).get(id);

test('renewGate: one bump per 24h, expired/legacy due, future fails closed', () => {
  const now = 1_800_000_000_000;
  assert.equal(renewGate({ status: 'active', sort_at: now, expires_at: now + HOUR }, now).due, false);
  assert.equal(renewGate({ status: 'active', sort_at: now - 24 * HOUR, expires_at: now + HOUR }, now).due, true);
  assert.equal(renewGate({ status: 'expired', sort_at: now, expires_at: now - 1 }, now).due, true);
  assert.equal(renewGate({ status: 'active', sort_at: now - HOUR, expires_at: now - 1 }, now).due, true);
  assert.equal(renewGate({ status: 'active', sort_at: null, expires_at: now + HOUR }, now).due, true);
  assert.equal(renewGate({ status: 'active', sort_at: now + HOUR, expires_at: now + 25 * HOUR }, now).due, false);
  assert.equal(renewGate(null, now).due, false);
  assert.equal(renewGate({ status: 'active', sort_at: now }, NaN).due, false);
  assert.equal(
    renewGate({ status: 'active', sort_at: now, expires_at: now + HOUR }, now).next_renew_at,
    now + 24 * HOUR);
});

test('owner renew: early is no-op success, due bumps once, repeat no-op', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, 'l-fresh', 'active');
  seedListing(db, 'l-due', 'active', { sort_at: now - 25 * HOUR, expires_at: now + HOUR });
  const tok = await token('u-eg', 'EG');

  const before = rowOf(db, 'l-fresh');
  let res = await act(db, '/api/listings/l-fresh/renew', tok);
  assert.equal(res.status, 200);
  assert.equal(res.json.renewed, false);
  assert.ok(res.json.renew_due_at > now + 23 * HOUR);
  assert.deepEqual(rowOf(db, 'l-fresh'), before);

  res = await act(db, '/api/listings/l-due/renew', tok);
  assert.equal(res.status, 200);
  assert.equal(res.json.renewed, true);
  const bumped = rowOf(db, 'l-due');
  assert.ok(bumped.sort_at >= now);
  assert.ok(bumped.expires_at > now + 23 * HOUR);
  assert.equal(bumped.renew_count, 1);

  res = await act(db, '/api/listings/l-due/renew', tok);
  assert.equal(res.json.renewed, false);
  assert.deepEqual(rowOf(db, 'l-due'), bumped);
});

test('pause/resume cycle does not bump inside the window', async () => {
  const db = makeDb();
  seedListing(db, 'l-cycle', 'active');
  const tok = await token('u-eg', 'EG');
  const before = rowOf(db, 'l-cycle');
  assert.equal((await act(db, '/api/listings/l-cycle/pause', tok)).json.status, 'paused');
  const res = await act(db, '/api/listings/l-cycle/resume', tok);
  assert.equal(res.json.status, 'active');
  assert.equal(res.json.renewed, false);
  const after = rowOf(db, 'l-cycle');
  assert.equal(after.sort_at, before.sort_at);
  assert.equal(after.expires_at, before.expires_at);
  assert.equal(after.renew_count, 0);
});

test('cross-country renew is a 404, never a bump', async () => {
  const db = makeDb();
  seedListing(db, 'l-eg', 'active', { sort_at: Date.now() - 25 * HOUR });
  const before = rowOf(db, 'l-eg');
  const saTok = await token('u-sa', 'SA');
  const res = await act(db, '/api/listings/l-eg/renew', saTok);
  assert.equal(res.status, 404);
  assert.deepEqual(rowOf(db, 'l-eg'), before);
});

test('scheduled renew: not-due no-op, risk-held never reactivates, due bumps', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, 'l-fresh', 'active');
  seedListing(db, 'l-risk', 'expired', {
    expires_at: now - HOUR, sort_at: now - 25 * HOUR,
    moderation_flags_json: JSON.stringify(['risk_high']),
  });
  seedListing(db, 'l-due', 'expired', {
    expires_at: now - HOUR, sort_at: now - 25 * HOUR,
  });
  for (const [job, listing] of [['sr-1', 'l-fresh'], ['sr-2', 'l-risk'], ['sr-3', 'l-due']]) {
    db.prepare(
      'INSERT INTO scheduled_renews (id,user_id,country_code,listing_id,run_at,status,created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(job, 'u-eg', 'EG', listing, now - 1000, 'scheduled', now);
  }
  const freshBefore = rowOf(db, 'l-fresh');
  const req = new Request('https://api.invalid/api/cron/scheduled-renews', {
    method: 'POST', headers: { 'x-cron-secret': 'cron-secret-test' },
  });
  const res = await handleRequest(req, envWith(db));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.done, 3);
  assert.equal(body.failed, 0);
  assert.equal(body.skipped_not_due, 1);
  assert.equal(body.skipped_risk_held, 1);
  assert.deepEqual(rowOf(db, 'l-fresh'), freshBefore);
  assert.equal(rowOf(db, 'l-risk').status, 'expired');
  const due = rowOf(db, 'l-due');
  assert.equal(due.status, 'active');
  assert.ok(due.sort_at >= now);
  assert.equal(due.renew_count, 1);
});
