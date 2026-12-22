// Batch-1 malformed-input hardening for workers/src/groupc.mjs:
// cleanText, validateAutoReply, renderAutoReply, parseBulkFeed,
// validateBulkRow, bulkPreview, parseMultiLocations, validateShowcase,
// validateSchedule, dailySeries, qualityScore (+ the 8 limit constants).
// Every case here was proven against the pre-patch main file first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanText, validateAutoReply, renderAutoReply, parseBulkFeed,
  validateBulkRow, bulkPreview, parseMultiLocations, validateShowcase,
  validateSchedule, dailySeries, qualityScore,
} from '../src/groupc.mjs';

const ZW = '\u200b\u200c\u200d\u2060\ufeff';
const BIDI = '\u202a\u202e\u2066\u2069';
const getter = (obj, key) => Object.defineProperty(obj, key, {
  enumerable: true, get() { throw new Error('boom'); },
});
const validRow = {
  external_id: 'a1', title: 'Good title', description: 'Long enough text',
  category: 'cars', price: 100,
};

test('cleanText: type/limit gates, no throws, strips bidi/zero-width', () => {
  assert.equal(cleanText('  a   b ', 10), 'a b');
  assert.equal(cleanText(123, 10), '123');
  assert.equal(cleanText(null, 10), '');
  assert.equal(cleanText(Symbol('x'), 10), '');
  assert.equal(cleanText(Object.create(null), 10), '');
  assert.equal(cleanText({ toString() { throw new Error('x'); } }, 10), '');
  assert.equal(cleanText(Infinity, 10), '');
  assert.equal(cleanText('abcdef', -1), '');
  assert.equal(cleanText('abcdef', NaN), '');
  assert.equal(cleanText('abcdef', Symbol('l')), '');
  assert.equal(cleanText('abcdef', '3'), '');
  assert.ok(cleanText('x'.repeat(500000), Infinity).length <= 100000);
  // ZWNJ/ZWJ survive in display text (Arabic-script joining); the rest goes.
  assert.equal(cleanText(`a${ZW}b${BIDI}c\u0000d`, 20), 'a\u200c\u200dbcd');
});

test('validateAutoReply: invisible template, getters, bidi stripped', () => {
  assert.deepEqual(validateAutoReply({ enabled: true, template: 'Hello there' }),
    { value: { enabled: true, template: 'Hello there' } });
  assert.equal(validateAutoReply({ enabled: true, template: ZW.repeat(3) }).error,
    'template_too_short');
  assert.equal(validateAutoReply(getter({}, 'enabled')).error, 'body_invalid');
  assert.equal(validateAutoReply(null).error, 'body_invalid');
  assert.equal(validateAutoReply([]).error, 'body_invalid');
  const cleaned = validateAutoReply({ enabled: true, template: `Hi${BIDI} there friend` });
  assert.equal(cleaned.value.template, 'Hi there friend');
});

test('renderAutoReply: null listing, $ patterns literal, bad price blank', () => {
  assert.equal(renderAutoReply('Hi {title} {price} {city}',
    { title: 'Car', price: 500, city: 'Cairo' }), 'Hi Car 500 Cairo');
  assert.equal(renderAutoReply('Hi {title}', null), 'Hi');
  assert.equal(renderAutoReply('Hi {title}', 'nope'), 'Hi');
  assert.equal(renderAutoReply(123, { title: 'Car' }), '');
  assert.equal(renderAutoReply(Symbol('t'), {}), '');
  // $-sequences in a title must not act as replacement patterns.
  assert.equal(renderAutoReply('X {title} Y', { title: "$& $' $$" }), "X $& $' $$ Y");
  assert.equal(renderAutoReply('P {price}', { price: NaN }), 'P');
  assert.equal(renderAutoReply('P {price}', { price: Infinity }), 'P');
  assert.equal(renderAutoReply('P {price}', { price: -5 }), 'P');
  assert.equal(renderAutoReply('P {price}', { price: '9'.repeat(100000) }), 'P');
  assert.equal(renderAutoReply('P {price}', { price: '1500' }), 'P 1500');
  assert.equal(renderAutoReply('Hi {title}', getter({}, 'title')), '');
  assert.equal(renderAutoReply(`Hi${BIDI} {title}`, { title: `A${ZW}B` }), 'Hi A\u200c\u200dB');
});

