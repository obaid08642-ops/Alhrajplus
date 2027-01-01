// Scale/security guardrails (audit 2026-12-22): rate limiter, body cap,
// edge-cache eligibility, CORS header intersection, DO queue cap wiring,
// security headers, and migration 0027 applying on real SQLite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  TokenBucketLimiter, bodyTooLarge, cacheableRequest, cacheableResponse,
  corsAllowHeaders, rateClass, rateLimitFor, DO_QUEUE_MAX_PENDING,
} from '../src/scale-guard.mjs';
import { handleRequest } from '../src/index.ts';

test('rate classes: auth/admin strict, reads loose, writes middle', () => {
  assert.equal(rateClass('POST', '/api/auth/otp/request'), 'auth');
  assert.equal(rateClass('GET', '/api/admin/users'), 'auth');
  assert.equal(rateClass('GET', '/api/listings'), 'read');
  assert.equal(rateClass('POST', '/api/listings'), 'write');
  assert.equal(rateLimitFor({}, 'read'), 600);
  assert.equal(rateLimitFor({ RATE_LIMIT_WRITE_PER_MIN: '5' }, 'write'), 5);
  assert.equal(rateLimitFor({ RATE_LIMIT_WRITE_PER_MIN: '0' }, 'write'), 0);
  assert.equal(rateLimitFor({ RATE_LIMIT_WRITE_PER_MIN: 'junk' }, 'write'), 120);
});

test('token bucket: burst allowed, then 429 with retry-after, refills', () => {
  const lim = new TokenBucketLimiter(3);
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i += 1) assert.equal(lim.take('a', 5, t0).allowed, true);
  const denied = lim.take('a', 5, t0);
  assert.equal(denied.allowed, false);
  assert.ok(denied.retryAfterSeconds >= 1);
  assert.equal(lim.take('b', 5, t0).allowed, true); // other IP unaffected
  assert.equal(lim.take('a', 5, t0 + 60_000).allowed, true); // refilled
  assert.equal(lim.take('a', 0, t0).allowed, true); // disabled class
});

test('token bucket memory is bounded under IP churn', () => {
  const lim = new TokenBucketLimiter(10);
  for (let i = 0; i < 500; i += 1) lim.take(`ip-${i}`, 5, i);
  assert.ok(lim.buckets.size <= 10);
});

test('router: per-IP write flood gets 429 + retry-after, health exempt', async () => {
  const env = { RATE_LIMIT_WRITE_PER_MIN: '3' };
  const ip = { 'cf-connecting-ip': '203.0.113.9', 'content-type': 'application/json' };
  let last;
  for (let i = 0; i < 5; i += 1) {
    last = await handleRequest(new Request('https://api.invalid/api/listings', {
      method: 'POST', headers: ip, body: '{}',
    }), env);
  }
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) >= 1);
  const health = await handleRequest(new Request('https://api.invalid/health', {
    headers: { 'cf-connecting-ip': '203.0.113.9' },
  }), env);
  assert.equal(health.status, 200);
  // No cf-connecting-ip (local/dev): no bucket, request routes normally.
  const local = await handleRequest(new Request('https://api.invalid/health'), env);
  assert.equal(local.status, 200);
});

test('body cap: oversized JSON refused 413 before routing, audio allowed', async () => {
  const big = await handleRequest(new Request('https://api.invalid/api/listings', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': String(300 * 1024) },
    body: '{}',
  }), {});
  assert.equal(big.status, 413);
  assert.equal(bodyTooLarge('/api/ai/transcribe', new Headers({
    'content-type': 'multipart/form-data; boundary=a',
    'content-length': String(20 * 1024 * 1024),
  })), false);
  // The 26MiB multipart wall is transcription-only, not every route.
  assert.equal(bodyTooLarge('/x', new Headers({
    'content-type': 'multipart/form-data; boundary=a',
    'content-length': String(20 * 1024 * 1024),
  })), true);
  assert.equal(bodyTooLarge('/x', new Headers({ 'content-length': 'junk' })), true);
});

