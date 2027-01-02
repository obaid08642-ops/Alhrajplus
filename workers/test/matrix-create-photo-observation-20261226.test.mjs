// Matrix 2026-12-26 watch-0027: create-time photo
// observation. Backend create fingerprints doc images
// (server.py 14000-14008); absent images -> [] -> photo
// signals all-false, score derives. Workers create passed
// no draftImages: every create stored all-null risk even
// when body.images named another seller's platform photo.
// Now create rides the same draft gate as risk-preview
// (watch-2227/2357): platform URLs resolve by r2_key/hash,
// external URLs stay unobserved (score null, reuse key
// absent), never a fabricated false. Harness verbatim from
// matrix-draft-photo-preview-20261225. Real SQLite + every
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

test('create observes supplied draft photos like preview', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  // Another seller's platform photo URL at create: 45 units,
  // stored on the row, reuse honestly false.
  seedListing(db, 'lst-other', 'u-b', now - 3 * DAY);
  seedMedia(db, 'm-other', 'u-b', 'lst-other', 'b'.repeat(64));
  // S17 safe-media law supersedes observe-and-score for foreign
  // media: another seller's photo can no longer publish at all.
  const foreign = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: { title: 'طاولة خشبية ممتازة', description: 'وصف كافٍ للإعلان',
      category_id: 'eg-cat-furniture', city_id: 'city-cairo',
      price_minor: 1_000_000,
      attrs: { furniture_type: 'dining_table', condition: 'used' },
      images: [`${BASE}/eg/media/listing/u-b/m-other-main.jpg?w=800`] },
  });
  assert.equal(foreign.status, 422, JSON.stringify(foreign.json));
  assert.ok(JSON.stringify(foreign.json).includes('media_not_owned'));
  // Own photo reuse at create: reported, never penalized.
  seedListing(db, 'lst-own', 'u-a', now - 3 * DAY);
  const ownUrl = seedMedia(db, 'm-own', 'u-a', 'lst-own', 'a'.repeat(64));
  const json = await create(db, tok, { images: [ownUrl] });
  assert.equal(json.risk_summary.score, 0);
  assert.equal(json.risk_summary.same_seller_photo_reuse, true);
});

test('create honesty: absent derives, external rejected', async () => {
  const db = makeDb();
  const tok = await token('u-a');
  // Absent and empty images: backend fingerprints [].
  for (const extra of [{}, { images: [] }]) {
    const json = await create(db, tok, extra);
    assert.equal(json.risk_summary.score, 0, JSON.stringify(json));
    assert.equal(json.risk_summary.same_seller_photo_reuse, false);
  }
  // S17: external hotlinks are rejected, never stored unobserved.
  const ext = await call(db, '/api/listings', {
    method: 'POST', tok,
    body: { title: 'طاولة خشبية ممتازة', description: 'وصف كافٍ للإعلان',
      category_id: 'eg-cat-furniture', city_id: 'city-cairo',
      price_minor: 1_000_000,
      attrs: { furniture_type: 'dining_table', condition: 'used' },
      images: ['https://res.cloudinary.com/demo/image/upload/x.jpg'] },
  });
  assert.equal(ext.status, 422, JSON.stringify(ext.json));
  assert.ok(JSON.stringify(ext.json).includes('external_media_url'));
});
