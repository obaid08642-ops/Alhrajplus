// Matrix 2026-12-25 watch-2042: owner risk_summary + risk-preview parity
// derivation (score/level/reasons/routes_to_review) gated on a
// complete observed signal set, stored in 0041 columns, exposed
// admin-only. Real SQLite + every real migration (0036-0041
// staged in the overlay) + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { computeRisk, riskPublicSummary } from '../src/listings.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-risk-summary-2042';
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
    'eg-cat-furniture', 'EG', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const [id, role] of [['admin-eg', 'admin'], ['u-a', 'user'], ['u-b', 'user']]) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `+2011000002${seq++}`, role, now - 90 * DAY, now);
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

function seedListing(db, id, seller, createdAt, status = 'active') {
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', seller, 'eg-cat-furniture', 'city-cairo', id,
    'كنبة للبيع', 'وصف كافٍ للإعلان', normalizeArabic('كنبة للبيع'),
    normalizeArabic('وصف كافٍ للإعلان'), 1_000_000, 'EGP', 'fixed',
    status, createdAt, createdAt + 3_600_000, createdAt, createdAt);
}

function seedMedia(db, id, owner, listingId, hash) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,' +
    'r2_key,mime_type,size_bytes,sort_order,status,created_at,content_sha256) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', owner, listingId, 'image', 'listing',
    `eg/media/listing/${owner}/${id}-main.jpg`, 'image/jpeg', 4, 0,
    'ready', now, hash);
}

