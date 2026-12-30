// Phase 1 slice A tests: OTP lifecycle, session JWT, guest-first gate
// matrix, and the OTP route handlers against a fake D1 + stubbed provider
// fetch (no network, no real secrets). The fake D1 pattern-matches the exact
// SQL shapes in src/auth-routes.ts; a changed query that the fake does not
// recognize throws, so handler/SQL drift fails loudly here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OTP_TTL_MS,
  OTP_MAX_ATTEMPTS,
  normalizeEmail,
  normalizePhoneE164,
  normalizeTelegramChatId,
  normalizeIdentifier,
  maskDestination,
  parseSupportedCountry,
  generateOtpCode,
  createOtpChallenge,
  verifyOtpChallenge,
  otpRequestDecision,
  signSessionJwt,
  verifySessionJwt,
  bearerToken,
  classifyGuestGate,
} from '../src/auth.mjs';
import { handleRequest } from '../src/index.ts';

const NOW = 1_800_000_000_000; // fixed epoch ms

// ---------------------------------------------------------------------------
// Identifier normalization
// ---------------------------------------------------------------------------
test('normalizeEmail trims, lowercases, rejects malformed', () => {
  assert.equal(normalizeEmail('  User.Name@Example.COM '), 'user.name@example.com');
  for (const bad of ['', 'nope', 'a@b', 'a b@c.com', '@x.com', '.a@x.com', 'a.@x.com', null, 42]) {
    assert.equal(normalizeEmail(bad), null, String(bad));
  }
});

test('normalizePhoneE164 handles +, 00, separators, Arabic digits; no guessing', () => {
  assert.equal(normalizePhoneE164('+20 100-123-4567'), '+201001234567');
  assert.equal(normalizePhoneE164('00201001234567'), '+201001234567');
  assert.equal(normalizePhoneE164('01001234567', '20'), '+201001234567');
  assert.equal(normalizePhoneE164('+966 55 123 4567'), '+966551234567');
  assert.equal(normalizePhoneE164('+\u0662\u0660\u0661\u0660\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667'), '+201001234567');
  assert.equal(normalizePhoneE164('01001234567'), null); // national w/o calling code: refuse
  assert.equal(normalizePhoneE164('+0123'), null);
  assert.equal(normalizePhoneE164('call me'), null);
});

test('normalizeTelegramChatId accepts numeric chat ids only (bot-first)', () => {
  assert.equal(normalizeTelegramChatId('123456789'), '123456789');
  assert.equal(normalizeTelegramChatId(-1001234567890), '-1001234567890');
  assert.equal(normalizeTelegramChatId('  987654321 '), '987654321');
  for (const bad of ['@username', '+201001234567', '0', '123', '', null]) {
    assert.equal(normalizeTelegramChatId(bad), null, String(bad));
  }
  assert.equal(normalizeIdentifier('email', 'A@B.com'), 'a@b.com');
  assert.equal(normalizeIdentifier('sms', 'a@b.com'), null);
});

test('maskDestination and parseSupportedCountry', () => {
  assert.equal(maskDestination('email', 'user@example.com'), 'us***@example.com');
  assert.equal(maskDestination('telegram', '123456789'), '***6789');
  assert.equal(parseSupportedCountry('eg'), 'EG');
  assert.equal(parseSupportedCountry('SA'), 'SA');
  assert.equal(parseSupportedCountry('US'), null); // unsupported: no silent substitute
  assert.equal(parseSupportedCountry('EGY'), null);
});

// ---------------------------------------------------------------------------
// OTP lifecycle
// ---------------------------------------------------------------------------
test('generateOtpCode is always 6 digits, leading zeros kept', () => {
  for (let i = 0; i < 200; i++) assert.match(generateOtpCode(), /^\d{6}$/);
});

