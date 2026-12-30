// U-018/U-038 integration (2026-12-30): server-computed dHash
// overrides a forged/omitted client hash at upload-complete,
// cross-seller near-duplicate carries a server-verified strong
// form only when both sides are server hashes, and the AI
// autofill privacy gate stops a face photo before any provider
// call unless privacy_ack. Real SQLite + every migration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { hashBands } from '../src/dhash.mjs';

const KEY = 'test-signing-key-u018-u038-20261230';
const DAY = 86_400_000;
let bucket = null;
const ORIG = 'a5a5a5a5a5a5a5a5';
const NEAR = 'a5a5a5a5a5a5a5a2';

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
  for (const id of ['u-a', 'u-b']) {
    ins('INSERT INTO users (id,country_code,display_name,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, 'EG', id, `+2011000003${seq++}`, 'user', now - 90 * DAY, now);
  }
  return db;
}

async function token(db, sub) {
  const now = Date.now();
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt(
    { sub, country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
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
  const res = await handleRequest(req, {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG', MEDIA: bucket,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

function seedListing(db, id, seller, createdAt) {
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,sort_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'EG', seller, 'eg-cat-furniture', 'city-cairo', id,
    'كنبة للبيع', 'وصف كافٍ للإعلان', normalizeArabic('كنبة للبيع'),
    normalizeArabic('وصف كافٍ للإعلان'), 1_000_000, 'EGP', 'fixed',
    'active', createdAt, createdAt + 3_600_000, createdAt, createdAt);
}

// Minimal PNG encoder (RGB8, filter 0) for fixtures.
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c;
    }
    crc32.table = table;
  }
  let crc = -1;
  for (const b of buf) crc = (crc >>> 8) ^ table[(crc ^ b) & 0xff];
  return (crc ^ -1) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)),
    8 + data.length);
  return out;
}
function pngRgb(width, height, pixel) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const base = y * (1 + width * 3);
    raw[base] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      raw[base + 1 + x * 3] = r;
      raw[base + 2 + x * 3] = g;
      raw[base + 3 + x * 3] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
// Face-like fixture matching privacy-detect synthetic law.
function facePng() {
  return pngRgb(320, 240, (x, y) => {
    const inEllipse = (cx, cy, rx, ry) =>
      ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
    if (inEllipse(137, 102, 8, 5) || inEllipse(183, 102, 8, 5)) {
      return [32, 26, 26];
    }
    if (inEllipse(160, 162, 16, 5)) return [150, 84, 78];
    if (inEllipse(160, 118, 56, 72)) return [222, 184, 152];
    return [92, 112, 134];
  });
}

test('complete: server dHash overrides forged client hash + privacy counts', async () => {
  const db = makeDb();
  const now = Date.now();
  seedListing(db, 'lst-a', 'u-a', now - DAY);
  const bytes = new Uint8Array(facePng());
  bucket = {
    async head() {
      return { size: bytes.byteLength, etag: '"e1"',
        httpMetadata: { contentType: 'image/png' } };
    },
    async get() {
      return { arrayBuffer: async () => bytes.buffer.slice(
        bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    },
    async delete() {},
  };
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,' +
    'r2_key,mime_type,size_bytes,sort_order,status,created_at,intent_expires_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('m-face', 'EG', 'u-a', 'lst-a', 'image', 'listing',
    'eg/media/listing/u-a/m-face-main.png', 'image/png',
    bytes.byteLength, 0, 'uploading', now, now + 3_600_000);
  const tok = await token(db, 'u-a');
  // Forged client hash must NOT survive: server decodes bytes.
  const done = await call(db, '/api/media/upload/complete', {
    method: 'POST', tok, body: { media_id: 'm-face', dhash: ORIG },
  });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.dhash_source, 'server');
  assert.equal(done.json.privacy.faces_detected, 1);
  assert.equal(done.json.privacy.method, 'classical_heuristic');
  const row = db.prepare(
    'SELECT dhash, dhash_source, privacy_faces, privacy_plates ' +
    'FROM media_assets WHERE id = ?',
  ).get('m-face');
  assert.equal(row.dhash_source, 'server');
  assert.notEqual(row.dhash, ORIG);
  assert.match(row.dhash, /^[0-9a-f]{16}$/);
  assert.equal(row.privacy_faces, 1);
  assert.equal(db.prepare(
    'SELECT COUNT(*) n FROM media_dhash_bands WHERE media_id = ?',
  ).get('m-face').n, 8);
});

test('cross-seller: server-verified only when both sides server', async () => {
  const db = makeDb();
  bucket = null;
  const now = Date.now();
  const seedMedia = (id, owner, listingId, sha, dhash, source) => {
    db.prepare(
      'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,scope,' +
      'r2_key,mime_type,size_bytes,sort_order,status,created_at,content_sha256,dhash,dhash_source) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(id, 'EG', owner, listingId, 'image', 'listing',
      `eg/media/listing/${owner}/${id}-main.jpg`, 'image/jpeg', 4, 0,
      'ready', now, sha, dhash, source);
    for (const band of hashBands(dhash)) {
      db.prepare(
        'INSERT OR IGNORE INTO media_dhash_bands (country_code,band,media_id) VALUES (?,?,?)',
      ).run('EG', band, id);
    }
  };
  const signals = async (user, listingId) => {
    const tok = await token(db, user);
    const res = await call(db, `/api/listings/${listingId}`,
      { method: 'PUT', tok, body: { price_minor: 1_100_000 } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    return JSON.parse(db.prepare(
      'SELECT risk_signals_json s FROM listings WHERE id = ?',
    ).get(listingId).s);
  };
  seedListing(db, 'lst-orig', 'u-b', now - 2 * DAY);
  seedMedia('m-orig', 'u-b', 'lst-orig', 'a'.repeat(64), ORIG, 'server');
  seedListing(db, 'lst-subj', 'u-a', now - DAY);
  seedMedia('m-subj', 'u-a', 'lst-subj', 'b'.repeat(64), NEAR, 'server');
  const strong = await signals('u-a', 'lst-subj');
  assert.equal(strong.duplicate_photo_other_seller, true);
  assert.equal(strong.duplicate_photo_server_verified, true);
  // Downgrade subject to client source: duplicate still observed
  // (legacy law) but no longer server-verified.
  db.prepare(
    "UPDATE media_assets SET dhash_source = 'client' WHERE id = 'm-subj'",
  ).run();
  const weak = await signals('u-a', 'lst-subj');
  assert.equal(weak.duplicate_photo_other_seller, true);
  assert.equal(weak.duplicate_photo_server_verified, false);
});

test('AI autofill: face photo stopped before provider without ack', async () => {
  const db = makeDb();
  bucket = null;
  const tok = await token(db, 'u-a');
  const dataUrl = 'data:image/png;base64,' +
    facePng().toString('base64');
  const res = await call(db, '/api/ai/listing-autofill', {
    method: 'POST', tok,
    body: { image_base64: dataUrl, title: 'كنبة' },
  });
  assert.equal(res.status, 422, JSON.stringify(res.json));
  assert.equal(res.json.error?.code ?? res.json.code,
    'privacy_regions_detected');
  assert.equal(res.json.privacy_check.faces.length, 1);
  assert.equal(res.json.manual_available, true);
  // With explicit ack the gate passes (then honest no-key manual).
  const acked = await call(db, '/api/ai/listing-autofill', {
    method: 'POST', tok,
    body: { image_base64: dataUrl, title: 'كنبة', privacy_ack: true },
  });
  assert.notEqual(acked.status, 422, JSON.stringify(acked.json));
});
