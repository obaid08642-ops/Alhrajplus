// dHash near-duplicate slice (2026-12-27, migration 0044):
// pure law parity with backend trust_core + upload-complete
// writer (device-computed, server-validated, fail-open) +
// duplicate/reused risk signals at Hamming distance <= 6.
// Real SQLite + every real migration + D1 shim + fake R2,
// same harness as matrix-photo-risk-20261225.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  anyNearDuplicate, dhashFromGray, hammingHex, hashBands,
  validDhash,
} from '../src/dhash.mjs';

const KEY = 'test-signing-key-dhash-20261227x';
const DAY = 86_400_000;
let bucket = null;

// Non-degenerate hashes: ORIG and NEAR differ in 3 bits
// (recompressed copy), FAR differs in 32 bits.
const ORIG = 'a5a5a5a5a5a5a5a5';
const NEAR = 'a5a5a5a5a5a5a5a2'; // 3 bits flipped in last byte
const FAR = '5a5a5a5a5a5a5a5a';

test('pure dHash law mirrors backend trust_core', () => {
  // Strictly decreasing rows -> all ones -> degenerate -> null.
  const decreasing = Array.from({ length: 72 },
    (_, i) => 255 - (i % 9) * 20);
  assert.equal(dhashFromGray(decreasing), null);
  // Alternating bright/dark columns -> 0xaa.. pattern.
  const alternating = Array.from({ length: 72 },
    (_, i) => ((i % 9) % 2 === 0 ? 200 : 50));
  assert.equal(dhashFromGray(alternating), 'aaaaaaaaaaaaaaaa');
  assert.equal(dhashFromGray([1, 2, 3]), null);
  assert.equal(dhashFromGray(null), null);
  assert.equal(dhashFromGray(new Array(72).fill('x')), null);
  assert.equal(validDhash(ORIG), ORIG);
  assert.equal(validDhash('0000000000000000'), null); // degenerate
  assert.equal(validDhash('ffffffffffffffff'), null); // degenerate
  assert.equal(validDhash('A5A5A5A5A5A5A5A5'), null); // uppercase
  assert.equal(validDhash('a5a5'), null);
  assert.equal(validDhash(null), null);
  assert.equal(hammingHex(ORIG, NEAR), 3);
  assert.equal(hammingHex(ORIG, FAR), 64);
  assert.equal(hammingHex(ORIG, 'nope'), null);
  assert.equal(hashBands(ORIG).length, 8);
  assert.ok(hashBands(ORIG).includes('0:a5'));
  assert.deepEqual(hashBands('bad'), []);
  // Distance <= 7 always shares a band (LSH candidate law).
  const shared = hashBands(NEAR)
    .filter((b) => hashBands(ORIG).includes(b));
  assert.ok(shared.length >= 1);
  assert.equal(anyNearDuplicate([ORIG, NEAR]), true);
  assert.equal(anyNearDuplicate([ORIG, FAR]), false);
  assert.equal(anyNearDuplicate([ORIG]), false);
  assert.equal(anyNearDuplicate(null), false);
});

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(
            ...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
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
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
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
    DEFAULT_COUNTRY: 'EG', MEDIA: bucket };
}

async function token(db, sub, role = 'user') {
  const now = Date.now();
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role, sid }, KEY, { nowMs: now });
  db.prepare(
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

function seedMedia(db, id, owner, listingId, sha, dhash) {
  const now = Date.now();
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,' +
    'r2_key,mime_type,size_bytes,sort_order,status,created_at,content_sha256,dhash) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', owner, listingId, 'image', 'listing',
    `eg/media/listing/${owner}/${id}-main.jpg`, 'image/jpeg', 4, 0,
    'ready', now, sha, dhash);
  if (dhash) {
    for (const band of hashBands(dhash)) {
      db.prepare(
        'INSERT OR IGNORE INTO media_dhash_bands (country_code,band,media_id) VALUES (?,?,?)',
      ).run('EG', band, id);
    }
  }
}

