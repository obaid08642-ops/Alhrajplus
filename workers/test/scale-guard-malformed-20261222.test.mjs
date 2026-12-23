// Malformed-input hardening for the core guardrails (scale-guard.mjs +
// rate-limit.ts residuals), audit 2026-12-22. Valid inputs keep their
// original behavior (scale-security + rate-limit-malformed suites).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rateClass, rateLimitFor, TokenBucketLimiter, bodyLimitBytes,
  bodyTooLarge, cacheableRequest, cacheableResponse, corsAllowHeaders,
} from '../src/scale-guard.mjs';
import { rateLimit } from '../src/rate-limit.ts';

test('rateClass: garbage pathname never throws, exact auth/admin roots are auth', () => {
  assert.equal(rateClass('POST', null), 'write');
  assert.equal(rateClass('POST', '/api/auth'), 'auth');
  assert.equal(rateClass('GET', '/api/admin'), 'auth');
  assert.equal(rateClass('GET', '/api/listings'), 'read');
  assert.equal(rateClass(null, '/api/auth/otp'), 'auth');
});

test('rateLimitFor: garbage class/env falls back, never disables or rescales', () => {
  assert.ok(rateLimitFor({}, null) > 0);
  assert.equal(rateLimitFor({ RATE_LIMIT_READ_PER_MIN: '1e12' }, 'read'), 600);
  assert.equal(rateLimitFor({ RATE_LIMIT_READ_PER_MIN: '0x10' }, 'read'), 600);
  assert.equal(rateLimitFor({ RATE_LIMIT_READ_PER_MIN: '5.9' }, 'read'), 600);
  assert.equal(rateLimitFor({ RATE_LIMIT_READ_PER_MIN: '9999999' }, 'read'), 1000000);
  assert.equal(rateLimitFor({ RATE_LIMIT_WRITE_PER_MIN: '0' }, 'write'), 0);
  assert.equal(rateLimitFor({ RATE_LIMIT_WRITE_PER_MIN: '5' }, 'write'), 5);
});

test('TokenBucketLimiter: garbage bounds/clock/key/limit stay bounded and finite', () => {
  const l = new TokenBucketLimiter(NaN);
  for (let i = 0; i < 20000; i++) l.take('k' + i, 10, 1000);
  assert.ok(l.buckets.size <= 10000);
  const l2 = new TokenBucketLimiter(10);
  l2.take('a', 1, NaN);
  assert.ok(Number.isFinite(l2.take('a', 1, NaN).retryAfterSeconds));
  const l3 = new TokenBucketLimiter(10);
  l3.take('a', 1, 253402300799999); // far-future stamp must not poison
  assert.equal(l3.take('a', 1, Date.now()).allowed, true);
  const l4 = new TokenBucketLimiter(10);
  l4.take('x'.repeat(100000), 10, 1000);
  assert.ok([...l4.buckets.keys()].every((k) => String(k).length <= 256));
  const l5 = new TokenBucketLimiter(10);
  const inf = l5.take('a', Infinity, 1000);
  assert.equal(inf.allowed, false);
  assert.ok(Number.isFinite(inf.retryAfterSeconds));
  assert.equal(new TokenBucketLimiter(10).take('a', 0, 1000).allowed, true);
});

test('body limits: 26MiB multipart wall is transcription-only', () => {
  assert.equal(bodyLimitBytes('/api/listings', 'multipart/form-data; boundary=x'), 1024 * 1024);
  assert.equal(bodyLimitBytes('/api/ai/transcribe', 'multipart/form-data'), 26 * 1024 * 1024);
  assert.equal(bodyLimitBytes('/api/listings', 'application/json; charset=utf-8'), 256 * 1024);
  assert.equal(bodyLimitBytes('/api/listings', 'text/application/json'), 1024 * 1024);
  assert.equal(bodyTooLarge('/x', null), true);
  assert.equal(bodyTooLarge('/x', new Headers({ 'content-length': '0x10' })), true);
  assert.equal(bodyTooLarge('/x', new Headers({ 'content-length': '10' })), false);
});

test('cacheable: directive-exact public, garbage headers fail closed', () => {
  assert.equal(cacheableResponse(200, new Headers({ 'cache-control': 'publicity' })), false);
  assert.equal(cacheableResponse(200, new Headers({ 'cache-control': 'x-public, max-age=60' })), false);
  assert.equal(cacheableResponse(200, new Headers({ 'cache-control': 'public, max-age=60' })), true);
  assert.equal(cacheableResponse(200, new Headers({ 'cache-control': 'public, no-cache' })), false);
  assert.equal(cacheableRequest('GET', null), false);
  assert.equal(cacheableRequest('GET', new Headers()), true);
  assert.ok(corsAllowHeaders('a,'.repeat(100000)).length < 200);
  assert.equal(corsAllowHeaders(null), 'authorization, content-type');
});

test('rate-limit residuals: huge now and long keys cannot bypass/share', () => {
  const k = 'probe-huge-' + Math.random();
  assert.equal(rateLimit(k, 1, 60000, 1e308).allowed, true);
  assert.equal(rateLimit(k, 1, 60000, 1e308).allowed, false);
  const p = 'x'.repeat(300);
  assert.equal(rateLimit(p + 'A', 1, 60000).allowed, true);
  assert.equal(rateLimit(p + 'B', 1, 60000).allowed, true);
});
