// Batch-3 malformed-input hardening for workers/src/groupc.mjs:
// unitKey/groupUnits, carReportView, lifecycleBody, carModels,
// carTrims, phoneModels, phoneVariants, renderCatalogEntries (via
// catalogPayload), catalogPayload, legacyMapPayload. Every case was
// proven against the pre-patch main file first (batch-1+2 sections
// already patched; this section was byte-identical to main).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  groupUnits, carReportView, lifecycleBody, carModels, carTrims,
  phoneModels, phoneVariants, catalogPayload, legacyMapPayload,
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
const unit = (id, attrs = { rooms: 3, area_m2: 125 }, extra = {}) => ({
  id, seller_id: `seller-${id}`, city_id: 'city-cairo',
  title: 'Nice flat for sale now', price_minor: 300000000,
  currency_code: 'EGP', attrs_json: JSON.stringify(attrs), ...extra,
});
const car = (extra = {}) => ({
  brand: 'Toyota', model: 'Camry', trim: 'LE', year: 2022,
  color: 'White', fuel_type: 'petrol', transmission: 'automatic',
  mileage_km: 81000, country_code: 'EG', documents_json: '{}', ...extra,
});
const rec = (extra = {}) => ({
  kind: 'service', title: 'Oil change', record_date: '2026-12-01',
  mileage_km: 81000, notes: null, severity: null, ...extra,
});

test('groupUnits: types, null rows, getters, cap', () => {
  assert.equal(groupUnits([unit('a'), unit('b')]).length, 1);
  assert.deepEqual(groupUnits('abc'), []);
  assert.deepEqual(groupUnits(42), []);
  assert.deepEqual(groupUnits({}), []);
  assert.deepEqual(groupUnits(Symbol('x')), []);
  assert.deepEqual(groupUnits(null), []);
  assert.equal(groupUnits([null, unit('a'), unit('b')]).length, 1);
  assert.equal(groupUnits(['junk', 7, unit('a'), unit('b')]).length, 1);
  const bad = getter(unit('x'), 'title');
  assert.equal(groupUnits([bad, unit('a'), unit('b')]).length, 1);
  const badAttrs = getter(unit('y'), 'attrs_json');
  assert.equal(groupUnits([badAttrs, unit('a'), unit('b')]).length, 1);
  // Row past the 10,000-row cap is never read.
  assert.deepEqual(groupUnits(beyondCap(10000, null)), []);
  // attrs_json: non-string / oversize / non-object never coerced.
  const coerced = unit('c', {}, {
    attrs_json: { toString: () => '{"rooms":3,"area_m2":125}' },
  });
  assert.deepEqual(groupUnits([coerced, unit('d', {}, {
    attrs_json: { toString: () => '{"rooms":3,"area_m2":125}' },
  })]), []);
  const huge = unit('e', {}, {
    attrs_json: `{"rooms":3,"area_m2":125,"pad":"${'x'.repeat(100001)}"}`,
  });
  assert.deepEqual(groupUnits([huge, unit('f')]), []);
  assert.deepEqual(groupUnits([
    unit('g', {}, { attrs_json: '[1,2]' }), unit('h', {}, { attrs_json: '42' }),
  ]), []);
});

