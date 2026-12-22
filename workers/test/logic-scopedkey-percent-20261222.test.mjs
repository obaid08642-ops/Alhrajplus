import test from 'node:test';
import assert from 'node:assert/strict';
import { scopedKey, browseCacheKey, mediaKey, doName } from '../src/logic.mjs';

// scopedKey contract (logic.mjs): a part can never escape its country
// prefix. Percent-encoded separators/dot-segments must be rejected too,
// because downstream URL/R2/cache layers decode %2f/%5c/%2e before use.
const ESCAPES = [
  '..%2f..%2f..%2f..%2fsa%2fmedia%2fx.jpg', // decoded: ../../../../sa/media/x.jpg
  '%2e%2e%2fsa%2fx.jpg',
  '..%5csa%5cx.jpg',
  '%252e%252e%252fsa%252fx.jpg', // double-encoded
  'a%2fb',
  'a%5cb',
  'a%00b',
  'a%20b',
  '%2e%2e',
  '100%.jpg', // malformed percent-encoding: fail closed
];

for (const part of ESCAPES) {
  test(`scopedKey rejects percent-encoded escape part: ${part}`, () => {
    assert.throws(() => scopedKey('EG', 'media', 'listing', 'owner1', part), /unsafe part/);
  });
}

test('mediaKey rejects encoded traversal in fileName', () => {
  assert.throws(() => mediaKey('EG', 'listing', 'owner1', '..%2fsa%2fx.jpg'), /unsafe part/);
});

test('legit keys unchanged', () => {
  assert.equal(scopedKey('EG', 'media', 'listing', 'owner1', 'photo-1.jpg'),
    'eg/media/listing/owner1/photo-1.jpg');
  assert.equal(browseCacheKey('SA', 'cars', 'riyadh', 2), 'sa/browse/cars/riyadh/2');
  assert.equal(doName('EG', 'chat', 'conv_42'), 'eg:chat:conv_42');
  assert.equal(scopedKey('EG', 'search', 'a%41b'), 'eg/search/a%41b'); // benign %41 = 'A'
});
