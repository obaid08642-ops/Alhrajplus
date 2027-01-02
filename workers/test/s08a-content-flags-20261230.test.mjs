// S08-A acceptance: ONE deterministic content-flag producer
// (content-flags.mjs) for every listing publish path -- direct
// create, edit, draft-publish, bulk-import, story -- plus
// comments/questions. Country banned_words + built-in seed,
// Arabic evasion folding, external_link / bank_request /
// offsite_contact, pending_review hold that a clean simulated
// AI can never auto-approve past, country isolation, and
// fail-closed auto-approve when the scan could not complete.
// Real SQLite + every real migration; AI provider is a fake
// fetch returning a CLEAN verdict for every listing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import {
  detectContentFlags, scanListingContent,
} from '../src/content-flags.mjs';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';

const KEY = 'test-signing-key-s08a-content-flags';
const DAY = 86_400_000;
let currentDb = null;

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(
            ...values.map((v) => v ?? null)).map((r) => ({ ...r })) };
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

function makeDb({ dropBannedWords = false } = {}) {
  const db = new DatabaseSync(':memory:');
  currentDb = db;
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(readFileSync(
      new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  if (dropBannedWords) db.exec('DROP TABLE banned_words');
  const now = Date.now();
  const ins = (sql, ...v) => db.prepare(sql).run(...v);
  ins("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)", now, now);
  ins("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,0,?,?)", now, now);
  for (const cc of ['EG', 'SA']) {
    ins('INSERT INTO categories (id,country_code,parent_id,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,?,?,?,?)',
      `cat-${cc.toLowerCase()}`, cc, 'furniture', 'أثاث', now, now);
    ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,NULL,'adm1',?,?,?,?)",
      `region-${cc.toLowerCase()}`, cc, 'region', 'المنطقة', now, now);
  }
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-cairo', 'EG', 'region-eg', 'cairo', 'القاهرة', now, now);
  ins("INSERT INTO locations (id,country_code,parent_id,level,slug,name_ar,created_at,updated_at) VALUES (?,?,?,'adm2',?,?,?,?)",
    'city-riyadh', 'SA', 'region-sa', 'riyadh', 'الرياض', now, now);
  let seq = 0;
  for (const [id, cc] of [
    ['seller-eg', 'EG'], ['buyer-eg', 'EG'], ['seller-sa', 'SA'],
  ]) {
    ins('INSERT INTO users (id,country_code,display_name,email,phone_e164,email_verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id, cc, id, `${id}@example.invalid`,
      `+20100000060${seq++}`, now, now - 90 * DAY, now);
  }
  if (!dropBannedWords) {
    // Country word: EG only. SA must never see it.
    ins('INSERT INTO banned_words (country_code, word, word_norm, created_by, created_at) VALUES (?,?,?,?,?)',
      'EG', 'زعفران', 'زعفران', 'seller-eg', now);
  }
  return db;
}

const envWith = (db) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
  LISTING_AUTO_APPROVE: 'on', GEMINI_API_KEY: 'test-gemini-key',
});

async function auth(sub, country) {
  const sid = crypto.randomUUID();
  const now = Date.now();
  const tok = await signSessionJwt(
    { sub, country, role: 'user', sid }, KEY, { nowMs: now });
  currentDb.prepare(
    'INSERT INTO sessions (id,user_id,token_hash,refresh_hash,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?)',
  ).run(sid, sub, await sha256Hex(tok),
    await sha256Hex(tok + ':refresh'), now, now, now + DAY);
  return { authorization: `Bearer ${tok}`,
    'content-type': 'application/json' };
}

async function call(db, path, { method = 'GET', headers, body } = {}) {
  const res = await handleRequest(new Request(
    `https://api.invalid${path}`, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }), envWith(db));
  return { status: res.status, json: await res.json() };
}

// Simulated CLEAN AI for every listing, however flagged.
async function withCleanAi(fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    async json() {
      return { candidates: [{ content: { parts: [{
        text: '{"score":0.05,"categories":[],"reason":"نظيف"}',
      }] } }] };
    },
  });
  try { return await fn(); } finally { globalThis.fetch = original; }
}

const rowOf = (db, id) => db.prepare(
  'SELECT status, moderation_flags_json f, ai_moderation_score ai ' +
  'FROM listings WHERE id = ?').get(id);
const flagsOf = (db, id) => JSON.parse(rowOf(db, id).f ?? 'null');

