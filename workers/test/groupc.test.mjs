// Phase 2 group C gate tests: seller auto-reply/bulk/dashboard/
// scheduled-renew/showcase/trade-ins/analytics, response-time, AI
// helpers, meta catalogs, locations, search, unit groups, car report,
// short videos, delete answer. Real SQLite + real migrations (incl.
// 0011) + D1 shim; routes called directly and through index.ts wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { handleGroupCRoute } from '../src/groupc-routes.ts';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  bulkPreview,
  catalogPayload,
  dailySeries,
  firstResponseMinutes,
  parseBulkFeed,
  parseMultiLocations,
  priceBadge,
  renderAutoReply,
  responseTimeSummary,
  validateImageSearchInput,
  validateSchedule,
} from '../src/groupc.mjs';

const KEY = 'test-signing-key-phase2-groupc-groupc';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const call = (db, path, init) =>
  handleGroupCRoute(req(path, init), envWith(db), new URL(`https://api.invalid${path}`));

function d1Shim(db) {
  const wrapStmt = (sql) => {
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
      _sql: sql,
      _values: values,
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
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
  };
}
const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  R2_PUBLIC_BASE_URL: 'https://media.example.com',
});
// Real sessions only (#337): phase-2 routes require a sid claim backed
// by a live, unrevoked sessions row — sid-less tokens are rejected.
// Harness tokens therefore insert the row, exactly like login does;
// ghost users (no users row) fail closed with no session row.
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
const auth = async (sub, country) => ({
  authorization: `Bearer ${await mintSession(sub, country)}`,
  'content-type': 'application/json',
});
const jsonInit = (headers, body, method = 'POST') => ({
  method, headers, body: JSON.stringify(body),
});

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0003_apple_native_replay.sql', '0004_phase2_listings.sql',
    '0005_phase2_engagement.sql', '0006_phase2_discovery.sql',
    '0007_phase2_social.sql', '0008_phase2_jobs.sql',
    '0009_phase2_groupa.sql', '0010_phase2_groupb.sql',
    '0011_phase2_groupc.sql', '0012_gap_review.sql', '0026_locations_completeness.sql',
    '0018_phase5_coins.sql', '0031_boost_rank_scale.sql',
    '0051_referral_coins.sql', '0015_phase4_offers_viewings_deals.sql',
    '0064_s19_reels_map.sql', '0070_phase3_review_car_share_expiry.sql',
  ]) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const [id, cc, parent, slug, nameAr] of [
    ['cat-eg-cars', 'EG', null, 'cars', 'سيارات'],
    ['cat-eg-phones', 'EG', null, 'phones', 'موبايلات'],
    ['cat-eg-re', 'EG', null, 'realestate', 'عقارات'],
    ['cat-sa-cars', 'SA', null, 'cars', 'سيارات'],
    ['cat-sa-re', 'SA', null, 'realestate', 'عقارات'],
  ]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      id, cc, parent, slug, nameAr, now, now);
  }
  for (const [id, cc, parent, level, slug, nameAr, nameEn, lat, lng] of [
    ['eg-cairo-gov', 'EG', null, 'adm1', 'cairo-gov', 'القاهرة', 'Cairo Governorate', null, null],
    ['city-cairo', 'EG', 'eg-cairo-gov', 'adm2', 'cairo', 'مدينة القاهرة', 'Cairo', 30.0444, 31.2357],
    ['dist-nasr', 'EG', 'city-cairo', 'adm3', 'nasr-city', 'مدينة نصر', 'Nasr City', 30.0511, 31.3656],
    ['city-giza', 'EG', null, 'adm2', 'giza', 'الجيزة', 'Giza', 30.0131, 31.2089],
    ['sa-central', 'SA', null, 'adm1', 'central', 'المنطقة الوسطى', 'Central Region', null, null],
    ['city-riyadh', 'SA', 'sa-central', 'adm2', 'riyadh', 'الرياض', 'Riyadh', 24.7136, 46.6753],
  ]) {
    ins('INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,name_en,lat,lng,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, cc, parent, level, slug, nameAr, nameEn, lat, lng, now, now);
  }
  const users = [
    ['seller-eg', 'EG', 'بائع مصري', now], ['buyer-eg', 'EG', 'مشتري مصري', null],
    ['buyer-eg2', 'EG', 'مشتري ثان', null], ['seller-sa', 'SA', 'بائع سعودي', now],
    ['buyer-sa', 'SA', 'مشتري سعودي', null],
  ];
  users.forEach(([id, cc, name, verified], i) => {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, name, `${id}@example.invalid`, `+20100000020${i}`, verified, now, now);
  });
  currentDb = db;
  return db;
}

