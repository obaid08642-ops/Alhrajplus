// Matrix 2026-12-25 watch-1957: media content hash store
// (0040) + upload-complete writer + duplicate/reused photo
// risk signals. Real SQLite + every real migration (0036-0040
// staged in the overlay) + D1 shim + fake R2 binding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-photo-risk-1957';
const DAY = 86_400_000;
let currentDb = null;
let bucket = null;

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
      id, 'EG', id, `+2011000001${seq++}`, role, now - 90 * DAY, now);
  }
  return db;
}

function env(db) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG', MEDIA: bucket };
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

function seedMedia(db, id, owner, listingId, hash, status = 'ready') {
  const now = Date.now();
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,' +
    'r2_key,mime_type,size_bytes,sort_order,status,created_at,content_sha256) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', owner, listingId, 'image', 'listing',
    `eg/media/listing/${owner}/${id}-main.jpg`, 'image/jpeg', 4, 0,
    status, now, hash);
}

async function editSignals(db, user, listingId) {
  const tok = await token(user);
  const res = await call(db, `/api/listings/${listingId}`,
    { method: 'PUT', tok, body: { price_minor: 1_100_000 } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.ok(!JSON.stringify(res.json).includes('content_sha256'));
  return JSON.parse(db.prepare(
    'SELECT risk_signals_json s FROM listings WHERE id = ?',
  ).get(listingId).s);
}

test('complete writes SHA-256 of landed bytes, fail-closed on read error', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, 'lst-a', 'u-a', now - DAY);
  // S17 magic-byte law: completion sniffs landed bytes, so the
  // fixture carries a real JPEG SOI/APP0 header, not text.
  const bytes = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
    0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
  const key = 'eg/media/listing/u-a/m-1-main.jpg';
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,' +
    'r2_key,mime_type,size_bytes,sort_order,status,created_at,intent_expires_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('m-1', 'EG', 'u-a', 'lst-a', 'image', 'listing', key,
    'image/jpeg', bytes.byteLength, 0, 'uploading', now, now + 3_600_000);
  bucket = {
    async head() {
      return { size: bytes.byteLength, etag: '"e1"',
        httpMetadata: { contentType: 'image/jpeg' } };
    },
    async get() {
      return { arrayBuffer: async () => bytes.buffer.slice(
        bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    },
    async delete() {},
  };
  const tok = await token('u-a');
  const done = await call(db, '/api/media/upload/complete',
    { method: 'POST', tok, body: { media_id: 'm-1' } });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  const expected = [...new Uint8Array(
    await crypto.subtle.digest('SHA-256', bytes))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  const row = db.prepare(
    'SELECT status, content_sha256 FROM media_assets WHERE id = ?',
  ).get('m-1');
  assert.equal(row.status, 'ready');
  assert.equal(row.content_sha256, expected);
  assert.ok(!JSON.stringify(done.json).includes(expected));
  // S17 fail-closed: get throws -> bytes unverifiable (magic/EXIF
  // cannot be proven), completion is a retryable 409 and the row
  // stays uploading, never ready with uninspected bytes.
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,' +
    'r2_key,mime_type,size_bytes,sort_order,status,created_at,intent_expires_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('m-2', 'EG', 'u-a', 'lst-a', 'image', 'listing',
    'eg/media/listing/u-a/m-2-main.jpg', 'image/jpeg',
    bytes.byteLength, 1, 'uploading', now, now + 3_600_000);
  bucket.get = async () => { throw new Error('r2 down'); };
  const done2 = await call(db, '/api/media/upload/complete',
    { method: 'POST', tok, body: { media_id: 'm-2' } });
  assert.equal(done2.status, 409, JSON.stringify(done2.json));
  const row2 = db.prepare(
    'SELECT status, content_sha256 FROM media_assets WHERE id = ?',
  ).get('m-2');
  assert.equal(row2.status, 'uploading');
  assert.equal(row2.content_sha256, null);
});

test('duplicate other seller + reused within, first-come, dead rows', async () => {
  const db = makeDb();
  bucket = null;
  const now = Date.now();
  const H = 'a'.repeat(64);
  // Earlier other-seller listing with photo H; subject reuses
  // H twice -> both signals true.
  seedListing(db, 'lst-orig', 'u-b', now - 2 * DAY);
  seedMedia(db, 'm-orig', 'u-b', 'lst-orig', H);
  seedListing(db, 'lst-subj', 'u-a', now - DAY);
  seedMedia(db, 'm-s1', 'u-a', 'lst-subj', H);
  seedMedia(db, 'm-s2', 'u-a', 'lst-subj', H);
  const both = await editSignals(db, 'u-a', 'lst-subj');
  assert.equal(both.duplicate_photo_other_seller, true);
  assert.equal(both.reused_photo_within_listing, true);
  assert.ok(!('risk_score' in both) && !('risk_level' in both));
  // First-come: the original seller editing later is not
  // accused by the later copier.
  const orig = await editSignals(db, 'u-b', 'lst-orig');
  assert.equal(orig.duplicate_photo_other_seller, false);
  assert.equal(orig.reused_photo_within_listing, false);
  // Dead rows never accuse: reject the original, subject
  // re-edit reads duplicate false (reused still true).
  db.prepare("UPDATE listings SET status = 'rejected' WHERE id = 'lst-orig'").run();
  const after = await editSignals(db, 'u-a', 'lst-subj');
  assert.equal(after.duplicate_photo_other_seller, false);
  assert.equal(after.reused_photo_within_listing, true);
  // Admin list exposes booleans only, no hash.
  const admin = await token('admin-eg', 'admin');
  const list = await call(db, '/api/admin/listings/lifecycle',
    { tok: admin });
  assert.equal(list.status, 200, JSON.stringify(list.json));
  assert.ok(!JSON.stringify(list.json).includes(H));
  const item = list.json.items.find((i) => i.id === 'lst-subj');
  assert.equal(item.risk_signals.reused_photo_within_listing, true);
});

test('partial or absent hashes stay unobserved, never fabricated', async () => {
  const db = makeDb();
  bucket = null;
  const now = Date.now();
  // One hashed + one pre-0040 (null) ready image: keys absent.
  seedListing(db, 'lst-p', 'u-a', now - DAY);
  seedMedia(db, 'm-p1', 'u-a', 'lst-p', 'b'.repeat(64));
  seedMedia(db, 'm-p2', 'u-a', 'lst-p', null);
  const partial = await editSignals(db, 'u-a', 'lst-p');
  assert.ok(!('duplicate_photo_other_seller' in partial));
  assert.ok(!('reused_photo_within_listing' in partial));
  // No media at all: keys absent.
  seedListing(db, 'lst-none', 'u-a', now - DAY);
  const none = await editSignals(db, 'u-a', 'lst-none');
  assert.ok(!('duplicate_photo_other_seller' in none));
  assert.ok(!('reused_photo_within_listing' in none));
  // Create path (no listing/media yet): keys absent.
  const tok = await token('u-a');
  const created = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: { title: 'كنبة جديدة للبيع', description: 'وصف كافٍ للإعلان',
      category_id: 'eg-cat-furniture', city_id: 'city-cairo',
      price_minor: 1_000_000, price_type: 'fixed', attrs: { furniture_type: 'dining_table', condition: 'used' } },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const sig = JSON.parse(db.prepare(
    'SELECT risk_signals_json s FROM listings WHERE id = ?',
  ).get(created.json.id).s);
  // Create path observes the photo gate via the 0043 url-hash store:
  // no images = observed false, not absent.
  assert.equal(sig.duplicate_photo_other_seller, false);
  assert.equal(sig.reused_photo_within_listing, false);
  assert.equal(sig.same_seller_photo_reuse, false);
});
