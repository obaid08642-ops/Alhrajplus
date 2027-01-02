// Matrix 2026-12-25 watch-2027: full trust_core.compute_risk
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
import { computeRisk } from '../src/listings.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-risk-score-2027';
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
  // Owner edit response carries risk_summary (codes only,
  // watch-2042), never the raw stored risk fields.
  assert.ok('risk_summary' in res.json);
  assert.ok(!('risk_score' in res.json));
  assert.ok(!('risk_level' in res.json));
  assert.ok(!('risk_signals' in res.json));
  return db.prepare(
    'SELECT risk_signals_json, risk_score, risk_level, ' +
    'risk_reasons_json, risk_computed_at FROM listings WHERE id = ?',
  ).get(listingId);
}

const CLEAN = {
  duplicate_photo_other_seller: false,
  duplicate_identifier_other_seller: false,
  new_account_high_value: false,
  contact_in_description: false,
  repeated_identical_count: 0,
  missing_defect_disclosure: false,
  reused_photo_within_listing: false,
};

test('computeRisk: exact weights, thresholds, order, cap', () => {
  assert.deepEqual(computeRisk({ ...CLEAN }),
    { score: 0, level: 'low', reasons: [], routes_to_review: false });
  // Price boundaries: 0.55 far-below (35), 0.75 below (20),
  // above 0.75 no signal; absent ratio = backend None.
  assert.equal(computeRisk({ ...CLEAN, price_ratio: 0.55 }).score, 35);
  assert.equal(computeRisk({ ...CLEAN, price_ratio: 0.55 }).level, 'medium');
  assert.equal(computeRisk({ ...CLEAN, price_ratio: 0.56 }).score, 20);
  assert.equal(computeRisk({ ...CLEAN, price_ratio: 0.75 }).score, 20);
  assert.equal(computeRisk({ ...CLEAN, price_ratio: 0.76 }).score, 0);
  // Each weight alone.
  const singles = [
    ['duplicate_photo_other_seller', 45],
    ['duplicate_identifier_other_seller', 50],
    ['new_account_high_value', 20],
    ['contact_in_description', 15],
    ['missing_defect_disclosure', 15],
    ['reused_photo_within_listing', 10],
  ];
  for (const [key, points] of singles) {
    const r = computeRisk({ ...CLEAN, [key]: true });
    assert.equal(r.score, points, key);
    assert.deepEqual(r.reasons, [{ code: key }], key);
  }
  assert.equal(
    computeRisk({ ...CLEAN, repeated_identical_count: 1 }).score, 0);
  assert.equal(
    computeRisk({ ...CLEAN, repeated_identical_count: 2 }).score, 20);
  // High threshold + reason order + 100 cap.
  const all = computeRisk({
    price_ratio: 0.4,
    duplicate_photo_other_seller: true,
    duplicate_identifier_other_seller: true,
    new_account_high_value: true,
    contact_in_description: true,
    repeated_identical_count: 3,
    missing_defect_disclosure: true,
    reused_photo_within_listing: true,
  });
  assert.equal(all.score, 100);
  assert.equal(all.level, 'high');
  assert.equal(all.routes_to_review, true);
  assert.deepEqual(all.reasons.map((r) => r.code), [
    'price_far_below_market', 'duplicate_photo_other_seller',
    'duplicate_identifier_other_seller', 'new_account_high_value',
    'contact_in_description', 'repeated_identical_listings',
    'missing_defect_disclosure', 'reused_photo_within_listing',
  ]);
  // 45 + 15 = 60 exactly routes to review; 45 + 10 = 55 medium.
  assert.equal(computeRisk({ ...CLEAN,
    duplicate_photo_other_seller: true,
    contact_in_description: true }).routes_to_review, true);
  assert.equal(computeRisk({ ...CLEAN,
    duplicate_photo_other_seller: true,
    reused_photo_within_listing: true }).level, 'medium');
});

test('computeRisk: partial or corrupt set is null, never clean', () => {
  for (const key of Object.keys(CLEAN)) {
    const partial = { ...CLEAN };
    delete partial[key];
    assert.equal(computeRisk(partial), null, key);
  }
  assert.equal(computeRisk({ ...CLEAN,
    duplicate_identifier_other_seller: null }), null);
  assert.equal(computeRisk({ ...CLEAN,
    repeated_identical_count: 1.5 }), null);
  assert.equal(computeRisk({ ...CLEAN,
    repeated_identical_count: -1 }), null);
  assert.equal(computeRisk({ ...CLEAN, price_ratio: 0 }), null);
  assert.equal(computeRisk({ ...CLEAN, price_ratio: '0.4' }), null);
  assert.equal(computeRisk(null), null);
  assert.equal(computeRisk('clean'), null);
});

