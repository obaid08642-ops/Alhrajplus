// S17 gate tests: unified publish pipeline (draft == direct ==
// owner publish), server attrs contract, safe linked media
// (external rejected, magic/EXIF/GLB), favorites toggle, comments
// pagination, canonical share country/slug, archive/restore/copy/
// retention purge, ISO currency (SA 2 digits vs KW 3 digits).
// Real SQLite + every real migration (incl. 0062) + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { sniffMediaBytes } from '../src/media.mjs';
import { sweepListingRetention } from '../src/listings-routes.ts';
import {
  currencyExponent, exponentFor, majorToMinor, minorToMajor,
} from '../src/currency.mjs';

const KEY = 'test-signing-key-s17-listing-lifecycle';
const R2_BASE = 'https://media.shaary.test';
let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user */ }
  return tok;
}
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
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

const CARS_SCHEMA = JSON.stringify({
  fields: [
    { key: 'brand', type: 'select', required: true,
      options: [{ value: 'toyota' }, { value: 'kia' }] },
    { key: 'year', type: 'number', required: true, min: 1990, max: 2030 },
    { key: 'gear', type: 'select', required: false,
      options: [{ value: 'automatic' }, { value: 'manual' }] },
  ],
});
const JOBS_SCHEMA = JSON.stringify({
  fields: [
    { key: 'job_type', type: 'select', required: true,
      options: [{ value: 'full_time' }, { value: 'part_time' }] },
    { key: 'experience_years', type: 'number', required: false, min: 0, max: 50 },
  ],
});
const REALESTATE_SCHEMA = JSON.stringify({
  fields: [
    { key: 'rooms', type: 'number', required: true, min: 0, max: 50 },
    { key: 'license_number', type: 'text', required: false },
  ],
});

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const migDir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('KW','الكويت','Kuwait','KWD','+965',1,0,?,?)", now, now);
  for (const cc of ['SA', 'KW']) {
    const p = cc.toLowerCase();
    for (const [slug, schema] of [
      ['cars', CARS_SCHEMA], ['jobs', JOBS_SCHEMA],
      ['real-estate', REALESTATE_SCHEMA],
    ]) {
      ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,attrs_schema_json,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
        `cat-${p}-${slug}`, cc, slug, slug, schema, now, now);
    }
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${p}`, cc, `region-${p}`, `region-${p}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      `city-${p}`, cc, `region-${p}`, `city-${p}`, `city-${p}`, now, now);
    for (const who of ['seller', 'buyer', 'other']) {
      ins('INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)',
        `${who}-${p}`, cc, who, 'user', now, now);
    }
  }
  return db;
}
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'SA',
  R2_PUBLIC_BASE_URL: R2_BASE, ...extra,
});
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const call = (env, path, init) => handleRequest(req(path, init), env);
const post = async (env, path, sub, cc, body) => call(env, path, {
  method: 'POST', headers: await auth(sub, cc),
  body: body === undefined ? undefined : JSON.stringify(body),
});
const get = async (env, path, sub, cc) => call(env, path, {
  headers: sub ? await auth(sub, cc) : {},
});
const carPayload = (cc, over = {}) => ({
  title: 'تويوتا كامري 2022 للبيع',
  description: 'سيارة نظيفة خالية من الحوادث',
  category_id: `cat-${cc.toLowerCase()}-cars`,
  city_id: `city-${cc.toLowerCase()}`,
  price_minor: cc === 'KW' ? 1234 : 123,
  attrs: { brand: 'toyota', year: 2022 },
  ...over,
});
function seedMedia(db, { id, cc, owner, kind = 'image', ext = 'jpg' }) {
  const now = Date.now();
  const key = `${cc.toLowerCase()}/media/listing/${owner}/${id}-main.${ext}`;
  db.prepare(
    'INSERT INTO media_assets (id,country_code,owner_id,kind,r2_key,mime_type,size_bytes,status,scope,created_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(id, cc, owner, kind, key,
    kind === 'image' ? 'image/jpeg' : 'video/mp4', 1234, 'ready',
    'listing', now);
  return { key, url: `${R2_BASE}/${key}` };
}
function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'sa-1', country_code: 'SA', seller_id: 'seller-sa',
    category_id: 'cat-sa-cars', city_id: 'city-sa',
    region_id: 'region-sa', title: 'تويوتا كامري 2022',
    status: 'active', currency_code: 'SAR', price_minor: 123,
    attrs: { brand: 'toyota', year: 2022 },
    created_at: now, expires_at: now + 86400000, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,region_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,condition,status,attrs_json,sort_at,published_at,' +
    'expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.region_id, row.id, row.title, 'وصف',
    normalizeArabic(row.title), normalizeArabic('وصف'),
    row.price_minor, row.currency_code, 'fixed', 'used', row.status,
    JSON.stringify(row.attrs), row.created_at, row.created_at,
    row.expires_at, row.created_at, row.created_at,
  );
  return row;
}

