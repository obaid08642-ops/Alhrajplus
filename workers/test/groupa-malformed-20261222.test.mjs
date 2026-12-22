// Malformed-input hardening for groupa.mjs (2026-12-22 watch slice).
// Every case was first reproduced against the original file; see
// README-RAISE.md in the staging folder for the defect list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  carDocumentStatus, carMedia, carOwnerView, carRecordView, carReminders,
  carSummary, carSummaryView, cleanUrl, containsContact, draftExpired,
  draftView, iso, maskContact, parseDateOnly, possessionRenewalState,
  priceDropView, sanitizeCar, sanitizeCarRecord, sanitizeDraftPayload,
  sellDraftPayload, storefrontSlug, storefrontView, validateSearchEvent,
  validateStorefrontInput, validateVacationInput, vacationActive,
  vacationView,
} from '../src/groupa.mjs';

const now = Date.UTC(2026, 11, 22, 12);
const getter = (obj, key) => Object.defineProperty(obj, key, {
  enumerable: true, get() { throw new Error('boom'); },
});

test('iso/parseDateOnly/cleanUrl reject out-of-range and trailing junk', () => {
  assert.equal(iso(1e20), null);
  assert.equal(iso(-1e20), null);
  assert.equal(iso(now), new Date(now).toISOString());
  assert.equal(parseDateOnly('2027-01-01junk'), null);
  assert.equal(parseDateOnly('2027-01-011'), null);
  assert.equal(parseDateOnly('2027-01-01T99:99'), null);
  assert.equal(parseDateOnly('2027-01-01'), '2027-01-01');
  assert.equal(cleanUrl('/\\evil.example/x'), undefined);
  assert.equal(cleanUrl('https://e.example/' + 'a'.repeat(5000), NaN), undefined);
  assert.equal(cleanUrl('https://e.example', Symbol('c')), undefined);
  assert.equal(cleanUrl('/img/a.jpg'), '/img/a.jpg');
});

test('sanitizeCar: no numeric coercion, partial is strict, text is clean', () => {
  for (const year of ['0x7e4', '2.02e3', Symbol('y'), 2020n, 2020.9, true]) {
    assert.equal(sanitizeCar({ brand: 'b', model: 'm', year }).ok, false);
  }
  assert.equal(sanitizeCar({ brand: 'b', model: 'm', year: '2020' }).ok, true);
  assert.equal(sanitizeCar({ brand: 'b', model: 'm', year: 2020, mileage_km: '  ' })
    .value.mileage_km, null);
  assert.equal(sanitizeCar({}, { partial: 'false' }).ok, false);
  assert.equal(sanitizeCar({ brand: 'b', model: 'm', year: 2020 }, null).ok, true);
  assert.equal(sanitizeCar({ brand: '\u200b', model: 'm', year: 2020 }).ok, false);
  assert.equal(sanitizeCar({ brand: 'b\u0000x', model: 'm', year: 2020 }).ok, false);
  assert.equal(sanitizeCar(getter({ model: 'm', year: 2020 }, 'brand')).ok, false);
  assert.equal(sanitizeCar({ brand: 'b', model: 'm', year: 2020,
    documents: { registration: '2027-01-01junk' } }).ok, false);
});

test('sanitizeCarRecord: kind/severity/currency/client id fail closed', () => {
  assert.equal(sanitizeCarRecord({ kind: 123, title: 't' }, now).ok, false);
  assert.equal(sanitizeCarRecord({ kind: Symbol('k'), title: 't' }, now).ok, false);
  assert.equal(sanitizeCarRecord({ title: 't' }, now).ok, true);
  // Invalid severity must not silently downgrade a major accident.
  assert.equal(sanitizeCarRecord(
    { kind: 'accident', title: 't', severity: 'MAJOR' }, now).ok, false);
  assert.equal(sanitizeCarRecord(
    { kind: 'accident', title: 't', severity: 'major' }, now).value.severity,
    'major');
  assert.equal(sanitizeCarRecord({ title: 't', cost: '0x10' }, now).ok, false);
  assert.equal(sanitizeCarRecord({ title: 't', cost: Symbol('c') }, now).ok, false);
  assert.equal(sanitizeCarRecord({ title: 't', currency: 123 }, now).ok, false);
  assert.equal(sanitizeCarRecord({ title: 't', currency: '$/../\u0000' }, now).ok,
    false);
  assert.equal(sanitizeCarRecord(
    { title: 't', client_record_id: '../../etc\u0000' }, now).ok, false);
  assert.equal(sanitizeCarRecord({ title: '\u200b' }, now).ok, false);
  assert.doesNotThrow(() => sanitizeCarRecord({ title: 't' }, NaN));
  assert.doesNotThrow(() => sanitizeCarRecord({ title: 't' }, Symbol('n')));
});

