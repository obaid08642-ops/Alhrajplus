// Slice D1-c (2027-01-01): staging-only test sign-in + D1 outage
// sign-in error.
//  * Staging providers are all false by design, so an authenticated
//    journey needs the env-planted test account -- impossible in
//    production (hard ENVIRONMENT guard), disabled by default,
//    role 'user' only, one generic credential error.
//  * A D1 daily-read-limit / outage failure during sign-in answers
//    503 service_busy + Retry-After + localized message, never a
//    raw 500 or wrong-credentials verdict, and burns no OTP,
//    attempt, or lockout reservation.
// Real SQLite + full migration chain + router, fault-injecting D1
// wrapper for the outage cases. No real secrets: test-only values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { stagingTestLoginConfig } from '../src/auth-routes.ts';
import {
  isDbUnavailableError, SERVICE_BUSY_MESSAGE_AR,
} from '../src/service-busy.mjs';
import { createOtpChallenge } from '../src/auth.mjs';

const KEY = 'test-signing-key-staging-login-20270101';
const TEST_SECRET = 'staging-test-secret-value-for-tests-only-0123456789';
const BUSY = new Error(
  'D1_ERROR: exceeded daily rows read limit for this database');

function d1Shim(db, fault) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      const wrap = (values) => ({
        bind: (...more) => wrap([...values, ...more]),
        async all() {
          if (fault && fault(sql)) throw BUSY;
          return { results: stmt.all(...values.map((v) => v ?? null))
            .map((r) => ({ ...r })) };
        },
        async first() {
          if (fault && fault(sql)) throw BUSY;
          const row = stmt.get(...values.map((v) => v ?? null));
          return row ? { ...row } : null;
        },
        async run() {
          if (fault && fault(sql)) throw BUSY;
          const info = stmt.run(...values.map((v) => v ?? null));
          return { meta: { changes: Number(info.changes) } };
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
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(f, dir), 'utf8'));
  }
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)")
    .run(now, now);
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('SA','السعودية','Saudi Arabia','SAR','+966',1,1,?,?)")
    .run(now, now);
  return db;
}

function stagingEnv(db, extra = {}, fault = null) {
  return {
    DB: d1Shim(db, fault),
    SESSION_SIGNING_KEY: KEY,
    DEFAULT_COUNTRY: 'EG',
    ENVIRONMENT: 'staging',
    STAGING_TEST_LOGIN_ENABLED: 'true',
    STAGING_TEST_LOGIN_EMAIL: 'qa-test@example.invalid',
    STAGING_TEST_LOGIN_SECRET: TEST_SECRET,
    STAGING_TEST_LOGIN_COUNTRY: 'EG',
    ...extra,
  };
}

