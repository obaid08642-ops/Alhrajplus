// Post-#738 Workers audit (2027-01-01): server/security defects.
//  - demo/sample optional-read fallbacks dropped the is_demo
//    exclusion on ANY DB error (saved-search sweep, similar,
//    comparables, S15 alerts, IndexNow, badge stamps): a
//    transient failure alerted/indexed/unlabeled samples. Only
//    a pre-0020 missing column may fail open now.
//  - country isolation: loadListing + client_id/share dedupe
//    queries carried no country_code, so a same-seller row filed
//    under another country was copyable/editable and dedupe
//    replayed foreign rows; duplicate share carried no url.
//  - soft-404 entities: /jobs/{any}, /market|model/{any},
//    /market/city, /city/*/jobs|market, /answer/{any} answered
//    200 for nonexistent entities.
//  - saved-search custom_fields stored display labels, splitting
//    dedupe from the canonical value_key save.
//  - WS auth accepted the full access token in the query on any
//    /api/ws/* path; scoped 60s tickets now exist and the legacy
//    path has a server kill switch.
//  - PBKDF2 verify threw on >100k stored hashes.
// Real SQLite + every real migration + D1 shim, full dispatch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { sweepSavedSearchAlerts } from '../src/listings-routes.ts';
import { submitListingIndexNow } from '../src/phase7-seo.ts';
import {
  hashPassword, verifyPassword,
} from '../src/auth.mjs';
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
  cat('cat-eg-cars', 'EG', null, 'cars', CARS_SCHEMA);
  // Pre-0030 legacy row: same seller, foreign country. The DB
  // trigger now forbids minting it; app code must still refuse
  // to act on it through this country's session.
  db.exec('DROP TRIGGER trg_listings_seller_id_country_insert');
  db.exec('DROP TRIGGER trg_listings_seller_id_country_update');
  listing('l-foreign-owned', 'SA', 'seller-eg', 'cat-sa-used',
    'city-sa', 'SAR', { brand: 'toyota', model: 'corolla' });
  ins('INSERT INTO conversations (id,country_code,listing_id,' +
    'created_at,updated_at) VALUES (?,?,?,?,?)',
    'cv-1', 'EG', 'l-eg', now, now);
  ins('INSERT INTO conversation_participants (conversation_id,' +
    'user_id,joined_at) VALUES (?,?,?)',
    'cv-1', 'seller-eg', now);
  ins('INSERT INTO conversation_participants (conversation_id,' +
    'user_id,joined_at) VALUES (?,?,?)',
    'cv-1', 'buyer-eg', now);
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

async function get(env, path, headers = {}) {
  return handleRequest(new Request(`https://example.test${path}`, {
    headers,
  }), env);
}

test('demo fallbacks fail closed: sweep + IndexNow on transient ' +
  'error, pre-0020 still proceeds', async () => {
  const throwingDb = (message) => ({
    prepare: (sql) => ({
      bind: () => ({
        all: async () => {
          if (sql.includes('is_demo')) throw new Error(message);
          return { results: [] };
        },
        first: async () => {
          if (sql.includes('is_demo')) throw new Error(message);
          return null;
        },
        run: async () => ({ meta: { changes: 1 } }),
      }),
    }),
  });
  const env = { PUBLIC_SITE_URL: 'https://example.test' };
  // Transient failure: sweep alerts on nothing, IndexNow queues 0.
  const swept = await sweepSavedSearchAlerts(
    env, throwingDb('D1_ERROR: network lost'));
  assert.equal(swept.listings, 0);
  assert.equal(swept.sent, 0);
  const pinged = await submitListingIndexNow(
    env, throwingDb('D1_ERROR: network lost'), 'EG', { id: 'l-1' });
  assert.equal(pinged.queued, 0);
  // Pre-0020 missing column: both proceed (empty sweep, queued ping).
  const sweptOld = await sweepSavedSearchAlerts(
    env, throwingDb('no such column: is_demo'));
  assert.equal(sweptOld.listings, 0);
  const pingedOld = await submitListingIndexNow(
    env, throwingDb('no such column: is_demo'), 'EG', { id: 'l-1' });
  assert.equal(pingedOld.queued, 1);
});

test('country isolation: same-seller foreign-country listing is ' +
  'not copyable; duplicate share replays with url', async () => {
  const { env } = makeEnv();
  // l-foreign-owned: seller_id = EG actor, country_code = SA.
  const copy = await post(env, '/api/listings/l-foreign-owned/copy', {});
  assert.equal(copy.status, 404, await copy.clone().text());
  // Positive control: own-country copy works.
  const ownCopy = await post(env, '/api/listings/l-eg/copy', {});
  assert.equal(ownCopy.status, 201, await ownCopy.clone().text());
  // Share create + replay: replay carries url/canonical_url.
  const shareBody = { client_share_id: 'share-12345', channel: 'copy' };
  const first = await post(env, '/api/listings/l-eg/shares', shareBody);
  assert.equal(first.status, 200, await first.clone().text());
  const firstJson = await first.json();
  assert.ok(firstJson.url.includes('?share='));
  const replay = await post(env, '/api/listings/l-eg/shares', shareBody);
  assert.equal(replay.status, 200, await replay.clone().text());
  const replayJson = await replay.json();
  assert.equal(replayJson.duplicate, true);
  assert.equal(replayJson.url, firstJson.url);
  assert.equal(replayJson.canonical_url, firstJson.canonical_url);
});