test('car views/reminders/summary never throw or coerce malformed rows', () => {
  assert.deepEqual(carReminders(null, now), []);
  assert.deepEqual(carReminders(
    { documents: {}, next_service_mileage_km: '10000', mileage_km: '9500' }, now),
    []);
  assert.deepEqual(carReminders(
    { documents: {}, next_service_mileage_km: Symbol('t'), mileage_km: 1 }, now),
    []);
  assert.equal(carSummary(null, [null], now).records_count, 0);
  assert.equal(carRecordView(null), null);
  assert.equal(carRecordView({ id: 1, created_at: 1e20 }).created_at, null);
  assert.equal(carOwnerView(null, null, now), null);
  assert.deepEqual(carOwnerView({ documents: {} }, 'abc', now).records, []);
  assert.deepEqual(carOwnerView({ documents: {} }, [null], now).records, []);
  // Summary (list) view must not leak extra stored document fields.
  const summary = carSummaryView({ documents: {
    registration: { expiry: '2027-01-01' }, secret: 'LEAK' },
    share_enabled: 0 }, [], now);
  assert.deepEqual(summary.documents,
    { registration: { expiry: '2027-01-01' } });
  assert.deepEqual(carMedia(null, 5), { images: [], videos: [], models: [] });
  assert.deepEqual(carMedia({}, [null]).images, []);
  assert.deepEqual(carMedia({ photo_url: ' https://e.example/a.jpg ' }, []).images,
    ['https://e.example/a.jpg']);
  assert.equal(sellDraftPayload(null, [], now), null);
  assert.doesNotThrow(() => sellDraftPayload(
    { brand: Symbol('b'), model: 'm', documents: {} }, [], now));
  assert.equal(carDocumentStatus(getter({}, 'registration'), now)
    .registration.status, 'unknown');
});

test('sanitizeDraftPayload: media URLs, JSON safety, identifier strip', () => {
  assert.equal(sanitizeDraftPayload(
    { images: ['javascript:alert(1)'] }).ok, false);
  assert.equal(sanitizeDraftPayload({ images: [''] }).ok, false);
  assert.equal(sanitizeDraftPayload(
    { images: ['//evil.example/x'] }).ok, false);
  assert.equal(sanitizeDraftPayload({ videos: ['data:text/html,x'] }).ok, false);
  assert.equal(sanitizeDraftPayload(
    { images: ['https://cdn.example.invalid/a.jpg'] }).ok, true);
  const proto = sanitizeDraftPayload({ custom_fields: JSON.parse(
    '{"__proto__":{"polluted":1},"brand":"x"}') });
  assert.equal(proto.ok, true);
  assert.equal(proto.value.custom_fields.polluted, undefined);
  assert.deepEqual(Object.keys(proto.value.custom_fields), ['brand']);
  const nested = sanitizeDraftPayload({ custom_fields: {
    nested: { vin: 'FULLVIN' }, VIN: 'FULL2', vehicle: { imei: '123' } } });
  assert.equal(JSON.stringify(nested.value).includes('FULL'), false);
  assert.equal(sanitizeDraftPayload({ custom_fields: { n: 10n } }).ok, false);
  const circular = {}; circular.self = circular;
  assert.equal(sanitizeDraftPayload({ custom_fields: circular }).ok, false);
  let deep = {}; let cursor = deep;
  for (let i = 0; i < 20000; i++) { cursor.a = {}; cursor = cursor.a; }
  assert.equal(sanitizeDraftPayload({ custom_fields: deep }).ok, false);
  assert.equal(sanitizeDraftPayload(
    { custom_fields: getter({}, 'x') }).ok, false);
  assert.equal(sanitizeDraftPayload(getter({}, 'title')).ok, false);
  assert.equal(sanitizeDraftPayload(
    { price: 1, price_minor: 999999999 }).ok, false);
  assert.equal(sanitizeDraftPayload({ post_type: '' }).ok, false);
  assert.equal(sanitizeDraftPayload({ title: '\u200b\u0000x' }).ok, false);
});

test('draftView identity wins over stored payload; draftExpired closed', () => {
  const view = draftView({ id: 'd1', user_id: 'eg-user', country_code: 'EG',
    kind: 'listing', status: 'active', version: 3,
    payload_json: JSON.stringify({ id: 'd2', user_id: 'sa-user',
      country_code: 'SA', status: 'published', version: 99, title: 'x' }) });
  assert.equal(view.id, 'd1');
  assert.equal(view.user_id, 'eg-user');
  assert.equal(view.country_code, 'EG');
  assert.equal(view.status, 'active');
  assert.equal(view.version, 3);
  assert.equal(view.title, 'x');
  assert.equal(draftView(null), null);
  assert.equal(draftExpired({ status: 'active', expires_at: String(now) }, now),
    true);
  assert.equal(draftExpired({ status: 'publishing',
    publishing_started_at: String(now - 999999999), expires_at: now - 1 }, now),
    true);
  assert.equal(draftExpired({ status: 'active', expires_at: now - 1 }, NaN), true);
  assert.equal(draftExpired(null, now), true);
  assert.equal(draftExpired({ status: 'active', expires_at: now + 1000 }, now),
    false);
});

