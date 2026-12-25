// Matrix 2026-12-25: listing detail/by-slug remaining 13 keys/route.
// 10 implemented from real D1 sources (availability/confirmed stamps,
// seller vacation/verification, confirmed sold price, car file,
// condition block, seller type basis, renew_count/price_updated_at
// via migration 0036); price_percentile, identifiers and
// saved_search_alerts_dispatched_at have no D1 source and stay absent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  carFileSummary, conditionBlock, confirmedAvailableAt,
  confirmedSoldPrice, sellerTypeBasis, sellerVacationBlock,
  sellerVerificationBlock,
} from '../src/listings.mjs';

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const DAY = 86400000;

test('confirmed_available_at: fresh only, active only, never future', () => {
  const base = {
    status: 'active', expires_at: NOW + DAY, is_demo: 0,
    availability_confirmed_at: NOW - 13 * DAY,
  };
  assert.equal(confirmedAvailableAt(base, NOW),
    new Date(NOW - 13 * DAY).toISOString());
  assert.equal(confirmedAvailableAt(
    { ...base, availability_confirmed_at: NOW - 15 * DAY }, NOW), null);
  assert.equal(confirmedAvailableAt(
    { ...base, availability_confirmed_at: NOW + DAY }, NOW), null);
  assert.equal(confirmedAvailableAt(
    { ...base, status: 'sold' }, NOW), null);
  assert.equal(confirmedAvailableAt(
    { ...base, is_demo: 1 }, NOW), null);
  assert.equal(confirmedAvailableAt(
    { ...base, availability_confirmed_at: null }, NOW), null);
});

test('seller_vacation: active and unexpired only', () => {
  assert.deepEqual(sellerVacationBlock(
    { active: 1, ends_at: NOW + DAY, message: 'away' }, NOW),
    { ends_at: new Date(NOW + DAY).toISOString(), message: 'away' });
  assert.equal(sellerVacationBlock(
    { active: 1, ends_at: NOW - DAY, message: 'x' }, NOW), null);
  assert.equal(sellerVacationBlock(
    { active: 0, ends_at: NOW + DAY, message: 'x' }, NOW), null);
  assert.equal(sellerVacationBlock(null, NOW), null);
});

test('seller_verification: tier ladder from real stamps only', () => {
  const none = sellerVerificationBlock({});
  assert.equal(none.tier, 'none');
  assert.equal(none.tier_level, 0);
  assert.equal(none.identity_expires_at, null);
  assert.equal(none.levels[3].status, 'missing');
  assert.equal(none.levels[3].number_masked, null);
  const full = sellerVerificationBlock({
    phone_verified_at: NOW - DAY, email_verified_at: NOW - DAY,
    identity_verified_at: NOW - DAY, licence_verified_at: NOW - DAY,
  });
  assert.equal(full.tier, 'licence');
  assert.equal(full.tier_level, 3);
  assert.equal(full.phone_verified, true);
  assert.equal(full.identity_verified, true);
  assert.equal(full.identity_expired, false);
  assert.equal(full.levels[0].basis, 'otp');
  assert.equal(full.levels[3].basis, 'admin_review');
  const contact = sellerVerificationBlock(
    { phone_verified_at: NOW - DAY });
  assert.equal(contact.tier, 'contact');
});

test('confirmed_sold_price: both consents or nothing', () => {
  const deal = {
    status: 'confirmed', seller_id: 's1', buyer_id: 'b1',
    final_price_minor: 1234500, currency_code: 'SAR',
    confirmed_at: NOW - DAY,
    consent_json: JSON.stringify({ s1: true, b1: true }),
  };
  assert.deepEqual(confirmedSoldPrice(deal), {
    price: 12345, currency_code: 'SAR',
    confirmed_at: new Date(NOW - DAY).toISOString(),
    basis: 'both_parties_confirmed',
  });
  assert.equal(confirmedSoldPrice({
    ...deal, consent_json: JSON.stringify({ s1: true }),
  }), null);
  assert.equal(confirmedSoldPrice({
    ...deal, consent_json: JSON.stringify({ s1: true, b1: false }),
  }), null);
  assert.equal(confirmedSoldPrice({ ...deal, status: 'pending' }), null);
  assert.equal(confirmedSoldPrice(null), null);
});

