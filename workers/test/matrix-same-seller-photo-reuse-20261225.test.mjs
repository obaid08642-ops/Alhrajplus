// Matrix 2026-12-25 watch-2212: same_seller_photo_reuse.
// Backend law: _duplicate_photo_signal returns same-seller
// reuse separately, never penalized (server.py 8216-8290);
// dead rows never accuse; first-come filter applies only
// to other-seller rows, a later own listing still counts;
// _risk_public_summary result branch carries the key on
// create/preview, stored branch omits it (8524-8546).
// Workers: observed from exact SHA-256 under the same
// complete-hash gate as the other photo signals; the key
// appears only when genuinely observed -- create and
// partial-hash sets omit it, never false (2227: an empty
// draft preview observes false, like backend).
// Real SQLite + every real migration + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { computeRisk, riskPublicSummary } from '../src/listings.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-same-seller-reuse-2212';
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
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,1,?,?)", now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
    'eg-cat-furniture', 'EG', 'furniture', 'أثاث', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region-eg', 'region-eg', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  let seq = 0;
  for (const id of ['u-a', 'u-b']) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `+2011000006${seq++}`, 'user', now - 90 * DAY, now);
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

function seedListing(db, id, seller, createdAt, status = 'active',
    country = 'EG') {
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, country, seller, 'eg-cat-furniture', 'city-cairo', id,
    'كنبة للبيع', 'وصف كافٍ للإعلان', normalizeArabic('كنبة للبيع'),
    normalizeArabic('وصف كافٍ للإعلان'), 1_000_000, 'EGP', 'fixed',
    status, createdAt, createdAt + DAY, createdAt, createdAt);
}

function seedMedia(db, id, owner, listingId, hash, country = 'EG') {
  const now = Date.now();
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,' +
    'r2_key,mime_type,size_bytes,sort_order,status,created_at,content_sha256) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, country, owner, listingId, 'image', 'listing',
    `eg/media/listing/${owner}/${id}-main.jpg`, 'image/jpeg', 4, 0,
    'ready', now, hash);
}

