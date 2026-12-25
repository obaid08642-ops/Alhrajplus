// Matrix 2026-12-25 watch-2142: admin moderation= filter
// parity (backend admin_listings: moderation in
// pending/approved/rejected exact, bogus 422). Workers
// folds moderation into status (lifecycle/moderationOf
// derivation): pending=pending_review, rejected=rejected,
// approved=any other status. Bogus value 400, never a
// silently wider set; composes with status/flagged/
// flag_kind and the pending queue.
// Real SQLite + every real migration + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-admin-moderation-2142';
const DAY = 86_400_000;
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

function makeDb(skip = []) {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()
    .filter((f) => !skip.some((p) => f.startsWith(p)));
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'eg-cat-furniture', 'EG', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'sa-cat-furniture', 'SA', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-sa', 'SA', 'region-sa', 'region-sa', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-riyadh', 'SA', 'region-sa', 'riyadh', 'الرياض', now, now);
  ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'u-sa', 'SA', 'u-sa', '+966500000001', 'user', now - 90 * DAY, now);
  let seq = 0;
  for (const [id, role] of [['admin-eg', 'admin'], ['mod-eg', 'moderator'], ['u-a', 'user']]) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `+2011000004${seq++}`, role, now - 90 * DAY, now);
  }
  return db;
}

function env(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG', MEDIA: null };
}

async function token(sub, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + DAY);
  return tok;
}

async function call(db, path, { tok = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    headers: {
      'x-country-code': 'EG',
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
    },
  });
  const res = await handleRequest(req, env(db));
  return { status: res.status, json: await res.json().catch(() => null) };
}

let seq = 0;
function seed(db, id, { status = 'active', flags = null,
    riskLevel = null, country = 'EG' } = {}) {
  const now = Date.now() - (++seq) * 1000;
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, country, country === 'SA' ? 'u-sa' : 'u-a',
    country === 'SA' ? 'sa-cat-furniture' : 'eg-cat-furniture',
    country === 'SA' ? 'city-riyadh' : 'city-cairo', id,
    'كنبة للبيع', 'وصف كافٍ للإعلان', normalizeArabic('كنبة للبيع'),
    normalizeArabic('وصف كافٍ للإعلان'), 1_000_000, 'EGP', 'fixed',
    status, now, now + DAY, now, now);
  if (flags !== null || riskLevel !== null) {
    db.prepare('UPDATE listings SET moderation_flags_json = ?, ' +
      'risk_level = ? WHERE id = ?').run(flags, riskLevel, id);
  }
}

const ids = (r) => r.json.items.map((i) => i.id).sort();

function seedAll(db) {
  seed(db, 'lst-pending-flagged', { status: 'pending_review',
    flags: '["phone_spam"]' });
  seed(db, 'lst-pending-clean', { status: 'pending_review',
    flags: '[]' });
  seed(db, 'lst-active', { status: 'active', flags: '[]' });
  seed(db, 'lst-paused', { status: 'paused' });
  seed(db, 'lst-sold', { status: 'sold' });
  seed(db, 'lst-draft', { status: 'draft' });
  seed(db, 'lst-hidden', { status: 'hidden' });
  seed(db, 'lst-expired', { status: 'expired' });
  seed(db, 'lst-rejected-flagged', { status: 'rejected',
    flags: '["banned_word:xyz"]' });
  seed(db, 'lst-rejected-clean', { status: 'rejected',
    flags: '[]' });
  // Other country: never in the EG admin scope.
  seed(db, 'lst-sa-pending', { status: 'pending_review',
    country: 'SA' });
  seed(db, 'lst-sa-rejected', { status: 'rejected',
    country: 'SA' });
}

test('moderation values filter exactly, items carry it', async () => {
  const db = makeDb();
  seedAll(db);
  const tok = await token('mod-eg', 'moderator');
  const get = async (qs) => call(db,
    `/api/admin/listings${qs}`, { tok });
  const pending = await get('?moderation=pending');
  assert.equal(pending.status, 200, JSON.stringify(pending.json));
  assert.deepEqual(ids(pending),
    ['lst-pending-clean', 'lst-pending-flagged']);
  assert.equal(pending.json.total, 2);
  assert.ok(pending.json.items.every(
    (i) => i.moderation === 'pending'));
  const rejected = await get('?moderation=rejected');
  assert.deepEqual(ids(rejected),
    ['lst-rejected-clean', 'lst-rejected-flagged']);
  assert.equal(rejected.json.total, 2);
  assert.ok(rejected.json.items.every(
    (i) => i.moderation === 'rejected'));
  // Approved = every status that is neither pending_review
  // nor rejected (workers derivation, lifecycle parity).
  const approved = await get('?moderation=approved');
  assert.deepEqual(ids(approved), ['lst-active', 'lst-draft',
    'lst-expired', 'lst-hidden', 'lst-paused', 'lst-sold']);
  assert.equal(approved.json.total, 6);
  assert.ok(approved.json.items.every(
    (i) => i.moderation === 'approved'));
  // No param and empty param both stay unfiltered.
  for (const qs of ['', '?moderation=']) {
    const all = await get(qs);
    assert.equal(all.status, 200, qs);
    assert.equal(all.json.total, 10, qs);
  }
});

test('bogus moderation rejected, never a wider set', async () => {
  const db = makeDb();
  seedAll(db);
  const tok = await token('admin-eg', 'admin');
  for (const path of [
      '/api/admin/listings?moderation=bogus',
      '/api/admin/listings?moderation=Pending',
      '/api/admin/listings?moderation=pending_review',
      '/api/admin/listings/pending?moderation=bogus']) {
    const bad = await call(db, path, { tok });
    assert.equal(bad.status, 400, path + JSON.stringify(bad.json));
  }
  // Plain user cannot read the admin list at all.
  const userTok = await token('u-a');
  const denied = await call(db,
    '/api/admin/listings?moderation=pending', { tok: userTok });
  assert.ok(denied.status === 401 || denied.status === 403,
    String(denied.status));
});

test('composes with status, flagged, flag_kind, queue', async () => {
  const db = makeDb();
  seedAll(db);
  const tok = await token('admin-eg', 'admin');
  const get = async (path) => {
    const r = await call(db, path, { tok });
    assert.equal(r.status, 200, path + JSON.stringify(r.json));
    return r;
  };
  assert.deepEqual(ids(await get(
    '/api/admin/listings?moderation=pending&flagged=true')),
    ['lst-pending-flagged']);
  assert.deepEqual(ids(await get(
    '/api/admin/listings?moderation=pending&flag_kind=phone_spam')),
    ['lst-pending-flagged']);
  assert.deepEqual(ids(await get(
    '/api/admin/listings?moderation=rejected&flag_kind=banned_words')),
    ['lst-rejected-flagged']);
  assert.deepEqual(ids(await get(
    '/api/admin/listings?moderation=approved&status=paused')),
    ['lst-paused']);
  // Honest empty intersections, never widened: workers
  // status cannot be active and pending_review at once.
  const none = await get(
    '/api/admin/listings?moderation=pending&status=active');
  assert.deepEqual(ids(none), []);
  assert.equal(none.json.total, 0);
  // Pending queue: pending narrows to itself, approved and
  // rejected intersect to empty.
  assert.deepEqual(ids(await get(
    '/api/admin/listings/pending?moderation=pending')),
    ['lst-pending-clean', 'lst-pending-flagged']);
  assert.deepEqual(ids(await get(
    '/api/admin/listings/pending?moderation=approved')), []);
  assert.deepEqual(ids(await get(
    '/api/admin/listings/pending?moderation=rejected')), []);
});
