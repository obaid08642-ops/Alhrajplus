// Batch-2 malformed-input hardening for workers/src/groupc.mjs:
// firstResponseMinutes, responseTimeSummary, priceBadge,
// TRANSLATE_LANGS, validateTranslateInput,
// validateSuggestCategoryInput, validateImageSearchInput,
// suggestCategory, locationView, haversineKm, parseLocateParams,
// looksLikePii, validateEmptySearch, dialectSuggestions,
// validateSearchLog. Every case was proven against the pre-patch
// main file first (batch-1 section already patched; this section
// was byte-identical to main).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  firstResponseMinutes, responseTimeSummary, priceBadge,
  validateTranslateInput, validateSuggestCategoryInput,
  validateImageSearchInput, suggestCategory, locationView,
  haversineKm, parseLocateParams, looksLikePii,
  validateEmptySearch, dialectSuggestions, validateSearchLog,
} from '../src/groupc.mjs';

const ZW = '\u200b\u200c\u200d\u2060\ufeff';
const BIDI = '\u202a\u202e\u2066\u2069';
const getter = (obj, key) => Object.defineProperty(obj, key, {
  enumerable: true, get() { throw new Error('boom'); },
});
const beyondCap = (cap, fill) => {
  const arr = new Array(cap + 1).fill(fill);
  Object.defineProperty(arr, cap, { get() { throw new Error('boom'); } });
  return arr;
};
const convo = (msgs, parties = ['seller', 'buyer']) =>
  firstResponseMinutes(msgs, 'seller', new Map([['c1', parties]]));

test('firstResponseMinutes: types, parties, timestamps, caps', () => {
  const ok = [
    { conversation_id: 'c1', sender_id: 'buyer', created_at: 0 },
    { conversation_id: 'c1', sender_id: 'seller', created_at: 30 * 60000 },
  ];
  assert.deepEqual(convo(ok), [30]);
  assert.deepEqual(firstResponseMinutes('abc', 'seller', new Map()), []);
  assert.deepEqual(firstResponseMinutes(42, 'seller', new Map()), []);
  assert.deepEqual(firstResponseMinutes(ok, 'seller', null), []);
  assert.deepEqual(firstResponseMinutes(ok, 'seller', {}), []);
  // A string parties value must not substring-match the seller id.
  assert.deepEqual(convo(ok, 'seller-buyer'), []);
  assert.deepEqual(convo(ok, 42), []);
  // Missing/undefined seller must not fabricate a sample.
  assert.deepEqual(firstResponseMinutes([
    { conversation_id: 'c1', created_at: 0 },
    { conversation_id: 'c1', created_at: 60000 },
  ], undefined, new Map([['c1', [undefined]]])), []);
  assert.deepEqual(convo([null, ...ok]), [30]);
  assert.deepEqual(convo([getter({ conversation_id: 'c1' }, 'sender_id'), ...ok]), [30]);
  // Junk timestamps are skipped, never NaN/Infinity samples.
  assert.deepEqual(convo([
    { conversation_id: 'c1', sender_id: 'buyer', created_at: '0' },
    { conversation_id: 'c1', sender_id: 'seller', created_at: 60000 },
  ]), []);
  assert.deepEqual(convo([
    { conversation_id: 'c1', sender_id: 'buyer', created_at: NaN },
    { conversation_id: 'c1', sender_id: 'seller', created_at: Infinity },
  ]), []);
  assert.deepEqual(convo([
    { conversation_id: 'c1', sender_id: 'buyer', created_at: -60000 },
    { conversation_id: 'c1', sender_id: 'seller', created_at: 0 },
  ]), []);
  // Reply more than 10 years later is junk, not a sample.
  assert.deepEqual(convo([
    { conversation_id: 'c1', sender_id: 'buyer', created_at: 0 },
    { conversation_id: 'c1', sender_id: 'seller', created_at: 11 * 365 * 24 * 3600 * 1000 },
  ]), []);
  // Work is capped before iterating: element 100,000 is never read.
  assert.deepEqual(firstResponseMinutes(
    beyondCap(100000, ok[0]), 'seller', new Map([['c1', ['seller', 'buyer']]]),
  ), []);
});

test('responseTimeSummary: non-array, overflow, caps', () => {
  assert.equal(responseTimeSummary([10, 20, 30]).bucket, 'within_hour');
  assert.equal(responseTimeSummary('123'), null);
  assert.equal(responseTimeSummary({}), null);
  assert.equal(responseTimeSummary(Symbol('s')), null);
  assert.equal(responseTimeSummary([1e308, 1e308, 1e308]), null);
  assert.equal(responseTimeSummary(getter([10, 20, 30], 1)), null);
  const capped = responseTimeSummary(beyondCap(100000, 30));
  assert.equal(capped.samples, 100000);
  assert.equal(capped.median_minutes, 30);
});