async function freshChallenge(nowMs = NOW) {
  const c = await createOtpChallenge({ channel: 'email', destination: 'a@b.com', nowMs });
  return {
    created: c,
    row: {
      channel: c.channel,
      destination: c.destination,
      codeHash: c.codeHash,
      attempts: 0,
      maxAttempts: c.maxAttempts,
      expiresAtMs: c.expiresAtMs,
      consumedAtMs: null,
    },
  };
}

test('OTP happy path: hash stored, plaintext nowhere in hash, verify ok', async () => {
  const { created, row } = await freshChallenge();
  assert.match(created.code, /^\d{6}$/);
  assert.ok(!created.codeHash.includes(created.code));
  assert.match(created.codeHash, /^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
  assert.equal(created.expiresAtMs - created.createdAtMs, OTP_TTL_MS);
  const verdict = await verifyOtpChallenge(row, created.code, NOW + 1000);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.reason, 'ok');
});

test('OTP wrong code increments attempts and locks at max', async () => {
  const { created, row } = await freshChallenge();
  const wrong = created.code === '000000' ? '111111' : '000000';
  let current = { ...row };
  for (let i = 1; i <= OTP_MAX_ATTEMPTS; i++) {
    const v = await verifyOtpChallenge(current, wrong, NOW + 1000);
    assert.equal(v.ok, false);
    assert.equal(v.attempts, i);
    assert.equal(v.attemptsRemaining, OTP_MAX_ATTEMPTS - i);
    assert.equal(v.reason, i >= OTP_MAX_ATTEMPTS ? 'locked' : 'mismatch');
    current = { ...current, attempts: v.attempts };
  }
  // Even the correct code is refused once locked.
  const after = await verifyOtpChallenge(current, created.code, NOW + 1000);
  assert.equal(after.ok, false);
  assert.equal(after.reason, 'locked');
});

test('OTP expiry boundary, consumed replay, malformed code, destination binding', async () => {
  const { created, row } = await freshChallenge();
  assert.equal((await verifyOtpChallenge(row, created.code, row.expiresAtMs - 1)).ok, true);
  const expired = await verifyOtpChallenge(row, created.code, row.expiresAtMs);
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'expired');
  const consumed = await verifyOtpChallenge(
    { ...row, consumedAtMs: NOW + 5 },
    created.code,
    NOW + 1000,
  );
  assert.equal(consumed.reason, 'consumed');
  for (const bad of ['', '12345', '1234567', 'abcdef', null, 123456]) {
    const v = await verifyOtpChallenge(row, bad, NOW + 1000);
    assert.equal(v.ok, false, String(bad));
  }
  // Hash binds destination: same code against another destination fails.
  const other = await verifyOtpChallenge(
    { ...row, destination: 'other@b.com' },
    created.code,
    NOW + 1000,
  );
  assert.equal(other.ok, false);
  assert.equal((await verifyOtpChallenge(null, created.code, NOW)).reason, 'not_found');
});

test('OTP resend cooldown and hourly rate limits', () => {
  const cooling = otpRequestDecision({ nowMs: NOW, lastCreatedAtMs: NOW - 30_000 });
  assert.equal(cooling.allowed, false);
  assert.equal(cooling.reason, 'resend_cooldown');
  assert.equal(cooling.retryAfterSeconds, 30);
  assert.equal(otpRequestDecision({ nowMs: NOW, lastCreatedAtMs: NOW - 60_000 }).allowed, true);
  assert.equal(
    otpRequestDecision({ nowMs: NOW, countLastHourForIdentifier: 5 }).reason,
    'identifier_rate_limited',
  );
  assert.equal(
    otpRequestDecision({ nowMs: NOW, countLastHourForIp: 20 }).reason,
    'ip_rate_limited',
  );
  assert.equal(otpRequestDecision({ nowMs: NOW }).allowed, true);
});

// ---------------------------------------------------------------------------
// Session JWT
// ---------------------------------------------------------------------------
const KEY = 'test-signing-key-not-a-real-secret';