const post = (path, body) => new Request(`https://api.invalid${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const get = (path) => new Request(`https://api.invalid${path}`);

test('classifier: capacity errors busy, constraints and bugs not', () => {
  assert.equal(isDbUnavailableError(BUSY), true);
  assert.equal(isDbUnavailableError(
    new Error('D1_ERROR: database is locked')), true);
  assert.equal(isDbUnavailableError(
    new Error('Too many requests, slow down')), true);
  assert.equal(isDbUnavailableError(new Error(
    'D1_ERROR: UNIQUE constraint failed: users.email')), false);
  assert.equal(isDbUnavailableError(new Error(
    'D1_ERROR: FOREIGN KEY constraint failed')), false);
  assert.equal(isDbUnavailableError(new Error('boom')), false);
  assert.equal(isDbUnavailableError(null), false);
  assert.equal(isDbUnavailableError(
    new Error('wrap', { cause: BUSY })), true);
});

test('staging config guard: production and default-off impossible', () => {
  const db = makeDb();
  const base = stagingEnv(db);
  assert.ok(stagingTestLoginConfig(base));
  // Production with every variable planted: still impossible.
  assert.equal(stagingTestLoginConfig(
    { ...base, ENVIRONMENT: 'production' }), null);
  assert.equal(stagingTestLoginConfig(
    { ...base, ENVIRONMENT: undefined }), null);
  assert.equal(stagingTestLoginConfig(
    { ...base, ENVIRONMENT: 'dev' }), null);
  // Disabled by default / anything but exact 'true'.
  assert.equal(stagingTestLoginConfig(
    { ...base, STAGING_TEST_LOGIN_ENABLED: undefined }), null);
  assert.equal(stagingTestLoginConfig(
    { ...base, STAGING_TEST_LOGIN_ENABLED: 'yes' }), null);
  // Weak secret / bad email / unsupported country fail closed.
  assert.equal(stagingTestLoginConfig(
    { ...base, STAGING_TEST_LOGIN_SECRET: 'short' }), null);
  assert.equal(stagingTestLoginConfig(
    { ...base, STAGING_TEST_LOGIN_EMAIL: 'not-an-email' }), null);
  assert.equal(stagingTestLoginConfig(
    { ...base, STAGING_TEST_LOGIN_COUNTRY: 'XX' }), null);
});

test('staging login: 404 in production and when disabled; flag honest', async () => {
  const db = makeDb();
  const prod = stagingEnv(db, { ENVIRONMENT: 'production' });
  const res = await handleRequest(post('/api/auth/staging/login', {
    email: 'qa-test@example.invalid', secret: TEST_SECRET,
  }), prod);
  assert.equal(res.status, 404);
  const prodProviders = await (await handleRequest(
    get('/api/auth/providers'), prod)).json();
  assert.equal(prodProviders.staging_test_login, false);

  const disabled = stagingEnv(db, { STAGING_TEST_LOGIN_ENABLED: undefined });
  const res2 = await handleRequest(post('/api/auth/staging/login', {
    email: 'qa-test@example.invalid', secret: TEST_SECRET,
  }), disabled);
  assert.equal(res2.status, 404);
  const disProviders = await (await handleRequest(
    get('/api/auth/providers'), disabled)).json();
  assert.equal(disProviders.staging_test_login, false);

  const enabled = stagingEnv(db);
  const enProviders = await (await handleRequest(
    get('/api/auth/providers'), enabled)).json();
  assert.equal(enProviders.staging_test_login, true);
});

test('staging login: provisions role=user once, generic 401, guards', async () => {
  const db = makeDb();
  const env = stagingEnv(db);
  const wrongSecret = await handleRequest(post('/api/auth/staging/login', {
    email: 'qa-test@example.invalid', secret: 'x'.repeat(40),
  }), env);
  assert.equal(wrongSecret.status, 401);
  assert.equal((await wrongSecret.json()).code, 'invalid_credentials');
  const wrongEmail = await handleRequest(post('/api/auth/staging/login', {
    email: 'someone-else@example.invalid', secret: TEST_SECRET,
  }), env);
  assert.equal(wrongEmail.status, 401);
  assert.equal((await wrongEmail.json()).code, 'invalid_credentials');
  // Nothing provisioned by failed attempts.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);

  const ok = await handleRequest(post('/api/auth/staging/login', {
    email: 'QA-Test@example.invalid', secret: TEST_SECRET, platform: 'web',
  }), env);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.user.role, 'user');
  assert.equal(body.user.country_code, 'EG');
  assert.equal(body.staging_test_login, true);
  assert.ok(body.access_token && body.refresh_token);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1);

  // Second login reuses the same account, new session.
  const again = await handleRequest(post('/api/auth/staging/login', {
    email: 'qa-test@example.invalid', secret: TEST_SECRET,
  }), env);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).user.id, body.user.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 2);
});

test('staging login: admin or cross-country existing row refused', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare(`INSERT INTO users (id,country_code,display_name,email,role,status,created_at,updated_at)
    VALUES ('admin-1','EG','Admin','qa-test@example.invalid','admin','active',?,?)`)
    .run(now, now);
  const res = await handleRequest(post('/api/auth/staging/login', {
    email: 'qa-test@example.invalid', secret: TEST_SECRET,
  }), stagingEnv(db));
  assert.equal(res.status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);

  const db2 = makeDb();
  db2.prepare(`INSERT INTO users (id,country_code,display_name,email,role,status,created_at,updated_at)
    VALUES ('sa-1','SA','QA','qa-test@example.invalid','user','active',?,?)`)
    .run(now, now);
  const res2 = await handleRequest(post('/api/auth/staging/login', {
    email: 'qa-test@example.invalid', secret: TEST_SECRET,
  }), stagingEnv(db2));
  assert.equal(res2.status, 403);
  assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
});

async function seedOtp(db, email) {
  const ch = await createOtpChallenge({
    channel: 'email', destination: email, nowMs: Date.now(), purpose: 'login',
  });
  db.prepare(`INSERT INTO otp_challenges
    (id, channel, destination, code_hash, purpose, attempts, max_attempts,
     expires_at, consumed_at, ip_hash, created_at)
    VALUES (?, 'email', ?, ?, 'login', 0, ?, ?, NULL, NULL, ?)`)
    .run(ch.id, email, ch.codeHash, ch.maxAttempts, ch.expiresAtMs,
      ch.createdAtMs);
  return ch;
}

