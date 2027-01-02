// Router (workers/src/index.ts) malformed-input hardening, 2026-12-22.
// Real entry point, no DB binding: garbage env/origin/cache/cron shapes
// must be contained, never throw, never reflect unvalidated values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { handleRequest, handleScheduled } from '../src/index.ts';

const req = (path, init) => new Request(`https://api.example.com${path}`, init);
let ipSeq = 0;
const ip = () => ({ 'cf-connecting-ip': `203.0.113.${++ipSeq % 250}` });

test('garbage env shapes are contained (health/providers still answer)', async () => {
  for (const env of [null, 'garbage', 42, { CORS_ORIGINS: 42 }, { CORS_ORIGINS: ['https://app.example.com'] }]) {
    const res = await handleRequest(req('/health', { headers: { origin: 'https://app.example.com' } }), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
  }
  const providers = await handleRequest(req('/api/auth/providers'), null);
  assert.equal(providers.status, 200);
  assert.equal((await providers.json()).google, false);
});

test('throwing env getter does not leak or 500 health', async () => {
  const env = {};
  Object.defineProperty(env, 'CORS_ORIGINS', { get() { throw new Error('secret getter'); } });
  const res = await handleRequest(req('/health', { headers: { origin: 'https://app.example.com' } }), env);
  assert.equal(res.status, 200);
  assert.ok(!(await res.text()).includes('secret'));
});

test('CORS: null/substring/path/credential origins never reflected', async () => {
  const cases = [
    [{ CORS_ORIGIN_REGEX: '.*' }, 'null'],
    [{ CORS_ORIGIN_REGEX: 'example\\.com' }, 'https://example.com.evil.com'],
    [{ CORS_ORIGINS: 'https://app.example.com/path' }, 'https://app.example.com/path'],
    [{ CORS_ORIGIN_REGEX: '.*' }, 'https://user:pass@app.example.com'],
    [{ CORS_ORIGINS: '*' }, 'https://evil.example.com'],
  ];
  for (const [env, origin] of cases) {
    const res = await handleRequest(req('/health', { headers: { origin } }), env);
    assert.equal(res.headers.get('access-control-allow-origin'), null, origin);
  }
  const ok = await handleRequest(
    req('/health', { headers: { origin: 'https://app.example.com' } }),
    { CORS_ORIGINS: 'https://app.example.com' });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://app.example.com');
});

test('OPTIONS: plain falls through, garbage preflight method 403, valid 204', async () => {
  const plain = await handleRequest(req('/health', { method: 'OPTIONS' }), {});
  assert.equal(plain.status, 405);
  const env = { CORS_ORIGINS: 'https://app.example.com' };
  const bad = await handleRequest(req('/api/listings', {
    method: 'OPTIONS',
    headers: { origin: 'https://app.example.com', 'access-control-request-method': 'EVIL' },
  }), env);
  assert.equal(bad.status, 403);
  const good = await handleRequest(req('/api/listings', {
    method: 'OPTIONS',
    headers: { origin: 'https://app.example.com', 'access-control-request-method': 'POST' },
  }), env);
  assert.equal(good.status, 204);
  assert.equal(good.headers.get('access-control-allow-origin'), 'https://app.example.com');
  assert.match(good.headers.get('access-control-allow-methods'), /POST/);
});

test('HEAD health/discovery have empty bodies', async () => {
  for (const path of ['/health', '/auth.md']) {
    const res = await handleRequest(req(path, { method: 'HEAD' }), {});
    assert.equal(res.status, 200, path);
    assert.equal(await res.text(), '', path);
  }
  const oidcHead = await handleRequest(
    req('/.well-known/openid-configuration', { method: 'HEAD' }), {});
  assert.equal(oidcHead.status, 404); // legacy parity, body still empty
  assert.equal(await oidcHead.text(), '');
});

test('discovery ignores garbage/credential PUBLIC_SITE_URL', async () => {
  for (const env of [
    { PUBLIC_SITE_URL: { toString: () => 'https://evil.example.com' } },
    { PUBLIC_SITE_URL: 'https://user:secret@app.example.com/x' },
    { PUBLIC_SITE_URL: 'http://app.example.com' },
  ]) {
    const res = await handleRequest(req('/.well-known/openid-configuration'), env);
    assert.equal(res.status, 404); // legacy parity: not an OIDC provider
    const body = await res.json();
    assert.ok(!JSON.stringify(body).includes('secret'));
    assert.equal(body.error, 'openid_not_supported');
  }
});

test('huge URL 414; 404 path reflection capped', async () => {
  const huge = await handleRequest(req('/api/' + 'a'.repeat(9000)), {});
  assert.equal(huge.status, 414);
  const nf = await handleRequest(req('/api/' + 'b'.repeat(3000)), {});
  assert.equal(nf.status, 404);
  assert.ok((await nf.text()).length < 600);
});

test('content-length + transfer-encoding together is 400', async () => {
  const res = await handleRequest(req('/api/listings', {
    method: 'POST', body: '{}',
    headers: { 'content-length': '2', 'transfer-encoding': 'chunked', ...ip() },
  }), {});
  assert.equal(res.status, 400);
});

test('default fetch contains garbage request with security headers', async () => {
  const res = await worker.fetch(null, null);
  assert.ok(res.status === 400 || res.status === 500);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('cache: duplicate/conflicting country never stored; poisoned entry ignored', async () => {
  const store = new Map();
  globalThis.caches = { default: {
    async match(request) { const v = store.get(request.url); return v ? v.clone() : undefined; },
    async put(request, res) { store.set(request.url, res.clone()); },
  } };
  try {
    const dup = await handleRequest(req('/api/listings?country=EG&country=SA', { headers: ip() }), {});
    assert.ok(dup.status === 200 || dup.status === 400);
    assert.equal(store.size, 0);
    store.set('https://api.example.com/api/listings?country=EG',
      new Response(JSON.stringify({ poison: true }), {
        status: 500, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' },
      }));
    const res = await handleRequest(req('/api/listings?country=EG', { headers: ip() }), {});
    // No DB binding: honest 503 (Phase 0 empty stub retired
    // 2026-12-31), and the poisoned cache entry is never served.
    assert.equal(res.status, 503);
    assert.ok(!(await res.text()).includes('poison'));
  } finally { delete globalThis.caches; }
});

test('scheduled: garbage env/cron/DB contained, unknown cron runs nothing', async () => {
  const empty = await handleScheduled(null, '0 * * * *');
  assert.equal(empty.dbs, 0);
  const unknown = await handleScheduled({ DB: 'nope' }, '*/5 * * * *');
  assert.equal(unknown.dbs, 0);
  assert.ok(unknown.errors.includes('unknown_cron'));
  const garbageDb = await handleScheduled({ DB: 'nope', DB_EG: { prepare: 42 } }, '* * * * *');
  assert.equal(garbageDb.dbs, 0);
  assert.ok(garbageDb.errors.length >= 2);
  await worker.scheduled(null, null); // must not throw
});

test('scheduled: cleanup garbage changes stops statement, summary sanitized', async () => {
  let runs = 0;
  const cleanupSql = /^DELETE FROM otp_challenges /;
  const db = { prepare: (sql) => ({ bind: () => ({ run: async () => {
    if (cleanupSql.test(sql)) runs++;
    return { meta: { changes: '0' } };
  } }) }) };
  // Retention deletes are daily-tier since 2027-01-02 (usage
  // reduction); the garbage-changes guard is exercised there.
  const summary = await handleScheduled({ DB: db }, '0 3 * * *');
  assert.equal(summary.dbs, 1);
  assert.equal(runs, 1); // malformed result stops the statement, not 20 loops
  assert.ok(Array.isArray(summary.errors));
});