// --- currency law ----------------------------------------------------------

test('currency: ISO exponents SA=2 KW/BH/OM=3, conversions exact', () => {
  assert.equal(currencyExponent('SAR'), 2);
  assert.equal(exponentFor('SA'), 2);
  assert.equal(currencyExponent('KWD'), 3);
  assert.equal(exponentFor('KW'), 3);
  assert.equal(currencyExponent('BHD'), 3);
  assert.equal(currencyExponent('OMR'), 3);
  assert.equal(majorToMinor(1.234, 'KWD'), 1234);
  assert.equal(majorToMinor(1.23, 'SAR'), 123);
  assert.equal(minorToMajor(1234, 'KW'), 1.234);
  assert.equal(minorToMajor(123, 'SA'), 1.23);
});

test('currency: KW listing stores 1234 minor, SA stores 123; display exact', async () => {
  const db = makeDb(); const env = envWith(db);
  let res = await post(env, '/api/listings', 'seller-kw', 'KW', carPayload('KW'));
  assert.equal(res.status, 201, await res.clone().text());
  const kw = await res.json();
  assert.equal(kw.price_minor, 1234);
  assert.equal(kw.price, 1.234);
  assert.equal(kw.currency_code, 'KWD');
  res = await post(env, '/api/listings', 'seller-sa', 'SA', carPayload('SA'));
  assert.equal(res.status, 201, await res.clone().text());
  const sa = await res.json();
  assert.equal(sa.price_minor, 123);
  assert.equal(sa.price, 1.23);
});