test('parseBulkFeed: bounds before work, wrong-type sources, getters', () => {
  assert.equal(parseBulkFeed({ rows: [validRow] }).rows.length, 1);
  assert.equal(parseBulkFeed({ rows: Array(201).fill(validRow) }).error, 'too_many_rows');
  assert.equal(parseBulkFeed({ rows: 'x' }).error, 'rows_invalid');
  assert.equal(parseBulkFeed({ rows: [validRow], csv_text: 123 }).error, 'feed_source_invalid');
  assert.equal(parseBulkFeed({ rows: [validRow], xml_text: {} }).error, 'feed_source_invalid');
  assert.equal(parseBulkFeed(getter({}, 'rows')).error, 'body_invalid');
  assert.equal(parseBulkFeed(null).error, 'body_invalid');
  // Returned rows are copies, not aliases of caller objects.
  const src = { ...validRow };
  const out = parseBulkFeed({ rows: [src] });
  out.rows[0].title = 'mutated';
  assert.equal(src.title, 'Good title');
});

test('parseBulkFeed CSV: proto/dup/oversize headers, row cap', () => {
  const csv = (t) => parseBulkFeed({ csv_text: t });
  assert.equal(csv('external_id,title\na1,Hello\n').rows[0].title, 'Hello');
  assert.equal(csv('__proto__,title\nx,Hello\n').error, 'csv_invalid');
  assert.equal(csv('constructor,title\nx,Hello\n').error, 'csv_invalid');
  assert.equal(csv(`ext${ZW}ernal_id,title\na1,Hello\n`).error, 'csv_invalid');
  assert.equal(csv(`${'k'.repeat(65)},title\nx,Hello\n`).error, 'csv_invalid');
  const manyCols = `${Array.from({ length: 101 }, (_, i) => `c${i}`).join(',')}\n1\n`;
  assert.equal(csv(manyCols).error, 'csv_invalid');
  const manyRows = `external_id\n${'a\n'.repeat(201)}`;
  assert.equal(csv(manyRows).error, 'too_many_rows');
});

test('parseBulkFeed XML: entities/CDATA decoded, dup tags, empty, caps', () => {
  const xml = (t) => parseBulkFeed({ xml_text: t });
  const one = xml('<feed><listing><external_id>x1</external_id>' +
    '<title>Fish &amp; Chips &lt;3</title></listing></feed>');
  assert.equal(one.rows[0].title, 'Fish & Chips <3');
  const cdata = xml('<feed><listing><external_id>x1</external_id>' +
    '<title><![CDATA[A <b> title]]></title></listing></feed>');
  assert.equal(cdata.rows[0].title, 'A <b> title');
  assert.equal(xml('<feed><listing><title>a</title><title>b</title></listing></feed>').error,
    'xml_invalid');
  assert.equal(xml('<feed></feed>').error, 'xml_invalid');
  assert.equal(xml('<feed><listing><__proto__>x</__proto__></listing></feed>').error,
    'xml_invalid');
  assert.equal(xml(`<feed>${'<listing><title>t</title></listing>'.repeat(201)}</feed>`).error,
    'too_many_rows');
  assert.equal(xml(`<feed>${'<x>'.repeat(20001)}</feed>`).error, 'xml_invalid');
});

