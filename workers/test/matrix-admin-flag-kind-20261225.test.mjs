// Matrix 2026-12-25 watch-2127: admin flagged/flag_kind
// filter parity (backend admin_listings). kind=risk =
// risk_high/risk:<code> flag OR risk_level medium/high;
// bogus kind/flagged rejected, never a wider set; filtered
// request pre-0042 is 503, unfiltered still serves.
// Real SQLite + every real migration + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-admin-flag-kind-2127';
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

test('flag_kind=risk: flags OR medium/high level, nothing wider', async () => {
  const db = makeDb();
  seed(db, 'lst-held', { status: 'pending_review',
    flags: '["risk_high","risk:contact_in_description"]', riskLevel: 'high' });
  seed(db, 'lst-code-only', { flags: '["risk:duplicate_photo_other_seller"]', riskLevel: 'low' });
  seed(db, 'lst-medium', { flags: '[]', riskLevel: 'medium' });
  seed(db, 'lst-high-noflags', { flags: null, riskLevel: 'high' });
  seed(db, 'lst-low', { flags: '[]', riskLevel: 'low' });
  seed(db, 'lst-unknown', {});
  seed(db, 'lst-phone', { flags: '["phone_spam"]', riskLevel: 'low' });
  // Corrupt scalar flags never match (json_type guard).
  seed(db, 'lst-corrupt', { flags: '"risk_high"', riskLevel: 'low' });
  seed(db, 'lst-sa-risk', { flags: '["risk_high"]', riskLevel: 'high', country: 'SA' });
  const tok = await token('mod-eg', 'moderator');
  const r = await call(db, '/api/admin/listings?flag_kind=risk', { tok });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(ids(r),
    ['lst-code-only', 'lst-held', 'lst-high-noflags', 'lst-medium']);
  assert.equal(r.json.total, 4);
  const held = r.json.items.find((i) => i.id === 'lst-held');
  assert.deepEqual(held.moderation_flags,
    ['risk_high', 'risk:contact_in_description']);
  assert.equal(held.risk_level, 'high');
  const medium = r.json.items.find((i) => i.id === 'lst-medium');
  assert.deepEqual(medium.moderation_flags, []);
  assert.equal(medium.risk_level, 'medium');
  // Pending queue narrows the same way.
  const p = await call(db, '/api/admin/listings/pending?flag_kind=risk', { tok });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.deepEqual(ids(p), ['lst-held']);
  // Status composes with the kind filter.
  const s = await call(db,
    '/api/admin/listings?flag_kind=risk&status=active', { tok });
  assert.deepEqual(ids(s),
    ['lst-code-only', 'lst-high-noflags', 'lst-medium']);
});

test('other kinds, flagged, and invalid values rejected', async () => {
  const db = makeDb();
  seed(db, 'lst-banned', { flags: '["banned_word:xyz"]' });
  seed(db, 'lst-offsite', { flags: '["offsite_contact"]' });
  seed(db, 'lst-bank', { flags: '["bank_request"]' });
  seed(db, 'lst-link', { flags: '["external_link"]' });
  seed(db, 'lst-phone', { flags: '["phone_spam"]' });
  seed(db, 'lst-ai', { flags: '["ai:scam"]' });
  seed(db, 'lst-clean', { flags: '[]' });
  seed(db, 'lst-unknown', {});
  const tok = await token('admin-eg', 'admin');
  const kind = async (k) => ids(await call(db,
    `/api/admin/listings?flag_kind=${k}`, { tok }));
  assert.deepEqual(await kind('banned_words'), ['lst-banned']);
  assert.deepEqual(await kind('suspicious'),
    ['lst-bank', 'lst-link', 'lst-offsite']);
  assert.deepEqual(await kind('phone_spam'), ['lst-phone']);
  assert.deepEqual(await kind('ai'), ['lst-ai']);
  const flagged = await call(db, '/api/admin/listings?flagged=true', { tok });
  assert.equal(flagged.json.total, 6);
  assert.ok(!ids(flagged).includes('lst-clean'));
  assert.ok(!ids(flagged).includes('lst-unknown'));
  const unflagged = await call(db, '/api/admin/listings?flagged=false', { tok });
  assert.equal(unflagged.json.total, 8);
  // Bogus values are rejected, never silently wider (backend law).
  for (const path of ['/api/admin/listings?flag_kind=bogus',
      '/api/admin/listings?flagged=maybe']) {
    const bad = await call(db, path, { tok });
    assert.equal(bad.status, 400, path + JSON.stringify(bad.json));
  }
  // Plain user cannot read the admin list at all.
  const userTok = await token('u-a');
  const denied = await call(db, '/api/admin/listings?flag_kind=risk',
    { tok: userTok });
  assert.ok(denied.status === 401 || denied.status === 403,
    String(denied.status));
});

test('pre-0042: filtered is honest 503, unfiltered still serves', async () => {
  const db = makeDb(['0042']);
  seed(db, 'lst-plain', {});
  const tok = await token('admin-eg', 'admin');
  const filtered = await call(db, '/api/admin/listings?flag_kind=risk', { tok });
  assert.equal(filtered.status, 503, JSON.stringify(filtered.json));
  const plain = await call(db, '/api/admin/listings', { tok });
  assert.equal(plain.status, 200, JSON.stringify(plain.json));
  assert.deepEqual(ids(plain), ['lst-plain']);
  assert.equal(plain.json.items[0].moderation_flags, null);
  assert.equal(plain.json.items[0].risk_level, null);
});