test('car_file: owner-reported summary, share token never invented', () => {
  const out = carFileSummary({
    brand: 'Toyota', model: 'Camry', trim: 'LE', year: 2022,
    mileage_km: 45000,
    documents_json: JSON.stringify({
      registration: { expiry: '2027-06-01' },
      inspection: { expiry: '2026-12-01' },
    }),
  }, [
    { kind: 'service', record_date: '2026-11-01', severity: null },
    { kind: 'repair', record_date: '2026-09-01', severity: null },
    { kind: 'accident', record_date: '2026-08-01', severity: 'minor' },
  ], NOW);
  assert.equal(out.owner_reported, true);
  assert.equal(out.records_count, 3);
  assert.equal(out.service_records_count, 2);
  assert.equal(out.accidents_count, 1);
  assert.equal(out.accident_history, 'minor');
  assert.equal(out.last_service_date, '2026-11-01');
  assert.equal(out.documents.registration.status, 'valid');
  assert.equal(out.documents.inspection.status, 'expired');
  assert.equal(out.documents.insurance.status, 'unknown');
  assert.deepEqual(out.car, {
    brand: 'Toyota', model: 'Camry', trim: 'LE', year: 2022,
  });
  assert.equal(out.share, null);
  assert.equal(carFileSummary(null, [], NOW), null);
});

test('condition_block: exact port incl aliases, scoping, badges', () => {
  const car = conditionBlock({
    paint_status: 'factory_paint', accident_history: 'none',
    inspection_status: 'recent', service_history: 'documented',
  }, 'cars');
  assert.equal(car.grade, 'excellent');
  assert.deepEqual(car.badges,
    ['fabrika', 'no_accidents', 'inspected', 'documented_service']);
  assert.equal(car.declared_not_verified, true);
  // Arabic legacy alias resolves (taxonomy LEGACY_VALUE_ALIASES).
  const alias = conditionBlock({
    accident_history: 'حوادث كبيرة', paint_status: 'رش داخلي',
  }, 'cars');
  assert.equal(alias.grade, 'needs_attention');
  assert.equal(alias.items[0].value, 'interior_respray');
  // Paint keys stuffed on a phone mint nothing (category scoping).
  const phone = conditionBlock({
    paint_status: 'factory_paint', accident_history: 'none',
    battery_health: 92, repair_history: 'never',
  }, 'phones');
  assert.deepEqual(phone.items.map((i) => i.key),
    ['repair_history', 'battery_health']);
  assert.deepEqual(phone.badges, ['battery_85_plus', 'never_repaired']);
  // One signal is a fact, not a grade; unknown value caps at fair.
  assert.equal(conditionBlock({ condition: 'new' }, 'cars').grade, null);
  const unknown = conditionBlock(
    { condition: 'new', warranty: 'active', service_history: 'mystery' }, 'cars');
  assert.equal(unknown.grade, 'fair');
  assert.equal(conditionBlock({}, 'cars').items.length, 0);
});

test('seller_type_basis: declared/account/storefront/volume', () => {
  assert.deepEqual(sellerTypeBasis({}, {}, 0), []);
  assert.deepEqual(
    sellerTypeBasis({ seller_type: 'dealer', agent_license: '123' },
      {}, 0),
    ['declared', 'declared_licence']);
  assert.deepEqual(sellerTypeBasis({}, {
    profile_json: JSON.stringify({ account_type: 'company' }),
    storefront: {
      store_name: 'Shop', store_description: 'd',
      business_hours_json: '{}',
    },
  }, 10), ['account', 'storefront', 'active_volume']);
  // Bare store name (form-save default) is not a storefront.
  assert.deepEqual(sellerTypeBasis({}, {
    storefront: { store_name: 'Shop', business_hours_json: '{}' },
  }, 9), []);
  // Seeker stale employer fields do not classify.
  assert.deepEqual(sellerTypeBasis(
    { post_type: 'seeker', employer_type: 'company' }, {}, 0), []);
});