test('migration 0062 scales KW/BH/OM minor x10, leaves SA (pre-0062 db)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const migDir = new URL('../migrations/', import.meta.url);
  const files = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()
    .filter((f) => f < '0062');
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  for (const [cc, cur] of [['SA', 'SAR'], ['KW', 'KWD'], ['BH', 'BHD'], ['OM', 'OMR']]) {
    db.prepare("INSERT OR IGNORE INTO countries VALUES (?,?,?,?,'+1',1,0,?,?)")
      .run(cc, cc, cc, cur, now, now);
    db.prepare('INSERT INTO users (id,country_code,display_name,role,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run(`u-${cc}`, cc, cc, 'user', now, now);
    db.prepare('INSERT INTO categories (id,country_code,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run(`c-${cc}`, cc, 'cars', 'cars', now, now);
    db.prepare("INSERT INTO locations (id,country_code,level,slug,name_ar,created_at,updated_at) VALUES (?,?,'adm2',?,?,?,?)")
      .run(`city-${cc}`, cc, `city-${cc}`, `city-${cc}`, now, now);
    // Old centi-unit storage: 1.234 KWD was stored as 123 (x100).
    db.prepare(
      'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,sort_at,created_at,updated_at) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`l-${cc}`, cc, `u-${cc}`, `c-${cc}`, `city-${cc}`, `l-${cc}`,
      'عنوان', 'وصف', 'عنوان', 'وصف', 123, cur, 'fixed', 'active', '{}',
      now, now, now);
  }
  db.exec(readFileSync(new URL('../migrations/0062_s17_listing_lifecycle.sql', import.meta.url), 'utf8'));
  const price = (cc) => db.prepare(
    'SELECT price_minor FROM listings WHERE id = ?').get(`l-${cc}`).price_minor;
  assert.equal(price('SA'), 123);
  assert.equal(price('KW'), 1230);
  assert.equal(price('BH'), 1230);
  assert.equal(price('OM'), 1230);
});

// --- unified pipeline -------------------------------------------------------

test('pipeline: direct and draft reach same status (auto-approve on, SA+KW)', async () => {
  for (const cc of ['SA', 'KW']) {
    const db = makeDb();
    const env = envWith(db, { LISTING_AUTO_APPROVE: 'on' });
    const p = cc.toLowerCase();
    const direct = await post(env, '/api/listings', `seller-${p}`, cc, carPayload(cc));
    assert.equal(direct.status, 201, await direct.clone().text());
    const directBody = await direct.json();
    // Draft path with the same payload.
    const draftRes = await post(env, '/api/users/me/listing-drafts', `seller-${p}`, cc, {
      client_draft_id: `s17-draft-${p}-0001`,
      payload: {
        title: 'تويوتا كامري 2022 للبيع',
        description: 'سيارة نظيفة خالية من الحوادث',
        category: 'cars', city_id: `city-${p}`,
        price_minor: cc === 'KW' ? 1234 : 123,
        custom_fields: { brand: 'toyota', year: 2022 },
        images: [],
      },
    });
    assert.equal(draftRes.status, 201, await draftRes.clone().text());
    const draft = await draftRes.json();
    const pub = await post(env,
      `/api/users/me/listing-drafts/${draft.id}/publish`, `seller-${p}`, cc,
      { idempotency_key: `s17-pub-${p}-0001` });
    assert.equal(pub.status, 200, await pub.clone().text());
    const pubBody = await pub.json();
    assert.equal(pubBody.listing.status, directBody.status,
      `${cc}: draft ${pubBody.listing.status} != direct ${directBody.status}`);
    assert.equal(pubBody.listing.price_minor, directBody.price_minor);
  }
});

test('pipeline: auto-approve off holds both paths in pending_review', async () => {
  const db = makeDb(); const env = envWith(db);
  const direct = await post(env, '/api/listings', 'seller-sa', 'SA', carPayload('SA'));
  assert.equal((await direct.json()).status, 'pending_review');
  const draftRes = await post(env, '/api/users/me/listing-drafts', 'seller-sa', 'SA', {
    client_draft_id: 's17-draft-off-0001',
    payload: {
      title: 'تويوتا كامري 2022 للبيع', description: 'سيارة نظيفة',
      category: 'cars', city_id: 'city-sa', price: 1.23,
      custom_fields: { brand: 'toyota', year: 2022 }, images: [],
    },
  });
  const draft = await draftRes.json();
  const pub = await post(env,
    `/api/users/me/listing-drafts/${draft.id}/publish`, 'seller-sa', 'SA',
    { idempotency_key: 's17-off-pub-0001' });
  assert.equal(pub.status, 200, await pub.clone().text());
  assert.equal((await pub.json()).listing.status, 'pending_review');
});

// --- attrs contract ---------------------------------------------------------

test('attrs: missing required / bad option / out of range rejected 422', async () => {
  const db = makeDb(); const env = envWith(db);
  // Real DB shape: cars has subcategories; a car listing names
  // cars_used, whose scoped required fields then apply.
  const now = Date.now();
  db.prepare(
    'INSERT INTO categories (id,country_code,parent_id,slug,name_ar,' +
    'attrs_schema_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run('cat-sa-cars-used', 'SA', 'cat-sa-cars', 'cars_used',
    'cars_used', CARS_SCHEMA, now, now);
  const sub = (over) => ({
    ...carPayload('SA', over), category_id: 'cat-sa-cars-used',
  });
  let res = await post(env, '/api/listings', 'seller-sa', 'SA',
    sub({ attrs: { year: 2022 } }));
  assert.equal(res.status, 422, await res.clone().text());
  assert.ok(JSON.stringify(await res.json()).includes('brand'));
  res = await post(env, '/api/listings', 'seller-sa', 'SA',
    sub({ attrs: { brand: 'not-a-brand-xyz', year: 2022 } }));
  assert.equal(res.status, 422);
  res = await post(env, '/api/listings', 'seller-sa', 'SA',
    sub({ title: 'سيارة للبيع بحالة جيدة', attrs: { brand: 'toyota', year: 1800 } }));
  assert.equal(res.status, 422);
  res = await post(env, '/api/listings', 'seller-sa', 'SA',
    sub({ attrs: { brand: 'toyota', year: 'x' } }));
  assert.equal(res.status, 422);
});

test('attrs: jobs + real-estate contracts; license stays declared/unverified', async () => {
  const db = makeDb(); const env = envWith(db);
  let res = await post(env, '/api/listings', 'seller-kw', 'KW', {
    title: 'مطلوب محاسب خبرة', description: 'وظيفة محاسب في شركة',
    category_id: 'cat-kw-jobs', city_id: 'city-kw', price_minor: 500000,
    attrs: { experience_years: 3 },
  });
  assert.equal(res.status, 422, await res.clone().text());
  res = await post(env, '/api/listings', 'seller-kw', 'KW', {
    title: 'شقة ثلاث غرف للإيجار', description: 'شقة واسعة قرب البحر',
    category_id: 'cat-kw-real-estate', city_id: 'city-kw', price_minor: 450500,
    attrs: { rooms: 3, license_number: 'KW-123' },
  });
  assert.equal(res.status, 201, await res.clone().text());
  const body = await res.json();
  const text = JSON.stringify(body);
  assert.ok(!/"verified"\s*:\s*true/.test(text),
    'declared license must never project as verified');
});

// --- safe media -------------------------------------------------------------

test('media: external + foreign media rejected, own linked', async () => {
  const db = makeDb(); const env = envWith(db);
  let res = await post(env, '/api/listings', 'seller-sa', 'SA',
    carPayload('SA', { images: ['https://cdn.example.invalid/a.jpg'] }));
  assert.equal(res.status, 422, await res.clone().text());
  const foreign = seedMedia(db, { id: 'm-foreign', cc: 'SA', owner: 'other-sa' });
  res = await post(env, '/api/listings', 'seller-sa', 'SA',
    carPayload('SA', { images: [foreign.url] }));
  assert.equal(res.status, 422);
  const own = seedMedia(db, { id: 'm-own', cc: 'SA', owner: 'seller-sa' });
  res = await post(env, '/api/listings', 'seller-sa', 'SA',
    carPayload('SA', { images: [own.url] }));
  assert.equal(res.status, 201, await res.clone().text());
  const created = await res.json();
  const row = db.prepare('SELECT listing_id FROM media_assets WHERE id = ?')
    .get('m-own');
  assert.equal(row.listing_id, created.id);
});

test('media sniff: magic, EXIF rejection, GLB', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0]);
  assert.equal(sniffMediaBytes(jpeg, 'image/jpeg').ok, true);
  const exif = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe1, 0, 0x10, 0x45, 0x78, 0x69, 0x66, 0, 0, 1, 2,
  ]);
  const exifVerdict = sniffMediaBytes(exif, 'image/jpeg');
  assert.equal(exifVerdict.ok, false);
  assert.equal(exifVerdict.code, 'media_exif_present');
  assert.equal(sniffMediaBytes(
    new TextEncoder().encode('fake-jpeg-bytes'), 'image/jpeg').ok, false);
  const glb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]);
  assert.equal(sniffMediaBytes(glb, 'model/gltf-binary').ok, true);
  assert.equal(sniffMediaBytes(jpeg, 'model/gltf-binary').ok, false);
});

