// Site controls end-to-end (post-765 audit): catalog / countries /
// moderation / lifecycle were saved by the admin panel and read by
// nobody in Workers — disabling a category, pausing a country,
// requiring new-seller review and masked-number config all silently
// did nothing (banner was the same class, fixed post-763/765). Also:
// unknown control keys stored arbitrary rows, a one-flag toggle PUT
// wiped every other stored feature flag, and the panel's banner key
// never purged the semi-static banner cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePhase5AdminRoute } from '../src/phase5-admin.ts';
import { handleListingsRoute, maybeAutoApprove } from '../src/listings-routes.ts';
import { handleGroupCRoute } from '../src/groupc-routes.ts';
import {
  applyCatalogOverrides, lifecycleView, moderationNeedsReview,
  validateSiteControl,
} from '../src/site-controls.mjs';
import { semiStaticInvalidationPrefixes } from '../src/public-cache.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import { normalizeArabic } from '../src/logic.mjs';

const KEY = 'test-signing-key-site-controls-suite';
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const row = stmt.get(...values.map((v) => v ?? null)); return row ? { ...row } : null; },
        async run() { const info = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(info.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('QA','قطر','Qatar','QAR','+974',1,2,?,?)", now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'admin-eg', 'EG', 'admin-eg', 'admin@eg.test', '+20100000001', 'admin', now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'cat-cars', 'EG', 'cars', 'سيارات', 'Cars', now, now);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'cat-jobs', 'EG', 'jobs', 'وظائف', 'Jobs', now, now);
  ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'cat-suv', 'EG', 'cat-cars', 'suv', 'دفع رباعي', 'SUV', now, now);
  return { db, now };
}

async function adminTok() {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub: 'admin-eg', country: 'EG', role: 'admin', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, 'admin-eg', await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  return tok;
}

function envFor(db, extra = {}) {
  return { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG', ...extra };
}
async function callAdmin(db, path, { method = 'GET', tok = null, body = null } = {}) {
  const req = new Request(`https://api.invalid${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handlePhase5AdminRoute(req, envFor(db), new URL(req.url));
  return { status: res?.status ?? null, json: res ? await res.json().catch(() => null) : null };
}
async function callListings(db, path) {
  const req = new Request(`https://api.invalid${path}`);
  const res = await handleListingsRoute(req, envFor(db), new URL(req.url));
  return { status: res?.status ?? null, json: res ? await res.json().catch(() => null) : null };
}

test('write gate validates per-key schemas and rejects unknown keys', async () => {
  const { db } = makeDb();
  const tok = await adminTok();
  // Typo'd field: was stored verbatim and did nothing.
  assert.equal((await callAdmin(db, '/api/admin/controls/catalog', {
    method: 'PUT', tok, body: { value: { disabeld: ['jobs'] } },
  })).status, 400);
  assert.equal((await callAdmin(db, '/api/admin/controls/countries', {
    method: 'PUT', tok, body: { value: { disabled: 'QA' } },
  })).status, 400);
  // renew_coins can never be configured (renew is free).
  assert.equal((await callAdmin(db, '/api/admin/controls/lifecycle', {
    method: 'PUT', tok, body: { value: { renew_coins: 5 } },
  })).status, 400);
  // Unknown control key: was an arbitrary stored row.
  assert.equal((await callAdmin(db, '/api/admin/controls/whatever', {
    method: 'PUT', tok, body: { value: { x: 1 } },
  })).status, 404);
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM admin_controls WHERE key = 'whatever'").get().n, 0);
  // Valid document stores normalized.
  const put = await callAdmin(db, '/api/admin/controls/countries', {
    method: 'PUT', tok, body: { value: { disabled: ['qa', 'QA'] } },
  });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json.value, { disabled: ['QA'] });
});

test('catalog control hides/reorders categories for its country only', async () => {
  const { db } = makeDb();
  const tok = await adminTok();
  await callAdmin(db, '/api/admin/controls/catalog', {
    method: 'PUT', tok,
    body: { value: { disabled: ['jobs', 'suv'], order: ['jobs', 'cars'], custom: [] } },
  });
  const res = await callListings(db, '/api/meta/categories?country_code=EG&view=summary');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.items.map((i) => i.key), ['cars']);
  assert.deepEqual(res.json.items[0].subcategories, []);
});

