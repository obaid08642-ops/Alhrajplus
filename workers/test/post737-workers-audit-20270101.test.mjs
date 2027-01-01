// Post-#737 Workers audit (2027-01-01): three server defects.
//  - reveal-contact accepted an explicit foreign country and
//    disclosed that country's seller phone to a foreign-country
//    account (every other authenticated action 409s
//    country_switch_required; 100% country isolation law).
//  - edit-draft publish that changed attrs (brand/model) without
//    naming a category skipped validateCategoryAttrs entirely:
//    raw labels stored, union-form contamination kept, invalid
//    values accepted -- search filters could never match.
//  - demo/sample guard failed OPEN on any DB error, so a transient
//    read failure on is_demo alone could disclose a sample phone;
//    only a pre-0020 missing column may fail open now.
// Real SQLite + every real migration + D1 shim, full dispatch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { isDemoListing, anyDemoListing } from '../src/demo-guard.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-post737-workers-audit';
let currentDb = null;

function d1Shim(db) {
  const wrapStmt = (sql) => {
    const stmt = db.prepare(sql);
    const wrap = (values) => ({
      bind: (...more) => wrap([...values, ...more]),
      async all() {
        return { results: stmt.all(...values.map((v) => v ?? null))
          .map((r) => ({ ...r })) };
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
  };
  return {
    prepare: wrapStmt,
    async batch(statements) {
      const out = [];
      db.exec('BEGIN');
      try {
        for (const stmt of statements) out.push(await stmt.run());
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      return out;
    },
  };
}

async function mint(sub, country = 'EG') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,' +
    'created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return tok;
}

const CARS_SCHEMA = { fields: [
  { key: 'brand', type: 'select', required: true, filterable: true,
    subcategories: ['sedanx'],
    options_detail: [{ key: 'toyota', label_ar: 'تويوتا' }] },
  { key: 'model', type: 'text', required: true, filterable: true,
    subcategories: ['sedanx'] },
  { key: 'boat_type', type: 'select', filterable: true,
    subcategories: ['boatsx'],
    options_detail: [{ key: 'yacht', label_ar: 'يخت' }] },
] };

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(
      new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)",
    now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi','SAR','+966',1,1,?,?)",
    now, now);
  const cat = (id, cc, parent, slug, schema) => ins(
    'INSERT INTO categories (id,country_code,parent_id,slug,name_ar,' +
    'attrs_schema_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    id, cc, parent, slug, slug,
    schema ? JSON.stringify(schema) : null, now, now);
  cat('cat-cars', 'EG', null, 'vehiclesx', CARS_SCHEMA);
  cat('cat-cars-used', 'EG', 'cat-cars', 'sedanx', { fields: [] });
  cat('cat-sa-cars', 'SA', null, 'vehiclesx', CARS_SCHEMA);
  cat('cat-sa-used', 'SA', 'cat-sa-cars', 'sedanx', { fields: [] });
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-sa', 'SA', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-sa', 'SA', 'region-sa', 'riyadh', 'الرياض', now, now);
  for (const [id, cc, phone] of [
    ['seller-eg', 'EG', '+201000000001'],
    ['buyer-eg', 'EG', '+201000000002'],
    ['seller-sa', 'SA', '+966500000001'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@test`, phone, 'user', now, now, now);
  }
  const listing = (id, cc, seller, catId, city, currency, attrs) => ins(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,price_type,status,attrs_json,sort_at,published_at,expires_at,is_demo,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, cc, seller, catId, city, id,
    'تويوتا كورولا', 'وصف كافٍ للإعلان هنا',
    normalizeArabic('تويوتا'), normalizeArabic('وصف'),
    500000, currency, 'fixed', 'active',
    JSON.stringify(attrs), now, now, now + 86400000, 0, now, now);
  listing('l-eg', 'EG', 'seller-eg', 'cat-cars-used', 'city-eg', 'EGP',
    { brand: 'toyota', model: 'corolla' });
  listing('l-legacy', 'EG', 'seller-eg', 'cat-cars-used', 'city-eg', 'EGP',
    {});
  listing('l-sa', 'SA', 'seller-sa', 'cat-sa-used', 'city-sa', 'SAR',
    { brand: 'toyota', model: 'corolla' });
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    PUBLIC_SITE_URL: 'https://example.test',
  };
  return { db, env, now };
}

async function post(env, path, body, sub = 'seller-eg', country = 'EG') {
  const tok = await mint(sub, country);
  return handleRequest(new Request(`https://example.test${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tok}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  }), env);
}

test('reveal-contact: foreign explicit country is 409, ' +
  'no phone disclosed; own country still reveals', async () => {
  const { env } = makeEnv();
  const foreign = await post(env,
    '/api/listings/l-sa/reveal-contact?country=SA', {}, 'buyer-eg');
  assert.equal(foreign.status, 409, await foreign.clone().text());
  const foreignBody = await foreign.json();
  assert.equal(foreignBody.code, 'country_switch_required');
  assert.ok(!JSON.stringify(foreignBody).includes('+966500000001'));
  // No explicit country: SA listing does not exist in EG context.
  const implicit = await post(env,
    '/api/listings/l-sa/reveal-contact', {}, 'buyer-eg');
  assert.equal(implicit.status, 404);
  // Positive control: own-country reveal works.
  const own = await post(env,
    '/api/listings/l-eg/reveal-contact?country=EG', {}, 'buyer-eg');
  assert.equal(own.status, 200, await own.clone().text());
  assert.equal((await own.json()).phone, '+201000000001');
});

test('edit-draft publish: attrs-only change canonicalizes+prunes; ' +
  'invalid value 422; title-only legacy draft still publishes',
async () => {
  const { db, env } = makeEnv();
  const makeDraft = async (listingId, payload) => {
    const res = await post(env, '/api/users/me/listing-drafts', {
      kind: 'edit', listing_id: listingId, payload,
    });
    assert.equal(res.status, 201, await res.clone().text());
    return (await res.json()).id;
  };
  // Brand as Arabic label + foreign-subcategory contamination,
  // no category field: must canonicalize to toyota, prune boat_type.
  const draftId = await makeDraft('l-eg', {
    attrs: { brand: 'تويوتا', boat_type: 'yacht' },
  });
  const published = await post(env,
    `/api/users/me/listing-drafts/${draftId}/publish`, {});
  assert.equal(published.status, 200, await published.clone().text());
  const stored = JSON.parse(db.prepare(
    "SELECT attrs_json FROM listings WHERE id = 'l-eg'").get().attrs_json);
  assert.equal(stored.brand, 'toyota');
  assert.equal(stored.model, 'corolla');
  assert.equal(stored.boat_type, undefined);

  // Clearing a required taxonomy field is refused (unknown manual
  // values stay accepted by design -- the explicit Other path),
  // and the stored row is untouched.
  const badDraft = await makeDraft('l-eg', {
    attrs: { brand: '' },
  });
  const bad = await post(env,
    `/api/users/me/listing-drafts/${badDraft}/publish`, {});
  assert.equal(bad.status, 422, await bad.clone().text());
  const after = JSON.parse(db.prepare(
    "SELECT attrs_json FROM listings WHERE id = 'l-eg'").get().attrs_json);
  assert.equal(after.brand, 'toyota');

  // Title-only draft on a legacy listing missing required attrs
  // keeps the direct-edit exemption.
  const titleDraft = await makeDraft('l-legacy', {
    title: 'عنوان معدل جديد كليا',
  });
  const titlePub = await post(env,
    `/api/users/me/listing-drafts/${titleDraft}/publish`, {});
  assert.equal(titlePub.status, 200, await titlePub.clone().text());
});

test('demo guard: transient DB error fails closed, ' +
  'pre-0020 missing column fails open', async () => {
  const throwing = (message) => ({
    prepare: () => ({
      bind: () => ({
        first: async () => { throw new Error(message); },
        all: async () => { throw new Error(message); },
      }),
    }),
  });
  assert.equal(await isDemoListing(
    throwing('D1_ERROR: network lost'), 'EG', 'l-1'), true);
  assert.equal(await anyDemoListing(
    throwing('D1_ERROR: network lost'), 'EG', ['l-1']), true);
  assert.equal(await isDemoListing(
    throwing('no such column: is_demo'), 'EG', 'l-1'), false);
  assert.equal(await anyDemoListing(
    throwing('no such column: is_demo'), 'EG', ['l-1']), false);
});
