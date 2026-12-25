// Matrix 2026-12-25 watch-2227: draft-preview photo URL
// observation. Backend law: risk-preview fingerprints the
// first 6 non-empty draft image URLs (server.py 8614-8691,
// _media_fingerprints 8188-8213: url_hash always, dHash
// only from allowlisted hosts); _duplicate_photo_signal
// (8216-8290) dead rows excluded, first-come other-seller
// only, same-seller reuse reported never penalized;
// empty images -> all photo signals false, score derives.
// Workers honest subset: platform-base URLs resolve by
// r2_key to ready hashed media_assets rows and the three
// signals observe from exact SHA-256; external/lookalike/
// thumb/hashless URLs stay unobserved (keys absent, score
// null), never a fabricated false. Real SQLite + every
// real migration + D1 shim.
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

test('draft resolved URLs: own reuse, other duplicate, reused-within', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  // Own listing photo bytes re-uploaded as unattached draft
  // media: same-seller reuse true, never penalized.
  const H1 = 'a'.repeat(64);
  seedListing(db, 'lst-own', 'u-a', now - 3 * DAY);
  seedMedia(db, 'm-own', 'u-a', 'lst-own', H1);
  const draftOwn = seedMedia(db, 'm-draft-own', 'u-a', null, H1);
  let json = await preview(db, tok, { images: [draftOwn] });
  assert.equal(json.same_seller_photo_reuse, true);
  assert.equal(json.score, 0);
  assert.deepEqual(json.reasons, []);
  // Draft bytes matching another seller's listing: 45.
  const H2 = 'b'.repeat(64);
  seedListing(db, 'lst-other', 'u-b', now - 3 * DAY);
  seedMedia(db, 'm-other', 'u-b', 'lst-other', H2);
  const draftOther = seedMedia(db, 'm-draft-other', 'u-a', null, H2);
  json = await preview(db, tok, { images: [draftOther] });
  assert.equal(json.same_seller_photo_reuse, false);
  assert.equal(json.score, 45);
  assert.deepEqual(json.reasons.map((r) => r.code),
    ['duplicate_photo_other_seller']);
  // Pasting the other seller's platform URL itself is the
  // backend url_hash shape: same observation.
  json = await preview(db, tok, {
    images: [`${BASE}/eg/media/listing/u-b/m-other-main.jpg?w=800`] });
  assert.equal(json.score, 45);
  assert.equal(json.same_seller_photo_reuse, false);
  // Same photo twice in the draft (query variant counts as
  // the same URL identity): reused-within 10, no duplicate.
  const H3 = 'c'.repeat(64);
  const clean = seedMedia(db, 'm-draft-clean', 'u-a', null, H3);
  json = await preview(db, tok,
    { images: [clean, `${clean}?w=400`] });
  assert.equal(json.score, 10);
  assert.deepEqual(json.reasons.map((r) => r.code),
    ['reused_photo_within_listing']);
  assert.equal(json.same_seller_photo_reuse, false);
});

test('draft honesty: empty derives, unresolvable stays null', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  const H = 'd'.repeat(64);
  seedListing(db, 'lst-own', 'u-a', now - 3 * DAY);
  seedMedia(db, 'm-own', 'u-a', 'lst-own', H);
  // Empty and absent images: backend fingerprints [] ->
  // all photo signals false, score derives, reuse present.
  for (const extra of [{ images: [] }, {}]) {
    const json = await preview(db, tok, extra);
    assert.equal(json.score, 0, JSON.stringify(json));
    assert.equal(json.same_seller_photo_reuse, false);
  }
  const clean = seedMedia(db, 'm-clean', 'u-a', null, 'e'.repeat(64));
  const hashless = seedMedia(db, 'm-hashless', 'u-a', null, null);
  const unobserved = [
    // External host: backend url_hash/dHash territory.
    'https://res.cloudinary.com/demo/image/upload/x.jpg',
    // Lookalike path on a foreign host must never resolve
    // to the stored media row (false-accusation fence).
    'https://evil.example.net/eg/media/listing/u-a/m-own-main.jpg',
    // Thumb URL: different bytes, dHash-only in backend.
    `${BASE}/eg/media/listing/u-a/m-own-thumb.jpg`,
    // Unknown key on the platform base.
    `${BASE}/eg/media/listing/u-a/m-ghost-main.jpg`,
    // Resolved row without a content hash (pre-0040).
    hashless,
  ];
  for (const url of unobserved) {
    const json = await preview(db, tok, { images: [url] });
    assert.equal(json.score, null, url);
    assert.ok(!('same_seller_photo_reuse' in json), url);
  }
  // One unresolvable among resolved poisons the gate:
  // partial observation never fabricates a false.
  const mixed = await preview(db, tok,
    { images: [clean, 'https://example.org/x.jpg'] });
  assert.equal(mixed.score, null);
  assert.ok(!('same_seller_photo_reuse' in mixed));
});