test('priceBadge: non-array, overflow average, caps', () => {
  assert.equal(priceBadge(100, [200, 300, 400, 500]).badge, 'deal');
  assert.deepEqual(priceBadge(100, 'abcd'), { badge: null });
  assert.deepEqual(priceBadge(100, {}), { badge: null });
  assert.deepEqual(priceBadge(1e308, [1e308, 1e308, 1e308]), { badge: null });
  const huge = priceBadge(100, [1e308, 200, 300, 400]);
  assert.equal(huge.badge, 'deal');
  assert.ok(!huge.sub.includes('Infinity'));
  assert.deepEqual(priceBadge(100, getter([200, 300, 400], 1)), { badge: null });
  const capped = priceBadge(100, beyondCap(10000, 500));
  assert.equal(capped.samples, 10000);
});

test('validateTranslateInput: getters, invisible/bidi text', () => {
  assert.deepEqual(
    validateTranslateInput({ text: 'hello', target_lang: ' AR ' }),
    { value: { text: 'hello', targetLang: 'ar' } },
  );
  assert.equal(validateTranslateInput(getter({ target_lang: 'ar' }, 'text')).error,
    'body_invalid');
  assert.equal(validateTranslateInput({ text: ZW, target_lang: 'ar' }).error,
    'text_invalid');
  assert.equal(validateTranslateInput({ text: `  ${ZW}  `, target_lang: 'ar' }).error,
    'text_invalid');
  const cleaned = validateTranslateInput(
    { text: `a${BIDI}b\u200bc`, target_lang: 'en' });
  assert.equal(cleaned.value.text, 'abc');
});

test('validateSuggestCategoryInput: getters, invisible title', () => {
  assert.deepEqual(validateSuggestCategoryInput({ title: '  Camry 2020 ' }),
    { value: { title: 'Camry 2020' } });
  assert.equal(validateSuggestCategoryInput(getter({}, 'title')).error, 'body_invalid');
  assert.equal(validateSuggestCategoryInput({ title: ZW }).error, 'title_invalid');
  assert.equal(validateSuggestCategoryInput({ title: `a${ZW}` }).error, 'title_invalid');
  assert.equal(validateSuggestCategoryInput({ title: `ab${BIDI}` }).value.title, 'ab');
});

test('validateImageSearchInput: getters, data URI, size, caps', () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(200),
  ]).toString('base64');
  assert.equal(validateImageSearchInput({ image_base64: png }).value.mime, 'image/png');
  assert.equal(validateImageSearchInput(getter({}, 'image_base64')).error, 'image_invalid');
  // Valid data URIs: uppercase scheme/mime and parameters.
  assert.equal(validateImageSearchInput(
    { image_base64: `DATA:IMAGE/PNG;BASE64,${png}` }).value.mime, 'image/png');
  assert.equal(validateImageSearchInput(
    { image_base64: `data:image/png;charset=utf-8;base64,${png}` }).value.mime,
    'image/png');
  // Wrapped (whitespace) base64 without a data URI.
  assert.equal(validateImageSearchInput(
    { image_base64: png.replace(/(.{40})/g, '$1\n') }).value.mime, 'image/png');
  // Declared mime mismatch and zero-width junk stay rejected.
  assert.equal(validateImageSearchInput(
    { image_base64: `data:image/jpeg;base64,${png}` }).error, 'image_invalid');
  assert.equal(validateImageSearchInput(
    { image_base64: `${png.slice(0, 50)}\u200b${png.slice(50)}` }).error,
    'image_invalid');
  // Oversize input is rejected on length before trim/regex work.
  assert.equal(validateImageSearchInput(
    { image_base64: 'A'.repeat(12_200_001) }).error, 'image_invalid');
  // sizeBytes is exact without decoding the whole payload.
  const sized = validateImageSearchInput({ image_base64: png });
  assert.equal(sized.value.sizeBytes, 208);
});