test('possession/price-drop/search fail closed on malformed numbers', () => {
  assert.equal(possessionRenewalState(now + 86400000, NaN).renewal_due, true);
  assert.doesNotThrow(() => possessionRenewalState(now + 86400000, Symbol('n')));
  assert.equal(priceDropView({ floor_price_minor: '10000' }).floor_price, null);
  assert.equal(priceDropView({ floor_price_minor: -500 }).floor_price, null);
  assert.equal(priceDropView({ floor_price_minor: Infinity }).floor_price, null);
  assert.doesNotThrow(() => priceDropView({ floor_price_minor: Symbol('f') }));
  assert.equal(priceDropView(
    { status: 'active', pct: '999', interval_days: -5 }).label, null);
  assert.equal(priceDropView(null), null);
  assert.equal(validateSearchEvent(getter({}, 'query')).ok, false);
  assert.equal(validateSearchEvent({ query: '\u0000\u200b' }).ok, false);
});

test('contact detection/masking folds unicode digits, dots, separators', () => {
  assert.equal(containsContact('call \u0660\u0661\u0660\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667'), true);
  assert.equal(containsContact('call \u0966\u0967\u0966\u0966\u0967\u0968\u0969\u096a\u096b\u096c\u096d'), true);
  assert.equal(containsContact('0100/123/4567'), true);
  assert.equal(containsContact('0100.123.4567'), true);
  assert.equal(containsContact('a@b\u3002com'), true);
  assert.equal(containsContact('visit evil.example.com now'), true);
  assert.equal(containsContact('car in great condition, model 2020'), false);
  assert.equal(maskContact('go www.evil.example.com now'), 'go *** now');
  assert.equal(maskContact('call \u0660\u0661\u0660\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667').includes('\u0660'), false);
  assert.equal(maskContact('call 0100.123.4567'), 'call ***');
});

test('storefront slug/input/view hardening', () => {
  assert.equal(storefrontSlug(Object.create(null), 'u1'), 'store-u1');
  assert.equal(storefrontSlug({ toString() { throw new Error('x'); } }, 'u1'),
    'store-u1');
  assert.equal(storefrontSlug('a'.repeat(79) + ' bbbb', 'u1').endsWith('-'), false);
  assert.equal(validateStorefrontInput({ store_name: '\u200b\u200b' })
    .value.store_name, '');
  assert.equal(validateStorefrontInput(
    { store_description: 'call \u0660\u0661\u0660\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667' }).ok, false);
  assert.equal(validateStorefrontInput(
    { business_hours: { mon: { open: 10n } } }).ok, false);
  const circular = {}; circular.self = circular;
  assert.equal(validateStorefrontInput({ business_hours: circular }).ok, false);
  assert.equal(validateStorefrontInput({ business_hours: JSON.parse(
    '{"__proto__":{"open":"09:00"}}') }).ok, false);
  assert.equal(validateStorefrontInput(
    { business_hours: { mon: { open: '99:99', close: 'x' } } }).ok, false);
  assert.equal(validateStorefrontInput(
    { business_hours: { mon: { open: '09:00', close: '22:00' } } }).ok, true);
  assert.equal(validateStorefrontInput(getter({}, 'store_name')).ok, false);
  assert.equal(storefrontView(null), null);
});

test('vacation: strict ISO ends_at, malformed now, masked message', () => {
  const ends = new Date(now + 86400000).toISOString();
  assert.equal(validateVacationInput(
    { ends_at: '2099-01-01T00:00:00.000Z' }, NaN).ok, false);
  assert.doesNotThrow(() => validateVacationInput({ ends_at: ends }, Symbol('n')));
  assert.equal(validateVacationInput({ ends_at: 'Jan 1 2027' }, now).ok, false);
  assert.equal(validateVacationInput({ ends_at: '2027-06-01' }, now).ok, false);
  assert.equal(validateVacationInput(
    { ends_at: '2027-02-30T00:00:00.000Z' }, now).ok, false);
  const masked = validateVacationInput({ ends_at: ends,
    message: 'call \u0660\u0661\u0660\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667' }, now);
  assert.equal(masked.ok, true);
  assert.equal(masked.value.message.includes('\u0660'), false);
  assert.equal(vacationActive({ active: 1, ends_at: String(now + 9999) }, now),
    false);
  assert.equal(vacationActive({ active: 1, ends_at: Infinity }, now), false);
  assert.doesNotThrow(() => vacationActive(
    { active: 1, ends_at: Symbol('e') }, now));
  const view = vacationView({ active: 1, starts_at: now,
    ends_at: now + 99999, message: 'call 01001234567', paused_count: '-5' },
    'EG', now);
  assert.equal(view.message, 'call ***');
  assert.equal(view.paused_listings, 0);
});
