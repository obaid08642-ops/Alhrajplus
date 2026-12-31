// Security defect hunt 2026-12-31 (base 6088e3f4): three proven defects.
// 1. SMS phone-verification OTP was generated with Math.random
//    (non-CSPRNG, state-recoverable, never a leading zero).
// 2. abuseRateLimitFor matched exact pathnames while the coins
//    dispatcher normalizes duplicate/trailing slashes, so
//    POST /api/coins/spend/ (or //) skipped the 30/min coins cap and
//    the guest-writable analytics/referral caps the same way.
// 3. Guest AI-assistant identity fell back to client-supplied
//    x-forwarded-for when cf-connecting-ip was absent, so rotating
//    that header minted unlimited guest quota buckets (the documented
//    policy everywhere else: never trust x-forwarded-for, share one
//    fail-closed bucket).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { abuseRateLimitFor } from '../src/rate-limit.ts';

const KEY = 'test-session-signing-key-at-least-32-chars';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const post = (path, body, headers = {}) => req(path, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});
function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() { return { results: stmt.all(...values.map((v) => v ?? null)).map((r) => ({ ...r })) }; },
        async first() { const r = stmt.get(...values.map((v) => v ?? null)); return r ? { ...r } : null; },
        async run() { const i = stmt.run(...values.map((v) => v ?? null)); return { meta: { changes: Number(i.changes) } }; },
      });
      return wrap([]);
    },
    async batch(stmts) {
      const out = []; db.exec('BEGIN');
      try { for (const s of stmts) out.push(await s.run()); db.exec('COMMIT'); }
      catch (e) { db.exec('ROLLBACK'); throw e; }
      return out;
    },
  };
}
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url))
    .filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  return db;
}

test('defect 1: SMS OTP does not come from Math.random', async () => {
  const db = makeDb();
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
    PASSWORD_AUTH_MODE: 'local_pbkdf2',
    PHONE_OTP_WEBHOOK_URL: 'https://sms.invalid/send',
    PHONE_OTP_WEBHOOK_KEY: 'test-sms-key-at-least-16-chars',
  };
  const reg = await handleRequest(post('/api/auth/register',
    { email: 'otp@example.com', password: 'correct horse 9', country: 'EG', name: 'A' }), env);
  assert.equal(reg.status, 200);
  const { access_token } = await reg.json();
  const auth = { authorization: `Bearer ${access_token}` };
  let sent = null;
  const origFetch = globalThis.fetch;
  const origRandom = Math.random;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response('{"ok":true}', { status: 200 });
  };
  // A CSPRNG code path never touches Math.random; the old code threw
  // here (and with a fixed stub produced a fully predictable code).
  Math.random = () => { throw new Error('Math.random must not mint OTPs'); };
  try {
    const start = await handleRequest(post(
      '/api/auth/phone-verification/start',
      { phone: '01001234567', channel: 'sms_otp' }, auth), env);
    assert.equal(start.status, 200);
    assert.match(sent.code, /^\d{6}$/);
    const ok = await handleRequest(post(
      '/api/auth/phone-verification/confirm',
      { phone: '+201001234567', code: sent.code }, auth), env);
    assert.equal(ok.status, 200);
  } finally {
    globalThis.fetch = origFetch;
    Math.random = origRandom;
  }
});

test('defect 2: slash variants cannot skip abuse caps', () => {
  // The coins dispatcher collapses // and strips trailing slashes
  // before routing, so every spelling below reaches the handler.
  for (const p of ['/api/coins/spend/', '/api//coins/spend',
    '/api/coins//spend', '//api/coins/spend//']) {
    assert.deepEqual(abuseRateLimitFor('POST', p),
      { scope: 'coins-spend', limit: 30, windowMs: 60000 }, p);
  }
  for (const p of ['/api/listings/lst-1/boost/', '/api//listings/lst-1/boost']) {
    assert.deepEqual(abuseRateLimitFor('POST', p),
      { scope: 'coins-spend', limit: 30, windowMs: 60000 }, p);
  }
  assert.deepEqual(abuseRateLimitFor('POST', '/api/analytics/events/'),
    { scope: 'analytics-write', limit: 30, windowMs: 60000 });
  assert.deepEqual(abuseRateLimitFor('POST', '/api//referral/open'),
    { scope: 'referral-open', limit: 30, windowMs: 60000 });
  // Normalization must not invent caps for uncapped surfaces.
  assert.equal(abuseRateLimitFor('POST', '/api/listings/'), null);
  assert.equal(abuseRateLimitFor('GET', '/api/coins/me/'), null);
});

test('defect 3: rotating x-forwarded-for cannot mint guest AI quota', async () => {
  const db = makeDb();
  const env = {
    DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    GEMINI_API_KEY: 'test-gemini-key',
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: 'ok' }] } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      // No cf-connecting-ip: identity must be the shared fail-closed
      // bucket, never the spoofable x-forwarded-for value.
      const res = await handleRequest(post('/api/ai/assistant',
        { message: `مرحبا ${i}`, lang: 'ar' },
        { 'x-forwarded-for': `198.51.100.${i + 1}` }), env);
      statuses.push(res.status);
      await res.text();
    }
    assert.deepEqual(statuses.slice(0, 5), [200, 200, 200, 200, 200]);
    assert.equal(statuses[5], 429);
  } finally {
    globalThis.fetch = origFetch;
  }
});
