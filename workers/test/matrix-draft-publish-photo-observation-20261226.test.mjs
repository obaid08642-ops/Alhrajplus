// Matrix 2026-12-26 watch-0042: groupa draft-publish
// photo observation. #571 wired direct create; the
// draft-publish create/edit paths still passed no
// draftImages, so a draft naming another seller's
// platform photo stored all-null risk (create) or read
// only attached media (edit). Now payload.images ride
// the same draft gate: platform URLs resolve by
// r2_key/hash, absent create images derive all-false,
// absent edit images fall back to attached media,
// external URLs stay unobserved (score null, reuse key
// absent), never a fabricated false. Harness verbatim
// from matrix-create-photo-observation-20261226. Real
// SQLite + every real migration + D1 shim.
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

test('draft-publish create observes payload photos', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  seedListing(db, 'lst-other', 'u-b', now - 3 * DAY);
  seedMedia(db, 'm-other', 'u-b', 'lst-other', 'b'.repeat(64));
  // S17: foreign media cannot publish through a draft either.
  const foreign = await publishDraftRaw(db, tok, { ...PAYLOAD,
    images: [`${BASE}/eg/media/listing/u-b/m-other-main.jpg?w=800`] });
  assert.equal(foreign.status, 422, JSON.stringify(foreign.json));
  assert.ok(JSON.stringify(foreign.json).includes('media_not_owned'));
  // Own platform photo still publishes and is observed.
  seedListing(db, 'lst-own', 'u-a', now - 3 * DAY);
  const ownUrl = seedMedia(db, 'm-own', 'u-a', 'lst-own', 'a'.repeat(64));
  const json = await publishDraft(db, tok, { ...PAYLOAD,
    images: [ownUrl] });
  assert.equal(json.listing.risk_summary.score, 0);
  assert.equal(json.listing.risk_summary.same_seller_photo_reuse, true);
});

test('draft-publish honesty: absent derives, external rejected', async () => {
  const db = makeDb();
  const tok = await token('u-a');
  const clean = await publishDraft(db, tok, { ...PAYLOAD });
  assert.equal(clean.listing.risk_summary.score, 0);
  assert.equal(clean.listing.risk_summary.same_seller_photo_reuse,
    false);
  // S17: external hotlink in a draft is rejected at publish.
  const ext = await publishDraftRaw(db, tok, { ...PAYLOAD,
    title: 'كرسي خشبي ممتاز',
    images: ['https://res.cloudinary.com/demo/image/upload/x.jpg'] });
  assert.equal(ext.status, 422, JSON.stringify(ext.json));
  assert.ok(JSON.stringify(ext.json).includes('external_media_url'));
});

test('draft-publish edit observes payload photos', async () => {
  const db = makeDb();
  const now = Date.now();
  const tok = await token('u-a');
  seedListing(db, 'lst-mine', 'u-a', now - 3 * DAY);
  // Other listing must be strictly earlier: first-come law
  // (equal created_at never accuses on edit).
  seedListing(db, 'lst-other', 'u-b', now - 4 * DAY);
  seedMedia(db, 'm-other', 'u-b', 'lst-other', 'b'.repeat(64));
  // S17: an edit draft carrying another seller's photo is
  // rejected; the listing keeps its prior state.
  const foreign = await publishDraftRaw(db, tok,
    { title: 'كنبة مجددة للبيع',
      images: [`${BASE}/eg/media/listing/u-b/m-other-main.jpg`] },
    { kind: 'edit', listing_id: 'lst-mine' });
  assert.equal(foreign.status, 422, JSON.stringify(foreign.json));
  assert.ok(JSON.stringify(foreign.json).includes('media_not_owned'));
});