test('soft-404 entities: nonexistent jobs/market/answer 404, ' +
  'real entities 200', async () => {
  const { env } = makeEnv();
  for (const path of [
    '/eg/jobs/nope-sector',
    '/eg/market/cars/toyota/nope-model',
    '/eg/market/nope-cat/toyota/corolla',
    '/eg/model/cars/nope-make/corolla',
    '/eg/market/city/cairo/nope-cat',
    '/eg/city/cairo/jobs/nope-sector',
    '/eg/city/cairo/market/cars/toyota/nope-model',
    '/eg/answer/price/anything/nope-cat',
  ]) {
    const res = await get(env, path);
    assert.equal(res.status, 404, `${path} -> ${res.status}`);
  }
  for (const path of [
    '/eg/market/cars/toyota/corolla',
    '/eg/answer/price/anything/cars',
    '/eg/jobs/cars',
  ]) {
    const res = await get(env, path);
    assert.equal(res.status, 200, `${path} -> ${res.status}`);
  }
});

test('saved search: label custom value canonicalizes and ' +
  'dedupes with the value_key save', async () => {
  const { db, env } = makeEnv();
  const label = await post(env, '/api/search/save', {
    category_id: 'cat-cars',
    custom_fields: { brand: 'تويوتا' },
  }, 'buyer-eg');
  assert.equal(label.status, 201, await label.clone().text());
  const stored = db.prepare(
    'SELECT custom_fields_json FROM saved_searches').all();
  assert.equal(stored.length, 1);
  assert.equal(JSON.parse(stored[0].custom_fields_json).brand, 'toyota');
  const key = await post(env, '/api/search/save', {
    category_id: 'cat-cars',
    custom_fields: { brand: 'toyota' },
  }, 'buyer-eg');
  assert.equal(key.status, 200, await key.clone().text());
  assert.equal((await key.json()).deduped, true);
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS n FROM saved_searches').get().n, 1);
});

test('WS ticket: scoped mint, wrong scope 401, ticket is not an ' +
  'API token, legacy query token kill switch', async () => {
  const { env } = makeEnv();
  const mintRes = await post(env, '/api/ws/ticket', {
    scope: 'chat', conversation_id: 'cv-1',
  });
  assert.equal(mintRes.status, 200, await mintRes.clone().text());
  const { ticket, expires_in } = await mintRes.json();
  assert.equal(expires_in, 60);
  assert.ok(typeof ticket === 'string' && ticket.length > 20);
  // Correct scope passes auth (503 = no DO binding in harness).
  const ok = await get(env,
    `/api/ws/chat?conversation_id=cv-1&ticket=${ticket}`);
  assert.equal(ok.status, 503, await ok.clone().text());
  // Wrong conversation scope: 401.
  const wrong = await get(env,
    `/api/ws/chat?conversation_id=cv-2&ticket=${ticket}`);
  assert.equal(wrong.status, 401);
  // Ticket as Bearer on an API surface: 401 (type ws != access).
  const api = await get(env, '/api/auth/me', {
    authorization: `Bearer ${ticket}`,
  });
  assert.equal(api.status, 401);
  // Non-participant cannot mint.
  const foreign = await post(env, '/api/ws/ticket', {
    scope: 'chat', conversation_id: 'cv-1',
  }, 'seller-sa', 'SA');
  assert.equal(foreign.status, 404, await foreign.clone().text());
  // Legacy full token in query: works by default, dead when off.
  const access = await mint('seller-eg', 'EG');
  const legacy = await get(env,
    `/api/ws/chat?conversation_id=cv-1&token=${access}`);
  assert.equal(legacy.status, 503);
  const off = await get(
    { ...env, WS_LEGACY_QUERY_TOKEN: 'off' },
    `/api/ws/chat?conversation_id=cv-1&token=${access}`);
  assert.equal(off.status, 401);
  // Query token never authenticates ticket minting itself.
  const mintViaQuery = await handleRequest(new Request(
    `https://example.test/api/ws/ticket?token=${access}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'chat', conversation_id: 'cv-1' }),
    }), env);
  assert.equal(mintViaQuery.status, 401);
});

test('PBKDF2: >100k stored hash fails clean, mint stays 100k',
  async () => {
    const hash = await hashPassword('correct horse 9', 600000);
    assert.ok(hash.startsWith('pbkdf2-sha256$100000$'));
    assert.equal(await verifyPassword('correct horse 9', hash), true);
    const foreign = hash.replace('$100000$', '$600000$');
    assert.equal(await verifyPassword('correct horse 9', foreign), false);
  });
