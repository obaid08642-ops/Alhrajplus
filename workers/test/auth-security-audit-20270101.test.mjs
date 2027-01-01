// Auth/session security audit (2027-01-01): rate-limit races,
// external-reset token burn, phone-SMS code hashing, demo guard
// truncation, and the no-IP limiter bypass in deployed envs.
// Code-level proof only: no device, no live provider, no real
// account. In-memory SQLite stands in for D1 (same harness as
// s10-auth-account-contract).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { sha256Hex } from '../src/auth.mjs';
import { anyDemoListing } from '../src/demo-guard.ts';

const KEY = 'test-session-signing-key-at-least-32-chars';
const post = (path, body, headers = {}) => new Request(
  `https://api.invalid${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

function d1Shim(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          return { results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })) };
        },
        async first() {
          const r = stmt.get(...values.map((v) => v ?? null));
          return r ? { ...r } : null;
        },
        async run() {
          const i = stmt.run(...values.map((v) => v ?? null));
          return { meta: { changes: Number(i.changes) } };
        },
      });
      return wrap([]);
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(new URL('../migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  return db;
}
const envWith = (db, extra = {}) => ({
  DB: d1Shim(db), SESSION_SIGNING_KEY: KEY,
  PASSWORD_AUTH_MODE: 'local_pbkdf2', ...extra,
});

// Must run first: the per-isolate limiter bucket is module state.
test('deployed env without cf-connecting-ip still rate-limits auth', async () => {
  const env = { ENVIRONMENT: 'production', RATE_LIMIT_AUTH_PER_MIN: '2' };
  const codes = [];
  for (let i = 0; i < 3; i += 1) {
    const res = await handleRequest(
      post('/api/auth/otp/request', { channel: 'email' }), env);
    codes.push(res.status);
  }
  assert.notEqual(codes[0], 429);
  assert.notEqual(codes[1], 429);
  assert.equal(codes[2], 429);
});

test('parallel wrong-password logins cannot race past the lockout', async () => {
  const db = makeDb();
  const env = envWith(db);
  const reg = await handleRequest(post('/api/auth/register', {
    email: 'race@example.com', password: 'correct horse 9',
    country_code: 'EG', name: 'Race',
  }), env);
  assert.equal(reg.status, 200);
  const attempts = await Promise.all(Array.from({ length: 10 }, () =>
    handleRequest(post('/api/auth/login', {
      email: 'race@example.com', password: 'wrong horse 9',
    }), env).then((r) => r.status)));
  const verified = attempts.filter((s) => s === 401).length;
  const limited = attempts.filter((s) => s === 429).length;
  assert.ok(verified <= 5, `at most 5 guesses verified, got ${verified}`);
  assert.equal(verified + limited, 10);
  // Locked: even the correct password is refused inside the window.
  const locked = await handleRequest(post('/api/auth/login', {
    email: 'race@example.com', password: 'correct horse 9',
  }), env);
  assert.equal(locked.status, 429);
});

test('external reset verifier failure does not burn the token', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare(
    `INSERT INTO users (id,country_code,display_name,email,locale,role,status,created_at,updated_at)
     VALUES ('u-reset','EG','Reset','reset@example.com','ar','user','active',?,?)`,
  ).run(now, now);
  const token = 'a'.repeat(64);
  db.prepare(
    `INSERT INTO auth_tokens (id,user_id,purpose,token_hash,expires_at,consumed_at,created_at)
     VALUES ('t-reset','u-reset','reset_password',?,?,NULL,?)`,
  ).run(await sha256Hex(token), now + 3600000, now);
  const extEnv = envWith(db, {
    PASSWORD_AUTH_MODE: 'external',
    PASSWORD_VERIFIER_URL: 'https://verifier.invalid/check',
    PASSWORD_VERIFIER_KEY: 'test-verifier-key',
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('verifier down'); };
  let failed;
  try {
    failed = await handleRequest(post('/api/auth/reset-password', {
      token, new_password: 'new password 9',
    }), extEnv);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(failed.status, 503);
  const row = db.prepare(
    'SELECT consumed_at FROM auth_tokens WHERE id = ?').get('t-reset');
  assert.equal(row.consumed_at, null, 'token must survive verifier failure');
  // Same token still redeems once a working mode is configured.
  const ok = await handleRequest(post('/api/auth/reset-password', {
    token, new_password: 'new password 9',
  }), envWith(db));
  assert.equal(ok.status, 200);
});

test('phone SMS code is salted at rest and verifies once', async () => {
  const db = makeDb();
  const env = envWith(db, {
    PHONE_OTP_WEBHOOK_URL: 'https://sms.invalid/send',
    PHONE_OTP_WEBHOOK_KEY: 'test-sms-webhook-key-16',
  });
  const reg = await handleRequest(post('/api/auth/register', {
    email: 'phone@example.com', password: 'correct horse 9',
    country_code: 'EG', name: 'Phone',
  }), env);
  const regBody = await reg.json();
  assert.equal(reg.status, 200);
  const authH = { authorization: `Bearer ${regBody.access_token}` };
  let sentCode = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sentCode = JSON.parse(init.body).code;
    return new Response('{}', { status: 200 });
  };
  try {
    const start = await handleRequest(post(
      '/api/auth/phone-verification/start',
      { phone: '01012345678', channel: 'sms_otp' }, authH), env);
    assert.equal(start.status, 200);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.match(sentCode, /^\d{6}$/);
  const pending = db.prepare(
    'SELECT code_hash FROM phone_verifications').get();
  assert.ok(pending.code_hash.startsWith('v1:'),
    'stored hash must be the salted v1 format');
  assert.notEqual(pending.code_hash,
    await sha256Hex(`phone_sms:${regBody.user.id}:+201012345678:${sentCode}`));
  const wrong = sentCode === '000000' ? '111111' : '000000';
  const bad = await handleRequest(post(
    '/api/auth/phone-verification/confirm',
    { phone: '01012345678', code: wrong }, authH), env);
  assert.equal(bad.status, 400);
  const good = await handleRequest(post(
    '/api/auth/phone-verification/confirm',
    { phone: '01012345678', code: sentCode }, authH), env);
  assert.equal(good.status, 200);
  assert.equal((await good.json()).verified, true);
});

test('anyDemoListing checks past 100 ids and fails closed', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => `id-${i}`);
  const db = {
    prepare() {
      return {
        bind(country, ...chunk) {
          return {
            async all() {
              return { results: chunk.includes('id-149')
                ? [{ id: 'id-149' }] : [] };
            },
          };
        },
      };
    },
  };
  assert.equal(await anyDemoListing(db, 'EG', ids), true);
  assert.equal(await anyDemoListing(db, 'EG', ids.slice(0, 50)), false);
  assert.equal(await anyDemoListing(null, 'EG', ids), true);
  assert.equal(await anyDemoListing(db, '', ids), true);
  assert.equal(await anyDemoListing(db, 'EG', []), false);
});
