// Malformed-input regression tests for workers/src/rate-limit.ts
// (2026-12-22 slice C verification of the previously unaudited module).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rateLimit, clientKey, rateLimitResponse } from '../src/rate-limit.ts';

const uniq = () => `unit:${crypto.randomUUID()}`;

test('valid fixed window behaviour is unchanged', () => {
  const key = uniq();
  assert.deepEqual(rateLimit(key, 2, 60000, 1_000_000),
    { allowed: true, remaining: 1, retryAfterSeconds: 60 });
  assert.equal(rateLimit(key, 2, 60000, 1_000_000).allowed, true);
  const third = rateLimit(key, 2, 60000, 1_000_000);
  assert.equal(third.allowed, false);
  assert.equal(third.remaining, 0);
  assert.equal(third.retryAfterSeconds, 60);
  // Window expiry resets the bucket.
  assert.equal(rateLimit(key, 2, 60000, 1_060_001).allowed, true);
});

test('garbage limit denies with finite values, never NaN/Infinity', () => {
  for (const limit of [NaN, Infinity, -1, 1.5, '60', null, undefined, {}, 1e12]) {
    const v = rateLimit(uniq(), limit, 60000, 2_000_000);
    assert.equal(v.allowed, false, String(limit));
    assert.equal(v.remaining, 0);
    assert.ok(Number.isFinite(v.retryAfterSeconds) && v.retryAfterSeconds >= 1);
  }
  // 0 remains a real block-everything limit.
  assert.equal(rateLimit(uniq(), 0, 60000, 2_000_000).allowed, false);
});

test('garbage window falls back to 60s, garbage now to wall clock', () => {
  for (const w of [NaN, Infinity, 0, -5, '60000', null, 1e15]) {
    const v = rateLimit(uniq(), 1, w, 3_000_000);
    assert.equal(v.allowed, true, String(w));
    assert.equal(v.retryAfterSeconds, 60, String(w));
  }
  const v = rateLimit(uniq(), 1, 60000, NaN);
  assert.equal(v.allowed, true);
  assert.ok(v.retryAfterSeconds >= 1 && v.retryAfterSeconds <= 60);
});

test('garbage keys share one fail-closed bucket', () => {
  // Exhaust the shared invalid-key bucket, then every garbage key denies.
  for (let i = 0; i < 3; i += 1) rateLimit(null, 3, 60000, 4_000_000);
  for (const key of [null, undefined, 42, {}, [], '']) {
    assert.equal(rateLimit(key, 3, 60000, 4_000_000).allowed, false, String(key).slice(0, 20));
  }
});

test('clientKey trusts only a plausible cf-connecting-ip', () => {
  const req = (ip) => new Request('http://x/', { headers: ip ? { 'cf-connecting-ip': ip } : {} });
  assert.equal(clientKey(req('203.0.113.7')), '203.0.113.7');
  assert.equal(clientKey(req('2001:db8::1')), '2001:db8::1');
  assert.equal(clientKey(req(' 203.0.113.7 ')), '203.0.113.7');
  for (const ip of [null, '', 'not-an-ip', 'x'.repeat(5000), '1.2.3.4;evil', 'fe80::1%eth0']) {
    assert.equal(clientKey(req(ip)), 'no-ip', String(ip).slice(0, 20));
  }
  assert.equal(clientKey(null), 'no-ip');
  assert.equal(clientKey({}), 'no-ip');
  assert.equal(clientKey({ headers: { get() { throw new Error('boom'); } } }), 'no-ip');
});

test('rateLimitResponse: valid scope passes, garbage scope/limit sanitized', async () => {
  const req = () => new Request('http://x/', { headers: { 'cf-connecting-ip': '198.51.100.9' } });
  assert.equal(rateLimitResponse(req(), 'slice-c-probe', 100, 60000), null);
  const denied = rateLimitResponse(req(), 'x'.repeat(5000), NaN, NaN);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('x-ratelimit-limit'), '0');
  assert.equal(denied.headers.get('x-ratelimit-remaining'), '0');
  assert.ok(Number(denied.headers.get('retry-after')) >= 1);
  const body = await denied.json();
  assert.equal(body.scope, 'invalid-scope');
  assert.ok(Number.isFinite(body.retry_after_seconds));
});

test('absurd finite now cannot reset the bucket every call', () => {
  const key = uniq();
  // 1e308 previously made resetAt === now, so every call started fresh.
  assert.equal(rateLimit(key, 1, 60000, 1e308).allowed, true);
  assert.equal(rateLimit(key, 1, 60000, 1e308).allowed, false);
  const v = rateLimit(uniq(), 1, 60000, 1e308);
  assert.ok(v.retryAfterSeconds >= 1 && v.retryAfterSeconds <= 60);
});

test('oversized keys are isolated by hash, same key same bucket', () => {
  const a = `a${'x'.repeat(10000)}`;
  const b = `b${'x'.repeat(10000)}`;
  assert.equal(rateLimit(a, 1, 60000, 5_000_000).allowed, true);
  assert.equal(rateLimit(a, 1, 60000, 5_000_000).allowed, false);
  // A different oversized key must not inherit a's exhausted bucket.
  assert.equal(rateLimit(b, 1, 60000, 5_000_000).allowed, true);
});

test('retry-after is capped after a backwards clock jump', () => {
  const key = uniq();
  rateLimit(key, 1, 60000, Date.now());
  const v = rateLimit(key, 1, 60000, 0);
  assert.equal(v.allowed, false);
  assert.ok(v.retryAfterSeconds <= 86400, String(v.retryAfterSeconds));
});
