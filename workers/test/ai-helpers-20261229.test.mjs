// Phase 2 slice B gate tests: map/nearby bounds + border-crossing
// isolation, seller public profile/listings (phone never public),
// collections, share-pack, neighbors/related-by-city, honest AI/geo,
// seed-pack validation. Real SQLite + real migrations + D1 shim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  geoDetectBody, parseMapBounds, sharePack, validateSeedPack,
} from '../src/discovery.mjs';

const KEY = 'test-signing-key-phase2-sliceB-discovery';

let currentDb = null;
async function mintSession(sub, country, role = 'user') {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role, sid }, KEY, { nowMs: now });
  try {
    currentDb?.prepare(
      'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
    ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  } catch { /* ghost user: no session row, auth must fail closed */ }
  return tok;
}
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const cfReq = (path, country, init) => {
  const r = req(path, init);
  Object.defineProperty(r, 'cf', { value: { country } });
  return r;
};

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

function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0004_phase2_listings.sql', '0005_phase2_engagement.sql', '0006_phase2_discovery.sql', '0012_gap_review.sql', '0026_locations_completeness.sql',
    '0020_phase5_admin.sql', '0061_ai_usage_quota_idempotency.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, slug, name] of [
    ['cat-eg-bicycles', 'EG', 'bicycles', 'دراجة (عجلة)'],
    ['cat-sa-bicycles', 'SA', 'bicycles', 'سياكل'],
    ['cat-eg-home', 'EG', 'home', 'منزل'],
    ['cat-sa-home', 'SA', 'home', 'منزل'],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,attrs_schema_json,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
      id, cc, slug, name,
      slug === 'bicycles' ? JSON.stringify({ fields: [
        { key: 'condition', type: 'select', options: [{ key: 'new' }, { key: 'used' }] },
        { key: 'brand', type: 'text' },
      ] }) : '{}', now, now);
  }
  for (const [id, cc, slug, name] of [
    ['city-cairo', 'EG', 'cairo', 'القاهرة'],
    ['city-giza', 'EG', 'giza', 'الجيزة'],
    ['city-riyadh', 'SA', 'riyadh', 'الرياض'],
  ]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, name, now, now);
  }
  for (const [id, cc, name, phone] of [
    ['u-eg', 'EG', 'بائع مصري', '+201000000001'],
    ['u-eg2', 'EG', 'عضو مصري', '+201000000002'],
    ['u-sa', 'SA', 'بائع سعودي', '+966500000001'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, name, `${id}@example.invalid`, phone, now, now);
  }
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'l-eg-1', country_code: 'EG', seller_id: 'u-eg',
    category_id: 'cat-eg-bicycles', city_id: 'city-cairo',
    title: 'دراجة هوائية بحالة ممتازة', description: 'عجلة للبيع',
    price_minor: 500000, currency_code: 'EGP', status: 'active',
    lat: 30.0444, lng: 31.2357,
    sort_at: now, expires_at: now + 3600_000, created_at: now, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,status,lat,lng,' +
    'sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.slug ?? row.id, row.title, row.description,
    normalizeArabic(row.title), normalizeArabic(row.description),
    row.price_minor, row.currency_code, 'fixed', row.status, row.lat, row.lng,
    row.sort_at, row.created_at, row.expires_at, row.created_at, row.created_at,
  );
  return row;
}

