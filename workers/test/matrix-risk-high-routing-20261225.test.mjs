// Matrix 2026-12-25 watch-2112: risk_high moderation
// routing / pending hold. Backend law: consistent derived
// high -> pending + [risk_high, risk:<code>...]; falling
// score never auto-approves; not-derived/corrupt never
// routes nor clears a hold. Real SQLite + every real
// migration (0036-0042 staged in the overlay) + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import {
  hasRiskHoldFlag, mergeModerationFlags, riskModerationFlags,
  sanitizeModerationFlags, withoutRiskFlags,
} from '../src/listings.mjs';
import { riskHoldDecision } from '../src/listings-routes.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-risk-high-routing-2112';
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

function makeDb(skip0042 = false) {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort()
    .filter((f) => !(skip0042 && f.startsWith('0042')));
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
      id, 'EG', id, `+2011000003${seq++}`, role, now - 90 * DAY, now);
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
    status, createdAt, createdAt + DAY, createdAt, createdAt);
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

const rowOf = (db, id) => db.prepare(
  'SELECT status, moderation_flags_json, risk_score, risk_level, ' +
  'expires_at FROM listings WHERE id = ?').get(id);

test('pure flag helpers: consistent high only routes', () => {
  assert.deepEqual(riskModerationFlags(70, 'high',
    '["duplicate_photo_other_seller","contact_in_description","reused_photo_within_listing"]'),
    ['risk_high', 'risk:duplicate_photo_other_seller',
     'risk:contact_in_description', 'risk:reused_photo_within_listing']);
  assert.deepEqual(riskModerationFlags(55, 'medium',
    '["duplicate_photo_other_seller","reused_photo_within_listing"]'), []);
  assert.deepEqual(riskModerationFlags(0, 'low', '[]'), []);
  for (const args of [
    [null, null, null], [70, 'medium', '[]'], [59, 'high', '[]'],
    [70, 'high', 'not-json'], [70, 'high', '["no_images"]'],
    [101, 'high', '[]'],
  ]) assert.equal(riskModerationFlags(...args), null, String(args));
  assert.deepEqual(mergeModerationFlags('["phone_spam"]',
    ['risk_high', 'phone_spam']), ['phone_spam', 'risk_high']);
  assert.deepEqual(mergeModerationFlags('corrupt', ['risk_high']),
    ['risk_high']);
  assert.deepEqual(withoutRiskFlags(
    '["risk_high","risk:contact_in_description","phone_spam"]'),
    ['phone_spam']);
  assert.equal(withoutRiskFlags('corrupt'), null);
  assert.equal(sanitizeModerationFlags('["Bad Flag"]'), null);
  assert.equal(hasRiskHoldFlag('["risk_high"]'), true);
  assert.equal(hasRiskHoldFlag('risk_high'), false);
  assert.equal(hasRiskHoldFlag(null), false);
  // Decision law: draft high records flags, stays draft;
  // not-derived preserves an existing hold; falling score
  // on a held listing keeps flags + pending.
  const high = { score: 65, level: 'high',
    reasonsJson: '["duplicate_identifier_other_seller","contact_in_description"]' };
  assert.deepEqual(riskHoldDecision({ existingStatus: 'draft',
    nextStatus: 'draft', existingFlagsJson: null, riskFields: high }),
    { status: 'draft',
      flagsJson: '["risk_high","risk:duplicate_identifier_other_seller","risk:contact_in_description"]' });
  const none = { score: null, level: null, reasonsJson: null };
  assert.deepEqual(riskHoldDecision({ existingStatus: 'paused',
    nextStatus: 'paused', existingFlagsJson: '["risk_high"]',
    riskFields: none }),
    { status: 'pending_review', flagsJson: '["risk_high"]' });
  assert.deepEqual(riskHoldDecision({
    existingStatus: 'pending_review',
    nextStatus: 'pending_review',
    existingFlagsJson: '["risk_high","risk:contact_in_description"]',
    riskFields: { score: 0, level: 'low', reasonsJson: '[]' } }),
    { status: 'pending_review',
      flagsJson: '["risk_high","risk:contact_in_description"]' });
  assert.deepEqual(riskHoldDecision({ existingStatus: 'active',
    nextStatus: 'active', existingFlagsJson: '["risk_high"]',
    riskFields: { score: 0, level: 'low', reasonsJson: '[]' } }),
    { status: 'active', flagsJson: '[]' });
});

