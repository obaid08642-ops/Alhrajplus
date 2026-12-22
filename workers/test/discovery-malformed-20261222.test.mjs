import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMapBounds, parseMapLimit, parseReverseParams, roundCoord,
  validateCollectionInput, validateListingIdInput, sharePack,
  formatMinor, validateSeedPack,
} from '../src/discovery.mjs';

const fold = (str, zero) => [...str].map((c) => (
  c >= '0' && c <= '9' ? String.fromCodePoint(zero + Number(c)) : c
)).join('');

const seed = () => ({
  schema_version: 1,
  country: 'EG',
  categories: [{ id: 'eg-cat-cars', slug: 'cars', name_ar: 'x', parent_id: null }],
  locations: [
    { id: 'eg-c', slug: 'eg-c', name_ar: 'x', name_en: 'Cairo', parent_id: null, level: 'adm1', lat: 30, lng: 31, is_active: 1, sort_order: 1 },
    { id: 'eg-c-01', slug: 'eg-c-01', name_ar: 'x', name_en: 'Nasr City', parent_id: 'eg-c', level: 'adm2', lat: 30, lng: 31, is_active: 1, sort_order: 1 },
  ],
});

test('legit map bounds and limit still parse', () => {
  const r = parseMapBounds({ min_lat: '29.9', max_lat: '30.1', min_lng: '31', max_lng: '31.5' });
  assert.deepEqual(r.bounds, { min_lat: 29.9, max_lat: 30.1, min_lng: 31, max_lng: 31.5 });
  assert.equal(parseMapLimit('50'), 50);
  assert.equal(parseMapLimit('9999'), 200);
  assert.equal(parseMapLimit(''), 200);
});

test('map bounds accept Arabic-Indic, Eastern and fullwidth digits', () => {
  for (const zero of [0x0660, 0x06f0, 0xff10]) {
    const r = parseMapBounds({
      min_lat: fold('30', zero), max_lat: fold('31', zero),
      min_lng: fold('31', zero), max_lng: fold('32', zero),
    });
    assert.deepEqual(r.bounds, { min_lat: 30, max_lat: 31, min_lng: 31, max_lng: 32 });
    assert.equal(parseMapLimit(fold('25', zero)), 25);
  }
});

test('hex, boolean and array coordinates/limits are rejected', () => {
  assert.equal(parseMapBounds({ min_lat: '0x10', max_lat: '0x20', min_lng: '0', max_lng: '1' }).error,
    'lat_bounds_out_of_range');
  assert.equal(parseMapLimit('0x10'), null);
  assert.equal(parseMapLimit(true), null);
  assert.equal(parseMapLimit([10]), null);
});

test('null params return an error instead of throwing', () => {
  assert.ok(parseMapBounds(null).bounds);
  assert.equal(parseReverseParams(null).error, 'lat_lng_invalid');
});

test('reverse params accept a plain object like map bounds do', () => {
  assert.deepEqual(parseReverseParams({ lat: '30', lng: '31' }), { lat: 30, lng: 31, lang: 'ar' });
});

test('roundCoord rounds finite numbers and nulls everything else', () => {
  assert.equal(roundCoord(30.123456), 30.123);
  assert.equal(roundCoord(null), null);
  assert.equal(roundCoord(NaN), null);
  assert.equal(roundCoord(Infinity), null);
  assert.equal(roundCoord('30.123456'), null);
});

test('listing ids are trimmed and deduped after trimming', () => {
  assert.deepEqual(
    validateCollectionInput({ title: ' abc ', listing_ids: [' a ', 'a', 'b'] }),
    { title: 'abc', listingIds: ['a', 'b'] },
  );
  assert.equal(validateListingIdInput({ listing_id: ' a ' }), 'a');
});

test('share pack keeps a dot-segment key inside /listings/', () => {
  const listing = { country_code: 'EG', slug: '..', id: '1', title: 't', price_minor: 100, currency_code: 'EGP' };
  assert.equal(sharePack({ siteUrl: 'https://example.com', listing }).url,
    'https://example.com/eg/listings/%2E%2E');
  assert.equal(sharePack({ siteUrl: 'https://example.com', listing: { ...listing, slug: 'car-1' } }).url,
    'https://example.com/eg/listings/car-1');
});

test('share pack never prints NaN or negative prices', () => {
  const base = { country_code: 'EG', slug: 'a', title: 't', currency_code: 'EGP' };
  for (const price_minor of [NaN, Infinity, -500, 10.5, '100']) {
    const pack = sharePack({ siteUrl: 'https://example.com', listing: { ...base, price_minor } });
    assert.equal(pack.price_text, '');
    assert.equal(pack.og['product:price:amount'], null);
  }
  const ok = sharePack({ siteUrl: 'https://example.com', listing: { ...base, price_minor: 1050 } });
  assert.equal(ok.price_text, '10.50 EGP');
  assert.equal(formatMinor(100), '1');
  assert.equal(formatMinor(NaN), '');
});

test('valid seed pack still passes', () => {
  assert.deepEqual(validateSeedPack(seed()), []);
});

test('seed pack with null category row returns errors, never throws', () => {
  const pack = seed();
  pack.categories = [null];
  assert.ok(validateSeedPack(pack).includes('category_id_missing'));
});

test('seed pack with null location row returns errors, never throws', () => {
  const pack = seed();
  pack.locations = [null];
  assert.ok(validateSeedPack(pack).includes('location_id_missing'));
});

test('seed pack with mixed malformed rows reports each bad row', () => {
  const pack = seed();
  pack.categories = [null, 'x', 42, pack.categories[0]];
  const errors = validateSeedPack(pack);
  assert.equal(errors.filter((e) => e === 'category_id_missing').length, 3);
});
