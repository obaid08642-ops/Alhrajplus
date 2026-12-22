// Malformed-input hardening for groupb.mjs (2026-12-22 watch slice).
// Every case was first reproduced against the original file; see
// README-RAISE.md in the staging folder for the defect list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  boostState, carFingerprint, computePricePosition, iso, majorFromMinor,
  mergeCarTimeline, movingLabel, newPossessionCode, odometerAnomalies,
  possessionPublicBlock, priceDropView, priceVoteAggregate, publicShare,
  qualityScore, reconfirmDue, tradeInDifference, validateCarTimelineInput,
  validateMovingInput, validatePossessionCompleteInput,
  validatePriceDropInput, validateQualityInput, validateReserveInput,
  validateShareInput, validateTradeInInput, validateTranslateInput,
  voteWeight,
} from '../src/groupb.mjs';

const now = Date.UTC(2026, 11, 22, 12);
const DAY = 86400_000;
const getter = (obj, key) => Object.defineProperty(obj, key, {
  enumerable: true, get() { throw new Error('boom'); },
});

test('iso/majorFromMinor: no throws, no coercion', () => {
  assert.equal(iso(1e20), null);
  assert.equal(iso(Symbol('x')), null);
  assert.equal(iso('9999999999999'), null);
  assert.equal(iso(NaN), null);
  assert.equal(iso(now), new Date(now).toISOString());
  assert.equal(majorFromMinor(Symbol('x')), null);
  assert.equal(majorFromMinor(10n), null);
  assert.equal(majorFromMinor('0x10'), null);
  assert.equal(majorFromMinor(true), null);
  assert.equal(majorFromMinor(12345), 123.45);
});

test('qualityScore: strict amounts, real photos, visible text', () => {
  assert.equal(qualityScore({ title: 'abcdefghij', price: Symbol('p') })
    .breakdown[3].points, 0);
  assert.equal(qualityScore({ title: 'abcdefghij', price: '0x10' })
    .breakdown[3].points, 0);
  assert.equal(qualityScore({ title: 'abcdefghij', price: [5] })
    .breakdown[3].points, 0);
  assert.equal(qualityScore({ title: 'abcdefghij', price: '5000' })
    .breakdown[3].points, 15);
  assert.equal(qualityScore({
    images: ['javascript:alert(1)', 'data:text/html,x', '\u200b'.repeat(2)],
  }).breakdown[0].count, 0);
  assert.equal(qualityScore({ title: '\u200b'.repeat(20) })
    .breakdown[1].points, 0);
  assert.equal(qualityScore(getter({}, 'title')).score, 0);
  assert.equal(qualityScore({ category: 'jobs',
    custom_fields: { salary_min: '0x10' } }).breakdown[3].points, 0);
});

test('validateQualityInput: circular/BigInt/__proto__ fail closed', () => {
  const circ = {}; circ.self = circ;
  assert.equal(validateQualityInput({ custom_fields: circ }).ok, false);
  assert.equal(validateQualityInput({ custom_fields: { a: 1n } }).ok, false);
  assert.equal(validateQualityInput(
    { custom_fields: JSON.parse('{"__proto__":{"x":1}}') }).ok, false);
  assert.equal(validateQualityInput(getter({}, 'title')).ok, false);
  assert.equal(validateQualityInput({ country_code: 'E!' })
    .value.country_code, null);
  assert.equal(validateQualityInput({ country_code: 'eg' })
    .value.country_code, 'EG');
  assert.equal(validateQualityInput({ title: '\u200b'.repeat(5) }).ok, false);
  assert.equal(validateQualityInput(
    { images: ['javascript:alert(1)'] }).ok, false);
  assert.equal(validateQualityInput(
    { title: 'real title', images: ['a.jpg'] }).ok, true);
});

test('reconfirmDue: unknown confirmation is due, strings never coerce', () => {
  assert.equal(reconfirmDue({ status: 'active', created_at: NaN }, now).due,
    true);
  assert.equal(reconfirmDue(
    { status: 'active', created_at: String(now - 30 * DAY) }, now).due, true);
  assert.equal(reconfirmDue(
    { status: 'active', created_at: now - 30 * DAY }, NaN).due, false);
  assert.equal(reconfirmDue(getter({ status: 'active' }, 'deleted_at'), now)
    .due, false);
  assert.equal(reconfirmDue({ status: 'active', deleted_at: 'false',
    created_at: now - 30 * DAY }, now).due, true);
});