// --- archive / restore / copy / retention ----------------------------------

test('lifecycle: archive hides, restore re-enters review, copy is new pending', async () => {
  const db = makeDb();
  const env = envWith(db, { LISTING_AUTO_APPROVE: 'on' });
  seedListing(db, { id: 'sa-life' });
  let res = await post(env, '/api/listings/sa-life/archive', 'seller-sa', 'SA', {});
  assert.equal(res.status, 200, await res.clone().text());
  res = await get(env, '/api/listings?country=SA');
  assert.ok(!(await res.json()).items.some((i) => i.id === 'sa-life'));
  res = await get(env, '/api/listings/me/mine?status=archived', 'seller-sa', 'SA');
  assert.ok((await res.json()).items.some((i) => i.id === 'sa-life'));
  res = await get(env, '/api/listings/me/mine', 'seller-sa', 'SA');
  assert.ok(!(await res.json()).items.some((i) => i.id === 'sa-life'));
  res = await post(env, '/api/listings/sa-life/restore', 'seller-sa', 'SA', {});
  assert.equal(res.status, 200, await res.clone().text());
  const restored = db.prepare('SELECT status, archived_at FROM listings WHERE id = ?')
    .get('sa-life');
  assert.equal(restored.archived_at, null);
  assert.ok(['active', 'pending_review'].includes(restored.status));
  res = await post(env, '/api/listings/sa-life/copy', 'seller-sa', 'SA', {});
  assert.ok([200, 201].includes(res.status), await res.clone().text());
  const copyBody = await res.json();
  const copyId = copyBody.id || copyBody.listing?.id;
  assert.ok(copyId && copyId !== 'sa-life');
  const copyRow = db.prepare('SELECT status FROM listings WHERE id = ?').get(copyId);
  assert.ok(['active', 'pending_review'].includes(copyRow.status));
});