test('JWT sign/verify roundtrip carries sub, country, role, sid, type, exp', async () => {
  const token = await signSessionJwt(
    { sub: 'user-1', country: 'EG', role: 'user', sid: 'sess-1', type: 'access' },
    KEY,
    { nowMs: NOW, ttlSeconds: 3600 },
  );
  const v = await verifySessionJwt(token, KEY, { nowMs: NOW + 1000 });
  assert.equal(v.ok, true);
  assert.equal(v.claims.sub, 'user-1');
  assert.equal(v.claims.country, 'EG');
  assert.equal(v.claims.sid, 'sess-1');
  assert.equal(v.claims.exp - v.claims.iat, 3600);
});

test('JWT rejects tamper, wrong key, alg confusion, expiry, wrong type', async () => {
  const token = await signSessionJwt({ sub: 'u', country: 'SA' }, KEY, {
    nowMs: NOW,
    ttlSeconds: 60,
  });
  const [h, p, s] = token.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify({ sub: 'admin', country: 'SA', type: 'access', iat: 1, exp: 9999999999 }),
  ).toString('base64url');
  assert.equal(
    (await verifySessionJwt(`${h}.${tamperedPayload}.${s}`, KEY, { nowMs: NOW })).reason,
    'bad_signature',
  );
  assert.equal((await verifySessionJwt(token, 'other-key', { nowMs: NOW })).ok, false);
  const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  assert.equal(
    (await verifySessionJwt(`${noneHeader}.${p}.`, KEY, { nowMs: NOW })).ok,
    false,
  );
  assert.equal(
    (await verifySessionJwt(`${noneHeader}.${p}.${s}`, KEY, { nowMs: NOW })).reason,
    'alg_rejected',
  );
  const rsHeader = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  assert.equal(
    (await verifySessionJwt(`${rsHeader}.${p}.${s}`, KEY, { nowMs: NOW })).reason,
    'alg_rejected',
  );
  assert.equal(
    (await verifySessionJwt(token, KEY, { nowMs: NOW + 61_000 })).reason,
    'expired',
  );
  assert.equal(
    (await verifySessionJwt(token, KEY, { nowMs: NOW, expectedType: 'refresh' })).reason,
    'wrong_type',
  );
  for (const bad of ['', 'a.b', 'a.b.c.d', null, undefined]) {
    assert.equal((await verifySessionJwt(bad, KEY, { nowMs: NOW })).ok, false, String(bad));
  }
  // iat far in the future (clock forgery) is rejected.
  const future = await signSessionJwt({ sub: 'u', country: 'EG' }, KEY, {
    nowMs: NOW + 10 * 60 * 1000,
    ttlSeconds: 3600,
  });
  assert.equal((await verifySessionJwt(future, KEY, { nowMs: NOW })).reason, 'not_yet_valid');
});