test('price-only edit deriving high holds pending; admin sees + clears', async () => {
  const db = makeDb();
  const now = Date.now();
  const H = 'd'.repeat(64);
  seedListing(db, 'lst-orig', 'u-b', now - 2 * DAY);
  seedMedia(db, 'm-orig', 'u-b', 'lst-orig', H);
  seedListing(db, 'lst-subj', 'u-a', now - DAY);
  seedMedia(db, 'm-s1', 'u-a', 'lst-subj', H);
  seedMedia(db, 'm-s2', 'u-a', 'lst-subj', H);
  // Contact in the stored description: duplicate 45 +
  // contact 15 + reused 10 = 70 high on a price-only edit
  // (statusAfterEdit alone would keep it active).
  db.prepare('UPDATE listings SET description = ? WHERE id = ?')
    .run('للتواصل 01001234567 واتساب', 'lst-subj');
  const tokA = await token('u-a');
  const edited = await call(db, '/api/listings/lst-subj',
    { method: 'PUT', tok: tokA, body: { price_minor: 1_100_000 } });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.risk_summary.score, 70);
  assert.equal(edited.json.risk_summary.routes_to_review, true);
  assert.ok(!('moderation_flags' in edited.json));
  assert.ok(!('moderation_flags_json' in edited.json));
  const held = rowOf(db, 'lst-subj');
  assert.equal(held.status, 'pending_review');
  // S08-A: the WhatsApp/phone description also earns the
  // deterministic offsite_contact flag, ahead of risk flags.
  assert.deepEqual(JSON.parse(held.moderation_flags_json),
    ['offsite_contact', 'risk_high',
     'risk:duplicate_photo_other_seller',
     'risk:contact_in_description',
     'risk:reused_photo_within_listing']);
  // Held listing is not public.
  const pub = await call(db, '/api/listings/lst-subj');
  assert.equal(pub.status, 404, JSON.stringify(pub.json));
  // Admin lifecycle sees the flags; approve clears them.
  const tokAdmin = await token('admin-eg', 'admin');
  const list = await call(db, '/api/admin/listings/lifecycle',
    { tok: tokAdmin });
  assert.equal(list.status, 200, JSON.stringify(list.json));
  const item = list.json.items.find((i) => i.id === 'lst-subj');
  assert.deepEqual(item.moderation_flags,
    JSON.parse(held.moderation_flags_json));
  assert.equal(item.moderation, 'pending');
  const approved = await call(db,
    '/api/admin/listings/lst-subj/approve',
    { method: 'POST', tok: tokAdmin, body: {} });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  const cleared = rowOf(db, 'lst-subj');
  assert.equal(cleared.status, 'active');
  // S08 review-gap fix: panel approve clears BOTH the risk
  // record and the deterministic content flags, so owner
  // pause/resume after approval never re-holds.
  assert.deepEqual(JSON.parse(cleared.moderation_flags_json), []);
  const tokA2 = await token('u-a');
  assert.equal((await call(db, '/api/listings/lst-subj/pause',
    { method: 'POST', tok: tokA2, body: {} })).status, 200);
  const resumed = await call(db, '/api/listings/lst-subj/resume',
    { method: 'POST', tok: tokA2, body: {} });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json));
  assert.equal(rowOf(db, 'lst-subj').status, 'active');
});