function assertBusy(res, body) {
  assert.equal(res.status, 503);
  assert.equal(body.code, 'service_busy');
  assert.equal(body.detail, SERVICE_BUSY_MESSAGE_AR);
  assert.equal(res.headers.get('retry-after'), '300');
  assert.equal(body.retry_after_seconds, 300);
  // No internal detail leaks.
  assert.ok(!JSON.stringify(body).includes('D1_ERROR'));
  assert.ok(!JSON.stringify(body).includes('rows read'));
}

test('OTP verify outage at read: busy, attempts and code untouched', async () => {
  const db = makeDb();
  const ch = await seedOtp(db, 'user@example.invalid');
  const env = {
    DB: d1Shim(db, (sql) => sql.includes('FROM otp_challenges')),
    SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    ENVIRONMENT: 'production',
  };
  const res = await handleRequest(post('/api/auth/otp/verify', {
    channel: 'email', identifier: 'user@example.invalid',
    code: ch.code, country: 'EG', purpose: 'login',
  }), env);
  assertBusy(res, await res.json());
  const row = db.prepare(
    'SELECT attempts, consumed_at FROM otp_challenges WHERE id = ?')
    .get(ch.id);
  assert.equal(row.attempts, 0);
  assert.equal(row.consumed_at, null);
});

test('OTP verify outage after consume: code restored, retry succeeds', async () => {
  const db = makeDb();
  const ch = await seedOtp(db, 'user@example.invalid');
  let failSessions = true;
  const env = {
    DB: d1Shim(db, (sql) => failSessions && sql.includes('INSERT INTO sessions')),
    SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    ENVIRONMENT: 'production',
  };
  const payload = {
    channel: 'email', identifier: 'user@example.invalid',
    code: ch.code, country: 'EG', purpose: 'login',
  };
  const res = await handleRequest(post('/api/auth/otp/verify', payload), env);
  assertBusy(res, await res.json());
  const row = db.prepare(
    'SELECT attempts, consumed_at FROM otp_challenges WHERE id = ?')
    .get(ch.id);
  assert.equal(row.consumed_at, null, 'OTP must not burn on outage');
  assert.equal(row.attempts, 0);

  failSessions = false;
  const retry = await handleRequest(post('/api/auth/otp/verify', payload), env);
  assert.equal(retry.status, 200);
  const body = await retry.json();
  assert.ok(body.access_token);
  assert.equal(body.user.email, 'user@example.invalid');
});

test('OTP request outage: busy, no challenge minted', async () => {
  const db = makeDb();
  const env = {
    DB: d1Shim(db, (sql) => sql.includes('FROM otp_challenges')),
    SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    ENVIRONMENT: 'production',
    EMAIL_OTP_FROM: 'noreply@example.invalid',
    RESEND_API_KEY: 'test-resend-key',
  };
  const res = await handleRequest(post('/api/auth/otp/request', {
    channel: 'email', identifier: 'user@example.invalid',
    country: 'EG', purpose: 'login',
  }), env);
  assertBusy(res, await res.json());
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM otp_challenges').get().n, 0);
});

test('password login outage: busy, lockout reservations not burned', async () => {
  const db = makeDb();
  const now = Date.now();
  db.prepare(`INSERT INTO users (id,country_code,display_name,email,role,status,created_at,updated_at)
    VALUES ('u1','EG','User','user@example.invalid','user','active',?,?)`)
    .run(now, now);
  const env = {
    // Reservations (auth_rate_events) land; the user lookup read fails.
    DB: d1Shim(db, (sql) => /FROM users WHERE email/i.test(sql)),
    SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG',
    ENVIRONMENT: 'production',
    PASSWORD_AUTH_MODE: 'local_pbkdf2',
  };
  const res = await handleRequest(post('/api/auth/login', {
    email: 'user@example.invalid', password: 'whatever-password-1',
  }), env);
  assertBusy(res, await res.json());
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM auth_rate_events WHERE kind = 'login_fail'")
    .get().n, 0, 'outage must not count as a failed guess');
});

test('staging login outage: busy, no account or session minted', async () => {
  const db = makeDb();
  const env = stagingEnv(db, {}, (sql) => sql.includes('FROM users'));
  const res = await handleRequest(post('/api/auth/staging/login', {
    email: 'qa-test@example.invalid', secret: TEST_SECRET,
  }), env);
  assertBusy(res, await res.json());
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
});