async function edit(db, user, listingId) {
  const tok = await token(user);
  const res = await call(db, `/api/listings/${listingId}`,
    { method: 'PUT', tok, body: { price_minor: 1_100_000 } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  // Owner/public edit response never carries the risk fields.
  assert.ok(!('risk_score' in res.json));
  assert.ok(!('risk_level' in res.json));
  assert.ok(!('risk_signals' in res.json));
  return db.prepare(
    'SELECT risk_signals_json, risk_score, risk_level, ' +
    'risk_reasons_json, risk_computed_at FROM listings WHERE id = ?',
  ).get(listingId);
}

const NONE = { score: null, level: null, reasons: [],
  routes_to_review: null };

test('riskPublicSummary: consistent triple only, codes only', () => {
  assert.deepEqual(riskPublicSummary(55, 'medium',
    '["duplicate_photo_other_seller","reused_photo_within_listing"]'),
    { score: 55, level: 'medium',
      reasons: [{ code: 'duplicate_photo_other_seller' },
        { code: 'reused_photo_within_listing' }],
      routes_to_review: false });
  assert.deepEqual(riskPublicSummary(0, 'low', '[]'),
    { score: 0, level: 'low', reasons: [], routes_to_review: false });
  assert.equal(riskPublicSummary(60, 'high',
    '["duplicate_identifier_other_seller","reused_photo_within_listing"]')
    .routes_to_review, true);
  // Not derived / corrupt / inconsistent: nulls, never clean.
  for (const args of [
    [null, null, null], [undefined, undefined, undefined],
    [55, 'low', '[]'], [10, 'high', '[]'], [101, 'high', '[]'],
    [-1, 'low', '[]'], [55.5, 'medium', '[]'],
    [55, 'medium', 'not-json'], [55, 'medium', '["no_images"]'],
    [55, 'medium', '[35]'], [55, 'medium', null],
  ]) assert.deepEqual(riskPublicSummary(...args), NONE, String(args));
});

test('owner create/edit risk_summary; public detail clean', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  const created = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: { title: 'كنبة جديدة للبيع', description: 'وصف كافٍ للإعلان',
      category_id: 'eg-cat-furniture', city_id: 'city-cairo',
      price_minor: 1_000_000, price_type: 'fixed', attrs: { furniture_type: 'dining_table', condition: 'used' } },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  // Create: photo gate observed false (0043), summary derives 0/low.
  assert.deepEqual(created.json.risk_summary, {
    score: 0, level: 'low', reasons: [], routes_to_review: false,
    same_seller_photo_reuse: false,
  });
  assert.ok(!('risk_score' in created.json));
  // Edit with duplicate+reused photo: 45+10=55 medium summary.
  const H = 'a'.repeat(64);
  seedListing(db, 'lst-orig', 'u-b', now - 2 * DAY);
  seedMedia(db, 'm-orig', 'u-b', 'lst-orig', H);
  seedListing(db, 'lst-subj', 'u-a', now - DAY);
  seedMedia(db, 'm-s1', 'u-a', 'lst-subj', H);
  seedMedia(db, 'm-s2', 'u-a', 'lst-subj', H);
  const tokA = await token('u-a');
  const edited = await call(db, '/api/listings/lst-subj',
    { method: 'PUT', tok: tokA, body: { price_minor: 1_100_000 } });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.deepEqual(edited.json.risk_summary, {
    score: 55, level: 'medium',
    reasons: [{ code: 'duplicate_photo_other_seller' },
      { code: 'reused_photo_within_listing' }],
    routes_to_review: false,
    // 2212: photo gate observed, own reuse honestly false.
    same_seller_photo_reuse: false,
  });
  assert.ok(!JSON.stringify(edited.json).includes(H));
  db.prepare('UPDATE listings SET expires_at = ? WHERE id = ?')
    .run(now + DAY, 'lst-subj');
  // Public detail never carries the summary or raw fields.
  const pub = await call(db, '/api/listings/lst-subj');
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  assert.ok(!('risk_summary' in pub.json));
  assert.ok(!('risk_score' in pub.json));
});

test('risk-preview parity: empty draft derives, edit preview derives', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  // Pure draft, no images: backend fingerprints [] -> photo
  // signals observed false, score derives from contact (15);
  // disclosure law exact (furniture: false). 2227 supersedes
  // the 2042 null-score draft assertion.
  const draft = await call(db, '/api/listings/risk-preview', {
    method: 'POST', tok,
    body: { title: 'كنبة للبيع', description: 'وصف فيه رقم 01001234567 للتواصل',
      category: 'furniture', price: 10000, images: [] },
  });
  assert.equal(draft.status, 200, JSON.stringify(draft.json));
  assert.equal(draft.json.score, 15);
  assert.equal(draft.json.level, 'low');
  // S08: the phone in the description is a deterministic
  // offsite_contact content flag, which holds pending_review
  // at publish -- the preview routes to review even though
  // the risk score itself is low.
  assert.equal(draft.json.routes_to_review, true);
  assert.deepEqual(draft.json.content_flags, ['offsite_contact']);
  assert.deepEqual(draft.json.reasons.map((r) => r.code),
    ['contact_in_description']);
  assert.equal(draft.json.disclosure.required, false);
  assert.equal(draft.json.price_percentile, null);
  // Edit preview with attached hashed media derives the same
  // score the edit would store: duplicate 45 + reused 10 = 55.
  const H = 'c'.repeat(64);
  seedListing(db, 'lst-orig', 'u-b', now - 2 * DAY);
  seedMedia(db, 'm-orig', 'u-b', 'lst-orig', H);
  seedListing(db, 'lst-subj', 'u-a', now - DAY);
  seedMedia(db, 'm-s1', 'u-a', 'lst-subj', H);
  seedMedia(db, 'm-s2', 'u-a', 'lst-subj', H);
  const preview = await call(db, '/api/listings/risk-preview', {
    method: 'POST', tok,
    body: { title: 'كنبة للبيع', description: 'وصف كافٍ للإعلان',
      category: 'furniture', price: 10000, images: [],
      listing_id: 'lst-subj' },
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.json.score, 55);
  assert.equal(preview.json.level, 'medium');
  assert.equal(preview.json.routes_to_review, false);
  assert.deepEqual(preview.json.reasons.map((r) => r.code),
    ['duplicate_photo_other_seller', 'reused_photo_within_listing']);
  // 2212/2227: attached-media and empty-draft previews both
  // observe own reuse false.
  assert.equal(preview.json.same_seller_photo_reuse, false);
  assert.equal(draft.json.same_seller_photo_reuse, false);
  // Foreign listing_id is an indistinguishable 404.
  const tokB = await token('u-b');
  const foreign = await call(db, '/api/listings/risk-preview', {
    method: 'POST', tok: tokB,
    body: { category: 'furniture', listing_id: 'lst-subj' },
  });
  assert.equal(foreign.status, 404);
  // Invalid category still 422; guest still 401.
  const bad = await call(db, '/api/listings/risk-preview', {
    method: 'POST', tok, body: { category: 'no-such-cat' },
  });
  assert.equal(bad.status, 422);
  const guest = await call(db, '/api/listings/risk-preview', {
    method: 'POST', body: { category: 'furniture' },
  });
  assert.equal(guest.status, 401);
});