test('share/boost/publicShare: ids, country, timestamps strict', () => {
  assert.equal(validateShareInput(
    { client_share_id: '\u200b'.repeat(8) }).ok, false);
  assert.equal(validateShareInput(
    { client_share_id: 'abcd\u0000efgh' }).ok, false);
  assert.equal(validateShareInput({ client_share_id: 'abcdefgh',
    country_code: 'X'.repeat(5000) }).value.country_code, null);
  assert.equal(validateShareInput(
    { client_share_id: 'share-1234', country_code: 'EG' }).ok, true);
  assert.equal(publicShare(null), null);
  assert.equal(publicShare({ created_at: '9999999999999' }).created_at, null);
  assert.equal(boostState({ boosted_until: Infinity }, now).is_boosted, false);
  assert.equal(boostState(
    { boosted_until: String(now + DAY) }, now).is_boosted, false);
  assert.equal(boostState({ boosted_until: now + DAY }, now).is_boosted, true);
  assert.equal(boostState(getter({}, 'boosted_until'), now).is_boosted, false);
});

test('car timeline: real dates, sanitized merge, sane anomalies', () => {
  assert.equal(validateCarTimelineInput(
    { entries: [{ date: '2024-02-30', odometer_km: 10 }] }).ok, false);
  assert.equal(validateCarTimelineInput(
    { entries: [{ date: '2099-01-01', odometer_km: 10 }] }).ok, false);
  assert.equal(validateCarTimelineInput({ entries: [{
    date: '2024-01-01', odometer_km: 10, kind: '\u200b',
  }] }).ok, false);
  assert.deepEqual(mergeCarTimeline(123, []), []);
  assert.deepEqual(mergeCarTimeline([null], []), []);
  assert.deepEqual(mergeCarTimeline([], 'ab'), []);
  assert.deepEqual(mergeCarTimeline([], [{
    date: '2024-01-01', odometer_km: 1, vin: 'FULLVIN123', user_id: 'victim',
  }]), [{ date: '2024-01-01', odometer_km: 1 }]);
  assert.deepEqual(odometerAnomalies(123), { entries: [], warnings: [] });
  assert.equal(odometerAnomalies([
    { date: '2024-01-01', odometer_km: NaN },
    { date: '2024-02-01', odometer_km: -5 },
  ]).entries.length, 0);
  assert.equal(carFingerprint({ year: {}, make: '\u200b' }, null), null);
  assert.equal(carFingerprint({ make: 'a', year: ' 2020 ' }, 'c'),
    carFingerprint({ make: 'a', year: 2020 }, 'c'));
});

test('moving: NaN now, Feb-30, discount cap, future start', () => {
  assert.equal(validateMovingInput(
    { deadline: '2020-01-01', max_discount_pct: 10 }, NaN).ok, false);
  assert.equal(validateMovingInput({ deadline: '2027-02-30',
    max_discount_pct: 10 }, Date.UTC(2027, 0, 15)).ok, false);
  assert.equal(movingLabel({ started_at: now - DAY, deadline: now + DAY,
    max_discount_pct: 500 }, 10000, now), null);
  assert.equal(movingLabel({ started_at: now - DAY, deadline: Infinity,
    max_discount_pct: 10 }, 10000, now), null);
  assert.equal(movingLabel({ started_at: now - DAY, deadline: now + DAY,
    max_discount_pct: 10 }, Symbol('p'), now).effective_price, undefined);
  assert.equal(movingLabel({ started_at: now + DAY, deadline: now + 2 * DAY,
    max_discount_pct: 10 }, 10000, now), null);
});