test('groupUnits: fabricated groups (rooms/area/title/city/dupes)', () => {
  const pair = (attrs, extra = {}) => groupUnits([
    unit('a', attrs, extra), unit('b', attrs, extra),
  ]);
  assert.equal(pair({ rooms: 3, area_m2: 125 }).length, 1);
  assert.equal(pair({ rooms: '3', area_m2: '125.5' }).length, 1);
  assert.deepEqual(pair({ rooms: -3, area_m2: 125 }), []);
  assert.deepEqual(pair({ rooms: 2.5, area_m2: 125 }), []);
  assert.deepEqual(pair({ rooms: 10000, area_m2: 125 }), []);
  assert.deepEqual(pair({ rooms: '1e2', area_m2: 125 }), []);
  assert.deepEqual(pair({ rooms: '3,000', area_m2: 125 }), []);
  assert.deepEqual(pair({ rooms: true, area_m2: 125 }), []);
  assert.deepEqual(pair({ rooms: 3, area_m2: -125 }), []);
  assert.deepEqual(pair({ rooms: 3, area_m2: 1e12 }), []);
  assert.deepEqual(pair({ rooms: 3, area_m2: '0x10' }), []);
  assert.deepEqual(pair({ rooms: 3, area_m2: Infinity }), []);
  // Title: non-string / punctuation-only / invisible-only never group.
  assert.deepEqual(pair({ rooms: 3, area_m2: 125 }, { title: 12345 }), []);
  assert.deepEqual(pair({ rooms: 3, area_m2: 125 }, { title: '!!! ???' }), []);
  assert.deepEqual(pair({ rooms: 3, area_m2: 125 }, { title: ZW + BIDI }), []);
  assert.deepEqual(pair({ rooms: 3, area_m2: 125 }, {
    title: { toString() { throw new Error('boom'); } },
  }), []);
  // City: missing/junk city must not collide across cities.
  assert.deepEqual(pair({ rooms: 3, area_m2: 125 }, { city_id: null }), []);
  assert.deepEqual(pair({ rooms: 3, area_m2: 125 }, { city_id: {} }), []);
  assert.deepEqual(pair({ rooms: 3, area_m2: 125 }, { city_id: Symbol('c') }), []);
  assert.deepEqual(pair({ rooms: 3, area_m2: 125 }, { city_id: 'a b' }), []);
  // Same listing repeated is one listing, not a broker group.
  assert.deepEqual(groupUnits([unit('a'), unit('a')]), []);
  const deduped = groupUnits([unit('a'), unit('a'), unit('b')]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].count, 2);
  assert.deepEqual(deduped[0].listing_ids, ['a', 'b']);
  // Junk listing id never groups.
  assert.deepEqual(groupUnits([
    unit('a', { rooms: 3, area_m2: 125 }, { id: Symbol('i') }),
    unit('b', { rooms: 3, area_m2: 125 }, { id: Symbol('i') }),
  ]), []);
});

