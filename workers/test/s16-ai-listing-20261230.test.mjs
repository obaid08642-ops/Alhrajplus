// S16 AI listing/assistant/price/image-quality acceptance:
// unified image contract (web data URL + mobile raw), EXIF-stripped
// compressed copy only, privacy + manual fallback, schema-validated
// fields, contact masking, narrowed comparable price, device quality
// warnings + dHash validation, durable quota/usage/idempotency with
// no sensitive content, assistant tools with sources or admission,
// provider 429 / malformed JSON. Free; live Gemini key is owner-blocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { handleRequest } from '../src/index.ts';
import { normalizeArabic } from '../src/logic.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  cleanImageQuality, maskAiText, parseAiImage, validateFieldSuggestions,
} from '../src/ai-listing.mjs';

const KEY = 'test-signing-key-s16-ai-listing-20261230-long';
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
let currentDb = null;
async function mintSession(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt({ sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok), await sha256Hex(tok + ':refresh'), now, now, now + 86400000);
  return tok;
}
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const r = stmt.get(...values.map((v) => v ?? null)); return r ? { ...r } : null; },
        async run() { const i = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(i.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  };
}
function makeDb() {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of [
    '0001_core.sql', '0002_country_isolation.sql', '0002_mfa.sql',
    '0004_phase2_listings.sql', '0005_phase2_engagement.sql',
    '0006_phase2_discovery.sql', '0012_gap_review.sql',
    '0017_phase4_assist.sql', '0020_phase5_admin.sql',
    '0026_locations_completeness.sql',
    '0061_ai_usage_quota_idempotency.sql',
  ]) db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  const schema = JSON.stringify({ fields: [
    { key: 'brand', type: 'text' },
    { key: 'model', type: 'text' },
    { key: 'condition', type: 'select',
      options: [{ key: 'new', labels: { ar: 'جديد' } },
        { key: 'used', labels: { ar: 'مستعمل' } }] },
    { key: 'year', type: 'number', min: 1950, max: 2100 },
  ] });
  for (const [id, cc] of [['cat-eg-cars', 'EG'], ['cat-sa-cars', 'SA']]) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,attrs_schema_json,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?,?)',
      id, cc, 'cars', 'سيارات', schema, now, now);
  }
  for (const [id, cc, slug] of [['city-cairo', 'EG', 'cairo'], ['city-riyadh', 'SA', 'riyadh']]) {
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${id}`, cc, `region-${id}`, `region-${id}`, now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
      id, cc, `region-${id}`, slug, slug, now, now);
  }
  ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    'u-eg', 'EG', 'بائع', 'u-eg@example.invalid', '+201000000001', now, now);
  return db;
}
function seedListing(db, over = {}) {
  const now = Date.now();
  const row = {
    id: 'l-1', country_code: 'EG', seller_id: 'u-eg',
    category_id: 'cat-eg-cars', city_id: 'city-cairo',
    title: 'هيونداي النترا', description: 'سيارة للبيع',
    price_minor: 50000000, currency_code: 'EGP', condition: 'used',
    attrs: { brand: 'hyundai', model: 'elantra', condition: 'used', year: 2020 },
    ...over,
  };
  db.prepare(
    'INSERT OR IGNORE INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
  ).run(row.seller_id, row.country_code, row.seller_id,
    `${row.seller_id}@example.invalid`,
    `+201${String([...row.seller_id].reduce((a,c)=>a+c.charCodeAt(0),0)).padStart(9,'0')}`, now, now);
  db.prepare(
    'INSERT INTO listings (id,country_code,seller_id,category_id,city_id,slug,title,description,' +
    'title_norm,desc_norm,price_minor,currency_code,price_type,condition,status,attrs_json,' +
    'sort_at,published_at,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(row.id, row.country_code, row.seller_id, row.category_id, row.city_id,
    row.id, row.title, row.description, normalizeArabic(row.title),
    normalizeArabic(row.description), row.price_minor, row.currency_code,
    'fixed', row.condition, 'active', JSON.stringify(row.attrs),
    now, now, now + 3600000, now, now);
}
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  PUBLIC_SITE_URL: 'https://example.invalid', ...extra,
});
const auth = async () => ({
  authorization: `Bearer ${await mintSession('u-eg', 'EG')}`,
  'content-type': 'application/json',
});
const post = (env, path, body, headers = { 'content-type': 'application/json' }) =>
  handleRequest(req(path, { method: 'POST', headers, body: JSON.stringify(body) }), env);
const gemini = (obj) => async () => new Response(JSON.stringify({
  candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }],
}), { status: 200, headers: { 'content-type': 'application/json' } });

test('image contract: data URL + raw, magic/dims/size verified', () => {
  assert.equal(parseAiImage(`data:image/png;base64,${PNG_1X1}`).mime, 'image/png');
  const raw = parseAiImage(PNG_1X1); // mobile raw base64
  assert.equal(raw.mime, 'image/png');
  assert.equal(raw.width, 1);
  assert.equal(parseAiImage(`data:image/jpeg;base64,${PNG_1X1}`).error,
    'image_base64_invalid'); // declared != magic
  assert.equal(parseAiImage('data:image/png;base64,aGVsbG8=').error,
    'image_base64_invalid'); // disguised text
  assert.equal(parseAiImage('A'.repeat(2_900_001)).error, 'image_too_large');
  // PNG header claiming 2000px wide is rejected before provider.
  const big = Buffer.from(PNG_1X1, 'base64');
  big.writeUInt32BE(2000, 16);
  assert.equal(parseAiImage(big.toString('base64')).error,
    'image_dimensions_too_large');
});

test('masking, field schema validation, quality warnings', () => {
  const masked = maskAiText('اتصل 0100 123 4567 أو https://x.example أو @seller1 موديل 2020');
  assert.ok(!masked.includes('0100') && !masked.includes('http') &&
    !masked.includes('@seller1') && masked.includes('2020'));
  const fields = validateFieldSuggestions([
    { key: 'condition', value: 'مستعمل' }, // label -> canonical key
    { key: 'brand', value: 'hyundai 01001234567' },
    { key: 'unknown_key', value: 'x' },
    { key: 'year', value: 1800 }, // below min
    { key: 'vin', value: 'ABC' },
  ], [
    { key: 'condition', type: 'select',
      options: [{ key: 'used', labels: { ar: 'مستعمل' } }] },
    { key: 'brand', type: 'text' },
    { key: 'year', type: 'number', min: 1950, max: 2100 },
  ]);
  assert.deepEqual(fields.map((f) => [f.key, f.value]),
    [['condition', 'used'], ['brand', 'hyundai [محذوف]']]);
  const q = cleanImageQuality(
    { brightness: 20, blur_score: 10, dhash: 'aaaaaaaaaaaaaaaa' },
    { width: 100, height: 100 });
  assert.deepEqual(q.warnings.sort(), ['blurry', 'low_resolution', 'too_dark']);
  assert.equal(q.dhash, 'aaaaaaaaaaaaaaaa');
  assert.equal(cleanImageQuality({ dhash: 'zzzz' }, null).dhash, null);
});

test('autofill: raw mobile payload, masked, schema fields, usage w/o content, idempotent', async () => {
  const db = makeDb();
  for (let i = 0; i < 10; i++) {
    seedListing(db, { id: `l-cmp-${i}`, seller_id: `u-cmp-${i}`,
      price_minor: (500000 + i * 10000) * 100 });
  }
  const env = envWith(db, { GEMINI_API_KEY: 'test-key' });
  const headers = await auth();
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (...args) => {
    calls += 1;
    return gemini({
      category_key: 'cars', subcategory_key: null,
      title: 'هيونداي النترا للبيع 01001234567',
      description: 'تواصل https://evil.example أو seller@mail.example',
      confidence: 0.9,
      field_suggestions: [
        { key: 'brand', value: 'hyundai' },
        { key: 'model', value: 'elantra' },
        { key: 'condition', value: 'مستعمل' },
        { key: 'invented', value: 'drop-me' },
      ],
    })(...args);
  };
  try {
    const body = { country_code: 'EG', image_base64: PNG_1X1,
      idempotency_key: 'ai-test-key-1', lang: 'ar',
      image_quality: { brightness: 20, blur_score: 10,
        dhash: 'aaaaaaaaaaaaaaaa' } };
    const res = await post(env, '/api/ai/listing-autofill', body, headers);
    const out = await res.json();
    assert.equal(res.status, 200, JSON.stringify(out));
    assert.equal(out.configured, true);
    assert.equal(out.manual_available, true);
    assert.equal(out.privacy.photo_sent_to_external_provider, true);
    assert.ok(!out.title.includes('0100'));
    assert.ok(!out.description.includes('http'));
    assert.deepEqual(out.field_suggestions.map((f) => f.key),
      ['brand', 'model', 'condition']);
    assert.equal(out.field_suggestions[2].value, 'used');
    assert.ok(out.suggested_price_range.sample_size >= 8);
    assert.deepEqual(out.suggested_price_range.filters_applied.sort(),
      ['brand', 'condition', 'model']);
    assert.ok(out.image_quality.warnings.includes('too_dark'));
    // Replay: same idempotency key, no second provider call.
    const replay = await post(env, '/api/ai/listing-autofill', body, headers);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).duplicate, true);
    assert.equal(calls, 1);
    // Usage ledger: hashes/metadata only, no sensitive content.
    const rows = db.prepare('SELECT * FROM ai_usage_events').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].outcome, 'success');
    assert.equal(rows[0].actor_hash.length, 64);
    assert.ok(!JSON.stringify(rows).includes('النترا'));
    assert.ok(!JSON.stringify(rows).includes(PNG_1X1.slice(0, 24)));
  } finally { globalThis.fetch = realFetch; }
});

test('autofill: no key / quota / provider 429 / malformed JSON = manual', async () => {
  const db = makeDb();
  const headers = await auth();
  // No key: honest manual + privacy, nothing invented.
  let res = await post(envWith(db), '/api/ai/listing-autofill',
    { country_code: 'EG', image_base64: PNG_1X1 }, headers);
  let out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.equal(out.configured, false);
  assert.equal(out.manual_available, true);
  assert.equal(out.privacy.free, true);
  assert.equal(out.title, null);
  const env = envWith(db, { GEMINI_API_KEY: 'test-key' });
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('slow down', { status: 429 });
    res = await post(env, '/api/ai/listing-autofill',
      { country_code: 'EG', title: 'سيارة' }, headers);
    assert.equal(res.status, 429);
    assert.equal((await res.json()).manual_available, true);
    globalThis.fetch = async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'not json {' }] } }],
    }), { status: 200 });
    res = await post(env, '/api/ai/listing-autofill',
      { country_code: 'EG', title: 'سيارة' }, headers);
    assert.equal(res.status, 502);
    assert.equal((await res.json()).manual_available, true);
    // Exhaust daily quota (30) in the ledger -> 429 manual, no call.
    const actorHash = createHash('sha256').update('EG:u-eg').digest('hex');
    const now = Date.now();
    for (let i = 0; i < 30; i++) {
      db.prepare(
        'INSERT INTO ai_usage_events (id,country_code,provider,model,feature,units,created_at,actor_hash,outcome) VALUES (?,?,?,?,?,1,?,?,?)',
      ).run(`q-${i}`, 'EG', 'gemini', 'gemini-2.5-flash',
        'listing_autofill', now, actorHash, 'success');
    }
    let called = false;
    globalThis.fetch = async () => { called = true; return new Response('{}'); };
    res = await post(env, '/api/ai/listing-autofill',
      { country_code: 'EG', title: 'سيارة' }, headers);
    assert.equal(res.status, 429);
    out = await res.json();
    assert.equal(out.manual_available, true);
    assert.equal(called, false);
  } finally { globalThis.fetch = realFetch; }
});

test('suggest-price narrows by brand/model/condition with sample+range', async () => {
  const db = makeDb();
  for (let i = 0; i < 10; i++) {
    seedListing(db, { id: `l-h-${i}`, seller_id: `u-h-${i}`,
      price_minor: (500000 + i * 10000) * 100 });
  }
  for (let i = 0; i < 10; i++) {
    seedListing(db, { id: `l-t-${i}`, seller_id: `u-t-${i}`,
      title: 'تويوتا كورولا', price_minor: 900000 * 100,
      attrs: { brand: 'toyota', model: 'corolla', condition: 'used' } });
  }
  const res = await post(envWith(db), '/api/listings/suggest-price', {
    country_code: 'EG', category: 'cars',
    custom_fields: { brand: 'hyundai', model: 'elantra', condition: 'used' },
  });
  const out = await res.json();
  assert.equal(out.configured, true);
  assert.equal(out.sample_size, 10); // toyotas excluded by narrowing
  assert.ok(out.median < 600000);
  assert.deepEqual(out.filters_applied.sort(), ['brand', 'condition', 'model']);
  assert.equal(out.price_basis, 'asking_prices');
  assert.equal(typeof out.confidence, 'number');
  assert.equal(out.currency_code, 'EGP');
  // Country isolation: SA sees none of it.
  const sa = await (await post(envWith(db), '/api/listings/suggest-price', {
    country_code: 'SA', category: 'cars',
    custom_fields: { brand: 'hyundai' },
  })).json();
  assert.equal(sa.configured, false);
  assert.equal(sa.suggested, null);
});

test('assistant tools: search/price/policy sources or admission, no key needed', async () => {
  const db = makeDb();
  for (let i = 0; i < 10; i++) {
    seedListing(db, { id: `l-a-${i}`, seller_id: `u-a-${i}`,
      price_minor: (500000 + i * 10000) * 100 });
  }
  const env = envWith(db); // no Gemini key
  let out = await (await post(env, '/api/ai/assistant',
    { message: 'ابحث عن النترا', country_code: 'EG' })).json();
  assert.equal(out.tool, 'search');
  assert.ok(out.sources.length >= 1);
  assert.ok(out.sources[0].url.startsWith('/eg/listings/'));
  assert.ok(out.reply.includes('النترا'));
  out = await (await post(env, '/api/ai/assistant',
    { message: 'بكام النترا؟', country_code: 'EG' })).json();
  assert.equal(out.tool, 'price');
  assert.ok(out.reply.includes('10'));
  assert.ok(out.sources.length >= 1);
  out = await (await post(env, '/api/ai/assistant',
    { message: 'ابحث عن طائرة خاصة', country_code: 'EG' })).json();
  assert.deepEqual(out.sources, []);
  assert.ok(out.reply.includes('لا أعرف'));
  out = await (await post(env, '/api/ai/assistant',
    { message: 'هل يوجد دفع أو محفظة؟', country_code: 'EG' })).json();
  assert.equal(out.tool, 'policy');
  assert.ok(out.reply.includes('مجاني'));
  assert.equal(out.sources[0].url, '/terms');
  // General question without provider: honest 501, manual available.
  const res = await post(env, '/api/ai/assistant',
    { message: 'مرحبا', country_code: 'EG' });
  assert.equal(res.status, 501);
  assert.equal((await res.json()).manual_available, true);
});
