// Matrix 2026-12-26 watch-0112: 0043 url_hash store
// fill from draft-publish (create + edit) and direct
// edit. #573 wrote the store only at direct create, so
// a draft-published listing's external photo could
// never accuse a later copy. Replace law: supplied
// images replace the stored set (backend replaces
// media_hashes per computation; a removed photo stops
// accusing), absent images keep it. Harness verbatim
// from matrix-draft-publish-photo-observation-20261226.
// Real SQLite + every real migration + D1 shim.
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



let draftSeq = 0;
async function publishDraftRaw(db, tok, payload, extra = {}) {
  const draft = await call(db, '/api/users/me/listing-drafts', {
    method: 'POST', tok,
    body: { client_draft_id: `draft-photo-${draftSeq++}`,
      payload, ...extra },
  });
  assert.equal(draft.status, 201, JSON.stringify(draft.json));
  return call(db,
    `/api/users/me/listing-drafts/${draft.json.id}/publish`,
    { method: 'POST', tok, body: {} });
}
async function publishDraft(db, tok, payload, extra = {}) {
  const res = await publishDraftRaw(db, tok, payload, extra);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json;
}

const PAYLOAD = { title: 'طاولة خشبية ممتازة',
  description: 'وصف كافٍ للإعلان',
  category_id: 'eg-cat-furniture', city_id: 'city-cairo',
  price_minor: 1_000_000,
  attrs: { furniture_type: 'dining_table', condition: 'used' } };


import { createHash } from 'node:crypto';

const EXT = 'https://res.cloudinary.com/demo/image/upload/x.jpg';
const EXT2 = 'https://example.org/other.jpg';
const fp = (url) => createHash('sha256')
  .update(url.split('?')[0].split('#')[0].replace(/\/+$/, ''))
  .digest('hex');
function storeHashes(db, id) {
  return db.prepare(
    'SELECT url_hash FROM listing_media_url_hashes ' +
    'WHERE listing_id = ? ORDER BY url_hash').all(id)
    .map((r) => r.url_hash);
}

test('draft-publish create fills store; external copy rejected', async () => {
  const db = makeDb();
  const tokB = await token('u-b');
  const tokA = await token('u-a');
  // S17: external draft media is rejected at publish.
  const ext = await publishDraftRaw(db, tokB,
    { ...PAYLOAD, images: [`${EXT}?w=800`] });
  assert.equal(ext.status, 422, JSON.stringify(ext.json));
  // Own platform media publishes, links, and fills the store.
  const ownUrl = seedMedia(db, 'm-own-b', 'u-b', null, 'b'.repeat(64));
  const json = await publishDraft(db, tokB,
    { ...PAYLOAD, images: [`${ownUrl}?w=800`] });
  assert.deepEqual(storeHashes(db, json.listing_id), [fp(ownUrl)]);
  assert.equal(db.prepare(
    'SELECT listing_id FROM media_assets WHERE id = ?')
    .get('m-own-b').listing_id, json.listing_id);
  // Another seller naming that media is rejected, not scored.
  const res = await call(db, '/api/listings', {
    method: 'POST', tok: tokA,
    body: { ...PAYLOAD, title: 'كرسي خشبي ممتاز',
      images: [ownUrl] },
  });
  assert.equal(res.status, 422, JSON.stringify(res.json));
  assert.ok(JSON.stringify(res.json).includes('media_not_owned'));
});

test('draft-publish edit replaces; absent images keep set', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  seedListing(db, 'lst-mine', 'u-a', now - 3 * DAY);
  db.prepare(
    'INSERT INTO listing_media_url_hashes ' +
    '(country_code, url_hash, listing_id, created_at) ' +
    'VALUES (?, ?, ?, ?)',
  ).run('EG', fp(EXT), 'lst-mine', now - 3 * DAY);
  const ownUrl2 = seedMedia(db, 'm-own-2', 'u-a', null, 'c'.repeat(64));
  await publishDraft(db,
    tok, { title: 'كنبة مجددة للبيع', images: [ownUrl2] },
    { kind: 'edit', listing_id: 'lst-mine' });
  // Removed photo no longer stored/accusing.
  assert.deepEqual(storeHashes(db, 'lst-mine'), [fp(ownUrl2)]);
  // Title-only edit draft keeps the stored set.
  await publishDraft(db,
    tok, { title: 'كنبة مجددة أكثر للبيع' },
    { kind: 'edit', listing_id: 'lst-mine' });
  assert.deepEqual(storeHashes(db, 'lst-mine'),
    [fp(`${BASE}/eg/media/listing/u-a/m-own-2-main.jpg`)]);
});

test('direct edit replaces store from body.images', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  seedListing(db, 'lst-mine', 'u-a', now - 3 * DAY);
  db.prepare(
    'INSERT INTO listing_media_url_hashes ' +
    '(country_code, url_hash, listing_id, created_at) ' +
    'VALUES (?, ?, ?, ?)',
  ).run('EG', fp(EXT), 'lst-mine', now - 3 * DAY);
  const ownUrl2 = seedMedia(db, 'm-own-2', 'u-a', null, 'c'.repeat(64));
  const res = await call(db, '/api/listings/lst-mine', {
    method: 'PUT', tok,
    body: { title: 'كنبة مجددة للبيع', images: [ownUrl2] },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual(storeHashes(db, 'lst-mine'), [fp(ownUrl2)]);
  // Absent images keep the set.
  const res2 = await call(db, '/api/listings/lst-mine', {
    method: 'PUT', tok, body: { title: 'كنبة للبيع مجددا' },
  });
  assert.equal(res2.status, 200, JSON.stringify(res2.json));
  assert.deepEqual(storeHashes(db, 'lst-mine'),
    [fp(`${BASE}/eg/media/listing/u-a/m-own-2-main.jpg`)]);
});