test('suggestCategory: types, junk categories, parent rules, caps', () => {
  const cats = [
    { id: '1', parent_id: null, slug: 'vehicles', name_ar: '', name_en: 'Vehicles' },
    { id: '2', parent_id: '1', slug: 'cars', name_ar: '', name_en: 'Cars' },
  ];
  assert.deepEqual(suggestCategory('cars for sale', cats, 'EG'),
    { category: 'vehicles', subcategory: 'cars', confidence: 0.65 });
  const empty = { category: '', subcategory: '', confidence: null };
  assert.deepEqual(suggestCategory({ toString() { throw new Error('x'); } }, cats, 'EG'),
    empty);
  assert.deepEqual(suggestCategory(42, cats, 'EG'), empty);
  assert.deepEqual(suggestCategory('cars', 'not-array', 'EG'), empty);
  assert.deepEqual(suggestCategory('cars', [null, { slug: 42 }], 'EG'), empty);
  assert.deepEqual(
    suggestCategory('cars', [getter({ id: '9' }, 'slug'), ...cats], 'EG').category,
    'vehicles',
  );
  // Self-parent and excluded-slug parents never become the category.
  assert.deepEqual(suggestCategory('cars', [
    { id: '2', parent_id: '2', slug: 'cars', name_ar: '', name_en: 'Cars' },
  ], 'EG'), { category: 'cars', subcategory: '', confidence: 0.65 });
  assert.deepEqual(suggestCategory('cars', [
    { id: '1', parent_id: null, slug: 'all', name_ar: '', name_en: 'All' },
    { id: '2', parent_id: '1', slug: 'cars', name_ar: '', name_en: 'Cars' },
  ], 'EG'), { category: 'cars', subcategory: '', confidence: 0.65 });
  // Category work is capped: element 10,000 is never read.
  assert.deepEqual(suggestCategory('cars', beyondCap(10000, cats[1]), 'EG').category,
    'cars');
  // Huge title is bounded, still matches on its head.
  assert.equal(suggestCategory(`cars ${'x '.repeat(100000)}`, cats, 'EG').category,
    'vehicles');
});

test('locationView: proto level, junk fields, aliasing, caps', () => {
  const row = {
    id: 'loc1', country_code: 'EG', parent_id: null, level: 'adm1',
    name_ar: 'Cairo', name_en: 'Cairo EN', lat: 30.1, lng: 31.2, is_active: 1,
  };
  const view = locationView(row, ['loc1'], 'en');
  assert.equal(view.kind, 'region');
  assert.equal(view.name, 'Cairo EN');
  assert.equal(view.active, true);
  // '__proto__'/'constructor' levels must not resolve through the
  // LEVEL_KIND prototype chain into objects/functions.
  assert.equal(locationView({ ...row, level: '__proto__' }, []).kind, '__proto__');
  assert.equal(locationView({ ...row, level: 'constructor' }, []).kind, 'constructor');
  const skeleton = locationView(null, 'nope');
  assert.equal(skeleton.id, null);
  assert.deepEqual(skeleton.path_ids, []);
  assert.equal(skeleton.active, false);
  const junk = locationView({
    id: Symbol('i'), country_code: 42, parent_id: {}, level: 7,
    name_ar: 42, name_en: {}, lat: 999, lng: '31', is_active: '1',
  }, ['a', 42, `b${ZW}`, 'c']);
  assert.equal(junk.id, null);
  assert.equal(junk.country, null);
  assert.equal(junk.parent_id, null);
  assert.equal(junk.kind, null);
  assert.equal(junk.name_ar, '');
  assert.equal(junk.name_en, null);
  assert.equal(junk.lat, null);
  assert.equal(junk.lng, null);
  assert.deepEqual(junk.path_ids, ['a', 'c']);
  assert.doesNotThrow(() => JSON.stringify(junk));
  // Bidi controls are stripped from names; path_ids is a copy.
  const path = ['loc1'];
  const named = locationView({ ...row, name_ar: `Cai${BIDI}ro` }, path);
  assert.equal(named.name_ar, 'Cairo');
  path.push('mutated');
  assert.deepEqual(named.path_ids, ['loc1']);
  // Throwing getter degrades that field, not the whole view.
  const partial = locationView(getter({ ...row }, 'name_ar'), []);
  assert.equal(partial.id, 'loc1');
  assert.equal(partial.name_ar, '');
  // path_ids work is capped: element 32 is never read.
  assert.equal(locationView(row, beyondCap(32, 'x')).path_ids.length, 32);
});

test('haversineKm: coercion and out-of-range fail closed', () => {
  const km = haversineKm(30.0444, 31.2357, 31.2001, 29.9187);
  assert.ok(km > 170 && km < 190);
  assert.equal(haversineKm(30, 31, 30, 31), 0);
  for (const bad of [
    ['30', 31, 30, 31], [null, 31, 30, 31], ['', 31, 30, 31],
    [true, 31, 30, 31], [NaN, 31, 30, 31], [Infinity, 31, 30, 31],
    [999, 31, 30, 31], [30, 999, 30, 31], [Symbol('x'), 31, 30, 31],
    [30n, 31, 30, 31], [undefined, 31, 30, 31],
  ]) assert.equal(haversineKm(...bad), Infinity);
});

