// Matrix 2026-12-25 watch-2357: url_hash key-identity for
// hashless platform draft URLs. Backend url_fingerprint
// (trust_core.py 367-375) hashes the normalized URL, so the
// same media URL reused by another seller is a duplicate
// even when bytes cannot be fetched; _duplicate_photo_
// signal (server.py 8216-8290) dead rows excluded,
// first-come other-seller only, same-seller reuse reported
// never penalized. Workers: a draft URL on the platform
// base resolving to a ready media row without
// content_sha256 (pre-0040/fail-open) still identifies the
// row by r2_key; true observed per-signal, false only
// under the complete-hash gate. External/gone-row URLs
// stay unobserved (no workers url_hash store).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-draft-photo-2227';
const DAY = 86_400_000;
const BASE = 'https://media.example.com';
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
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const dir = new URL('../migrations/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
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
      id, 'EG', id, `+2011000007${seq++}`, 'user', now - 90 * DAY, now);
  }
  currentDb = db;
  return db;
}

function env(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG', MEDIA: null,
    R2_PUBLIC_BASE_URL: BASE };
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
    normalizeArabic('وصف كافٍ للإعلان'), 1_000_000, 'EGP', 'fixed', status,
    createdAt, createdAt + DAY, createdAt, createdAt);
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
  return `${BASE}/eg/media/listing/${owner}/${id}-main.jpg`;
}

async function preview(db, tok, extra) {
  const res = await call(db, '/api/listings/risk-preview', {
    method: 'POST', tok,
    body: { title: 'مسودة جديدة تماما', description: 'وصف كافٍ للإعلان',
      category: 'furniture', price: 10000, ...extra },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json;
}


test('hashless platform URL: key identity observes true', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  // Other seller's hashless attached photo pasted as draft
  // URL (query variant normalizes to the same identity):
  // duplicate 45 derives (single photo reused-within false
  // is observed); same-seller stays unobserved, key absent.
  seedListing(db, 'lst-other', 'u-b', now - 3 * DAY);
  const otherUrl = seedMedia(db, 'm-other', 'u-b', 'lst-other', null);
  let json = await preview(db, tok, { images: [`${otherUrl}?w=800`] });
  assert.equal(json.score, 45, JSON.stringify(json));
  assert.deepEqual(json.reasons.map((r) => r.code),
    ['duplicate_photo_other_seller']);
  assert.ok(!('same_seller_photo_reuse' in json));
  // Own hashless attached photo: reuse true, never
  // penalized; duplicate false is NOT fabricated (bytes
  // could match another seller), so score stays null.
  seedListing(db, 'lst-own', 'u-a', now - 3 * DAY);
  const ownUrl = seedMedia(db, 'm-own', 'u-a', 'lst-own', null);
  json = await preview(db, tok, { images: [ownUrl] });
  assert.equal(json.same_seller_photo_reuse, true);
  assert.equal(json.score, null);
  // Same hashless other-seller URL twice: duplicate 45 +
  // reused-within 10 by key identity = 55.
  json = await preview(db, tok, { images: [otherUrl, otherUrl] });
  assert.equal(json.score, 55, JSON.stringify(json));
  assert.deepEqual(json.reasons.map((r) => r.code),
    ['duplicate_photo_other_seller', 'reused_photo_within_listing']);
});

test('hashless honesty: unattached/dead/first-come accuse nobody', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  // Unattached hashless own upload (normal pre-create):
  // nothing observed, score null, reuse key absent.
  const loose = seedMedia(db, 'm-loose', 'u-a', null, null);
  let json = await preview(db, tok, { images: [loose] });
  assert.equal(json.score, null);
  assert.ok(!('same_seller_photo_reuse' in json));
  // Dead other-seller row never accuses; false is not
  // fabricated either (bytes unobserved).
  seedListing(db, 'lst-dead', 'u-b', now - 3 * DAY, 'rejected');
  const deadUrl = seedMedia(db, 'm-dead', 'u-b', 'lst-dead', null);
  json = await preview(db, tok, { images: [deadUrl] });
  assert.equal(json.score, null);
  assert.ok(!('same_seller_photo_reuse' in json));
  // First-come: subject listing earlier than the other
  // seller's hashless listing shields the subject.
  seedListing(db, 'lst-subj', 'u-a', now - 5 * DAY);
  seedListing(db, 'lst-late', 'u-b', now - DAY);
  const lateUrl = seedMedia(db, 'm-late', 'u-b', 'lst-late', null);
  json = await preview(db, tok,
    { images: [lateUrl], listing_id: 'lst-subj' });
  assert.equal(json.score, null);
  assert.ok(!('same_seller_photo_reuse' in json));
  // Subject's own hashless attached photo with listing_id:
  // subject excluded, no self-accusation/reuse.
  const subjUrl = seedMedia(db, 'm-subj', 'u-a', 'lst-subj', null);
  json = await preview(db, tok,
    { images: [subjUrl], listing_id: 'lst-subj' });
  assert.equal(json.score, null);
  assert.ok(!('same_seller_photo_reuse' in json));
});