test('possession: RNG validated, photo URL real, badge finite', () => {
  assert.throws(() => newPossessionCode(() => [-1, -2, 300, 1.5, 0, 1]),
    /possession_rng_invalid/);
  assert.throws(() => newPossessionCode(() => [1, 2]),
    /possession_rng_invalid/);
  assert.throws(() => newPossessionCode(null), /possession_rng_invalid/);
  assert.equal(newPossessionCode(() => [0, 1, 2, 3, 4, 5]).length, 6);
  assert.equal(possessionPublicBlock({ completed_at: now - 1000,
    badge_expires_at: now + DAY, photo_url: 'javascript:alert(1)' }, now),
    null);
  assert.equal(possessionPublicBlock({ completed_at: now - 1000,
    badge_expires_at: Infinity, photo_url: '/media/x.jpg' }, now), null);
  assert.equal(validatePossessionCompleteInput(
    { code: 'ABC123', photo_url: 'https://' }).ok, false);
  assert.equal(validatePossessionCompleteInput(
    { code: 'ABC123', photo_url: 'https://x y/z' }).ok, false);
  assert.equal(validatePossessionCompleteInput(
    { code: 'ABC123', photo_url: '/media/' }).ok, false);
  assert.equal(validatePossessionCompleteInput(
    { code: 'ABC123', photo_url: 'https://cdn.example/x.jpg' }).ok, true);
});

test('price drop: floor minor >= 1, owner strict boolean', () => {
  assert.equal(validatePriceDropInput(
    { pct: 10, interval_days: 7, floor_price: 0.001 }, 10000).ok, false);
  assert.equal(validatePriceDropInput(
    { pct: 10, interval_days: 7, floor_price: 50 }, '10000').ok, false);
  const row = { status: 'active', pct: 10, interval_days: 7,
    floor_price_minor: 5000, next_drop_at: now, created_at: now,
    updated_at: now };
  assert.equal(priceDropView(row, 'false').floor_price, undefined);
  assert.equal(priceDropView(row, true).floor_price, 50);
  assert.equal(priceDropView(
    { status: 'active', next_drop_at: 1e20 }, false).next_drop_at, null);
});

test('position/votes: scalar voters, strict numbers, floor weight', () => {
  assert.equal(computePricePosition(10000, '12345678'), null);
  assert.equal(computePricePosition(Symbol('p'), Array(8).fill(10000)), null);
  assert.equal(computePricePosition('10000', Array(8).fill(9000)), null);
  assert.equal(voteWeight(NaN, now), 0.5);
  assert.equal(voteWeight(String(now - 1000), now), 0.5);
  assert.equal(voteWeight(now - 30 * DAY, now), 1.0);
  const objectVoters = Array.from({ length: 5 }, () => ({
    user_id: {}, vote: 'fair', price_at_vote_minor: 10000,
  }));
  assert.equal(priceVoteAggregate(objectVoters, 10000).available, false);
  const mixed = [1, '1', 2, '2', 3].map((u) => ({
    user_id: u, vote: 'fair', price_at_vote_minor: 10000,
  }));
  assert.equal(priceVoteAggregate(mixed, 10000).available, false);
  assert.equal(priceVoteAggregate(123, 10000).available, false);
  const symbolWeight = Array.from({ length: 5 }, (_, i) => ({
    user_id: 'u' + i, vote: 'fair', price_at_vote_minor: 10000,
    weight: Symbol('w'),
  }));
  assert.equal(priceVoteAggregate(symbolWeight, 10000).available, true);
});

test('reserve/trade-in/translate: visible text, hasOwn languages', () => {
  assert.equal(validateReserveInput(
    { message: '\u200b'.repeat(10) + '\u0000' }).ok, false);
  assert.equal(validateReserveInput({ message: 'please hold it' }).ok, true);
  assert.equal(validateTradeInInput(
    { trade_in_value: 10, trade_in_title: '\u200b\u200b' }).ok, false);
  assert.equal(tradeInDifference(10000, undefined), null);
  assert.equal(tradeInDifference(10000, Symbol('v')), null);
  assert.equal(tradeInDifference(10000, -5000), null);
  assert.equal(tradeInDifference(10000, 4000).estimated_difference, 60);
  assert.equal(validateTranslateInput({ target_lang: '__proto__' }).ok, false);
  assert.equal(validateTranslateInput({ target_lang: 'constructor' }).ok,
    false);
  assert.equal(validateTranslateInput({ target_lang: 'ar',
    country_code: 'X'.repeat(100) }).value.country_code, null);
  assert.equal(validateTranslateInput({ target_lang: 'ar' }).ok, true);
});