test('validateBulkRow: invisible fields, price types, delete price checked', () => {
  assert.equal(validateBulkRow(validRow, 0).valid, true);
  assert.equal(validateBulkRow(null, 0).valid, false);
  assert.equal(validateBulkRow(getter({}, 'title'), 0).valid, false);
  assert.ok(validateBulkRow(getter({}, 'title'), 0).errors.includes('row_invalid'));
  assert.equal(validateBulkRow({ ...validRow, external_id: ZW.repeat(2) }, 0).valid, false);
  assert.equal(validateBulkRow({ ...validRow, title: ZW.repeat(5) }, 0).valid, false);
  assert.equal(validateBulkRow({ ...validRow, description: ZW.repeat(6) }, 0).valid, false);
  assert.equal(validateBulkRow({ ...validRow, category: ZW }, 0).valid, false);
  for (const price of ['0x10', [5], true, { valueOf: () => 5 }, 'Infinity', '1e999', NaN]) {
    assert.equal(validateBulkRow({ ...validRow, price }, 0).valid, false, String(price));
  }
  assert.equal(validateBulkRow({ ...validRow, price: '1,500.50' }, 0).price, 1500.5);
  assert.equal(validateBulkRow(
    { action: 'delete', external_id: 'a1', price: -5 }, 0).valid, false);
  assert.equal(validateBulkRow(
    { action: 'delete', external_id: 'a1', price: 1e11 }, 0).valid, false);
  assert.equal(validateBulkRow({ action: 'delete', external_id: 'a1' }, 0).valid, true);
  assert.equal(validateBulkRow(validRow, Symbol('i')).index, 0);
  assert.equal(validateBulkRow(validRow, -1).index, 0);
  assert.equal(validateBulkRow(validRow, 3).index, 3);
});

test('validateBulkRow: images + custom_fields fail closed, no throws', () => {
  const bad = (patch) => validateBulkRow({ ...validRow, ...patch }, 0);
  assert.equal(bad({ images: [`https://example.com/${'a'.repeat(3000)}`] }).valid, false);
  assert.equal(bad({ images: ['https://example.com/a b.jpg'] }).valid, false);
  assert.equal(bad({ images: [`https://example.com/${ZW}a.jpg`] }).valid, false);
  assert.equal(bad({ images: ['https://example.com/a.jpg'] }).valid, true);
  assert.equal(bad({ custom_fields: { a: 10n } }).valid, false);
  const circ = {}; circ.self = circ;
  assert.equal(bad({ custom_fields: circ }).valid, false);
  assert.equal(bad({ custom_fields: { ['__proto__']: { polluted: 1 } } }).valid, false);
  assert.equal({}.polluted, undefined);
  assert.equal(bad({ custom_fields: { big: 'x'.repeat(9000) } }).valid, false);
  assert.equal(bad({ custom_fields: { ok: 'v', n: 3 } }).valid, true);
  assert.equal(bad({ cf___proto__: { polluted: 1 } }).valid, false);
  assert.equal({}.polluted, undefined);
  const cf = bad({ cf_toString: 'kept' });
  assert.equal(cf.custom_fields.toString, 'kept');
  assert.equal(bad({ description: 'x'.repeat(200000) }).description.length, 5000);
});

test('bulkPreview: non-array, oversize, duplicates still detected', () => {
  assert.equal(bulkPreview([validRow, { ...validRow }]).valid, 1);
  assert.deepEqual(bulkPreview(null),
    { rows: [], total: 0, valid: 0, invalid: 0, duplicate_external_ids: [] });
  assert.equal(bulkPreview('abc').total, 0);
  assert.equal(bulkPreview({}).total, 0);
  const big = bulkPreview(Array(1001).fill(validRow));
  assert.equal(big.total, 1001);
  assert.equal(big.valid, 0);
  assert.equal(big.rows.length, 0);
});

test('parseMultiLocations: types, invisible, caps', () => {
  assert.deepEqual(parseMultiLocations('cairo, giza, cairo'), { places: ['cairo', 'giza'] });
  assert.deepEqual(parseMultiLocations(null), { places: [] });
  assert.equal(parseMultiLocations(123).error, 'locations_invalid');
  assert.equal(parseMultiLocations({}).error, 'locations_invalid');
  assert.equal(parseMultiLocations(Symbol('x')).error, 'locations_invalid');
  assert.equal(parseMultiLocations([123]).error, 'locations_invalid');
  assert.deepEqual(parseMultiLocations([ZW, 'cairo']), { places: ['cairo'] });
  assert.equal(parseMultiLocations(Array(1001).fill('cairo')).error, 'too_many_locations');
  assert.equal(parseMultiLocations('x'.repeat(10001)).error, 'location_too_long');
});

