// Catalog data behind the posting pickers (owner report
// 2027-01-01): phone/car brand lists, brand -> model cascade,
// year list, and server acceptance of the explicit other/manual
// value and of a picked year.
import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogPayload, carModels, phoneModels } from '../src/groupc.mjs';
import { validateAttrsAgainstSchema } from '../src/listings.mjs';

test('phone brands list includes Samsung/Huawei/Apple + Other', () => {
  const payload = catalogPayload('phones', { lang: 'ar' });
  const keys = payload.entries.map((e) => e.key);
  for (const brand of ['Samsung', 'Huawei', 'Apple']) {
    assert.ok(keys.includes(brand), `phones brands include ${brand}`);
  }
  assert.ok(keys.includes('Other'), 'explicit other row exists');
  assert.ok(keys.length >= 15, `brand list is real (${keys.length})`);
});

test('picking a phone brand fills its models', () => {
  const samsung = catalogPayload('phones', { brand: 'Samsung' });
  assert.ok(samsung.entries.some((e) => e.key.startsWith('Galaxy S')),
    'Samsung models are Galaxy models');
  assert.ok(phoneModels('Apple').some((m) => m.startsWith('iPhone')),
    'Apple models are iPhones');
  assert.ok(phoneModels('Huawei').length > 1, 'Huawei models exist');
  assert.deepEqual(phoneModels('NoSuchBrand'), ['Other'],
    'unknown brand degrades to the explicit other row only');
});

test('car brands list includes Toyota/Mercedes-Benz/BMW + Other', () => {
  const payload = catalogPayload('cars', { lang: 'ar' });
  const keys = payload.entries.map((e) => e.key);
  for (const brand of ['Toyota', 'Mercedes-Benz', 'BMW']) {
    assert.ok(keys.includes(brand), `car brands include ${brand}`);
  }
  assert.ok(keys.includes('Other'));
  assert.ok(keys.length >= 50, `brand list is real (${keys.length})`);
  // Year list ships with the car catalog, descending from next year.
  assert.ok(Array.isArray(payload.years) && payload.years.length >= 30);
  assert.ok(Number(payload.years[0]) > Number(payload.years[1]));
});

test('picking a car brand fills models, model fills trims', () => {
  assert.ok(carModels('Toyota').includes('Camry'));
  assert.ok(carModels('BMW').length > 1);
  const trims = catalogPayload('cars', { brand: 'Toyota', model: 'Camry' });
  assert.ok(trims.entries.length > 1, 'Camry trims exist');
  assert.ok(trims.entries.some((e) => e.key === 'Other'));
});

test('server accepts other/manual brand and a picked year', () => {
  const fields = [
    { key: 'brand', type: 'catalog', catalog: 'phones', required: true },
    { key: 'model', type: 'catalog', catalog: 'phones', required: true },
    { key: 'year', type: 'number', required: true, min: 1920, max: 2027 },
    { key: 'transmission', type: 'select', required: false,
      options_detail: [{ key: 'automatic' }, { key: 'manual' }] },
  ];
  assert.equal(validateAttrsAgainstSchema(fields, {
    brand: 'other', brand_other: 'Tecno', model: 'other',
    model_other: 'Spark 20', year: '2024', transmission: 'automatic',
  }, 'smartphones').ok, true);
  assert.equal(validateAttrsAgainstSchema(fields, {
    brand: 'Samsung', model: 'Galaxy S24', year: 2024,
  }, 'smartphones').ok, true);
  // Closed select lists stay closed: inventing "other" there fails,
  // which is why the clients only offer it where taxonomy allows.
  assert.equal(validateAttrsAgainstSchema(fields, {
    brand: 'Samsung', model: 'Galaxy S24', year: 2024,
    transmission: 'other',
  }, 'smartphones').ok, false);
});

import { catalogPayloadFromRows, optionRowsToEntries,
  optionSetKeysForCatalog } from '../src/groupc.mjs';
import fs from 'node:fs';