function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'lst-eg-1', country_code: 'EG', seller_id: 'seller-eg',
    category_id: 'cat-eg-cars', city_id: 'city-cairo',
    title: 'هيونداي النترا 2020', description: 'سيارة بحالة ممتازة صيانة دورية',
    price_minor: 50000000, currency_code: 'EGP', status: 'active',
    attrs: { brand: 'Hyundai', model: 'Elantra' },
    expires_at: now + 86400_000, created_at: now, ...over,
  };
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,' +
    'description,title_norm,desc_norm,price_minor,currency_code,price_type,status,' +
    'attrs_json,sort_at,published_at,expires_at,created_at,updated_at,bulk_external_id) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.id, row.title, row.description, normalizeArabic(row.title),
    normalizeArabic(row.description), row.price_minor, row.currency_code,
    row.price_type ?? 'fixed', row.status, JSON.stringify(row.attrs),
    row.created_at, row.created_at, row.expires_at, row.created_at,
    row.created_at, row.bulk_external_id ?? null,
  );
  return row;
}

// --- pure logic ---------------------------------------------------------------
test('pure: auto-reply render, bulk parse/preview, schedule, series', () => {
  assert.equal(
    renderAutoReply('أهلًا، {title} بسعر {price} في {city} {unknown}',
      { title: 'كامري', price: 50000, city: 'الرياض' }),
    'أهلًا، كامري بسعر 50000 في الرياض',
  );
  const csv = parseBulkFeed({
    csv_text: 'external_id,title,description,price,category,city\n' +
      'a1,"سيارة, نظيفة","وصف كافٍ هنا",1000,cars,cairo\n',
  });
  assert.equal(csv.rows[0].title, 'سيارة, نظيفة');
  const xml = parseBulkFeed({
    xml_text: '<feed><listing><external_id>x1</external_id><title>هاتف</title>' +
      '<images><image>https://example.com/a.jpg</image></images></listing></feed>',
  });
  assert.deepEqual(xml.rows[0].images, ['https://example.com/a.jpg']);
  assert.equal(parseBulkFeed({ xml_text: '<!DOCTYPE x><feed/>' }).error, 'xml_invalid');
  assert.equal(parseBulkFeed({ rows: [], csv_text: 'a' }).error, 'feed_source_invalid');
  const preview = bulkPreview([
    { external_id: 'a', title: 'عنوان كافٍ', description: 'وصف كافٍ', category: 'cars' },
    { external_id: 'a', title: 'عنوان كافٍ', description: 'وصف كافٍ', category: 'cars' },
    { title: 'x' },
  ]);
  assert.equal(preview.valid, 1);
  assert.deepEqual(preview.duplicate_external_ids, ['a']);
  assert.ok(preview.rows[2].errors.includes('external_id_required'));
  assert.equal(parseMultiLocations('cairo, giza, cairo').places.length, 2);
  assert.equal(validateSchedule('2020-01-01T00:00:00Z').error, 'run_at_not_future');
  assert.equal(validateSchedule('not-a-date').error, 'run_at_invalid');
  const series = dailySeries(
    [{ kind: 'views', count: 3, created_at: Date.now() }], 7,
  );
  assert.equal(series.length, 7);
  assert.equal(series[6].views, 3);
});

test('pure: response-time + price badge are sample-gated', () => {
  const participants = new Map([['c1', ['seller', 'buyer']]]);
  const samples = firstResponseMinutes([
    { conversation_id: 'c1', sender_id: 'buyer', created_at: 0 },
    { conversation_id: 'c1', sender_id: 'seller', created_at: 30 * 60000 },
  ], 'seller', participants);
  assert.deepEqual(samples, [30]);
  assert.equal(responseTimeSummary([10, 20]), null);
  assert.equal(responseTimeSummary([10, 20, 30]).bucket, 'within_hour');
  assert.equal(priceBadge(100, [200, 300]).badge, null);
  assert.equal(priceBadge(100, [200, 300, 400, 500]).badge, 'deal');
  assert.equal(catalogPayload('cars', { brand: 'Toyota', country: 'EG' }).kind, 'models');
  assert.equal(catalogPayload('nope', { country: 'EG' }), null);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(200),
  ]).toString('base64');
  assert.equal(validateImageSearchInput({ image_base64: png }).value.mime, 'image/png');
  assert.equal(validateImageSearchInput({ image_base64: 'aGVsbG8=' }).error, 'image_invalid');
});

// --- seller surfaces ------------------------------------------------------------
test('auto-reply: guest 401, put/get/preview, foreign country 409, malformed 400', async () => {
  const db = makeDb();
  seedListing(db);
  let res = await call(db, '/api/seller/auto-reply');
  assert.equal(res.status, 401);
  const headers = await auth('seller-eg', 'EG');
  res = await call(db, '/api/seller/auto-reply', jsonInit(headers,
    { enabled: true, template: 'أهلًا بك، {title} متاح' }, 'PUT'));
  assert.equal(res.status, 200);
  res = await call(db, '/api/seller/auto-reply', { headers });
  const body = await res.json();
  assert.equal(body.enabled, true);
  assert.equal(body.country_code, 'EG');
  res = await call(db, '/api/seller/auto-reply/preview',
    jsonInit(headers, { template: 'سعر {title} هو {price}', listing_id: 'lst-eg-1' }));
  assert.match((await res.json()).preview, /هيونداي/);
  res = await call(db, '/api/seller/auto-reply', jsonInit(headers,
    { enabled: true, template: 'نص كافٍ هنا', country_code: 'SA' }, 'PUT'));
  assert.equal(res.status, 409);
  res = await call(db, '/api/seller/auto-reply', jsonInit(headers,
    { enabled: 'yes', template: 'نص' }, 'PUT'));
  assert.equal(res.status, 400);
});