test('bearerToken parses exactly Bearer scheme', () => {
  assert.equal(bearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(bearerToken('bearer abc'), 'abc');
  assert.equal(bearerToken('Basic abc'), null);
  assert.equal(bearerToken('Bearer'), null);
  assert.equal(bearerToken(null), null);
});

// ---------------------------------------------------------------------------
// Guest-first gate matrix
// ---------------------------------------------------------------------------
test('guest gate: browse/search/detail/health/providers are public', () => {
  const publicRoutes = [
    ['GET', '/'],
    ['GET', '/health'],
    ['GET', '/api/health'],
    ['GET', '/api/auth/providers'],
    ['POST', '/api/auth/otp/request'],
    ['POST', '/api/auth/otp/verify'],
    ['GET', '/api/auth/google/start'],
    ['GET', '/api/listings'],
    ['GET', '/api/listings/abc123'],
    ['GET', '/api/listings/recommended'],
    ['GET', '/api/listings/abc123/comments'],
    ['GET', '/api/listings/abc123/similar'],
    ['GET', '/api/search/suggest'],
    ['GET', '/api/search/trending'],
    ['GET', '/api/meta/countries'],
    ['GET', '/api/sellers/u1'],
    ['GET', '/api/sellers/u1/listings'],
    ['GET', '/api/auctions/active'],
    ['GET', '/api/auctions/l1/state'],
    ['GET', '/api/auctions/l1/bids'],
    ['GET', '/api/viewings/safety-tips'],
    ['POST', '/api/valuation'],
  ];
  for (const [m, path] of publicRoutes) {
    assert.deepEqual(classifyGuestGate(m, path), { access: 'guest', action: null }, `${m} ${path}`);
  }
});

test('guest gate: publish/message/comment/reveal/offers/viewings/buy-requests/bids/personal need auth', () => {
  const protectedRoutes = [
    ['POST', '/api/listings', 'publish'],
    ['PUT', '/api/listings/l1', 'publish'],
    ['DELETE', '/api/listings/l1', 'publish'],
    ['POST', '/api/listings/l1/renew', 'publish'],
    ['POST', '/api/chat/send', 'message'],
    ['GET', '/api/chat/conversations', 'message'],
    ['POST', '/api/listings/l1/masked-call', 'message'],
    ['POST', '/api/listings/l1/comments', 'comment'],
    ['POST', '/api/listings/l1/questions', 'comment'],
    ['DELETE', '/api/listing-comments/c1', 'comment'],
    ['GET', '/api/listings/l1/contact', 'reveal_contact'],
    ['POST', '/api/listings/l1/reveal-contact', 'reveal_contact'],
    ['POST', '/api/listings/l1/offers', 'offers'],
    ['GET', '/api/offers/mine', 'offers'],
    ['POST', '/api/bundle-offers', 'offers'],
    ['POST', '/api/viewings', 'viewings'],
    ['GET', '/api/viewings/mine', 'viewings'],
    ['POST', '/api/viewings/v1/respond', 'viewings'],
    ['POST', '/api/buy-requests', 'buy_requests'],
    ['GET', '/api/buy-requests/mine', 'buy_requests'],
    ['DELETE', '/api/buy-requests/b1', 'buy_requests'],
    ['POST', '/api/auctions/l1/bid', 'bids'],
    ['POST', '/api/auctions/l1/buy-now', 'bids'],
    ['POST', '/api/auctions/l1/room/messages', 'bids'],
    ['GET', '/api/auth/me', 'personal'],
    ['GET', '/api/auth/sessions', 'personal'],
    ['POST', '/api/auth/mfa/enroll', 'personal'],
    ['GET', '/api/users/me', 'personal'],
    ['GET', '/api/favorites', 'personal'],
    ['POST', '/api/sellers/u1/follow', 'personal'],
    ['GET', '/api/listings/me/mine', 'personal'],
    ['POST', '/api/search/save', 'personal'],
    ['POST', '/api/some-future-mutation', 'personal'], // unknown writes fail closed
  ];
  for (const [m, path, action] of protectedRoutes) {
    assert.deepEqual(classifyGuestGate(m, path), { access: 'auth', action }, `${m} ${path}`);
  }
});

// ---------------------------------------------------------------------------
// Route handlers against fake D1 + stubbed provider fetch
// ---------------------------------------------------------------------------
function fakeDb() {
  const tables = {
    otp: [],
    users: [],
    identities: [],
    sessions: [],
    countries: [
      { code: 'EG', is_active: 1 },
      { code: 'SA', is_active: 1 },
    ],
  };
  const prepare = (sql) => ({
    bind(...v) {
      const run = async () => {
        if (sql.includes('INSERT INTO otp_challenges')) {
          tables.otp.push({
            id: v[0], channel: v[1], destination: v[2], code_hash: v[3],
            purpose: v[4], attempts: 0, max_attempts: v[5], expires_at: v[6],
            consumed_at: null, ip_hash: v[7], created_at: v[8],
          });
          return { meta: { changes: 1 } };
        }
        if (sql.includes('UPDATE otp_challenges SET consumed_at') && sql.includes('channel = ?')) {
          let n = 0;
          for (const row of tables.otp) {
            if (row.channel === v[1] && row.destination === v[2] && row.purpose === v[3] && row.consumed_at === null && row.id !== v[4]) {
              row.consumed_at = v[0]; n++;
            }
          }
          return { meta: { changes: n } };
        }
        if (sql.includes('UPDATE otp_challenges SET consumed_at') && sql.includes('consumed_at IS NULL')) {
          const row = tables.otp.find((r) => r.id === v[1] && r.consumed_at === null);
          if (!row) return { meta: { changes: 0 } };
          row.consumed_at = v[0];
          return { meta: { changes: 1 } };
        }
        if (sql.includes('UPDATE otp_challenges SET consumed_at')) {
          const row = tables.otp.find((r) => r.id === v[1]);
          if (row) row.consumed_at = v[0];
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.includes('UPDATE otp_challenges SET attempts')) {
          const row = tables.otp.find((r) => r.id === v[0]);
          if (row && row.attempts < row.max_attempts) row.attempts += 1;
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.includes('INSERT INTO users')) {
          tables.users.push({
            id: v[0], country_code: v[1], display_name: v[2], email: v[3],
            phone_e164: null, role: 'user', status: 'active', deleted_at: null, email_verified_at: v[4],
          });
          return { meta: { changes: 1 } };
        }
        if (sql.includes('INSERT INTO identities') || sql.includes('INSERT OR IGNORE INTO identities')) {
          if (!tables.identities.some((r) => r.provider === v[2] && r.provider_subject === v[3])) {
            tables.identities.push({ id: v[0], user_id: v[1], provider: v[2], provider_subject: v[3] });
          }
          return { meta: { changes: 1 } };
        }
        if (sql.includes('UPDATE identities') || sql.includes('UPDATE users')) {
          return { meta: { changes: 1 } };
        }
        if (sql.includes('INSERT INTO sessions')) {
          tables.sessions.push({ id: v[0], user_id: v[1], token_hash: v[2], refresh_hash: v[3], expires_at: v[8], revoked_at: null });
          return { meta: { changes: 1 } };
        }
        throw new Error('fakeDb run: unrecognized SQL: ' + sql);
      };
      const first = async () => {
        if (sql.includes('SELECT created_at FROM otp_challenges')) {
          const rows = tables.otp
            .filter((r) => r.channel === v[0] && r.destination === v[1])
            .sort((a, b) => b.created_at - a.created_at);
          return rows[0] ? { created_at: rows[0].created_at } : null;
        }
        if (sql.includes('COUNT(*) AS n FROM otp_challenges WHERE channel')) {
          return { n: tables.otp.filter((r) => r.channel === v[0] && r.destination === v[1] && r.created_at > v[2]).length };
        }
        if (sql.includes('COUNT(*) AS n FROM otp_challenges WHERE ip_hash')) {
          return { n: tables.otp.filter((r) => r.ip_hash === v[0] && r.created_at > v[1]).length };
        }
        if (sql.includes('code_hash') && sql.includes('FROM otp_challenges')) {
          const rows = tables.otp
            .filter((r) => r.channel === v[0] && r.destination === v[1] && r.consumed_at === null
              && (r.purpose === 'login' || r.purpose === 'register'))
            .sort((a, b) => b.created_at - a.created_at);
          return rows[0] ?? null;
        }
        if (sql.includes('FROM identities WHERE provider')) {
          const row = tables.identities.find((r) => r.provider === v[0] && r.provider_subject === v[1]);
          return row ? { user_id: row.user_id } : null;
        }
        if (sql.includes('FROM users WHERE id')) {
          return tables.users.find((r) => r.id === v[0] && r.deleted_at === null) ?? null;
        }
        if (sql.includes('FROM users WHERE email')) {
          return tables.users.find((r) => r.email === v[0] && r.deleted_at === null) ?? null;
        }
        if (sql.includes('FROM user_mfa')) return null;
        if (sql.includes('FROM sessions WHERE id')) {
          return tables.sessions.find((r) => r.id === v[0]) ?? null;
        }
        if (sql.includes('FROM countries')) {
          return tables.countries.find((r) => r.code === v[0] && r.is_active === 1) ?? null;
        }
        throw new Error('fakeDb first: unrecognized SQL: ' + sql);
      };
      return { run, first, all: async () => ({ results: [] }) };
    },
  });
  return { prepare, tables };
}

function stubFetch(impl) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return impl(url, init);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const req = (path, body, headers = {}) =>
  new Request('https://api.invalid' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const emailEnv = (db) => ({
  DB: db,
  RESEND_API_KEY: 'test-resend-key',
  EMAIL_OTP_FROM: 'no-reply@example.invalid',
  SESSION_SIGNING_KEY: KEY,
  DEFAULT_COUNTRY: 'EG',
});

test('OTP routes: unconfigured provider/DB/signing -> honest 503, never a code', async () => {
  for (const env of [{}, { DB: fakeDb() }, { ...emailEnv(fakeDb()), SESSION_SIGNING_KEY: undefined }]) {
    const res = await handleRequest(
      req('/api/auth/otp/request', { channel: 'email', identifier: 'a@b.com' }),
      env,
    );
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.code, 'provider_not_configured');
    assert.ok(!('code_value' in body) && !JSON.stringify(body).match(/\b\d{6}\b/));
  }
  const verify = await handleRequest(
    req('/api/auth/otp/verify', { channel: 'email', identifier: 'a@b.com', code: '123456' }),
    {},
  );
  assert.equal(verify.status, 503);
  const wrongMethod = await handleRequest(
    new Request('https://api.invalid/api/auth/otp/request'),
    {},
  );
  assert.equal(wrongMethod.status, 405);
});

test('OTP email end-to-end: request, wrong code, verify, replay refused, session issued', async () => {
  const db = fakeDb();
  const env = emailEnv(db);
  const stub = stubFetch(async () => new Response('{}', { status: 200 }));
  try {
    const requestRes = await handleRequest(
      req('/api/auth/otp/request', { channel: 'email', identifier: 'User@Example.com', country: 'EG' }),
      env,
    );
    assert.equal(requestRes.status, 200);
    const requestBody = await requestRes.json();
    assert.equal(requestBody.ok, true);
    assert.equal(requestBody.destination_masked, 'us***@example.com');
    assert.equal(stub.calls.length, 1);
    assert.match(stub.calls[0].url, /api\.resend\.com\/emails/);
    const sent = JSON.parse(stub.calls[0].init.body);
    const code = sent.text.match(/\b(\d{6})\b/)[1];
    assert.ok(!JSON.stringify(requestBody).includes(code), 'code must not be in API response');
    assert.ok(!db.tables.otp[0].code_hash.includes(code), 'code must not be stored plaintext');

    // Immediate resend hits the 60s cooldown.
    const resend = await handleRequest(
      req('/api/auth/otp/request', { channel: 'email', identifier: 'user@example.com' }),
      env,
    );
    assert.equal(resend.status, 429);
    assert.equal((await resend.json()).code, 'rate_limited');

    const wrongCode = code === '000000' ? '111111' : '000000';
    const wrong = await handleRequest(
      req('/api/auth/otp/verify', { channel: 'email', identifier: 'user@example.com', code: wrongCode }),
      env,
    );
    assert.equal(wrong.status, 400);
    assert.equal((await wrong.json()).attempts_remaining, OTP_MAX_ATTEMPTS - 1);

    const ok = await handleRequest(
      req('/api/auth/otp/verify', { channel: 'email', identifier: 'user@example.com', code, platform: 'web' }),
      env,
    );
    assert.equal(ok.status, 200);
    const okBody = await ok.json();
    assert.equal(okBody.user.email, 'user@example.com');
    assert.equal(okBody.user.country_code, 'EG');
    assert.ok(okBody.access_token && okBody.refresh_token);
    const claims = await verifySessionJwt(okBody.access_token, KEY, { nowMs: Date.now() });
    assert.equal(claims.ok, true);
    assert.equal(claims.claims.sub, okBody.user.id);
    assert.equal(claims.claims.country, 'EG');
    assert.equal(db.tables.sessions.length, 1);
    assert.ok(!db.tables.sessions[0].token_hash.includes(okBody.access_token));

    // Replay of the consumed code is refused.
    const replay = await handleRequest(
      req('/api/auth/otp/verify', { channel: 'email', identifier: 'user@example.com', code }),
      env,
    );
    assert.equal(replay.status, 400);

    // The issued session passes the guest gate into the real Phase 2
    // create route, which then validates the (empty) body: 400, not 501.
    const gated = await handleRequest(
      new Request('https://api.invalid/api/listings', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + okBody.access_token },
      }),
      env,
    );
    assert.equal(gated.status, 400);
    assert.equal((await gated.json()).code, 'body_invalid');
    const badGate = await handleRequest(
      new Request('https://api.invalid/api/listings', {
        method: 'POST',
        headers: { authorization: 'Bearer forged.token.value' },
      }),
      env,
    );
    assert.equal(badGate.status, 401);
  } finally {
    stub.restore();
  }
});