async function editSignals(db, user, listingId) {
  const tok = await token(db, user);
  const res = await call(db, `/api/listings/${listingId}`,
    { method: 'PUT', tok, body: { price_minor: 1_100_000 } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.ok(!JSON.stringify(res.json).includes(ORIG));
  return JSON.parse(db.prepare(
    'SELECT risk_signals_json s FROM listings WHERE id = ?',
  ).get(listingId).s);
}

test('complete stores validated dHash + bands, fail-open otherwise', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, 'lst-a', 'u-a', now - DAY);
  // S17 magic-byte law: completion sniffs landed bytes, so the
  // fixture carries a real JPEG SOI/APP0 header, not text.
  const bytes = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
    0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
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
  const tok = await token(db, 'u-a');
  const seedUploading = (id, sort) => db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,' +
    'r2_key,mime_type,size_bytes,sort_order,status,created_at,intent_expires_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', 'u-a', 'lst-a', 'image', 'listing',
    `eg/media/listing/u-a/${id}-main.jpg`, 'image/jpeg',
    bytes.byteLength, sort, 'uploading', now, now + 3_600_000);
  seedUploading('m-1', 0);
  const done = await call(db, '/api/media/upload/complete',
    { method: 'POST', tok, body: { media_id: 'm-1', dhash: ORIG } });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.ok(!JSON.stringify(done.json).includes(ORIG));
  const row = db.prepare(
    'SELECT status, dhash FROM media_assets WHERE id = ?',
  ).get('m-1');
  assert.equal(row.status, 'ready');
  assert.equal(row.dhash, ORIG);
  assert.equal(db.prepare(
    'SELECT COUNT(*) n FROM media_dhash_bands WHERE media_id = ?',
  ).get('m-1').n, 8);
  // Degenerate + absent dHash: upload still completes, null stored.
  seedUploading('m-2', 1);
  const done2 = await call(db, '/api/media/upload/complete',
    { method: 'POST', tok,
      body: { media_id: 'm-2', dhash: '0000000000000000' } });
  assert.equal(done2.status, 200, JSON.stringify(done2.json));
  assert.equal(db.prepare(
    'SELECT dhash FROM media_assets WHERE id = ?',
  ).get('m-2').dhash, null);
  seedUploading('m-3', 2);
  const done3 = await call(db, '/api/media/upload/complete',
    { method: 'POST', tok, body: { media_id: 'm-3' } });
  assert.equal(done3.status, 200, JSON.stringify(done3.json));
  assert.equal(db.prepare(
    'SELECT dhash FROM media_assets WHERE id = ?',
  ).get('m-3').dhash, null);
});

test('near-duplicate other seller, first-come, far photo clean', async () => {
  const db = makeDb();
  bucket = null;
  const now = Date.now();
  // Earlier other-seller original; subject carries a
  // recompressed copy: different SHA-256, dHash 3 bits away.
  seedListing(db, 'lst-orig', 'u-b', now - 2 * DAY);
  seedMedia(db, 'm-orig', 'u-b', 'lst-orig', 'a'.repeat(64), ORIG);
  seedListing(db, 'lst-subj', 'u-a', now - DAY);
  seedMedia(db, 'm-subj', 'u-a', 'lst-subj', 'b'.repeat(64), NEAR);
  const subj = await editSignals(db, 'u-a', 'lst-subj');
  assert.equal(subj.duplicate_photo_other_seller, true);
  assert.equal(subj.reused_photo_within_listing, false);
  // First-come: original seller never accused by later copier.
  const orig = await editSignals(db, 'u-b', 'lst-orig');
  assert.equal(orig.duplicate_photo_other_seller, false);
  // Unrelated photo (64 bits away): observed false.
  seedListing(db, 'lst-far', 'u-a', now - DAY);
  seedMedia(db, 'm-far', 'u-a', 'lst-far', 'c'.repeat(64), FAR);
  const far = await editSignals(db, 'u-a', 'lst-far');
  assert.equal(far.duplicate_photo_other_seller, false);
  // Dead rows never accuse.
  db.prepare(
    "UPDATE listings SET status = 'rejected' WHERE id = 'lst-orig'",
  ).run();
  const after = await editSignals(db, 'u-a', 'lst-subj');
  assert.equal(after.duplicate_photo_other_seller, false);
});

test('reused within listing by near-duplicate, same-seller reuse', async () => {
  const db = makeDb();
  bucket = null;
  const now = Date.now();
  seedListing(db, 'lst-own1', 'u-a', now - 2 * DAY);
  seedMedia(db, 'm-o1', 'u-a', 'lst-own1', 'd'.repeat(64), ORIG);
  seedListing(db, 'lst-own2', 'u-a', now - DAY);
  seedMedia(db, 'm-o2a', 'u-a', 'lst-own2', 'e'.repeat(64), NEAR);
  seedMedia(db, 'm-o2b', 'u-a', 'lst-own2', 'f'.repeat(64), ORIG);
  const sig = await editSignals(db, 'u-a', 'lst-own2');
  assert.equal(sig.reused_photo_within_listing, true);
  assert.equal(sig.same_seller_photo_reuse, true);
  assert.equal(sig.duplicate_photo_other_seller, false);
});