test('listing_id + draft images: precedence, first-come, max 6', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  const HSubj = 'f'.repeat(64);
  seedListing(db, 'lst-subj', 'u-a', now - DAY);
  const subjUrl = seedMedia(db, 'm-subj', 'u-a', 'lst-subj', HSubj);
  // Earlier other-seller photo in the draft: duplicate 45.
  const HEarly = '1'.repeat(64);
  seedListing(db, 'lst-early', 'u-b', now - 3 * DAY);
  seedMedia(db, 'm-early', 'u-b', 'lst-early', HEarly);
  const draftEarly = seedMedia(db, 'm-d-early', 'u-a', null, HEarly);
  let json = await preview(db, tok,
    { images: [draftEarly], listing_id: 'lst-subj' });
  assert.equal(json.score, 45);
  assert.equal(json.same_seller_photo_reuse, false);
  // Later other-seller copier: first-come shields subject.
  const HLate = '2'.repeat(64);
  seedListing(db, 'lst-late', 'u-b', now - 1000);
  seedMedia(db, 'm-late', 'u-b', 'lst-late', HLate);
  const draftLate = seedMedia(db, 'm-d-late', 'u-a', null, HLate);
  json = await preview(db, tok,
    { images: [draftLate], listing_id: 'lst-subj' });
  assert.equal(json.score, 0);
  assert.equal(json.same_seller_photo_reuse, false);
  // Subject's own attached photo URL: subject excluded,
  // reuse honestly false (not self-accusation).
  json = await preview(db, tok,
    { images: [subjUrl], listing_id: 'lst-subj' });
  assert.equal(json.score, 0);
  assert.equal(json.same_seller_photo_reuse, false);
  // Backend fingerprints only the first 6 preview images:
  // a duplicate in position 7 is a documented backend miss.
  const cleans = [];
  for (let i = 0; i < 6; i += 1) {
    cleans.push(seedMedia(db, `m-clean-${i}`, 'u-a', null,
      String(i + 3).repeat(64)));
  }
  json = await preview(db, tok,
    { images: [...cleans, draftEarly] });
  assert.equal(json.score, 0);
  assert.equal(json.same_seller_photo_reuse, false);
});

test('draft validation + dead rows never accuse', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  for (const images of ['x', [42], [`https://x/${'y'.repeat(2048)}`]]) {
    const res = await call(db, '/api/listings/risk-preview', {
      method: 'POST', tok,
      body: { category: 'furniture', images },
    });
    assert.equal(res.status, 422, JSON.stringify(images).slice(0, 60));
  }
  const many = await call(db, '/api/listings/risk-preview', {
    method: 'POST', tok,
    body: { category: 'furniture',
      images: Array.from({ length: 31 }, () => 'https://x/a.jpg') },
  });
  assert.equal(many.status, 422);
  // Dead other-seller + dead own rows matching the draft
  // bytes accuse nobody: observed false across the board.
  const H = '9'.repeat(64);
  seedListing(db, 'lst-dead-other', 'u-b', now - 3 * DAY, 'rejected');
  seedMedia(db, 'm-dead-other', 'u-b', 'lst-dead-other', H);
  seedListing(db, 'lst-dead-own', 'u-a', now - 3 * DAY, 'deleted');
  seedMedia(db, 'm-dead-own', 'u-a', 'lst-dead-own', H);
  const draft = seedMedia(db, 'm-d-dead', 'u-a', null, H);
  const json = await preview(db, tok, { images: [draft] });
  assert.equal(json.score, 0);
  assert.equal(json.same_seller_photo_reuse, false);
});