test('retention: delete restore window, purge deletes bytes, shared key kept', async () => {
  const db = makeDb(); const env = envWith(db);
  const own = seedMedia(db, { id: 'm-del', cc: 'SA', owner: 'seller-sa' });
  seedListing(db, {
    id: 'sa-del', attrs: { brand: 'toyota', year: 2022, images: [own.url] },
  });
  db.prepare('UPDATE media_assets SET listing_id = ? WHERE id = ?')
    .run('sa-del', 'm-del');
  // Copy sharing the same media reference.
  seedListing(db, {
    id: 'sa-copy', attrs: { brand: 'toyota', year: 2022, images: [own.url] },
  });
  let res = await call(env, '/api/listings/sa-del', {
    method: 'DELETE', headers: await auth('seller-sa', 'SA'),
  });
  assert.equal(res.status, 200, await res.clone().text());
  const delBody = await res.json();
  assert.ok(typeof delBody.restore_until === 'number');
  assert.ok(delBody.restore_until > Date.now());
  // Deleted view lists it with the deadline.
  res = await get(env, '/api/listings/me/mine?status=deleted', 'seller-sa', 'SA');
  const deletedItems = (await res.json()).items;
  assert.ok(deletedItems.some((i) => i.id === 'sa-del' && i.restore_until));
  // Restore inside the window works.
  res = await post(env, '/api/listings/sa-del/restore', 'seller-sa', 'SA', {});
  assert.equal(res.status, 200, await res.clone().text());
  // Delete again and age past the window; purge must keep the shared
  // key because sa-copy still references it.
  res = await call(env, '/api/listings/sa-del', {
    method: 'DELETE', headers: await auth('seller-sa', 'SA'),
  });
  assert.equal(res.status, 200);
  const old = Date.now() - 31 * 86400000;
  db.prepare('UPDATE listings SET deleted_at = ? WHERE id = ?').run(old, 'sa-del');
  const deletedKeys = [];
  const fakeR2 = {
    async delete(keys) { deletedKeys.push(...[].concat(keys)); },
    async get() { return null; },
    async head() { return null; },
    async list() { return { objects: [] }; },
  };
  const sweepEnv = { ...env, MEDIA: fakeR2 };
  let swept = await sweepListingRetention(sweepEnv, d1Shim(db), Date.now());
  assert.equal(swept.purged, 1, JSON.stringify(swept));
  assert.ok(!deletedKeys.includes(own.key),
    'shared media key must survive while the copy is live');
  const purged = db.prepare('SELECT purged_at, title FROM listings WHERE id = ?')
    .get('sa-del');
  assert.ok(purged.purged_at);
  // Restore after purge is gone.
  res = await post(env, '/api/listings/sa-del/restore', 'seller-sa', 'SA', {});
  assert.ok([404, 410].includes(res.status));
  // Now delete the copy too; its purge deletes the bytes.
  await call(env, '/api/listings/sa-copy', {
    method: 'DELETE', headers: await auth('seller-sa', 'SA'),
  });
  db.prepare('UPDATE listings SET deleted_at = ? WHERE id = ?').run(old, 'sa-copy');
  swept = await sweepListingRetention(sweepEnv, d1Shim(db), Date.now());
  assert.equal(swept.purged, 1, JSON.stringify(swept));
  assert.ok(deletedKeys.includes(own.key), 'bytes deleted once unreferenced');
});

test('retention: expired listings auto-archive after 90 days', async () => {
  const db = makeDb(); const env = envWith(db);
  const old = Date.now() - 100 * 86400000;
  seedListing(db, { id: 'sa-exp', status: 'expired', expires_at: old });
  const swept = await sweepListingRetention(env, d1Shim(db), Date.now());
  assert.equal(swept.archived, 1, JSON.stringify(swept));
  const row = db.prepare('SELECT archived_at FROM listings WHERE id = ?').get('sa-exp');
  assert.ok(row.archived_at);
});

