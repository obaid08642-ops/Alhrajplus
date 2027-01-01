// Abuse-cap table (2026-12-29 perf/security audit): existing scopes
// unchanged, AI + media-upload POST surfaces capped, everything else
// (reads, auth with its own D1 cooldowns, admin) untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abuseRateLimitFor } from '../src/rate-limit.ts';

test('existing caps keep scope and limit', () => {
  // Agent/MCP enforce exactly the OpenAPI-published RATE_LIMIT_AGENT
  // (default 60); discovery keeps its own 120 read cap.
  assert.deepEqual(abuseRateLimitFor('POST', '/api/mcp'),
    { scope: 'agent-mcp', limit: 60, windowMs: 60000 });
  assert.deepEqual(abuseRateLimitFor('POST', '/api/shares/abc/open'),
    { scope: 'public-write', limit: 60, windowMs: 60000 });
  assert.deepEqual(abuseRateLimitFor('GET', '/api/agent/search'),
    { scope: 'agent-search', limit: 60, windowMs: 60000 });
  assert.deepEqual(abuseRateLimitFor('GET', '/api/discovery/listings'),
    { scope: 'agent-search', limit: 120, windowMs: 60000 });
  const env = { RATE_LIMIT_AGENT: '42' };
  assert.deepEqual(abuseRateLimitFor('GET', '/api/agent/search', env),
    { scope: 'agent-search', limit: 42, windowMs: 60000 });
  assert.deepEqual(abuseRateLimitFor('POST', '/api/mcp', env),
    { scope: 'agent-mcp', limit: 42, windowMs: 60000 });
  for (const bad of [{ RATE_LIMIT_AGENT: 'x' }, { RATE_LIMIT_AGENT: '-1' },
    { RATE_LIMIT_AGENT: '1234567' }, null, 42]) {
    assert.equal(abuseRateLimitFor('GET', '/api/agent/search', bad).limit, 60);
  }
  // Earned-coin writes are capped; removed missions stay 410-gated.
  assert.deepEqual(abuseRateLimitFor('POST', '/api/coins/spend'),
    { scope: 'coins-spend', limit: 30, windowMs: 60000 });
  assert.deepEqual(abuseRateLimitFor('POST', '/api/referral/open'),
    { scope: 'referral-open', limit: 30, windowMs: 60000 });
  assert.equal(abuseRateLimitFor('POST', '/api/missions/m1/claim'), null);
  assert.deepEqual(abuseRateLimitFor('POST', '/api/seo/indexnow/resubmit-all'),
    { scope: 'indexnow-write', limit: 30, windowMs: 60000 });
});

test('AI and media-upload POSTs are capped', () => {
  for (const p of ['/api/ai/assistant', '/api/ai/transcribe',
    '/api/ai/translate', '/api/ai/image-search', '/api/ai/suggest-category']) {
    assert.deepEqual(abuseRateLimitFor('POST', p),
      { scope: 'ai-write', limit: 30, windowMs: 60000 }, p);
  }
  // final-routes: legacy /api/media/upload + cloudinary signature
  // routes deleted; only the signed R2 intent/complete pair is capped.
  for (const p of ['/api/media/upload/intent',
    '/api/media/upload/complete']) {
    assert.deepEqual(abuseRateLimitFor('POST', p),
      { scope: 'media-upload', limit: 60, windowMs: 60000 }, p);
  }
});

test('reads, other auth, admin and garbage are not capped here', () => {
  // Post-740: OTP/Telegram credential surfaces ARE capped here
  // (router applies the table before their early dispatch now).
  assert.deepEqual(abuseRateLimitFor('POST', '/api/auth/otp/request'),
    { scope: 'auth-otp', limit: 30, windowMs: 60000 });
  assert.deepEqual(abuseRateLimitFor('POST', '/api/auth/telegram/start'),
    { scope: 'auth-otp', limit: 30, windowMs: 60000 });
  for (const [m, p] of [
    ['GET', '/api/ai/assistant/history'],
    ['GET', '/api/listings'],
    ['POST', '/api/auth/login'],
    ['POST', '/api/admin/media-cleanup/scan'],
    ['POST', '/api/listings'],
    ['GET', '/api/media/storage/status'],
    ['DELETE', '/api/ai/assistant'],
    [null, '/api/ai/assistant'],
    ['POST', null],
    ['POST', ''],
    ['POST', `/${'x'.repeat(3000)}`],
    [42, {}],
  ]) {
    assert.equal(abuseRateLimitFor(m, p), null, `${m} ${p}`);
  }
});