test('falling score keeps hold; resume/renew held; corrupt never routes', async () => {
  const db = makeDb();
  const now = Date.now();
  // Held pending, now-clean signals: edit derives low,
  // hold + flags survive for admin re-review.
  seedListing(db, 'lst-held', 'u-a', now - DAY, 'pending_review');
  seedMedia(db, 'm-h1', 'u-a', 'lst-held', 'e'.repeat(64));
  db.prepare('UPDATE listings SET moderation_flags_json = ? WHERE id = ?')
    .run('["risk_high","risk:contact_in_description"]', 'lst-held');
  const tokA = await token('u-a');
  const edited = await call(db, '/api/listings/lst-held',
    { method: 'PUT', tok: tokA, body: { price_minor: 900_000 } });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.risk_summary.routes_to_review, false);
  assert.equal(rowOf(db, 'lst-held').status, 'pending_review');
  assert.deepEqual(
    JSON.parse(rowOf(db, 'lst-held').moderation_flags_json),
    ['risk_high', 'risk:contact_in_description']);
  // Owner resume of a paused risk-held listing routes to
  // review and does not extend expiry.
  seedListing(db, 'lst-paused', 'u-a', now - DAY, 'paused');
  db.prepare('UPDATE listings SET moderation_flags_json = ? WHERE id = ?')
    .run('["risk_high"]', 'lst-paused');
  const before = rowOf(db, 'lst-paused');
  const resumed = await call(db, '/api/listings/lst-paused/resume',
    { method: 'POST', tok: tokA, body: {} });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json));
  assert.equal(rowOf(db, 'lst-paused').status, 'pending_review');
  assert.equal(rowOf(db, 'lst-paused').expires_at, before.expires_at);
  // Corrupt flags never route: resume proceeds, bytes kept.
  seedListing(db, 'lst-corrupt', 'u-a', now - DAY, 'paused');
  db.prepare('UPDATE listings SET moderation_flags_json = ? WHERE id = ?')
    .run('"risk_high"', 'lst-corrupt');
  const ok = await call(db, '/api/listings/lst-corrupt/resume',
    { method: 'POST', tok: tokA, body: {} });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(rowOf(db, 'lst-corrupt').status, 'active');
  assert.equal(rowOf(db, 'lst-corrupt').moderation_flags_json,
    '"risk_high"');
  // Not-derived edit (partial hash set) cannot release a
  // paused hold: routes back to pending, flags untouched.
  seedListing(db, 'lst-partial', 'u-a', now - DAY, 'paused');
  seedMedia(db, 'm-p1', 'u-a', 'lst-partial', 'f'.repeat(64));
  seedMedia(db, 'm-p2', 'u-a', 'lst-partial', null);
  db.prepare('UPDATE listings SET moderation_flags_json = ? WHERE id = ?')
    .run('["risk_high"]', 'lst-partial');
  const partial = await call(db, '/api/listings/lst-partial',
    { method: 'PUT', tok: tokA, body: { price_minor: 800_000 } });
  assert.equal(partial.status, 200, JSON.stringify(partial.json));
  assert.equal(partial.json.risk_summary.score, null);
  assert.equal(rowOf(db, 'lst-partial').status, 'pending_review');
  assert.equal(rowOf(db, 'lst-partial').moderation_flags_json,
    '["risk_high"]');
});

test('0042 backfill: consistent high only', () => {
  const db = makeDb(true);
  const now = Date.now();
  seedListing(db, 'lst-high', 'u-a', now - DAY);
  seedListing(db, 'lst-bad', 'u-a', now - DAY);
  seedListing(db, 'lst-med', 'u-a', now - DAY);
  const set = (id, score, level, reasons) => db.prepare(
    'UPDATE listings SET risk_score = ?, risk_level = ?, ' +
    'risk_reasons_json = ? WHERE id = ?').run(score, level, reasons, id);
  set('lst-high', 70, 'high',
    '["duplicate_photo_other_seller","contact_in_description","reused_photo_within_listing"]');
  // Inconsistent: weights sum 15, stored score 90.
  set('lst-bad', 90, 'high', '["contact_in_description"]');
  set('lst-med', 55, 'medium',
    '["duplicate_photo_other_seller","reused_photo_within_listing"]');
  const file = readdirSync(new URL('../migrations/', import.meta.url))
    .find((f) => f.startsWith('0042'));
  db.exec(readFileSync(
    new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  assert.deepEqual(
    JSON.parse(rowOf(db, 'lst-high').moderation_flags_json),
    ['risk_high', 'risk:duplicate_photo_other_seller',
     'risk:contact_in_description',
     'risk:reused_photo_within_listing']);
  assert.equal(rowOf(db, 'lst-bad').moderation_flags_json, null);
  assert.equal(rowOf(db, 'lst-med').moderation_flags_json, null);
});