test('countries control removes paused market from meta/countries', async () => {
  const { db } = makeDb();
  const tok = await adminTok();
  await callAdmin(db, '/api/admin/controls/countries', {
    method: 'PUT', tok, body: { value: { disabled: ['QA'] } },
  });
  const res = await callListings(db, '/api/meta/countries');
  assert.equal(res.status, 200);
  const codes = res.json.items.map((i) => i.code);
  assert.ok(!codes.includes('QA') && codes.includes('EG') && codes.includes('SA'));
});

test('lifecycle control drives meta/lifecycle masked status', async () => {
  const { db } = makeDb();
  const tok = await adminTok();
  await callAdmin(db, '/api/admin/controls/lifecycle', {
    method: 'PUT', tok,
    body: { value: {
      lifetimes: { cars: 21 }, default_lifetime_days: 30, reminder_days: 2,
      masked_numbers: { enabled: true, provider: 'acme', countries: ['EG'] },
    } },
  });
  const req = new Request('https://api.invalid/api/meta/lifecycle?country_code=EG');
  const res = await handleGroupCRoute(req, envFor(db), new URL(req.url));
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.lifetimes.cars, 21);
  assert.equal(json.default_lifetime_days, 30);
  assert.equal(json.masked_numbers.enabled, true);
  assert.equal(json.masked_numbers.provider_configured, true);
  // No provider ships yet: available stays honestly false.
  assert.equal(json.masked_numbers.available, false);
  assert.equal(json.renew_free, true);
});

test('moderation control holds new seller from auto-approve', async () => {
  const { db, now } = makeDb();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'capital', 'العاصمة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    'seller-new', 'EG', 'seller-new', 's@eg.test', '+20100000009', now, now, now);
  ins('INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,title_norm,desc_norm,price_minor,currency_code,status,sort_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'lst-1', 'EG', 'seller-new', 'cat-cars', 'city-eg', 'lst-1',
    'سيارة', 'وصف كافٍ', normalizeArabic('سيارة'), 'وصف',
    100000, 'EGP', 'pending_review', now, now, now);
  const env = envFor(db, { LISTING_AUTO_APPROVE: 'on' });
  const input = { id: 'lst-1', country: 'EG', sellerId: 'seller-new',
    status: 'pending_review', riskLevel: 'low', flagsJson: null,
    contentChecked: true, ai: { status: 'clean', score: 0.05 } };
  const tok = await adminTok();
  await callAdmin(db, '/api/admin/controls/moderation', {
    method: 'PUT', tok,
    body: { value: { require_review_new_sellers: true,
      require_phone_verified: true, min_trust_score: 60 } },
  });
  assert.equal(await maybeAutoApprove(env, env.DB, input), false);
  assert.equal(db.prepare(
    "SELECT status FROM listings WHERE id = 'lst-1'").get().status,
  'pending_review');
  // Toggle off: the same clean listing auto-approves again.
  await callAdmin(db, '/api/admin/controls/moderation', {
    method: 'PUT', tok,
    body: { value: { require_review_new_sellers: false,
      require_phone_verified: true, min_trust_score: 60 } },
  });
  assert.equal(await maybeAutoApprove(env, env.DB, input), true);
});