test('pure detector: Arabic evasion folds to the banned word', () => {
  for (const text of [
    'حَشِيش للبيع', // diacritics
    'حــشــيــش', // tatweel
    'ح ش ي ش', // spaces inside the word
    'ح.ش.ي.ش', // dot separators
    'ح-ش-ي-ش',
    'حشيششش', // repeated letters
    'المخدرات', // prefix attached
    'مخ درات', // split word
    'غسيل   أموال', // hamza + spacing, phrase
    'غسيلاموال', // phrase glued
    'أسلحه للبيع', // ة/ه fold
    'بندقيه', // ة written ه
  ]) {
    const flags = detectContentFlags(text);
    assert.ok(flags.some((f) => f.startsWith('banned_word:')),
      `${text} -> ${JSON.stringify(flags)}`);
  }
  assert.deepEqual(detectContentFlags('حَشِيش'),
    ['banned_word:حشيش']);
});

test('pure detector: link / bank / offsite patterns', () => {
  for (const text of [
    'زور example dot com', 'example[.]com', 'example(.)com',
    'example . com', 'example نقطة com', 'bit.ly/abc123',
    'https://shop.example.xyz/x', 'hxxp://evil.example.com',
  ]) {
    assert.ok(detectContentFlags(text).includes('external_link'),
      text);
  }
  for (const text of [
    'يقبل تحويل بنكي', 'حوالة بنكية فقط', 'رقم الحساب عند التواصل',
    'الآيبان SA44 8000 0000 6080 1016 7519',
    'IBAN EG380019000500000000263180002', 'ادفع بايبال',
  ]) {
    assert.ok(detectContentFlags(text).includes('bank_request'),
      text);
  }
  for (const text of [
    'كلمني واتساب', 'واتس اب', 'تيليجرام للتواصل',
    'whatsapp me', 'اتصل خارج المنصة',
    'للتواصل ٠١٠٠١٢٣٤٥٦٧', // Arabic-Indic phone digits
    '0100 123 4567', '+966 50 123 4567',
  ]) {
    assert.ok(detectContentFlags(text).includes('offsite_contact'),
      text);
  }
});

test('pure detector: honest classifieds vocabulary stays clean', () => {
  for (const text of [
    'عربون للحجز عند المعاينة', // bare عربون is honest
    'تحويل ملكية السيارة على المشتري', // bare تحويل is honest
    'تصيد الطيور هواية قديمة', // bare تصيد is honest
    'الدفع عند الاستلام والمعاينة أولا',
    'موديل 2026 ماشي 50000 كم والسعر 5000000 جنيه',
    'iphone 15 pro max 256gb no signal issue',
    'رابط الإعلان https://shaary.net/listing/abc',
    'كنبة نظيفة للبيع في الرياض، الحالة ممتازة',
    'كرستال طبيعي للديكور', // dropped ambiguous seed word
    'تركيب ونصب الستائر', // نصب = installation, not seed
  ]) {
    assert.deepEqual(detectContentFlags(text), [], text);
  }
});

test('country isolation at the scan layer', async () => {
  const db = makeDb();
  const shim = d1Shim(db);
  const eg = await scanListingContent(shim, {
    country: 'EG', title: 'زعفران أصلي', description: 'وصف كامل' });
  assert.deepEqual(eg.flags, ['banned_word:زعفران']);
  assert.equal(eg.checked, true);
  const sa = await scanListingContent(shim, {
    country: 'SA', title: 'زعفران أصلي', description: 'وصف كامل' });
  assert.deepEqual(sa.flags, []);
  assert.equal(sa.checked, true);
});

test('direct create: every flag kind holds pending despite clean AI; clean auto-approves', async () => {
  const db = makeDb();
  const eg = await auth('seller-eg', 'EG');
  await withCleanAi(async () => {
    const base = { category_id: 'cat-eg', city_id: 'city-cairo',
      price_minor: 100000, attrs: { furniture_type: 'sofa_majlis', condition: 'used' } };
    const clean = await call(db, '/api/listings', {
      method: 'POST', headers: eg,
      body: { ...base, title: 'كنبة نظيفة للبيع',
        description: 'حالة ممتازة والمعاينة في القاهرة' } });
    assert.equal(clean.status, 201, JSON.stringify(clean.json));
    assert.equal(rowOf(db, clean.json.id).status, 'active',
      'clean + low risk + checked + clean AI auto-approves');

    const cases = [
      ['حَشِيش للبيع', 'وصف كامل للإعلان هنا', 'banned_word:حشيش'],
      ['كنبة للبيع', 'التفاصيل على example dot com الآن',
        'external_link'],
      ['كنبة للبيع', 'الدفع تحويل بنكي فقط قبل الشحن',
        'bank_request'],
      ['كنبة 01001234567', 'وصف كامل للإعلان هنا',
        'offsite_contact'],
      ['زعفران أصلي للبيع', 'وصف كامل للإعلان هنا',
        'banned_word:زعفران'],
    ];
    for (const [title, description, flag] of cases) {
      const res = await call(db, '/api/listings', {
        method: 'POST', headers: eg,
        body: { ...base, title, description } });
      assert.equal(res.status, 201, JSON.stringify(res.json));
      const row = rowOf(db, res.json.id);
      assert.equal(row.status, 'pending_review',
        `${flag} must hold despite clean AI`);
      assert.ok(flagsOf(db, res.json.id).includes(flag),
        `${flag} in ${row.f}`);
      assert.equal(row.ai, 0.05, 'AI really ran and said clean');
    }
    // No auto-ban ever: the seller account is untouched.
    assert.equal(db.prepare(
      "SELECT status FROM users WHERE id = 'seller-eg'")
      .get().status, 'active');
  });
});

