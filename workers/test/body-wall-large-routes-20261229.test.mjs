// Body-wall vs handler-cap regression (2026-12-29): the router's outer
// body ceiling must never sit BELOW a handler's own streamed cap, or
// every real payload on that route 413s before routing. Four JSON
// routes carry legitimately large bodies (dealer CSV bulk-import,
// base64-photo image-search / listing-autofill); their wall equals
// the handler cap exactly and nothing else inherits it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyLimitBytes, bodyTooLarge } from '../src/scale-guard.mjs';

const LARGE = [
  ['/api/seller/bulk-import/preview', 2_100_000],
  ['/api/seller/bulk-import/commit', 2_100_000],
  ['/api/ai/image-search', 12_200_000],
  ['/api/ai/listing-autofill', 6_000_000],
];

test('large JSON routes: wall equals handler cap, any content type', () => {
  for (const [path, cap] of LARGE) {
    assert.equal(bodyLimitBytes(path, 'application/json'), cap, path);
    assert.equal(bodyLimitBytes(path, 'application/json; charset=utf-8'), cap, path);
    assert.equal(bodyLimitBytes(path, 'text/plain'), cap, path);
    assert.equal(bodyLimitBytes(path, undefined), cap, path);
  }
});

test('large JSON routes: at-cap passes, one byte over is refused', () => {
  for (const [path, cap] of LARGE) {
    const at = new Headers({
      'content-length': String(cap), 'content-type': 'application/json',
    });
    const over = new Headers({
      'content-length': String(cap + 1), 'content-type': 'application/json',
    });
    assert.equal(bodyTooLarge(path, at), false, path);
    assert.equal(bodyTooLarge(path, over), true, path);
  }
});

test('no other path inherits a larger ceiling', () => {
  for (const path of [
    '/api/listings', '/api/ai/translate', '/api/ai/suggest-category',
    '/api/seller/bulk-import', '/api/seller/bulk-import/preview/',
    '/API/AI/IMAGE-SEARCH', '/api/ai/image-search/extra',
    '/api/ai/listing-autofill2', '', null, undefined, 42,
  ]) {
    assert.equal(bodyLimitBytes(path, 'application/json'), 256 * 1024, String(path));
  }
  // Existing walls unchanged.
  assert.equal(bodyLimitBytes('/api/ai/transcribe', 'multipart/form-data'),
    26 * 1024 * 1024);
  assert.equal(bodyLimitBytes('/api/listings', 'multipart/form-data'),
    1024 * 1024);
});