test('bulk import: preview per-row errors, commit create/update/delete, isolation', async () => {
  const db = makeDb();
  const headers = await auth('seller-eg', 'EG');
  const rows = [
    { external_id: 'd1', title: 'كيا سيراتو 2019', description: 'وصف كامل للسيارة', price: 450000, category: 'cars', city: 'cairo' },
    { external_id: '', title: 'x', description: 'y', category: 'cars', city: 'cairo' },
    { external_id: 'd2', title: 'سيارة سعودية', description: 'وصف كامل هنا', price: 10, category: 'cars', city: 'riyadh' },
  ];
  let res = await call(db, '/api/seller/bulk-import/preview',
    jsonInit(headers, { rows }));
  let body = await res.json();
  assert.equal(body.valid, 1);
  assert.equal(body.invalid, 2);
  assert.ok(body.rows[2].errors.includes('city_not_in_country'));
  // Preview writes nothing.
  assert.equal(db.prepare('SELECT COUNT(*) n FROM listings').get().n, 0);

  res = await call(db, '/api/seller/bulk-import/commit', jsonInit(headers, { rows }));
  body = await res.json();
  assert.equal(body.created, 1);
  assert.equal(body.rejected, 2);
  const created = db.prepare(
    "SELECT status, country_code, price_minor FROM listings WHERE bulk_external_id = 'd1'",
  ).get();
  assert.equal(created.status, 'pending_review');
  assert.equal(created.country_code, 'EG');
  assert.equal(created.price_minor, 45000000);

  // Update then delete the same external id.
  res = await call(db, '/api/seller/bulk-import/commit', jsonInit(headers, {
    rows: [{ external_id: 'd1', title: 'كيا سيراتو محدثة', description: 'وصف محدث كامل', price: 440000, category: 'cars', city: 'giza' }],
  }));
  assert.equal((await res.json()).updated, 1);
  res = await call(db, '/api/seller/bulk-import/commit', jsonInit(headers, {
    rows: [{ external_id: 'd1', action: 'delete' }],
  }));
  assert.equal((await res.json()).deleted, 1);
  // Bounded + malformed.
  res = await call(db, '/api/seller/bulk-import/preview', jsonInit(headers, {
    rows: Array.from({ length: 201 }, (_, i) => ({ external_id: `x${i}` })),
  }));
  assert.equal(res.status, 400);
  res = await call(db, '/api/seller/bulk-import/commit',
    jsonInit(headers, { rows: [] }, 'POST'));
  assert.equal(res.status, 200);
  res = await call(db, '/api/seller/bulk-import/commit', jsonInit({}, { rows: [] }));
  assert.equal(res.status, 401);
});

test('dashboard + analytics + trade-ins: own data only', async () => {
  const db = makeDb();
  seedListing(db);
  seedListing(db, {
    id: 'lst-sa-1', country_code: 'SA', seller_id: 'seller-sa',
    category_id: 'cat-sa-cars', city_id: 'city-riyadh', currency_code: 'SAR',
  });
  const now = Date.now();
  db.prepare(
    'INSERT INTO seller_events (id,country_code,seller_id,listing_id,kind,count,created_at) VALUES (?,?,?,?,?,?,?)',
  ).run('ev1', 'EG', 'seller-eg', 'lst-eg-1', 'impressions', 10, now);
  db.prepare(
    'INSERT INTO seller_events (id,country_code,seller_id,listing_id,kind,count,created_at) VALUES (?,?,?,?,?,?,?)',
  ).run('ev2', 'SA', 'seller-sa', 'lst-sa-1', 'impressions', 99, now);
  db.prepare(
    'INSERT INTO trade_ins (id,country_code,listing_id,seller_id,buyer_id,trade_in_title,listing_price_minor,trade_in_value_minor,estimated_difference_minor,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run('ti1', 'EG', 'lst-eg-1', 'seller-eg', 'buyer-eg', 'سيارة قديمة', 15000000, 10000000, 5000000, now, now);

  const headers = await auth('seller-eg', 'EG');
  let res = await call(db, '/api/seller/dashboard', { headers });
  let body = await res.json();
  assert.equal(body.listings.total, 1);
  assert.equal(body.listings.active, 1);
  assert.equal(body.country_code, 'EG');
  res = await call(db, '/api/seller/analytics?days=7', { headers });
  body = await res.json();
  assert.equal(body.totals.impressions, 10);
  assert.equal(body.series.length, 7);
  assert.equal(body.active_listings, 1);
  res = await call(db, '/api/seller/analytics?days=abc', { headers });
  assert.equal(res.status, 400);
  res = await call(db, '/api/seller/trade-ins', { headers });
  body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].trade_in_title, 'سيارة قديمة');
  res = await call(db, '/api/seller/dashboard');
  assert.equal(res.status, 401);
});

