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
      price_minor: 1_000_000,
      attrs: { furniture_type: 'dining_table', condition: 'used' }, ...extra },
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

test('external URL rejected; own platform media writes store', async () => {
  const db = makeDb();
  const tokB = await token('u-b');
  const tokA = await token('u-a');
  // S17 safe-media law: external hotlinks never publish, so they
  // never reach the url-hash store through create any more.
  for (const tok of [tokB, tokA]) {
    const res = await call(db, '/api/listings', {
      method: 'POST', tok,
      body: { title: 'طاولة خشبية ممتازة', description: 'وصف كافٍ للإعلان',
        category_id: 'eg-cat-furniture', city_id: 'city-cairo',
        price_minor: 1_000_000,
        attrs: { furniture_type: 'dining_table', condition: 'used' },
        images: [EXT] },
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.ok(JSON.stringify(res.json).includes('external_media_url'));
  }
  // Own ready platform media publishes and fills the store.
  const ownUrl = seedMedia(db, 'm-own', 'u-a', null, 'a'.repeat(64));
  const first = await create(db, tokA, { images: [`${ownUrl}?w=800`] });
  const stored = db.prepare(
    'SELECT url_hash FROM listing_media_url_hashes ' +
    'WHERE listing_id = ?').all(first.id);
  assert.deepEqual(stored.map((r) => r.url_hash), [fp(ownUrl)]);
  const linked = db.prepare(
    'SELECT listing_id FROM media_assets WHERE id = ?').get('m-own');
  assert.equal(linked.listing_id, first.id);
});

test('own media reuse reported; repeated URL reused-within', async () => {
  const db = makeDb();
  const tok = await token('u-a');
  const ownUrl = seedMedia(db, 'm-own', 'u-a', null, 'a'.repeat(64));
  await create(db, tok, { images: [ownUrl] });
  const again = await create(db, tok,
    { title: 'كرسي خشبي ممتاز', images: [`${ownUrl}#frag`] });
  const sig = signals(db, again.id);
  assert.equal(sig.same_seller_photo_reuse, true);
  assert.ok(!('duplicate_photo_other_seller' in sig) ||
    sig.duplicate_photo_other_seller === false);
  // Same own URL twice in one create: reused-within true.
  const twice = await create(db, tok,
    { title: 'مكتب خشبي ممتاز', images: [ownUrl, `${ownUrl}?w=1`] });
  const sig2 = signals(db, twice.id);
  assert.equal(sig2.reused_photo_within_listing, true);
});

test('gone-row platform URL rejected; dead row accuses nobody', async () => {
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
  // S17: a fabricated/gone platform key has no ready owned row,
  // so publish is rejected instead of observed-and-scored.
  const res = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: { title: 'طاولة خشبية ممتازة', description: 'وصف كافٍ للإعلان',
      category_id: 'eg-cat-furniture', city_id: 'city-cairo',
      price_minor: 1_000_000,
      attrs: { furniture_type: 'dining_table', condition: 'used' }, images: [gone] },
  });
  assert.equal(res.status, 422, JSON.stringify(res.json));
  assert.ok(JSON.stringify(res.json).includes('media_not_owned'));
});
