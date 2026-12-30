import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  modelLadder, modelFamilyTier, relaxedModelQueries,
  diversifyBySeller, freshnessBucket,
} from '../src/search-rank.mjs';

test('model ladder drops trims one at a time', () => {
  assert.deepEqual(modelLadder('15 Pro Max'),
    ['15 pro max', '15 pro', '15']);
  assert.deepEqual(modelLadder('Galaxy S24 Ultra'),
    ['galaxy s24 ultra', 'galaxy s24']);
  assert.deepEqual(modelLadder(''), []);
});

test('family tier: exact, trim, base, generation, unrelated', () => {
  assert.equal(modelFamilyTier('15 pro max', '15 pro max'), 0);
  assert.equal(modelFamilyTier('15 pro max', '15 pro'), 1);
  assert.equal(modelFamilyTier('15 pro max', '15'), 2);
  assert.equal(modelFamilyTier('15', '15 pro'), 2);
  assert.equal(modelFamilyTier('15 pro', '16 pro'), 3);
  assert.equal(modelFamilyTier('15 pro', '14 pro'), 3);
  assert.equal(modelFamilyTier('15 pro', '17 pro'), null);
  assert.equal(modelFamilyTier('15 pro', 'galaxy s24'), null);
  assert.equal(modelFamilyTier('', '15'), null);
});

test('relaxed queries only drop trailing trims', () => {
  assert.deepEqual(relaxedModelQueries('iphone 15 pro max'),
    ['iphone 15 pro', 'iphone 15']);
  assert.deepEqual(relaxedModelQueries('iphone 15'), []);
  assert.deepEqual(relaxedModelQueries('سيارة'), []);
  assert.deepEqual(relaxedModelQueries('max'), []);
});

test('diversify caps seller in page but fills slots', () => {
  const items = [1, 2, 3, 4, 5].map((n) => ({
    row: { id: String(n), seller_id: n <= 4 ? 'a' : 'b' },
  }));
  const out = diversifyBySeller(items, 4, 2);
  assert.deepEqual(out.map((i) => i.row.id), ['1', '2', '5', '3']);
  const only = diversifyBySeller(items.slice(0, 4), 4, 2);
  assert.equal(only.length, 4);
});

test('freshness buckets bounded', () => {
  const now = 1700000000000;
  assert.equal(freshnessBucket(now - 3600000, now), 0);
  assert.equal(freshnessBucket(now - 3 * 86400000, now), 1);
  assert.equal(freshnessBucket(now - 200 * 86400000, now), 4);
  assert.equal(freshnessBucket(null, now), 4);
});