// --- share / favorites / comments ------------------------------------------

test('share: canonical country/slug in share-pack and share record', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db, { id: 'sa-share' });
  let res = await get(env, '/api/listings/sa-share/share-pack?country_code=SA');
  assert.equal(res.status, 200, await res.clone().text());
  const pack = await res.json();
  assert.ok(JSON.stringify(pack).includes('/sa/listing/'),
    JSON.stringify(pack).slice(0, 400));
  res = await post(env, '/api/listings/sa-share/shares', 'buyer-sa', 'SA', {
    client_share_id: 's17-share-1', channel: 'copy',
  });
  assert.ok([200, 201].includes(res.status), await res.clone().text());
  const rec = await res.json();
  assert.ok(String(rec.canonical_url || rec.url).includes('/sa/listing/'),
    JSON.stringify(rec));
});

test('favorites toggle on/off; comments paginate with total, replies kept', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db, { id: 'sa-fav' });
  let res = await post(env, '/api/favorites/sa-fav/toggle', 'buyer-sa', 'SA', {});
  assert.equal((await res.json()).favorited, true);
  res = await post(env, '/api/favorites/sa-fav/toggle', 'buyer-sa', 'SA', {});
  assert.equal((await res.json()).favorited, false);
  // Comments: parent + reply + reply-to-reply, paginated.
  const mk = async (text, parentId, key) => {
    const r = await post(env, '/api/listings/sa-fav/comments', 'buyer-sa', 'SA', {
      text, client_comment_id: key,
      ...(parentId ? { parent_id: parentId } : {}),
    });
    assert.ok([200, 201].includes(r.status), await r.clone().text());
    return r.json();
  };
  const c1 = await mk('تعليق أول', null, 's17-comment-0001');
  const c2 = await mk('رد على الأول', c1.id, 's17-comment-0002');
  await mk('رد على الرد', c2.id, 's17-comment-0003');
  res = await get(env, '/api/listings/sa-fav/comments?limit=2&offset=0');
  let page = await res.json();
  assert.equal(page.total, 3);
  assert.equal(page.items.length, 2);
  res = await get(env, '/api/listings/sa-fav/comments?limit=2&offset=2');
  page = await res.json();
  assert.equal(page.total, 3);
  assert.equal(page.items.length, 1);
  res = await get(env, '/api/listings/sa-fav/comments?limit=50&offset=0');
  page = await res.json();
  assert.equal(page.items.length, 3);
  assert.ok(page.items.some((c) => c.parent_id === c2.id),
    'grandchild reply must not disappear');
});

test('root category with subcategories cannot bypass required fields', async () => {
  const db = makeDb(); const env = envWith(db);
  const now = Date.now();
  db.prepare(
    'INSERT INTO categories (id,country_code,parent_id,slug,name_ar,' +
    'attrs_schema_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run('cat-sa-cars-used', 'SA', 'cat-sa-cars', 'cars_used',
    'cars_used', CARS_SCHEMA, now, now);
  // Root publish: 422 subcategory_required, never a silent bypass
  // of brand/model/year required fields.
  let res = await post(env, '/api/listings', 'seller-sa', 'SA',
    carPayload('SA', { attrs: { brand: 'toyota', year: 2022 } }));
  assert.equal(res.status, 422, await res.clone().text());
  assert.ok(JSON.stringify(await res.json())
    .includes('subcategory_required'));
  // Subcategory publish validates its own fields: missing brand
  // and a bad brand option are both 422; a complete car passes.
  res = await post(env, '/api/listings', 'seller-sa', 'SA', {
    ...carPayload('SA', { attrs: { year: 2022 } }),
    category_id: 'cat-sa-cars-used',
  });
  assert.equal(res.status, 422, await res.clone().text());
  res = await post(env, '/api/listings', 'seller-sa', 'SA', {
    ...carPayload('SA', {
      attrs: { brand: 'toyota', model: 'Camry', year: 2022,
        transmission: 'automatic', fuel_type: 'petrol',
        condition: 'used', seller_type: 'individual' },
    }),
    category_id: 'cat-sa-cars-used',
  });
  assert.equal(res.status, 201, await res.clone().text());
});