test('validateShowcase: invisible ids/keys, raw cap, dedup', () => {
  const ok = { listing_ids: ['a', 'b', 'a'], idempotency_key: 'key-12345' };
  assert.deepEqual(validateShowcase(ok).value.listingIds, ['a', 'b']);
  assert.equal(validateShowcase({ listing_ids: [ZW.repeat(3)], idempotency_key: 'key-12345' })
    .error, 'listing_ids_invalid');
  assert.equal(validateShowcase({ listing_ids: ['a b'], idempotency_key: 'key-12345' })
    .error, 'listing_ids_invalid');
  assert.equal(validateShowcase({ listing_ids: ['a'], idempotency_key: ZW.repeat(9) })
    .error, 'idempotency_key_invalid');
  assert.equal(validateShowcase({ listing_ids: Array(101).fill('a'), idempotency_key: 'key-12345' })
    .error, 'too_many_listings');
  assert.equal(validateShowcase(getter({}, 'listing_ids')).error, 'body_invalid');
  assert.equal(validateShowcase(null).error, 'body_invalid');
});

test('validateSchedule: NaN now, calendar rollover, offset bounds', () => {
  const now = Date.parse('2026-12-22T00:00:00Z');
  assert.equal(validateSchedule('2026-12-23T00:00:00Z', now).value, now + 86400000);
  assert.equal(validateSchedule('2020-01-01T00:00:00Z', now).error, 'run_at_not_future');
  assert.equal(validateSchedule('2020-01-01T00:00:00Z', NaN).error, 'run_at_invalid');
  assert.equal(validateSchedule('2026-12-23T00:00:00Z', Infinity).error, 'run_at_invalid');
  assert.equal(validateSchedule('2026-12-23T00:00:00Z', Symbol('n')).error, 'run_at_invalid');
  assert.equal(validateSchedule('2027-02-30T00:00:00Z', now).error, 'run_at_invalid');
  assert.equal(validateSchedule('2026-12-23T25:00:00Z', now).error, 'run_at_invalid');
  assert.equal(validateSchedule('2026-12-23T00:00:00+99:99', now).error, 'run_at_invalid');
  assert.equal(validateSchedule('not-a-date', now).error, 'run_at_invalid');
});

test('dailySeries: bad events skipped, bad now, count capped', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const s = dailySeries([{ kind: 'views', count: 3, created_at: now }], 7, now);
  assert.equal(s.length, 7);
  assert.equal(s[6].views, 3);
  assert.equal(dailySeries('nope', 7, now).length, 7);
  assert.equal(dailySeries([null, 42, { kind: 'views', created_at: 'junk' },
    { kind: 'bogus', created_at: 'junk' }, { kind: 'views', created_at: NaN },
    getter({}, 'kind')], 7, now)[6].views, 0);
  assert.deepEqual(dailySeries([], 7, NaN), []);
  assert.deepEqual(dailySeries([], 7, Infinity), []);
  const capped = dailySeries(
    [{ kind: 'views', count: Number.MAX_SAFE_INTEGER, created_at: now }], 1, now);
  assert.ok(capped[0].views <= 1000000);
});

test('qualityScore: type gates, ranges, no throws', () => {
  const full = {
    title: 'A long enough title', description: 'd'.repeat(90), price_minor: 100,
    media_count: 3, attrs_json: '{"a":1,"b":2,"c":3}', lat: 30, lng: 31,
  };
  assert.equal(qualityScore(full), 100);
  assert.equal(qualityScore(null), 0);
  assert.equal(qualityScore('x'), 0);
  assert.equal(qualityScore(getter({}, 'title')), 0);
  assert.equal(qualityScore({ title: 12345678901, description: {} }), 0);
  assert.equal(qualityScore({ price_minor: NaN }), 0);
  assert.equal(qualityScore({ price_minor: -5 }), 0);
  assert.equal(qualityScore({ price_minor: 0 }), 15);
  assert.equal(qualityScore({ media_count: '3' }), 0);
  assert.equal(qualityScore({ media_count: Infinity }), 0);
  assert.equal(qualityScore({ lat: 999, lng: 31 }), 0);
  assert.equal(qualityScore({ lat: '30', lng: 31 }), 0);
  assert.equal(qualityScore({ attrs_json: 'x'.repeat(200000) }), 0);
});