test('edge cache eligibility: anonymous public only, never authed/private', () => {
  assert.equal(cacheableRequest('GET', new Headers()), true);
  assert.equal(cacheableRequest('GET', new Headers({ authorization: 'Bearer x' })), false);
  assert.equal(cacheableRequest('GET', new Headers({ cookie: 'a=b' })), false);
  assert.equal(cacheableRequest('POST', new Headers()), false);
  assert.equal(cacheableResponse(200, new Headers({
    'cache-control': 'public, max-age=60, stale-while-revalidate=300',
  })), true);
  assert.equal(cacheableResponse(200, new Headers({
    'cache-control': 'private, max-age=60',
  })), false);
  assert.equal(cacheableResponse(200, new Headers({
    'cache-control': 'public, max-age=60', 'set-cookie': 'a=b',
  })), false);
  assert.equal(cacheableResponse(404, new Headers({
    'cache-control': 'public, max-age=60',
  })), false);
});

test('router: public anon GET is edge-cached, second hit skips origin', async () => {
  const store = new Map();
  globalThis.caches = {
    default: {
      async match(req) { const r = store.get(req.url); return r ? r.clone() : undefined; },
      async put(req, res) { store.set(req.url, res.clone()); },
    },
  };
  try {
    const url = 'https://api.invalid/api/meta/countries';
    const env = {
      DB: {
        prepare() {
          return {
            bind() { return this; },
            async all() { return { results: [{ code: 'EG' }] }; },
            async first() { return null; },
            async run() { return { meta: { changes: 0 } }; },
          };
        },
      },
    };
    const first = await handleRequest(new Request(url), env);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-cache'), 'MISS');
    const second = await handleRequest(new Request(url), {
      DB: { prepare() { throw new Error('origin must not be hit'); } },
    });
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-cache'), 'HIT');
    // /api/meta/countries is an audited semi-static surface
    // (user-independent taxonomy): credentialed readers share the
    // same copy by design (D1 budget), so authed is a HIT here.
    const authed = await handleRequest(new Request(url, {
      headers: { authorization: 'Bearer x' },
    }), env);
    assert.equal(authed.headers.get('x-cache'), 'HIT');
    // Outside the semi-static allowlist the old law holds: an
    // authed request never reads the shared cache.
    const authedBrowse = await handleRequest(new Request(
      'https://api.invalid/api/listings?country=EG', {
        headers: { authorization: 'Bearer x' },
      }), env);
    assert.equal(authedBrowse.headers.get('x-cache'), null);
  } finally {
    delete globalThis.caches;
  }
});

test('CORS preflight intersects requested headers, never echoes arbitrary', async () => {
  assert.equal(corsAllowHeaders('authorization, x-evil, content-type'),
    'authorization, content-type');
  const res = await handleRequest(new Request('https://api.invalid/api/listings', {
    method: 'OPTIONS',
    headers: {
      origin: 'https://app.example',
      'access-control-request-headers': 'authorization, x-evil-header',
    },
  }), { CORS_ORIGINS: 'https://app.example' });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-headers'), 'authorization');
});

test('security headers: HSTS on https, permissions-policy, nosniff, CSP', async () => {
  const res = await handleRequest(new Request('https://api.invalid/health'), {});
  assert.match(res.headers.get('strict-transport-security'), /max-age=31536000/);
  assert.match(res.headers.get('permissions-policy'), /camera=\(\)/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
});

test('DO queue cap constant is wired in chat-do', () => {
  assert.equal(DO_QUEUE_MAX_PENDING, 100);
  const src = readFileSync(new URL('../src/chat-do.ts', import.meta.url), 'utf8');
  assert.match(src, /pending >= QUEUE_CAP/);
  assert.match(src, /QUEUE_CAP = Number\.isSafeInteger\(DO_QUEUE_MAX_PENDING\)/);
  assert.match(src, /room_busy/);
  assert.match(src, /WS_MESSAGE_MAX_BYTES/);
});

test('migration 0028 applies after 0001..0027 and indexes exist', () => {
  const dir = new URL('../migrations/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.includes('0031_boost_rank_scale.sql'));
  assert.ok(files[files.length - 1] >= '0031_boost_rank_scale.sql'); // later migrations (0032+) must not break this
  const db = new DatabaseSync(':memory:');
  for (const f of files) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const names = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%_cursor' OR name='idx_notifications_inbox'",
  ).all().map((r) => r.name);
  assert.ok(names.includes('idx_users_audience_cursor'));
  assert.ok(names.includes('idx_notifications_inbox'));
  const plan = db.prepare(
    'EXPLAIN QUERY PLAN SELECT id, created_at FROM users WHERE country_code=? AND status=?'
    + " AND deleted_at IS NULL AND role='user' ORDER BY created_at, id LIMIT 50",
  ).all('EG', 'active').map((r) => r.detail).join(' ');
  assert.match(plan, /idx_users_audience_cursor/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});