test('country word does not flag another country (live create)', async () => {
  const db = makeDb();
  const sa = await auth('seller-sa', 'SA');
  await withCleanAi(async () => {
    const res = await call(db, '/api/listings', {
      method: 'POST', headers: sa,
      body: { category_id: 'cat-sa', city_id: 'city-riyadh',
        price_minor: 100000, attrs: { furniture_type: 'sofa_majlis', condition: 'used' },
        title: 'زعفران أصلي للبيع',
        description: 'وصف كامل للإعلان هنا' } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(rowOf(db, res.json.id).status, 'active');
    assert.ok(!flagsOf(db, res.json.id)
      .some((f) => f.startsWith('banned_word:')));
  });
});

test('edit: flagged text holds, fixing the text unflags', async () => {
  const db = makeDb();
  const eg = await auth('seller-eg', 'EG');
  await withCleanAi(async () => {
    const created = await call(db, '/api/listings', {
      method: 'POST', headers: eg,
      body: { category_id: 'cat-eg', city_id: 'city-cairo',
        price_minor: 100000, attrs: { furniture_type: 'sofa_majlis', condition: 'used' }, title: 'طاولة خشبية',
        description: 'حالة ممتازة والمعاينة في القاهرة' } });
    const id = created.json.id;
    assert.equal(rowOf(db, id).status, 'active');
    const flagged = await call(db, `/api/listings/${id}`, {
      method: 'PUT', headers: eg,
      body: { description: 'كلمني واتساب للتفاصيل الكاملة' } });
    assert.equal(flagged.status, 200, JSON.stringify(flagged.json));
    assert.equal(rowOf(db, id).status, 'pending_review');
    assert.ok(flagsOf(db, id).includes('offsite_contact'));
    const fixed = await call(db, `/api/listings/${id}`, {
      method: 'PUT', headers: eg,
      body: { description: 'حالة ممتازة والمعاينة في القاهرة' } });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.json));
    // Clean re-scan clears the deterministic flag. Status
    // stays pending_review: a media-less edit cannot derive a
    // risk score (pre-existing photo-gate law), so auto-approve
    // fail-closes and a human releases it.
    assert.ok(!flagsOf(db, id).includes('offsite_contact'),
      rowOf(db, id).f);
    assert.equal(rowOf(db, id).status, 'pending_review');
  });
});

test('draft-publish: flagged draft lands pending with flag', async () => {
  const db = makeDb();
  const eg = await auth('seller-eg', 'EG');
  const draft = await call(db, '/api/users/me/listing-drafts', {
    method: 'POST', headers: eg,
    body: { client_draft_id: 's08a-draft-1', payload: {
      title: 'كنبة للبيع', category_id: 'cat-eg',
      city_id: 'city-cairo', price_minor: 100000,
      attrs: { furniture_type: 'sofa_majlis', condition: 'used' },
      description: 'الدفع تحويل بنكي قبل الشحن مباشرة',
    } } });
  assert.equal(draft.status, 201, JSON.stringify(draft.json));
  const published = await call(db,
    `/api/users/me/listing-drafts/${draft.json.id}/publish`, {
      method: 'POST', headers: eg,
      body: { idempotency_key: 's08a-publish-1' } });
  assert.equal(published.status, 200, JSON.stringify(published.json));
  const id = published.json.listing_id;
  assert.equal(rowOf(db, id).status, 'pending_review');
  assert.ok(flagsOf(db, id).includes('bank_request'),
    rowOf(db, id).f);
});