test('parseLocateParams: params shape, decimal-only, caps', () => {
  const params = (obj) => ({ get: (k) => (k in obj ? obj[k] : null) });
  assert.deepEqual(parseLocateParams(params({ lat: '30.05', lng: '31.25' })),
    { value: { lat: 30.05, lng: 31.25, lang: 'ar' } });
  assert.deepEqual(
    parseLocateParams(new URLSearchParams('lat=-33.9&lng=18.4&lang=en')),
    { value: { lat: -33.9, lng: 18.4, lang: 'en' } },
  );
  assert.equal(parseLocateParams(null).error, 'lat_lng_invalid');
  assert.equal(parseLocateParams({}).error, 'lat_lng_invalid');
  assert.equal(parseLocateParams(params({ lat: 30, lng: 31 })).error, 'lat_lng_invalid');
  assert.equal(parseLocateParams(params({ lat: '0x10', lng: '31' })).error,
    'lat_lng_invalid');
  assert.equal(parseLocateParams(params({ lat: '30', lng: '1e2' })).error,
    'lat_lng_invalid');
  assert.equal(parseLocateParams(params({ lat: '9'.repeat(5000), lng: '31' })).error,
    'lat_lng_invalid');
  assert.equal(parseLocateParams(params({
    lat: '30', lng: '31', lang: 'EN',
  })).error, 'lang_invalid');
  assert.equal(parseLocateParams({
    get(k) { if (k === 'lang') throw new Error('boom'); return '30'; },
  }).error, 'lang_invalid');
});

test('looksLikePii: phone/email/url bypasses closed, searches pass', () => {
  for (const pii of [
    '01001234567', '+20 100 123 4567', '0100.123.4567',
    'call me 01001234567 please', 'call 0100 123 4567 please',
    '\u0660\u0661\u0660\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667',
    '\uff10\uff11\uff10\uff10\uff11\uff12\uff13\uff14\uff15\uff16\uff17',
    '0100\u200b1234567', '4111111111111111',
    'a@b.com', 'mail a @ b.com', 'https://example.com/x',
    'www.example.com', 'example.com', 'wa.me/201001234567',
    '@some_handle', 1001234567,
  ]) assert.equal(looksLikePii(pii), true, String(pii));
  for (const safe of [
    'iphone 15 pro', 'camry 2020', 'apartment 3 rooms 120m',
    'galaxy s24 ultra 256gb', 'price 15000 egp', 'model 123456',
    '2020-2024', '2026-12-22', '', null, undefined, Symbol('x'),
    { toString() { throw new Error('x'); } }, true,
  ]) assert.equal(looksLikePii(safe), false, typeof safe);
  // Scan is bounded: PII past the cap is out of scope by design
  // (callers pass <= 100 chars), and huge input returns fast.
  assert.equal(looksLikePii('a'.repeat(100000)), false);
});

test('validateEmptySearch: getters, invisible term', () => {
  assert.deepEqual(validateEmptySearch({ term: ' camry ', result_count: 0 }),
    { value: { term: 'camry', resultCount: 0, category: null, city: null } });
  assert.equal(validateEmptySearch(getter({}, 'term')).error, 'body_invalid');
  assert.equal(validateEmptySearch({ term: ZW }).error, 'term_invalid');
  assert.equal(validateEmptySearch({ term: `a${ZW}` }).error, 'term_invalid');
  assert.equal(validateEmptySearch({ term: `ab${BIDI}` }).value.term, 'ab');
});

test('dialectSuggestions: types and bounded term', () => {
  assert.deepEqual(dialectSuggestions(null, 'EG'), []);
  assert.deepEqual(dialectSuggestions(42, 'EG'), []);
  assert.deepEqual(
    dialectSuggestions({ toString() { throw new Error('x'); } }, 'EG'), []);
  assert.deepEqual(dialectSuggestions('x'.repeat(100000), 'EG'), []);
  assert.deepEqual(dialectSuggestions('camry', { bad: true }),
    dialectSuggestions('camry', ''));
});

test('validateSearchLog: getters, invisible query', () => {
  assert.deepEqual(validateSearchLog({ query: ' camry ', results: 3 }),
    { value: { query: 'camry', results: 3 } });
  assert.equal(validateSearchLog(getter({}, 'query')).error, 'body_invalid');
  assert.equal(validateSearchLog({ query: ZW }).error, 'query_invalid');
  assert.equal(validateSearchLog({ query: `ab${BIDI}` }).value.query, 'ab');
});