test('OTP telegram end-to-end via bot chat id; phone/username identifiers rejected', async () => {
  const db = fakeDb();
  const env = { DB: db, TELEGRAM_BOT_TOKEN: 'test-bot-token', SESSION_SIGNING_KEY: KEY };
  const stub = stubFetch(async () => new Response('{"ok":true}', { status: 200 }));
  try {
    for (const identifier of ['@someuser', '+201001234567']) {
      const bad = await handleRequest(
        req('/api/auth/otp/request', { channel: 'telegram', identifier }),
        env,
      );
      assert.equal(bad.status, 400, identifier);
    }
    const requestRes = await handleRequest(
      req('/api/auth/otp/request', { channel: 'telegram', identifier: '123456789', country: 'SA' }),
      env,
    );
    assert.equal(requestRes.status, 200);
    assert.match(stub.calls[0].url, /api\.telegram\.org\/bot.+\/sendMessage/);
    const sent = JSON.parse(stub.calls[0].init.body);
    assert.equal(sent.chat_id, '123456789');
    const code = sent.text.match(/\b(\d{6})\b/)[1];
    const ok = await handleRequest(
      req('/api/auth/otp/verify', { channel: 'telegram', identifier: '123456789', code, country: 'SA' }),
      env,
    );
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.user.email, null);
    assert.equal(body.user.country_code, 'SA');
  } finally {
    stub.restore();
  }
});