test('groupUnits: broker fields sanitized, JSON-safe', () => {
  const groups = groupUnits([
    unit('a', { rooms: 3, area_m2: 125, commission_pct: 2.5 }),
    unit('b', { rooms: 3, area_m2: 128, commission_pct: 99999 }, {
      seller_id: Symbol('s'), price_minor: '300', currency_code: 'egp!',
    }),
    unit('c', { rooms: 3, area_m2: 129, commission_pct: -5 }, {
      seller_id: `evil${BIDI}seller`, price_minor: -1, currency_code: 'EGP',
    }),
    unit('d', { rooms: 3, area_m2: 121, commission_pct: '1e2' }, {
      price_minor: 1e20,
    }),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 4);
  const [a, b, c, d] = groups[0].brokers;
  assert.deepEqual(a, {
    seller_id: 'seller-a', listing_id: 'a', price_minor: 300000000,
    currency_code: 'EGP', commission_pct: 2.5,
  });
  assert.equal(b.seller_id, null);
  assert.equal(b.price_minor, null);
  assert.equal(b.currency_code, null);
  assert.equal(b.commission_pct, null);
  assert.equal(c.seller_id, 'evilseller');
  assert.equal(c.price_minor, null);
  assert.equal(c.commission_pct, null);
  assert.equal(d.price_minor, null);
  assert.equal(d.commission_pct, null);
  assert.doesNotThrow(() => JSON.stringify(groups));
  assert.ok(!JSON.stringify(groups).includes('\u202e'));
});

test('carReportView: types, null rows, getters, cap', () => {
  const ok = carReportView(car(), [rec()]);
  assert.equal(ok.brand, 'Toyota');
  assert.equal(ok.summary.service_records_count, 1);
  for (const junk of [null, undefined, 42, 'car', Symbol('c'), []]) {
    const view = carReportView(junk, [rec()]);
    assert.equal(view.brand, null);
    assert.equal(view.country_code, null);
    assert.equal(view.summary.records_count, 1);
    assert.equal(view.summary.documents.inspection.status, 'unknown');
  }
  assert.equal(carReportView(car(), 'abc').summary.records_count, 0);
  assert.equal(carReportView(car(), {}).summary.records_count, 0);
  assert.equal(carReportView(car(), 42).summary.records_count, 0);
  assert.equal(carReportView(car(), null).summary.records_count, 0);
  const mixed = carReportView(car(), [null, 'junk', rec(), rec({
    kind: 'accident', record_date: '2026-11-01',
  })]);
  assert.equal(mixed.summary.records_count, 2);
  assert.equal(mixed.summary.accidents_count, 1);
  assert.equal(mixed.summary.accident_history, 'reported');
  const badCar = getter(car(), 'brand');
  assert.equal(carReportView(badCar, []).brand, null);
  assert.equal(carReportView(badCar, []).model, 'Camry');
  const badRec = getter(rec(), 'title');
  const view = carReportView(car(), [badRec]);
  assert.equal(view.records[0].title, null);
  assert.equal(view.summary.service_records_count, 1);
  // Record past the 1,000-record cap is never read.
  assert.equal(
    carReportView(car(), beyondCap(1000, null)).summary.records_count, 0);
  // documents_json: non-string / oversize never coerced or parsed whole.
  const coerced = carReportView(car({
    documents_json: { toString: () => '{"inspection":{"expiry":"2999-01-01"}}' },
  }), []);
  assert.equal(coerced.summary.documents.inspection.status, 'unknown');
  const huge = carReportView(car({
    documents_json: `{"inspection":{"expiry":"2999-01-01"},"pad":"${'x'.repeat(100001)}"}`,
  }), []);
  assert.equal(huge.summary.documents.inspection.status, 'unknown');
});

test('carReportView: document expiry never fabricated', () => {
  const doc = (expiry) => carReportView(car({
    documents_json: JSON.stringify({ inspection: { expiry } }),
  }), []).summary.documents.inspection;
  assert.deepEqual(doc('2999-01-01'), { status: 'valid', expiry: '2999-01-01' });
  assert.deepEqual(doc('2000-01-01'), { status: 'expired', expiry: '2000-01-01' });
  for (const junk of [
    'not-a-date', '9999-99-99', '2026-02-30', '2026-13-01', '',
    ' 2999-01-01', '2999-01-01T00:00:00Z', '01/01/2999', 29990101,
    null, {}, ['2999-01-01'], `${BIDI}2999-01-01`, 'x'.repeat(5000),
  ]) {
    assert.deepEqual(doc(junk), { status: 'unknown', expiry: null },
      `expiry ${String(junk).slice(0, 30)}`);
  }
  const leap = doc('2028-02-29');
  assert.equal(leap.expiry, '2028-02-29');
  assert.deepEqual(doc('2026-02-29'), { status: 'unknown', expiry: null });
});

test('carReportView: fields/records sanitized, sort, last service', () => {
  const view = carReportView(car({
    brand: `Toy${BIDI}ota`, model: Symbol('m'), year: '2022',
    mileage_km: -5, country_code: 'eg!', color: 'x'.repeat(5000),
  }), [
    rec({ record_date: 'zzz-not-a-date', title: `Oil${BIDI} change` }),
    rec({ record_date: '2026-10-01', mileage_km: '81000', notes: 42 }),
    rec({ kind: 'accident', record_date: '2026-12-05', severity: Symbol('s') }),
    rec({ kind: Symbol('k'), record_date: '2026-12-06' }),
  ]);
  assert.equal(view.brand, 'Toyota');
  assert.equal(view.model, null);
  assert.equal(view.year, null);
  assert.equal(view.mileage_km, null);
  assert.equal(view.country_code, null);
  assert.ok(view.color.length <= 40);
  assert.equal(view.records.length, 4);
  // Valid dates newest first, invalid date last with date null.
  assert.equal(view.records[0].date, '2026-12-06');
  assert.equal(view.records[0].kind, null);
  assert.equal(view.records[3].date, null);
  assert.equal(view.records[3].title, 'Oil change');
  assert.equal(view.summary.last_service_date, '2026-10-01');
  assert.equal(view.summary.service_records_count, 2);
  assert.equal(view.summary.accidents_count, 1);
  const accident = view.records.find((r) => r.kind === 'accident');
  assert.equal(accident.severity, null);
  const oct = view.records.find((r) => r.date === '2026-10-01');
  assert.equal(oct.mileage_km, null);
  assert.equal(oct.notes, null);
  assert.doesNotThrow(() => JSON.stringify(view));
  assert.ok(!JSON.stringify(view).includes('\u202e'));
  // No valid service date -> null, never the junk string.
  const junkOnly = carReportView(car(), [rec({ record_date: 'zzz' })]);
  assert.equal(junkOnly.summary.last_service_date, null);
  assert.equal(carReportView(car({ year: 1800 }), []).year, null);
  assert.equal(carReportView(car({ year: 2022.5 }), []).year, null);
  assert.equal(carReportView(car({ mileage_km: 1e12 }), []).mileage_km, null);
});

test('lifecycleBody: country validated, fresh object', () => {
  assert.equal(lifecycleBody('EG').country_code, 'EG');
  assert.equal(lifecycleBody('EG').renew_free, true);
  assert.equal('renew_coins' in lifecycleBody('EG'), false);
  for (const junk of [null, undefined, 42, Symbol('c'), {}, ['EG'],
    'eg', 'EGY', 'E1', `EG${BIDI}`, 'x'.repeat(5000), '']) {
    assert.equal(lifecycleBody(junk).country_code, null,
      `country ${String(junk).slice(0, 20)}`);
  }
  const a = lifecycleBody('EG');
  a.lifetimes.cars = 999;
  a.masked_numbers.countries.push('EG');
  assert.equal(lifecycleBody('EG').lifetimes.cars, 60);
  assert.deepEqual(lifecycleBody('EG').masked_numbers.countries, []);
  assert.doesNotThrow(() => JSON.stringify(lifecycleBody(Symbol('c'))));
});

test('catalog lookups: prototype chain and coercion', () => {
  assert.ok(carModels('Toyota').includes('Camry'));
  assert.ok(phoneModels('Apple').includes('iPhone 15'));
  for (const junk of ['__proto__', 'constructor', 'toString',
    'hasOwnProperty', 'valueOf', 'Nope', '', null, undefined, 42,
    Symbol('b'), {}, ['Toyota'],
    { toString: () => 'Toyota' }]) {
    assert.deepEqual(carModels(junk), ['Other'], `carModels ${String(junk)}`);
    assert.deepEqual(phoneModels(junk), ['Other'], `phoneModels ${String(junk)}`);
  }
  assert.deepEqual(carTrims('Toyota', '__proto__'), ['Other']);
  assert.deepEqual(carTrims('Toyota', 'constructor'), ['Other']);
  assert.deepEqual(carTrims('__proto__', 'x'), ['Other']);
  assert.deepEqual(carTrims('constructor', 'prototype'), ['Other']);
  assert.deepEqual(carTrims({ toString: () => 'Toyota' }, 'Camry'), ['Other']);
  assert.deepEqual(carTrims('Toyota', { toString: () => 'Camry' }), ['Other']);
  assert.deepEqual(carTrims(Symbol('b'), Symbol('m')), ['Other']);
  assert.deepEqual(phoneVariants('Apple', '__proto__'),
    { storage: ['Other'], color: ['Other'] });
  assert.deepEqual(phoneVariants('__proto__', 'x'),
    { storage: ['Other'], color: ['Other'] });
  assert.deepEqual(phoneVariants('constructor', 'prototype'),
    { storage: ['Other'], color: ['Other'] });
  assert.deepEqual(phoneVariants({ toString: () => 'Apple' }, 'iPhone 15'),
    { storage: ['Other'], color: ['Other'] });
  assert.ok(Array.isArray(carTrims('Toyota', 'Camry')));
});

test('catalogPayload: name/options prototype and junk', () => {
  assert.equal(catalogPayload('cars', { country: 'EG' }).kind, 'brands');
  assert.equal(catalogPayload('nope', { country: 'EG' }), null);
  for (const junk of ['__proto__', 'constructor', 'toString',
    'hasOwnProperty', '', null, undefined, 42, Symbol('n'), {},
    { toString: () => 'cars' }, 'x'.repeat(5000)]) {
    assert.equal(catalogPayload(junk, { country: 'EG' }), null,
      `name ${String(junk).slice(0, 20)}`);
  }
  // Junk options never throw; defaults apply.
  assert.equal(catalogPayload('cars', null).kind, 'brands');
  assert.equal(catalogPayload('cars', 42).kind, 'brands');
  assert.equal(catalogPayload('cars', 'junk').kind, 'brands');
  const badOpts = getter({ country: 'EG' }, 'brand');
  assert.equal(catalogPayload('cars', badOpts).kind, 'brands');
  assert.equal(catalogPayload('cars', { lang: Symbol('l'), country: 'EG' }).kind,
    'brands');
});

test('catalogPayload: brand/model junk never throws or echoes raw', () => {
  const trims = catalogPayload('cars', {
    brand: 'Toyota', model: '__proto__', country: 'EG',
  });
  assert.deepEqual(trims.entries, [{ key: 'Other', label: 'Other' }]);
  const models = catalogPayload('cars', { brand: '__proto__', country: 'EG' });
  assert.deepEqual(models.entries, [{ key: 'Other', label: 'Other' }]);
  const variants = catalogPayload('phones', {
    brand: 'Apple', model: '__proto__', country: 'EG',
  });
  assert.deepEqual(variants.storage, ['Other']);
  assert.deepEqual(variants.color, ['Other']);
  for (const junk of [Symbol('b'), {}, 42, ['Toyota'],
    { toString: () => 'Toyota' }]) {
    const payload = catalogPayload('cars', { brand: junk, country: 'EG' });
    assert.equal(payload.kind, 'brands');
    assert.doesNotThrow(() => JSON.stringify(payload));
  }
  const bidi = catalogPayload('cars', {
    brand: `Toy${BIDI}ota`, model: `Cam${ZW}ry`, country: 'EG',
  });
  assert.ok(!JSON.stringify(bidi).includes('\u202e'));
  assert.ok(bidi.brand.length <= 80);
  const huge = catalogPayload('cars', {
    brand: 'x'.repeat(5000), country: 'EG',
  });
  assert.ok(huge.brand.length <= 80);
  assert.deepEqual(huge.entries, [{ key: 'Other', label: 'Other' }]);
});

test('catalogPayload: taxonomy country prototype, labels are copies', () => {
  const eg = catalogPayload('appliance_types', { lang: 'ar', country: 'EG' });
  const fridge = eg.entries.find((e) => e.key === 'refrigerator');
  assert.ok(fridge.label.length > 0);
  assert.equal(typeof fridge.label, 'string');
  for (const junkCountry of ['__proto__', 'constructor', 'toString',
    Symbol('c'), {}, 42, 'eg', 'EGY']) {
    const payload = catalogPayload('appliance_types', {
      lang: 'ar', country: junkCountry,
    });
    for (const entry of payload.entries) {
      assert.equal(typeof entry.label, 'string');
      assert.equal(entry.label_ar_by_country, undefined);
    }
    assert.doesNotThrow(() => JSON.stringify(payload));
  }
  // Mutating a returned payload must not corrupt the catalog.
  fridge.labels.en = 'HACKED';
  fridge.search_synonyms_ar.push('HACKED');
  if (fridge.countries) fridge.countries.push('XX');
  const again = catalogPayload('appliance_types', { lang: 'en', country: 'EG' });
  const fridge2 = again.entries.find((e) => e.key === 'refrigerator');
  assert.equal(fridge2.label, 'Refrigerator');
  assert.equal(fridge2.labels.en, 'Refrigerator');
  assert.ok(!fridge2.search_synonyms_ar.includes('HACKED'));
  // Country-filtered entries: livestock breeds are EG-only rows exist.
  const sa = catalogPayload('livestock_breeds', { lang: 'en', country: 'SA' });
  const egBreeds = catalogPayload('livestock_breeds', {
    lang: 'en', country: 'EG',
  });
  const count = (p) => Object.values(p.groups)
    .reduce((n, rows) => n + rows.length, 0);
  assert.ok(count(egBreeds) >= count(sa));
});

test('catalog aliasing: trims/variants payloads are copies', () => {
  const trims = carTrims('Proton', 'Saga');
  trims.push('HACKED');
  assert.ok(!carTrims('Proton', 'Saga').includes('HACKED'));
  const variants = phoneVariants('Apple', 'iPhone 15');
  variants.storage.push('HACKED');
  variants.color.push('HACKED');
  const again = phoneVariants('Apple', 'iPhone 15');
  assert.ok(!again.storage.includes('HACKED'));
  assert.ok(!again.color.includes('HACKED'));
  const payload = catalogPayload('phones', {
    brand: 'Apple', model: 'iPhone 15', country: 'EG',
  });
  payload.storage.push('HACKED');
  assert.ok(!phoneVariants('Apple', 'iPhone 15').storage.includes('HACKED'));
  const models = carModels('Toyota');
  models.push('HACKED');
  assert.ok(!carModels('Toyota').includes('HACKED'));
});

test('legacyMapPayload: deep copy, mutation cannot corrupt', () => {
  const first = legacyMapPayload();
  assert.equal(typeof first, 'object');
  const keys = Object.keys(first);
  assert.ok(keys.length > 0);
  const snapshot = JSON.stringify(first);
  first.__hacked__ = true;
  const nested = first[keys[0]];
  if (nested && typeof nested === 'object') nested.__hacked__ = true;
  const second = legacyMapPayload();
  assert.equal(second.__hacked__, undefined);
  assert.equal(JSON.stringify(second), snapshot);
  assert.notEqual(first, second);
});

test('valid batch-3 behaviour preserved', () => {
  const groups = groupUnits([unit('a'), unit('b', {
    rooms: 3, area_m2: 128, commission_pct: 2,
  })]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 2);
  assert.deepEqual(groups[0].listing_ids, ['a', 'b']);
  const view = carReportView(car({
    documents_json: JSON.stringify({
      inspection: { expiry: '2999-01-01' },
      insurance: { expiry: '2000-01-01' },
    }),
  }), [rec(), rec({ kind: 'accident', record_date: '2026-11-01' })]);
  assert.equal(view.summary.documents.inspection.status, 'valid');
  assert.equal(view.summary.documents.insurance.status, 'expired');
  assert.equal(view.summary.documents.registration.status, 'unknown');
  assert.equal(view.summary.last_service_date, '2026-12-01');
  assert.equal(lifecycleBody('SA').country_code, 'SA');
  assert.ok(carTrims('Toyota', 'Camry').includes('LE'));
  assert.ok(phoneVariants('Apple', 'iPhone 15').storage.includes('128GB'));
  const cars = catalogPayload('cars', { brand: 'Toyota', country: 'EG' });
  assert.equal(cars.kind, 'models');
  assert.ok(cars.entries.some((e) => e.key === 'Camry'));
  const brands = catalogPayload('cars', { country: 'EG' });
  assert.equal(brands.years.length, 31);
  // Junk that must stay rejected even though valid paths work.
  assert.deepEqual(carModels('__proto__'), ['Other']);
  assert.equal(catalogPayload('__proto__', { country: 'EG' }), null);
  assert.deepEqual(groupUnits([unit('a'), unit('a')]), []);
});