async function editPrice(db, listingId) {
  const res = await call(db, `/api/listings/${listingId}`, {
    method: 'PUT', tok: await token('u-a'),
    body: { price_minor: 1_100_000 },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json;
}

test('pure: reuse key only when observed; never penalized', () => {
  assert.deepEqual(riskPublicSummary(0, 'low', '[]', true), {
    score: 0, level: 'low', reasons: [],
    routes_to_review: false, same_seller_photo_reuse: true,
  });
  assert.equal(
    riskPublicSummary(0, 'low', '[]', false)
      .same_seller_photo_reuse, false);
  // Unobserved / corrupt reuse values omit the key entirely.
  for (const bad of [undefined, null, 'true', 1, 0, {}]) {
    assert.ok(!('same_seller_photo_reuse' in
      riskPublicSummary(0, 'low', '[]', bad)), String(bad));
  }
  // Observed reuse rides even a not-derived summary; the
  // score itself stays honest nulls, never fabricated.
  assert.deepEqual(riskPublicSummary(null, null, null, true), {
    score: null, level: null, reasons: [],
    routes_to_review: null, same_seller_photo_reuse: true,
  });
  // computeRisk ignores reuse: no weight, no reason code.
  const base = {
    duplicate_photo_other_seller: false,
    duplicate_identifier_other_seller: false,
    new_account_high_value: false,
    contact_in_description: false,
    repeated_identical_count: 0,
    missing_defect_disclosure: false,
    reused_photo_within_listing: false,
  };
  assert.deepEqual(
    computeRisk({ ...base, same_seller_photo_reuse: true }),
    computeRisk(base));
  assert.equal(computeRisk(base).score, 0);
});

test('edit: own reuse true (even later own listing), score 0', async () => {
  const db = makeDb();
  const now = Date.now();
  const H = 'e'.repeat(64);
  seedListing(db, 'lst-subj', 'u-a', now - 2 * DAY);
  seedMedia(db, 'm-subj', 'u-a', 'lst-subj', H);
  // Own matching listing created AFTER the subject: backend
  // first-come filter is other-seller only, so reuse counts.
  seedListing(db, 'lst-own-later', 'u-a', now - DAY);
  seedMedia(db, 'm-own', 'u-a', 'lst-own-later', H);
  const edited = await editPrice(db, 'lst-subj');
  assert.deepEqual(edited.risk_summary, {
    score: 0, level: 'low', reasons: [],
    routes_to_review: false, same_seller_photo_reuse: true,
  });
  // Signals JSON records the observation; no reason stored.
  const row = db.prepare(
    'SELECT risk_signals_json, risk_reasons_json FROM listings WHERE id = ?',
  ).get('lst-subj');
  assert.equal(JSON.parse(row.risk_signals_json)
    .same_seller_photo_reuse, true);
  assert.deepEqual(JSON.parse(row.risk_reasons_json), []);
});

test('edit: dead/other-country own rows never accuse; false observed', async () => {
  const db = makeDb();
  const now = Date.now();
  const H = 'f'.repeat(64);
  seedListing(db, 'lst-subj', 'u-a', now - 2 * DAY);
  seedMedia(db, 'm-subj', 'u-a', 'lst-subj', H);
  // Own rejected + own deleted-status rows: dead, excluded.
  seedListing(db, 'lst-own-rej', 'u-a', now - 3 * DAY, 'rejected');
  seedMedia(db, 'm-rej', 'u-a', 'lst-own-rej', H);
  seedListing(db, 'lst-own-del', 'u-a', now - 3 * DAY, 'deleted');
  seedMedia(db, 'm-del', 'u-a', 'lst-own-del', H);
  // Own listing in another country is unrepresentable:
  // the country-isolation trigger rejects it at the DB.
  assert.throws(() => seedListing(
    db, 'lst-own-sa', 'u-a', now - 3 * DAY, 'active', 'SA'));
  // Other seller with same photo, earlier: duplicate signal
  // fires (45) but same-seller reuse stays observed false.
  seedListing(db, 'lst-other', 'u-b', now - 3 * DAY);
  seedMedia(db, 'm-other', 'u-b', 'lst-other', H);
  const edited = await editPrice(db, 'lst-subj');
  assert.equal(edited.risk_summary.same_seller_photo_reuse, false);
  assert.equal(edited.risk_summary.score, 45);
  assert.deepEqual(edited.risk_summary.reasons,
    [{ code: 'duplicate_photo_other_seller' }]);
});

test('preview/create/partial-hash honesty; dedupe replay safe', async () => {
  const db = makeDb();
  const now = Date.now();
  const H = 'a'.repeat(64);
  seedListing(db, 'lst-own', 'u-a', now - 3 * DAY);
  seedMedia(db, 'm-own', 'u-a', 'lst-own', H);
  seedListing(db, 'lst-subj', 'u-a', now - DAY);
  seedMedia(db, 'm-subj', 'u-a', 'lst-subj', H);
  const tok = await token('u-a');
  // Preview with listing_id observes reuse like the edit.
  const preview = await call(db, '/api/listings/risk-preview', {
    method: 'POST', tok,
    body: { title: 'كنبة للبيع', description: 'وصف كافٍ للإعلان',
      category: 'furniture', price: 10000, images: [],
      listing_id: 'lst-subj' },
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.json.same_seller_photo_reuse, true);
  assert.equal(preview.json.score, 0);
  // Pure draft preview, no images: backend fingerprints
  // [] -> reuse observed false, score derives (2227).
  const draft = await call(db, '/api/listings/risk-preview', {
    method: 'POST', tok: await token('u-a'),
    body: { title: 'كنبة للبيع', description: 'وصف كافٍ للإعلان',
      category: 'furniture', price: 10000, images: [] },
  });
  assert.equal(draft.status, 200, JSON.stringify(draft.json));
  assert.equal(draft.json.same_seller_photo_reuse, false);
  // Score derives; the two own same-title listings count
  // as repeated_identical (20), exactly like backend
  // _own_rows on a pure draft.
  assert.equal(draft.json.score, 20);
  assert.deepEqual(draft.json.reasons.map((r) => r.code),
    ['repeated_identical_listings']);
  // Create (watch-0027): absent images fingerprint []
  // like backend create, reuse observed false, score 0.
  const body = { title: 'كنبة جديدة للبيع',
    description: 'وصف كافٍ للإعلان',
    category_id: 'eg-cat-furniture', city_id: 'city-cairo',
    price_minor: 1_000_000, price_type: 'fixed', attrs: { furniture_type: 'dining_table', condition: 'used' },
    client_id: 'reuse-dedupe-2212' };
  const created = await call(db, '/api/listings', {
    method: 'POST', tok: await token('u-a'), body,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.risk_summary.same_seller_photo_reuse,
    false);
  assert.equal(created.json.risk_summary.score, 0);
  // client_id replay: deduped, stored-triple summary, no
  // crash (pre-2212 this referenced riskFields pre-decl).
  const replay = await call(db, '/api/listings', {
    method: 'POST', tok: await token('u-a'), body,
  });
  assert.equal(replay.status, 200, JSON.stringify(replay.json));
  assert.equal(replay.json.deduped, true);
  assert.equal(replay.json.id, created.json.id);
  assert.deepEqual(replay.json.risk_summary, {
    score: 0, level: 'low', reasons: [],
    routes_to_review: false,
  });
  // Partial hash set (watch-2357 per-signal honesty): own
  // reuse observed true from the hashed photo; score stays
  // null, duplicate/reused-within false never fabricated.
  seedListing(db, 'lst-partial', 'u-a', now - DAY);
  seedMedia(db, 'm-p1', 'u-a', 'lst-partial', H);
  seedMedia(db, 'm-p2', 'u-a', 'lst-partial', null);
  const partial = await editPrice(db, 'lst-partial');
  assert.equal(partial.risk_summary.same_seller_photo_reuse, true);
  assert.equal(partial.risk_summary.score, null);
});