test('complete lineages: every iPhone, Toyota, Samsung families', () => {
  const apple = phoneModels('Apple');
  for (const m of ['iPhone', 'iPhone 3G', 'iPhone 4s', 'iPhone 5c',
    'iPhone SE (1st generation)', 'iPhone X', 'iPhone XR',
    'iPhone 12 mini', 'iPhone 16e', 'iPhone Air', 'iPhone 17',
    'iPhone 17 Pro Max']) {
    assert.ok(apple.includes(m), `Apple includes ${m}`);
  }
  assert.ok(apple.length >= 50, `Apple models ${apple.length}`);
  const toyota = carModels('Toyota');
  for (const m of ['Camry', 'Corolla', 'Land Cruiser', 'Supra',
    'Celica', 'MR2', '2000GT', 'bZ4X', 'GR Yaris', 'Tacoma',
    'Tundra', '4Runner', 'Century', 'Crown']) {
    assert.ok(toyota.includes(m), `Toyota includes ${m}`);
  }
  assert.ok(toyota.length >= 120, `Toyota models ${toyota.length}`);
  const samsung = phoneModels('Samsung');
  assert.ok(samsung.length >= 180, `Samsung models ${samsung.length}`);
  for (const m of ['Galaxy S', 'Galaxy Note 20 Ultra',
    'Galaxy Z Fold 7', 'Galaxy A56', 'Galaxy M56']) {
    assert.ok(samsung.includes(m), `Samsung includes ${m}`);
  }
  assert.ok(catalogPayload('cars', {}).entries.length >= 80);
  assert.ok(catalogPayload('phones', {}).entries.length >= 20);
});

test('DB rows shape catalog payload with country isolation', () => {
  const rows = [
    { country_code: '*', set_key: 'phones.brand', subcategory_key: '',
      parent_value: '', value_key: 'Samsung', label_ar: 'Samsung',
      label_en: 'Samsung', labels_json: '{}', sort_order: 0,
      is_active: 1 },
    { country_code: '*', set_key: 'phones.brand', subcategory_key: '',
      parent_value: '', value_key: 'Apple', label_ar: 'Apple',
      label_en: 'Apple', labels_json: '{}', sort_order: 1,
      is_active: 1 },
    // EG exclusion of Apple + EG dialect label for Samsung.
    { country_code: 'EG', set_key: 'phones.brand', subcategory_key: '',
      parent_value: '', value_key: 'Apple', label_ar: 'Apple',
      label_en: 'Apple', labels_json: '{}', sort_order: 1,
      is_active: 0 },
    { country_code: 'EG', set_key: 'phones.brand', subcategory_key: '',
      parent_value: '', value_key: 'Samsung', label_ar: 'سامسونج',
      label_en: 'Samsung', labels_json: '{}', sort_order: 0,
      is_active: 1 },
  ];
  const eg = catalogPayloadFromRows('phones',
    { 'phones.brand': rows }, { country: 'EG', lang: 'ar' });
  assert.equal(eg.source, 'db');
  assert.deepEqual(eg.entries.map((e) => e.key), ['Samsung'],
    'EG exclusion removes Apple only in EG');
  assert.equal(eg.entries[0].label, 'سامسونج');
  const sa = catalogPayloadFromRows('phones',
    { 'phones.brand': rows }, { country: 'SA', lang: 'ar' });
  assert.deepEqual(sa.entries.map((e) => e.key), ['Samsung', 'Apple'],
    'SA never sees the EG exclusion/label');
  assert.equal(sa.entries[0].label, 'Samsung');
  assert.equal(catalogPayloadFromRows('phones', {}, { country: 'SA' }),
    null, 'no DB rows -> null so route serves explicit fallback');
  assert.deepEqual(optionSetKeysForCatalog('cars', null, null),
    ['cars.brand', 'cars.year']);
  assert.deepEqual(optionSetKeysForCatalog('phones', 'Apple', 'iPhone 17'),
    ['phones.storage', 'phones.color']);
  const years = optionRowsToEntries([
    { country_code: '*', subcategory_key: '', parent_value: '',
      value_key: '2027', label_ar: '2027', sort_order: 0, is_active: 1 },
  ], 'SA', 'ar');
  assert.equal(years[0].key, '2027');
});

test('migration 0080 seed carries complete catalogs + years', () => {
  const sql = fs.readFileSync(
    new URL('../migrations/0080_taxonomy_options.sql', import.meta.url),
    'utf8');
  for (const needle of ['taxonomy_option_sets', 'taxonomy_options',
    "'phones.model'", "'iPhone 17 Pro Max'", "'iPhone 3GS'",
    "'cars.model'", "'Land Cruiser Prado'", 'production_years',
    "'electronics.model'", "'kids.brand'", "'sports.brand'",
    "'cars.year'", "'2027'"]) {
    assert.ok(sql.includes(needle), `0080 includes ${needle}`);
  }
});