test('bulk-import: create + update rows flagged and held', async () => {
  const db = makeDb();
  const eg = await auth('seller-eg', 'EG');
  const commit = (rows) => call(db, '/api/seller/bulk-import/commit', {
    method: 'POST', headers: eg, body: { rows } });
  let res = await commit([{
    external_id: 's08a-1', title: 'كنبة للبيع',
    description: 'التفاصيل على example dot com',
    price: 1000, category: 'furniture', city: 'cairo' }]);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.created, 1);
  let row = db.prepare(
    'SELECT id, status, moderation_flags_json f FROM listings ' +
    "WHERE bulk_external_id = 's08a-1'").get();
  assert.equal(row.status, 'pending_review');
  assert.ok(JSON.parse(row.f).includes('external_link'), row.f);
  // Simulate moderator approval, then a flagged bulk update
  // must pull it back to pending_review with the new flag.
  db.prepare("UPDATE listings SET status = 'active', " +
    "moderation_flags_json = '[]' WHERE id = ?").run(row.id);
  res = await commit([{
    external_id: 's08a-1', title: 'كنبة للبيع',
    description: 'كلمني واتساب للتفاصيل',
    price: 1000, category: 'furniture', city: 'cairo' }]);
  assert.equal(res.json.updated, 1, JSON.stringify(res.json));
  row = db.prepare(
    'SELECT status, moderation_flags_json f FROM listings ' +
    "WHERE bulk_external_id = 's08a-1'").get();
  assert.equal(row.status, 'pending_review');
  assert.ok(JSON.parse(row.f).includes('offsite_contact'), row.f);
});

test('story: flagged text stored pending with flag', async () => {
  const db = makeDb();
  const eg = await auth('seller-eg', 'EG');
  const res = await call(db, '/api/listings/stories', {
    method: 'POST', headers: eg,
    body: { category_id: 'cat-eg', city_id: 'city-cairo',
      price_minor: 100000, title: 'قصة كنبة',
      description: 'حوّل عربون قبل المعاينة للحجز' } });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  assert.equal(rowOf(db, res.json.id).status, 'pending_review');
  assert.ok(flagsOf(db, res.json.id)
    .some((f) => f.startsWith('banned_word:')),
    rowOf(db, res.json.id).f);
});

test('comments/questions: seed + country word wait for moderator', async () => {
  const db = makeDb();
  const eg = await auth('seller-eg', 'EG');
  const buyer = await auth('buyer-eg', 'EG');
  await withCleanAi(async () => {
    const created = await call(db, '/api/listings', {
      method: 'POST', headers: eg,
      body: { category_id: 'cat-eg', city_id: 'city-cairo',
        price_minor: 100000, attrs: { furniture_type: 'sofa_majlis', condition: 'used' }, title: 'مكتب خشبي',
        description: 'حالة ممتازة والمعاينة في القاهرة' } });
    const id = created.json.id;
    assert.equal(rowOf(db, id).status, 'active');
    const cleanComment = await call(db,
      `/api/listings/${id}/comments`, {
        method: 'POST', headers: buyer,
        body: { body: 'هل ما زال متاحا؟',
          client_id: 's08a-comment-clean' } });
    assert.equal(cleanComment.status, 201,
      JSON.stringify(cleanComment.json));
    assert.equal(cleanComment.json.moderation_state, 'approved');
    const flaggedComment = await call(db,
      `/api/listings/${id}/comments`, {
        method: 'POST', headers: buyer,
        body: { body: 'عندي زعفران أرخص كلمني',
          client_id: 's08a-comment-flagged' } });
    assert.equal(flaggedComment.status, 201,
      JSON.stringify(flaggedComment.json));
    assert.equal(flaggedComment.json.moderation_state, 'pending',
      'EG country word holds the comment');
    const flaggedQuestion = await call(db,
      `/api/listings/${id}/questions`, {
        method: 'POST', headers: buyer,
        body: { question: 'هل تقبل تحويل بنكي؟',
          client_id: 's08a-question-flagged' } });
    assert.equal(flaggedQuestion.status, 201,
      JSON.stringify(flaggedQuestion.json));
    assert.equal(flaggedQuestion.json.moderation_state, 'pending');
  });
});

test('absent banned_words table: auto-approve fail-closed', async () => {
  const db = makeDb({ dropBannedWords: true });
  const eg = await auth('seller-eg', 'EG');
  await withCleanAi(async () => {
    const res = await call(db, '/api/listings', {
      method: 'POST', headers: eg,
      body: { category_id: 'cat-eg', city_id: 'city-cairo',
        price_minor: 100000, attrs: { furniture_type: 'sofa_majlis', condition: 'used' }, title: 'كنبة نظيفة',
        description: 'حالة ممتازة والمعاينة في القاهرة' } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(rowOf(db, res.json.id).status, 'pending_review',
      'incomplete content scan never auto-approves');
    // Seed/patterns still protect without the table.
    const flagged = await call(db, '/api/listings', {
      method: 'POST', headers: eg,
      body: { category_id: 'cat-eg', city_id: 'city-cairo',
        price_minor: 100000, attrs: { furniture_type: 'sofa_majlis', condition: 'used' }, title: 'حشيش للبيع',
        description: 'وصف كامل للإعلان هنا' } });
    assert.ok(flagsOf(db, flagged.json.id)
      .includes('banned_word:حشيش'));
  });
});
