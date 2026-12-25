// Matrix 2026-12-26 watch-0057: external/gone-row url_hash
// store (0043). Backend fingerprints every image URL
// (trust_core.url_fingerprint) and stores media_hashes on
// the listing, so reusing the same external photo URL is a
// duplicate even when bytes are unfetchable. Workers had no
// store: any external/gone/thumb draft URL poisoned the
// whole photo gate. Now direct create writes the store and
// the gate observes duplicate/reuse true per-signal from
// exact normalized-URL identity; no match stays unobserved
// (score null, reuse key absent), never a fabricated false.
// Harness verbatim from matrix-create-photo-observation-
// 20261226. Real SQLite + every real migration + D1 shim.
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


async function create(db, tok, extra) {
  const res = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: { title: 'طاولة خشبية ممتازة', description: 'وصف كافٍ للإعلان',
      category_id: 'eg-cat-furniture', city_id: 'city-cairo',
      price_minor: 1_000_000, ...extra },
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json;
}

import { createHash } from 'node:crypto';

const EXT = 'https://res.cloudinary.com/demo/image/upload/x.jpg';
const fp = (url) => createHash('sha256')
  .update(url.split('?')[0].split('#')[0].replace(/\/+$/, ''))
  .digest('hex');
function signals(db, id) {
  const row = db.prepare(
    'SELECT risk_signals_json, risk_score FROM listings ' +
    'WHERE id = ?').get(id);
  return { ...JSON.parse(row.risk_signals_json),
    risk_score: row.risk_score };
}

test('external URL: create writes store, other seller observed', async () => {
  const db = makeDb();
  const tokB = await token('u-b');
  const tokA = await token('u-a');
  // First create: no store match yet, honestly unobserved.
  const first = await create(db, tokB, { images: [`${EXT}?w=800`] });
  assert.equal(first.risk_summary.score, null);
  assert.ok(!('same_seller_photo_reuse' in first.risk_summary));
  const stored = db.prepare(
    'SELECT url_hash FROM listing_media_url_hashes ' +
    'WHERE listing_id = ?').all(first.id);
  assert.deepEqual(stored.map((r) => r.url_hash), [fp(EXT)]);
  // Another seller naming the same external URL (query
  // variant): duplicate observed true and the score derives
  // (45 units); same-seller reuse stays unobserved/absent.
  const second = await create(db, tokA, { images: [EXT] });
  const sig = signals(db, second.id);
  assert.equal(sig.duplicate_photo_other_seller, true);
  assert.equal(sig.reused_photo_within_listing, false);
  assert.ok(!('same_seller_photo_reuse' in sig));
  assert.equal(sig.risk_score, 45);
});

test('own external reuse reported; repeated URL reused-within', async () => {
  const db = makeDb();
  const tok = await token('u-a');
  await create(db, tok, { images: [EXT] });
  const again = await create(db, tok,
    { title: 'كرسي خشبي ممتاز', images: [`${EXT}#frag`] });
  const sig = signals(db, again.id);
  assert.equal(sig.same_seller_photo_reuse, true);
  assert.ok(!('duplicate_photo_other_seller' in sig));
  // Same normalized URL twice in one draft: reused-within
  // true (backend url_hash law), score still null.
  const twice = await create(db, tok,
    { title: 'مكتب خشبي ممتاز',
      images: ['https://example.org/a.jpg?w=1',
        'https://example.org/a.jpg/'] });
  const sig2 = signals(db, twice.id);
  assert.equal(sig2.reused_photo_within_listing, true);
  assert.equal(sig2.risk_score, null);
});

test('gone-row platform URL via store; dead row accuses nobody', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  const gone = `${BASE}/eg/media/listing/u-b/m-gone-main.jpg`;
  seedListing(db, 'lst-other', 'u-b', now - 3 * DAY);
  db.prepare(
    'INSERT INTO listing_media_url_hashes ' +
    '(country_code, url_hash, listing_id, created_at) ' +
    'VALUES (?, ?, ?, ?)',
  ).run('EG', fp(gone), 'lst-other', now - 3 * DAY);
  const json = await create(db, tok, { images: [gone] });
  assert.equal(
    signals(db, json.id).duplicate_photo_other_seller, true);
  assert.equal(signals(db, json.id).risk_score, 45);
  // Dead (deleted) listing's store row never accuses.
  const db2 = makeDb();
  const tok2 = await token('u-a');
  seedListing(db2, 'lst-dead', 'u-b', now - 3 * DAY, 'deleted');
  db2.prepare(
    'INSERT INTO listing_media_url_hashes ' +
    '(country_code, url_hash, listing_id, created_at) ' +
    'VALUES (?, ?, ?, ?)',
  ).run('EG', fp(EXT), 'lst-dead', now - 3 * DAY);
  const clean = await create(db2, tok2, { images: [EXT] });
  const sig = signals(db2, clean.id);
  assert.ok(!('duplicate_photo_other_seller' in sig));
  assert.equal(sig.risk_score, null);
});