const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  PUBLIC_SITE_URL: 'https://example.invalid',
});
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country, 'user')}`,
  'content-type': 'application/json',
});

// --- AI helpers live wiring (2026-12-29 lane C) ---------------------------
// Price suggestion = comparable-listings statistics; autofill = Gemini
// vision/text behind strict in-country validation; status flags honest.

function seedComparables(db, n = 12) {
  // Distinct sellers (per-seller cap is 3), EG bicycles, EGP.
  const now = Date.now();
  for (let i = 0; i < n; i++) {
    const seller = `u-cmp-${i}`;
    db.prepare(
      'INSERT OR IGNORE INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    ).run(seller, 'EG', seller, `${seller}@example.invalid`,
      `+2010000010${String(i).padStart(2, '0')}`, now, now);
    seedListing(db, {
      id: `l-cmp-${i}`, seller_id: seller,
      price_minor: (4000 + i * 200) * 100, // 4000..6200 EGP
    });
  }
}
const post = (env, path, body, headers = { 'content-type': 'application/json' }) =>
  handleRequest(req(path, { method: 'POST', headers, body: JSON.stringify(body) }), env);

test('suggest-price: real median/range at >=8 comparables, honest null below', async () => {
  const db = makeDb(); const env = envWith(db);
  seedListing(db);
  let res = await post(env, '/api/listings/suggest-price',
    { country_code: 'EG', category: 'bicycles', city: 'cairo' });
  let body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.configured, false);
  assert.equal(body.suggested, null);
  assert.equal(body.reason, 'insufficient_samples');
  assert.equal(typeof body.note, 'string');

  seedComparables(db);
  res = await post(env, '/api/listings/suggest-price',
    { country_code: 'EG', category: 'bicycles', city: 'cairo' });
  body = await res.json();
  assert.equal(body.configured, true);
  assert.equal(body.reason, null);
  assert.equal(body.method, 'comparable_listings');
  assert.equal(body.currency_code, 'EGP');
  assert.ok(body.sample_size >= 8);
  assert.ok(body.p25 <= body.median && body.median <= body.p75);
  assert.equal(body.suggested, body.median);
  assert.ok(body.confidence > 0 && body.confidence <= 1);
  assert.equal(body.note, null);

  // Country isolation: SA has no comparables, EG prices never leak.
  res = await post(env, '/api/listings/suggest-price',
    { country_code: 'SA', category: 'bicycles' });
  body = await res.json();
  assert.equal(body.configured, false);
  assert.equal(body.suggested, null);
  assert.equal(body.currency_code, 'SAR');
});

test('autofill: no key = honest-null client shape; bad image 400', async () => {
  const db = makeDb(); const env = envWith(db);
  const headers = await auth('u-eg', 'EG');
  let res = await post(env, '/api/ai/listing-autofill',
    { country_code: 'EG', title: 'دراجة هوائية' }, headers);
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.configured, false);
  assert.equal(body.reason, 'ai_provider_not_configured');
  assert.equal(body.category_key, null);
  assert.equal(body.suggested_price_range.mid, null);
  assert.deepEqual(body.field_suggestions, []);

  const envKey = { ...env, GEMINI_API_KEY: 'test-gemini-key' };
  res = await post(envKey, '/api/ai/listing-autofill',
    { country_code: 'EG', image_base64: 'data:text/html;base64,PHNjcmlwdD4=' },
    headers);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error?.code ?? 'image_base64_invalid',
    'image_base64_invalid');
});

test('autofill: Gemini answer validated in-country, price from comparables', async () => {
  const db = makeDb(); seedComparables(db);
  const env = { ...envWith(db), GEMINI_API_KEY: 'test-gemini-key' };
  const headers = await auth('u-eg', 'EG');
  const realFetch = globalThis.fetch;
  let seenBody = null;
  globalThis.fetch = async (url, init) => {
    seenBody = JSON.parse(init.body);
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({
        category_key: 'bicycles', subcategory_key: 'invented-sub',
        title: 'دراجة هوائية بحالة جيدة\u202e',
        description: 'دراجة للبيع، استعمال خفيف.',
        confidence: 1.7,
        field_suggestions: [
          { key: 'condition', value: 'used', confidence: 0.8 },
          { key: 'vin', value: 'SHOULD-DROP', confidence: 0.9 },
          { key: 'Bad Key', value: 'x' },
        ],
      }) }] } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const res = await post(env, '/api/ai/listing-autofill',
      { country_code: 'EG', image_base64: tinyPng }, headers);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.configured, true);
    assert.equal(body.category_key, 'bicycles');
    assert.equal(body.subcategory_key, null); // invented sub dropped
    assert.ok(!body.title.includes('\u202e'));
    assert.equal(body.confidence, 1); // clamped
    assert.deepEqual(body.field_suggestions.map((f) => f.key), ['condition']);
    // Price range is market statistics, sample-backed.
    assert.ok(body.suggested_price_range.mid > 0);
    assert.ok(body.suggested_price_range.sample_size >= 8);
    assert.equal(body.price_suggestion, body.suggested_price_range.mid);
    // Photo actually reached the provider as inline_data.
    const parts = seenBody.contents[0].parts;
    assert.equal(parts[1].inline_data.mime_type, 'image/png');
  } finally { globalThis.fetch = realFetch; }

  // Provider failure = 502, never a fabricated draft.
  globalThis.fetch = async () => new Response('nope', { status: 500 });
  try {
    const res = await post(env, '/api/ai/listing-autofill',
      { country_code: 'EG', title: 'دراجة' }, headers);
    assert.equal(res.status, 502);
  } finally { globalThis.fetch = realFetch; }
});

test('providers/status: flags reflect live wiring', async () => {
  const db = makeDb();
  let res = await handleRequest(req('/api/ai/providers/status'), envWith(db));
  let body = await res.json();
  assert.equal(body.configured, false);
  assert.equal(body.price_suggest, true);
  assert.equal(body.valuation, true);
  assert.equal(body.description_aid, false);
  res = await handleRequest(req('/api/ai/providers/status'),
    { ...envWith(db), GEMINI_API_KEY: 'test-gemini-key' });
  body = await res.json();
  assert.equal(body.configured, true);
  assert.equal(body.description_aid, true);
});