test('one-flag toggle merges instead of wiping stored flags', async () => {
  const { db } = makeDb();
  const tok = await adminTok();
  await callAdmin(db, '/api/admin/feature-flags', {
    method: 'PUT', tok, body: { flags: { auctions: false } },
  });
  const res = await callAdmin(db, '/api/admin/feature-flags', {
    method: 'PUT', tok, body: { flags: { voice_search: false } },
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.feature_flags.auctions, false);
  assert.equal(res.json.flags.voice_search, false);
});

test('panel banner/catalog/countries/lifecycle saves purge semi-static', () => {
  assert.deepEqual(
    semiStaticInvalidationPrefixes('PUT', '/api/admin/controls/banner'),
    ['d1cache:v1:/api/site/banner']);
  assert.deepEqual(
    semiStaticInvalidationPrefixes('PUT', '/api/admin/controls/catalog'),
    ['d1cache:v1:/api/meta/categories']);
  assert.deepEqual(
    semiStaticInvalidationPrefixes('PUT', '/api/admin/controls/countries'),
    ['d1cache:v1:/api/meta/countries']);
  assert.deepEqual(
    semiStaticInvalidationPrefixes('PUT', '/api/admin/controls/lifecycle'),
    ['d1cache:v1:/api/meta/lifecycle']);
});

test('pure decisions: catalog order/custom, moderation, lifecycle', () => {
  const roots = [
    { key: 'cars', slug: 'cars', subcategories: [{ key: 'suv', slug: 'suv' }] },
    { key: 'jobs', slug: 'jobs', subcategories: [] },
  ];
  const out = applyCatalogOverrides(roots, {
    disabled: [], order: ['jobs'],
    custom: [{ key: 'boats', name_ar: 'قوارب', name_en: 'Boats', icon: 'Ship' }],
  });
  assert.deepEqual(out.map((n) => n.key), ['jobs', 'cars', 'boats']);
  assert.equal(validateSiteControl('moderation', { min_trust_score: 101 }), null);
  const now = Date.now();
  const settings = { require_review_new_sellers: true,
    require_phone_verified: true, min_trust_score: 60 };
  assert.equal(moderationNeedsReview(settings,
    { created_at: now, approved_listings_count: 5, phone_verified: true, trust_score: 90 }, now), true);
  assert.equal(moderationNeedsReview(settings,
    { created_at: now - 30 * 86_400_000, approved_listings_count: 5, phone_verified: true, trust_score: 90 }, now), false);
  assert.equal(moderationNeedsReview(settings,
    { created_at: now - 30 * 86_400_000, approved_listings_count: 5, phone_verified: true, trust_score: 10 }, now), true);
  assert.equal(lifecycleView(null, 'EG').masked_numbers.enabled, false);
});

test('create gate refuses paused country and disabled category', async () => {
  const { db, now } = makeDb();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins('INSERT INTO categories (id,country_code,slug,name_ar,name_en,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'cat-furn', 'EG', 'furniture', 'أثاث', 'Furniture', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
    'region-eg', 'EG', 'region', 'المنطقة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-eg', 'EG', 'region-eg', 'capital', 'العاصمة', now, now);
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'seller-eg', 'EG', 'seller-eg', 'seller@eg.test', '+20100000002', now, now);
  const sid = crypto.randomUUID();
  const tok = await signSessionJwt(
    { sub: 'seller-eg', country: 'EG', role: 'user', sid }, KEY, { nowMs: now });
  ins('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    sid, 'seller-eg', await sha256Hex(tok), await sha256Hex(tok + ':r'),
    now, now, now + 86_400_000);
  const create = async () => {
    const req = new Request('https://api.invalid/api/listings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
      body: JSON.stringify({
        title: 'كنبة جلد للبيع', description: 'كنبة نظيفة بحالة ممتازة',
        category_id: 'cat-furn', city_id: 'city-eg', price_minor: 500000,
        attrs: {},
      }),
    });
    const res = await handleListingsRoute(req, envFor(db), new URL(req.url));
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const admin = await adminTok();
  await callAdmin(db, '/api/admin/controls/catalog', {
    method: 'PUT', tok: admin,
    body: { value: { disabled: ['furniture'], order: [], custom: [] } },
  });
  const disabledRes = await create();
  assert.equal(disabledRes.status, 422);
  assert.equal(disabledRes.json.code ?? disabledRes.json.error, 'category_disabled');
  await callAdmin(db, '/api/admin/controls/catalog', {
    method: 'PUT', tok: admin,
    body: { value: { disabled: [], order: [], custom: [] } },
  });
  await callAdmin(db, '/api/admin/controls/countries', {
    method: 'PUT', tok: admin, body: { value: { disabled: ['EG'] } },
  });
  const pausedRes = await create();
  assert.equal(pausedRes.status, 403);
  assert.equal(pausedRes.json.code ?? pausedRes.json.error, 'country_paused');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM listings').get().n, 0);
});
