import test from 'node:test';
import assert from 'node:assert/strict';
import { attentionReasons, duplicateCandidates, profileCompleteness }
  from '../src/seller-ops.mjs';

test('duplicate warning folds Arabic and digits, own live only', () => {
  const out = duplicateCandidates(
    { title: 'ايفون ١٥ برو ماكس 256', category: 'phones', price: 3000 },
    [{ id: 'a', title: 'آيفون 15 برو ماكس 256 للبيع',
       category: 'phones', price: 3100, status: 'active' },
     { id: 'b', title: 'آيفون 15 برو ماكس 256',
       category: 'phones', price: 3000, status: 'sold' }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].similarity, 100);
  assert.ok(out[0].reasons.includes('close_price'));
});

test('profile completeness counts only real facts', () => {
  assert.equal(profileCompleteness({}).score, 0);
  assert.equal(profileCompleteness({
    display_name: 'Ahmed', phone_verified_at: 123,
    email_verified_at: 123 }).score, 50);
  assert.equal(profileCompleteness(
    { phone_verified: 'yes' }).score, 0);
});

test('attention reasons for stale weak listing', () => {
  const now = Date.UTC(2026, 11, 30);
  assert.deepEqual(attentionReasons({
    status: 'active', created_at: now - 20 * 86400000,
    views: 3, quality_score: 40, media_count: 1 }, now),
  ['stale_low_views', 'low_quality', 'few_photos']);
  assert.deepEqual(attentionReasons({
    status: 'sold', created_at: now - 20 * 86400000 }, now), []);
});