test('scheduled-renew free + idempotent; showcase removed (410)', async () => {
  const db = makeDb();
  seedListing(db);
  const headers = await auth('seller-eg', 'EG');
  const runAt = new Date(Date.now() + 86400_000).toISOString();
  let res = await call(db, '/api/seller/scheduled-renew',
    jsonInit(headers, { listing_id: 'lst-eg-1', run_at: runAt }));
  let body = await res.json();
  assert.equal(res.status, 200);
  assert.equal('charged_coins' in body, false);
  res = await call(db, '/api/seller/scheduled-renew',
    jsonInit(headers, { listing_id: 'lst-eg-1', run_at: runAt }));
  assert.equal((await res.json()).duplicate, true);
  res = await call(db, '/api/seller/scheduled-renew',
    jsonInit(headers, { listing_id: 'lst-eg-1', run_at: '2020-01-01T00:00:00Z' }));
  assert.equal(res.status, 400);

  // S06: showcase is removed for everyone, rich or poor — 410, and
  // a legacy balance is never debited.
  const now = Date.now();
  db.prepare(
    'INSERT INTO coins_ledger (id,user_id,country_code,delta,balance_after,reason,idempotency_key,created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run('c1', 'seller-eg', 'EG', 500, 500, 'welcome_bonus', 'welcome-seller-eg', now);
  for (const headers2 of [headers, await auth('buyer-eg', 'EG')]) {
    res = await call(db, '/api/seller/showcase', jsonInit(headers2, {
      listing_ids: ['lst-eg-1'], idempotency_key: 'showcase-key-1',
    }));
    assert.equal(res.status, 410);
    assert.equal((await res.json()).code, 'feature_removed');
  }
  assert.equal(db.prepare(
    'SELECT COALESCE(SUM(delta),0) AS b FROM coins_ledger WHERE user_id = ?',
  ).get('seller-eg').b, 500, 'legacy balance frozen');
});

test('response-time: median from real chats, foreign seller 404, thin samples null', async () => {
  const db = makeDb();
  const now = Date.now();
  for (let i = 0; i < 3; i++) {
    const convoId = `conv-${i}`;
    db.prepare(
      'INSERT INTO conversations (id,country_code,listing_id,kind,last_seq,last_message_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(convoId, 'EG', null, 'direct', 2, now, now, now);
    for (const [userId, role] of [['seller-eg', 'seller'], ['buyer-eg', 'buyer']]) {
      db.prepare(
        'INSERT INTO conversation_participants (conversation_id,user_id,role,joined_at) VALUES (?,?,?,?)',
      ).run(convoId, userId, role, now);
    }
    const t0 = now - (i + 2) * 86400_000;
    db.prepare(
      'INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(`m-${i}-a`, convoId, 'EG', 'buyer-eg', `client-msg-${i}-a`, 1, 'text', 'متاح؟', t0);
    db.prepare(
      'INSERT INTO messages (id,conversation_id,country_code,sender_id,client_msg_id,seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(`m-${i}-b`, convoId, 'EG', 'seller-eg', `client-msg-${i}-b`, 2, 'text', 'نعم', t0 + 30 * 60000);
  }
  let res = await call(db, '/api/sellers/seller-eg/response-time?country_code=EG');
  let body = await res.json();
  assert.equal(body.median_minutes, 30);
  assert.equal(body.bucket, 'within_hour');
  res = await call(db, '/api/sellers/seller-eg/response-time?country_code=SA');
  assert.equal(res.status, 404);
  res = await call(db, '/api/sellers/buyer-eg/response-time?country_code=EG');
  body = await res.json();
  assert.equal(body.median_minutes, null);
  assert.equal(body.reason, 'insufficient_samples');
});

// --- AI + meta ------------------------------------------------------------------
test('AI: price-badge deterministic, provider-absent 501s, suggest-category local', async () => {
  const db = makeDb();
  seedListing(db);
  for (let i = 0; i < 4; i++) {
    seedListing(db, {
      id: `lst-eg-c${i}`, seller_id: 'buyer-eg',
      price_minor: 60000000 + i * 1000000,
    });
  }
  let res = await call(db, '/api/ai/price-badge/lst-eg-1?country_code=EG');
  let body = await res.json();
  assert.equal(body.badge, 'deal');
  assert.equal(body.samples, 4);
  res = await call(db, '/api/ai/price-badge/lst-eg-1?country_code=SA');
  assert.equal((await res.json()).badge, null);

  res = await call(db, '/api/ai/translate', jsonInit({}, { text: 'مرحبا', target_lang: 'en' }));
  assert.equal(res.status, 401);
  const headers = await auth('buyer-eg', 'EG');
  res = await call(db, '/api/ai/translate',
    jsonInit(headers, { text: 'مرحبا', target_lang: 'en' }));
  assert.equal(res.status, 501);
  assert.equal((await res.json()).code, 'provider_not_configured');
  res = await call(db, '/api/ai/translate',
    jsonInit(headers, { text: 'مرحبا', target_lang: 'xx' }));
  assert.equal(res.status, 400);
  res = await call(db, '/api/ai/image-search',
    jsonInit(headers, { image_base64: 'not-base64!!' }));
  assert.equal(res.status, 400);
  const form = new FormData();
  form.append('audio', new Blob(['fake-audio'], { type: 'audio/m4a' }), 'a.m4a');
  res = await call(db, '/api/ai/transcribe', {
    method: 'POST',
    headers: { authorization: headers.authorization },
    body: form,
  });
  assert.equal(res.status, 501);
  res = await call(db, '/api/ai/transcribe', {
    method: 'POST',
    headers: { authorization: headers.authorization },
    body: new FormData(),
  });
  assert.equal(res.status, 400);

  res = await call(db, '/api/ai/suggest-category',
    jsonInit(headers, { title: 'هيونداي النترا سيارات للبيع' }));
  body = await res.json();
  assert.equal(body.category, 'cars');
  assert.ok(body.confidence > 0);
  res = await call(db, '/api/ai/suggest-category',
    jsonInit(headers, { title: 'شيء غامض تماما' }));
  body = await res.json();
  assert.equal(body.category, '');
  assert.equal(body.confidence, null);
});

test('meta: catalogs, car/phone cascade, lifecycle, legacy map, malformed', async () => {
  const db = makeDb();
  let res = await call(db, '/api/meta/car-models?brand=Toyota&country_code=EG');
  let body = await res.json();
  assert.ok(body.models.includes('Camry'));
  res = await call(db, '/api/meta/car-trims?brand=Toyota&model=Camry&country_code=EG');
  assert.ok((await res.json()).trims.includes('LE'));
  res = await call(db, '/api/meta/phone-models?brand=Apple&country_code=EG');
  assert.ok((await res.json()).models.some((m) => m.includes('iPhone')));
  res = await call(db, '/api/meta/phone-variants?brand=Apple&model=iPhone%2015&country_code=EG');
  body = await res.json();
  assert.ok(body.storage.length > 0);
  res = await call(db, '/api/meta/catalog/cars?brand=Toyota&model=Camry&country_code=SA');
  body = await res.json();
  assert.equal(body.kind, 'trims');
  assert.equal(body.country_code, 'SA');
  res = await call(db, '/api/meta/catalog/appliance_types?country_code=EG');
  body = await res.json();
  assert.ok(body.entries.length > 0);
  res = await call(db, '/api/meta/catalog/unknown_catalog?country_code=EG');
  assert.equal(res.status, 404);
  res = await call(db, '/api/meta/car-models?country_code=EG');
  assert.equal(res.status, 400);
  res = await call(db, '/api/meta/lifecycle?country_code=EG');
  body = await res.json();
  assert.equal(body.renew_free, true);
  assert.equal('renew_coins' in body, false);
  assert.equal(body.masked_numbers.available, false);
  res = await call(db, '/api/meta/lifecycle?country_code=XX');
  assert.equal(res.status, 400);
  res = await call(db, '/api/meta/taxonomy-legacy-map?country_code=EG');
  body = await res.json();
  assert.equal(body.category_migration.pets, 'livestock');
});

// --- locations + search ------------------------------------------------------------
test('locations: get/path/locate/detect, foreign 404, malformed coords 400', async () => {
  const db = makeDb();
  let res = await call(db, '/api/locations/get/city-cairo?country=EG');
  let body = await res.json();
  assert.equal(body.name_ar, 'مدينة القاهرة');
  assert.deepEqual(body.path_ids, ['eg-cairo-gov', 'city-cairo']);
  res = await call(db, '/api/locations/get/city-cairo?country=SA');
  assert.equal(res.status, 404);
  res = await call(db, '/api/locations/path/dist-nasr?country=EG');
  body = await res.json();
  assert.equal(body.length, 3);
  assert.equal(body[0].id, 'eg-cairo-gov');
  res = await call(db, '/api/locations/locate?lat=30.05&lng=31.36&country=EG');
  body = await res.json();
  assert.equal(body.matched_id, 'dist-nasr');
  assert.equal(body.country, 'EG');
  res = await call(db, '/api/locations/locate?lat=0&lng=0&country=EG');
  assert.equal(res.status, 404);
  res = await call(db, '/api/locations/locate?lat=999&lng=0&country=EG');
  assert.equal(res.status, 400);
  const cfReq = req('/api/locations/detect-country');
  Object.defineProperty(cfReq, 'cf', { value: { country: 'SA' } });
  res = await handleGroupCRoute(cfReq, envWith(db), new URL(cfReq.url));
  body = await res.json();
  assert.equal(body.country, 'SA');
  assert.equal(body.ip, null);
  // Same contract as /api/geo/detect-country: one detect shape.
  assert.equal(body.detected, true);
  assert.equal(body.raw_country, 'SA');
  assert.equal(body.source, 'cloudflare_cf');
  // Unsupported cf country -> null (client falls through), and a
  // spoofed cf-ipcountry header is never trusted over request.cf.
  const frReq = req('/api/locations/detect-country', { headers: { 'cf-ipcountry': 'EG' } });
  Object.defineProperty(frReq, 'cf', { value: { country: 'FR' } });
  res = await handleGroupCRoute(frReq, envWith(db), new URL(frReq.url));
  body = await res.json();
  assert.equal(body.country, null);
  const noCfReq = req('/api/locations/detect-country', { headers: { 'cf-ipcountry': 'EG' } });
  res = await handleGroupCRoute(noCfReq, envWith(db), new URL(noCfReq.url));
  assert.equal((await res.json()).country, null);
});

test('search: empty records + suggests, multi-location isolated, log dedupe + PII', async () => {
  const db = makeDb();
  seedListing(db);
  seedListing(db, { id: 'lst-eg-dist', city_id: 'dist-nasr', title: 'عربية للبيع' });
  seedListing(db, {
    id: 'lst-sa-1', country_code: 'SA', seller_id: 'seller-sa',
    category_id: 'cat-sa-cars', city_id: 'city-riyadh', currency_code: 'SAR',
  });
  const headers = await auth('buyer-eg', 'EG');
  let res = await call(db, '/api/search/empty',
    jsonInit(headers, { term: 'عربيه', result_count: 0 }));
  let body = await res.json();
  assert.equal(body.recorded_for_review, true);
  assert.ok(body.suggestions.length > 0);
  res = await call(db, '/api/search/empty',
    jsonInit({}, { term: 'عربيه', result_count: 0 }));
  assert.equal(res.status, 401);

  // City place expands to its districts, SA listing never appears.
  res = await call(db, '/api/search/multi-location?locations=cairo&country_code=EG');
  body = await res.json();
  assert.equal(body.total, 2);
  assert.ok(body.items.every((i) => i.country_code === 'EG'));
  res = await call(db, '/api/search/multi-location?locations=riyadh&country_code=EG');
  assert.equal(res.status, 400);
  res = await call(db, '/api/search/multi-location?country_code=EG');
  assert.equal(res.status, 400);

  res = await call(db, '/api/search/log',
    jsonInit(headers, { query: 'النترا', results: 3 }));
  assert.equal(res.status, 200);
  res = await call(db, '/api/search/log',
    jsonInit(headers, { query: 'النترا', results: 3 }));
  assert.equal(res.status, 200);
  const term = db.prepare(
    "SELECT hit_count FROM search_terms WHERE country_code = 'EG'",
  ).get();
  assert.equal(term.hit_count, 1); // one vote per identity per day
  res = await call(db, '/api/search/log',
    jsonInit(headers, { query: '01001234567', results: 0 }));
  assert.equal(res.status, 200);
  assert.equal(
    db.prepare('SELECT COUNT(*) n FROM search_terms').get().n, 1,
  ); // PII never aggregates
  res = await call(db, '/api/search/log',
    jsonInit(headers, { query: 'النترا', country_code: 'SA' }));
  body = await res.json();
  assert.equal(body.skipped, true);
  res = await call(db, '/api/search/log', jsonInit(headers, { query: '' }));
  assert.equal(res.status, 400);
});

// --- unit groups / car report / short videos / delete answer ---------------------
test('unit-groups, car report token gate, short-videos cursor, delete answer', async () => {
  const db = makeDb();
  const now = Date.now();
  for (const [id, seller] of [['re-1', 'seller-eg'], ['re-2', 'buyer-eg']]) {
    seedListing(db, {
      id, seller_id: seller, category_id: 'cat-eg-re',
      title: 'شقة ثلاث غرف للبيع', price_minor: 300000000,
      attrs: { rooms: 3, area_m2: 125, commission_pct: 2 },
    });
  }
  seedListing(db, {
    id: 're-sa', country_code: 'SA', seller_id: 'seller-sa',
    category_id: 'cat-sa-re', city_id: 'city-riyadh', currency_code: 'SAR',
    title: 'شقة ثلاث غرف للبيع', attrs: { rooms: 3, area_m2: 125 },
  });
  const headers = await auth('buyer-eg', 'EG');
  let res = await call(db, '/api/real-estate/unit-groups?city=cairo', { headers });
  let body = await res.json();
  assert.equal(body.groups.length, 1);
  assert.equal(body.groups[0].count, 2);
  res = await call(db, '/api/real-estate/unit-groups?city=riyadh', { headers });
  assert.equal(res.status, 400);

  const token = 'share-token-secret-1';
  const tokenHash = createHash('sha256').update(token).digest('hex');
  db.prepare(
    'INSERT INTO user_cars (id,user_id,country_code,brand,model,year,mileage_km,share_enabled,share_token_hash,share_expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run('car-1', 'seller-eg', 'EG', 'Toyota', 'Camry', 2022, 81000, 1, tokenHash, now + 86400000, now, now);
  db.prepare(
    'INSERT INTO user_car_records (id,car_id,country_code,user_id,kind,title,record_date,mileage_km,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run('rec-1', 'car-1', 'EG', 'seller-eg', 'service', 'تغيير زيت', '2026-12-01', 81000, now);
  res = await call(db, `/api/cars/car-1/report?token=${token}&country_code=EG`);
  body = await res.json();
  assert.equal(body.brand, 'Toyota');
  assert.equal(body.summary.service_records_count, 1);
  assert.equal(body.owner_reported, true);
  res = await call(db, '/api/cars/car-1/report?token=wrong&country_code=EG');
  assert.equal(res.status, 404);
  res = await call(db, `/api/cars/car-1/report?token=${token}&country_code=SA`);
  assert.equal(res.status, 404);
  // U-099: expired share link is a dead link even with the right token.
  db.prepare('UPDATE user_cars SET share_expires_at = ? WHERE id = ?').run(now - 1000, 'car-1');
  res = await call(db, `/api/cars/car-1/report?token=${token}&country_code=EG`);
  assert.equal(res.status, 404);

  seedListing(db, {
    id: 'vid-1', title: 'فيديو قصير للسيارة',
    attrs: { short_video: { enabled: true } }, created_at: now - 1000,
  });
  seedListing(db, {
    id: 'vid-2', title: 'فيديو قصير ثانٍ',
    attrs: { short_video: { enabled: true } }, created_at: now - 2000,
  });
  for (const id of ['vid-1', 'vid-2']) {
    db.prepare(
      'INSERT INTO media_assets (id,country_code,owner_id,listing_id,kind,r2_key,mime_type,size_bytes,duration_ms,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    ).run(`media-${id}`, 'EG', 'seller-eg', id, 'video',
      `eg/media/listing/seller-eg/media-${id}-main.mp4`,
      'video/mp4', 1000, 30000, 'ready', now);
  }
  res = await call(db, '/api/listings/short-videos?country_code=EG&limit=1');
  body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].id, 'vid-1');
  // S19 playable contract: real URL, not just media_id.
  assert.deepEqual(body.items[0].videos,
    ['https://media.example.com/eg/media/listing/seller-eg/media-vid-1-main.mp4']);
  assert.equal(body.items[0].video_url, body.items[0].videos[0]);
  assert.equal(body.items[0].video.url, body.items[0].videos[0]);
  assert.equal(body.max_duration_ms, 60000);
  assert.ok(body.next_cursor);
  assert.equal(body.total, null);
  res = await call(db,
    `/api/listings/short-videos?country_code=EG&limit=1&cursor=${body.next_cursor}`);
  body = await res.json();
  assert.equal(body.items[0].id, 'vid-2');
  res = await call(db, '/api/listings/short-videos?country_code=EG&cursor=garbage');
  assert.equal(res.status, 400);
  res = await call(db, '/api/listings/short-videos?country_code=SA');
  assert.equal((await res.json()).total, 0);

  seedListing(db, { id: 'q-lst' });
  db.prepare(
    'INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,answer,answered_at,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('q-1', 'q-lst', 'EG', 'buyer-eg', 'هل متاح؟', 'نعم متاح', now, 'visible', now, now);
  const sellerHeaders = await auth('seller-eg', 'EG');
  res = await call(db, '/api/listing-questions/q-1/answer',
    { method: 'DELETE', headers: buyerHeadersUnused(headers) });
  assert.equal(res.status, 404); // asker cannot delete seller answer
  res = await call(db, '/api/listing-questions/q-1/answer',
    { method: 'DELETE', headers: sellerHeaders });
  assert.equal(res.status, 200);
  assert.equal(
    db.prepare("SELECT answer FROM listing_questions WHERE id = 'q-1'").get().answer,
    null,
  );
  res = await call(db, '/api/listing-questions/q-1/answer',
    { method: 'DELETE', headers: sellerHeaders });
  assert.equal(res.status, 404); // no answer left
});

function buyerHeadersUnused(headers) { return headers; }

test('index wiring: group C reachable, DELETE answer passes engagement', async () => {
  const db = makeDb();
  seedListing(db);
  const now = Date.now();
  db.prepare(
    'INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,answer,answered_at,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('q-9', 'lst-eg-1', 'EG', 'buyer-eg', 'سؤال؟', 'جواب', now, 'visible', now, now);
  const headers = await auth('seller-eg', 'EG');
  let res = await handleRequest(
    req('/api/meta/lifecycle?country_code=EG'), envWith(db),
  );
  assert.equal(res.status, 200);
  res = await handleRequest(
    req('/api/listing-questions/q-9/answer', { method: 'DELETE', headers }),
    envWith(db),
  );
  assert.equal(res.status, 200);
  res = await handleRequest(req('/api/seller/dashboard'), envWith(db));
  assert.equal(res.status, 401);
});

test('dashboard awaiting-reply + rating + followers: own country only', async () => {
  const db = makeDb();
  seedListing(db);
  seedListing(db, {
    id: 'lst-sa-1', country_code: 'SA', seller_id: 'seller-sa',
    category_id: 'cat-sa-cars', city_id: 'city-riyadh', currency_code: 'SAR',
  });
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  // Questions: 1 unanswered (counts), 1 answered, 1 own, 1 hidden,
  // 1 on the SA listing (foreign country, must not leak).
  const q = (id, listing, cc, asker, answer, status, at) => ins(
    'INSERT INTO listing_questions (id,listing_id,country_code,asker_id,question,answer,answered_at,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    id, listing, cc, asker, `سؤال ${id}`, answer, answer ? at : null, status, at, at);
  q('q-open', 'lst-eg-1', 'EG', 'buyer-eg', null, 'visible', now - 3000);
  q('q-answered', 'lst-eg-1', 'EG', 'buyer-eg', 'نعم متاح', 'visible', now - 2000);
  q('q-own', 'lst-eg-1', 'EG', 'seller-eg', null, 'visible', now - 2000);
  q('q-hidden', 'lst-eg-1', 'EG', 'buyer-eg', null, 'hidden', now - 2000);
  q('q-sa', 'lst-sa-1', 'SA', 'buyer-sa', null, 'visible', now - 2000);
  // Comments: 1 awaiting (counts), 1 with seller reply, 1 own.
  const c = (id, parent, author, at) => ins(
    'INSERT INTO listing_comments (id,listing_id,country_code,author_id,parent_id,body,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, 'lst-eg-1', 'EG', author, parent, `تعليق ${id}`, 'visible', at, at);
  c('c-open', null, 'buyer-eg', now - 1000);
  c('c-replied', null, 'buyer-eg2', now - 900);
  c('c-reply', 'c-replied', 'seller-eg', now - 800);
  c('c-own', null, 'seller-eg', now - 700);
  // Deal ratings: two revealed (5+3)/2=4.0 (S09: confirmed deals only).
  seedListing(db, { id: 'lst-eg-2' });
  for (const [id, buyer, stars, lid] of [['r1', 'buyer-eg', 5, 'lst-eg-1'], ['r2', 'buyer-eg2', 3, 'lst-eg-2']]) {
    ins(`INSERT INTO deal_confirmations (id,country_code,listing_id,seller_id,buyer_id,initiator_id,final_price_minor,status,confirmed_at,created_at,updated_at) VALUES (?,'EG',?,'seller-eg',?,'seller-eg',100000,'confirmed',?,?,?)`,
      `deal-${id}`, lid, buyer, now, now, now);
    ins(`INSERT INTO deal_ratings (id,country_code,deal_id,listing_id,author_id,subject_id,role,stars,status,window_closes_at,created_at,updated_at) VALUES (?,'EG',?,?,?,'seller-eg','buyer',?,'revealed',?,?,?)`,
      id, `deal-${id}`, lid, buyer, stars, now + 86400000, now, now);
  }
  // Followers: two EG seller follows; a category follow must not count.
  ins("INSERT INTO follows (follower_id,target_type,target_id,country_code,created_at) VALUES ('buyer-eg','seller','seller-eg','EG',?)", now);
  ins("INSERT INTO follows (follower_id,target_type,target_id,country_code,created_at) VALUES ('buyer-eg2','seller','seller-eg','EG',?)", now);
  ins("INSERT INTO follows (follower_id,target_type,target_id,country_code,created_at) VALUES ('buyer-eg','category','cat-eg-cars','EG',?)", now);

  const headers = await auth('seller-eg', 'EG');
  const res = await call(db, '/api/seller/dashboard', { headers });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.awaiting_reply, { questions: 1, comments: 1, total: 2 });
  assert.deepEqual(body.rating, { average: 4, count: 2 });
  assert.equal(body.followers, 2);
  // Oldest first: the open question precedes the open comment.
  assert.deepEqual(
    body.action_lists.awaiting_reply.map((x) => [x.kind, x.id, x.listing_id]),
    [['question', 'q-open', 'lst-eg-1'], ['comment', 'c-open', 'lst-eg-1']],
  );
  // Empty seller: honest zeros + null average, never fabricated.
  const headers2 = await auth('buyer-eg', 'EG');
  const body2 = await (await call(db, '/api/seller/dashboard', { headers: headers2 })).json();
  assert.deepEqual(body2.awaiting_reply, { questions: 0, comments: 0, total: 0 });
  assert.deepEqual(body2.rating, { average: null, count: 0 });
  assert.equal(body2.followers, 0);
  assert.deepEqual(body2.action_lists.awaiting_reply, []);
});