test('OTP provider send failure -> 502 and challenge invalidated', async () => {
  const db = fakeDb();
  const env = emailEnv(db);
  const stub = stubFetch(async () => new Response('nope', { status: 500 }));
  try {
    const res = await handleRequest(
      req('/api/auth/otp/request', { channel: 'email', identifier: 'a@b.com' }),
      env,
    );
    assert.equal(res.status, 502);
    assert.equal((await res.json()).code, 'provider_send_failed');
    assert.notEqual(db.tables.otp[0].consumed_at, null);
  } finally {
    stub.restore();
  }
});

test('OTP validation: bad channel/identifier/country -> 400', async () => {
  const env = emailEnv(fakeDb());
  const cases = [
    [{ channel: 'sms', identifier: 'a@b.com' }, 'invalid_channel'],
    [{ channel: 'email', identifier: 'not-an-email' }, 'invalid_identifier'],
    [{ channel: 'email', identifier: 'a@b.com', country: 'US' }, 'country_unsupported'],
    [{ channel: 'email', identifier: 'a@b.com', purpose: 'delete' }, 'invalid_purpose'],
  ];
  for (const [body, code] of cases) {
    const res = await handleRequest(req('/api/auth/otp/request', body), env);
    assert.equal(res.status, 400, code);
    assert.equal((await res.json()).code, code);
  }
});