test('edit derives and stores score; admin-only exposure', async () => {
  const db = makeDb();
  const now = Date.now();
  const H = 'a'.repeat(64);
  seedListing(db, 'lst-orig', 'u-b', now - 2 * DAY);
  seedMedia(db, 'm-orig', 'u-b', 'lst-orig', H);
  seedListing(db, 'lst-subj', 'u-a', now - DAY);
  seedMedia(db, 'm-s1', 'u-a', 'lst-subj', H);
  seedMedia(db, 'm-s2', 'u-a', 'lst-subj', H);
  // duplicate (45) + reused (10) = 55 medium, everything else
  // observed false, no price sample.
  const row = await edit(db, 'u-a', 'lst-subj');
  assert.equal(row.risk_score, 55);
  assert.equal(row.risk_level, 'medium');
  assert.deepEqual(JSON.parse(row.risk_reasons_json),
    ['duplicate_photo_other_seller', 'reused_photo_within_listing']);
  assert.ok(Number.isInteger(row.risk_computed_at) &&
    row.risk_computed_at > 0);
  assert.ok(!('risk_score' in JSON.parse(row.risk_signals_json)));
  // First-come original derives a real clean 0/low.
  const orig = await edit(db, 'u-b', 'lst-orig');
  assert.equal(orig.risk_score, 0);
  assert.equal(orig.risk_level, 'low');
  assert.deepEqual(JSON.parse(orig.risk_reasons_json), []);
  // Admin lifecycle exposes score/level/codes, no hash/weights.
  const admin = await token('admin-eg', 'admin');
  const list = await call(db, '/api/admin/listings/lifecycle',
    { tok: admin });
  assert.equal(list.status, 200, JSON.stringify(list.json));
  assert.ok(!JSON.stringify(list.json).includes(H));
  const item = list.json.items.find((i) => i.id === 'lst-subj');
  assert.equal(item.risk_score, 55);
  assert.equal(item.risk_level, 'medium');
  assert.deepEqual(item.risk_reasons, [
    { code: 'duplicate_photo_other_seller' },
    { code: 'reused_photo_within_listing' },
  ]);
  assert.equal(item.routes_to_review, false);
  assert.ok(Number.isInteger(item.risk_computed_at));
  const cleanItem = list.json.items.find((i) => i.id === 'lst-orig');
  assert.equal(cleanItem.risk_score, 0);
  assert.equal(cleanItem.routes_to_review, false);
});

test('create derives, partial-hash edit stays null', async () => {
  const db = makeDb();
  const now = Date.now();
  // Create (watch-0027): absent images fingerprint []
  // like backend create; clean score 0 stored, not null.
  const tok = await token('u-a');
  const created = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: { title: 'كنبة جديدة للبيع', description: 'وصف كافٍ للإعلان',
      category_id: 'eg-cat-furniture', city_id: 'city-cairo',
      price_minor: 1_000_000, price_type: 'fixed', attrs: { furniture_type: 'dining_table', condition: 'used' } },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.ok(!('risk_score' in created.json));
  const createdRow = db.prepare(
    'SELECT risk_score, risk_level, risk_reasons_json, ' +
    'risk_computed_at FROM listings WHERE id = ?',
  ).get(created.json.id);
  assert.equal(createdRow.risk_score, 0);
  assert.equal(createdRow.risk_level, 'low');
  assert.equal(createdRow.risk_reasons_json, '[]');
  assert.ok(Number.isInteger(createdRow.risk_computed_at));
  // Partial hash set on edit: still not derived.
  seedListing(db, 'lst-p', 'u-a', now - DAY);
  seedMedia(db, 'm-p1', 'u-a', 'lst-p', 'b'.repeat(64));
  seedMedia(db, 'm-p2', 'u-a', 'lst-p', null);
  const partial = await edit(db, 'u-a', 'lst-p');
  assert.equal(partial.risk_score, null);
  assert.equal(partial.risk_level, null);
  assert.equal(partial.risk_reasons_json, null);
  assert.equal(partial.risk_computed_at, null);
  // Admin reads not-derived as nulls, not clean.
  const admin = await token('admin-eg', 'admin');
  const list = await call(db, '/api/admin/listings/lifecycle',
    { tok: admin });
  const item = list.json.items.find((i) => i.id === 'lst-p');
  assert.equal(item.risk_score, null);
  assert.equal(item.risk_level, null);
  assert.deepEqual(item.risk_reasons, []);
  assert.equal(item.routes_to_review, null);
  assert.equal(item.risk_computed_at, null);
});
