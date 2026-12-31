// HttpOnly web session cookies (2026-12-24): web clients authenticate
// by cookie, tokens never ride in JSON bodies, mutations need the CSRF
// gate, native Bearer contract is untouched. Real SQLite + full
// migration chain + router (handleRequest), no fake SQL matching.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleRequest } from '../src/index.ts';
import { signSessionJwt, sha256Hex } from '../src/auth.mjs';
import {
  cookieValue, cookieDuplicated, sessionCookies,
  clearSessionCookies, cookieAuthAllowed, jwtExpired,
  legacyHostOnlyClearCookies,
} from '../src/auth-cookies.mjs';

const KEY = 'test-signing-key-auth-cookies-20261224';
const req = (path, init) => new Request(`https://api.invalid${path}`, init);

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
          const row = stmt.get(...values.map((v) => v ?? null));
          return row ? { ...row } : null;
        },
        async run() {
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

async function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(f, dir), 'utf8'));
  }
  const now = Date.now();
  db.prepare("INSERT OR IGNORE INTO countries VALUES ('EG','مصر','Egypt','EGP','+20',1,1,?,?)")
    .run(now, now);
  db.prepare('INSERT INTO users (id,country_code,display_name,email,phone_e164,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('user-eg', 'EG', 'أحمد', 'user-eg@example.invalid', '+201000000100', now, now);
  const sid = crypto.randomUUID();
  const access = await signSessionJwt(
    { sub: 'user-eg', country: 'EG', role: 'user', sid, type: 'access' },
    KEY, { nowMs: now });
  const refresh = await signSessionJwt(
    { sub: 'user-eg', country: 'EG', role: 'user', sid, type: 'refresh' },
    KEY, { nowMs: now, ttlSeconds: 30 * 24 * 60 * 60 });
  db.prepare('INSERT INTO sessions (id,user_id,token_hash,refresh_hash,platform,created_at,last_used_at,expires_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(sid, 'user-eg', await sha256Hex(access), await sha256Hex(refresh),
      'web', now, now, now + 30 * 86400000);
  return {
    db, access, refresh,
    env: { DB: d1Shim(db), SESSION_SIGNING_KEY: KEY, DEFAULT_COUNTRY: 'EG' },
  };
}

test('cookie helpers: exactly-one value, scopes, SameSite by site relation', () => {
  assert.equal(cookieValue('hp_access=abc.def; other=1', 'hp_access'), 'abc.def');
  assert.equal(cookieValue('hp_access=a; hp_access=b', 'hp_access'), null);
  assert.equal(cookieValue('hp_access=has space', 'hp_access'), null);
  assert.equal(cookieValue(null, 'hp_access'), null);
  assert.equal(cookieDuplicated('hp_access=a; hp_access=b', 'hp_access'), true);
  assert.equal(cookieDuplicated('hp_access=a; other=b', 'hp_access'), false);
  assert.equal(cookieDuplicated(null, 'hp_access'), false);
  const same = sessionCookies('aaa.bbb', 'ccc.ddd',
    'https://api.example.com/api/auth/login', 'https://app.example.com');
  assert.match(same[0], /^hp_access=aaa\.bbb; Path=\/api; Max-Age=3600; HttpOnly; SameSite=Lax; Secure$/);
  assert.match(same[1], /^hp_refresh=ccc\.ddd; Path=\/api\/auth; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure$/);
  const cross = sessionCookies('aaa.bbb', null,
    'https://api.example.com/api/auth/login', 'https://other-site.test');
  assert.match(cross[0], /SameSite=None; Secure$/);
  const cleared = clearSessionCookies('https://api.example.com/api/auth/logout', null);
  assert.ok(cleared.every((c) => c.includes('Max-Age=0') && c.includes('HttpOnly')));
  // Shaary production: cookies scoped to .shaary.net so the social
  // callback on api.* plants a session www.* can send (2026-12-31).
  const shaary = sessionCookies('aaa.bbb', 'ccc.ddd',
    'https://api.shaary.net/api/auth/google/callback', 'https://www.shaary.net');
  // Planted pair is Domain-scoped; the same response retires any
  // legacy host-only twin so the jar never carries duplicates.
  assert.equal(shaary.length, 4);
  assert.ok(shaary.slice(0, 2).every((c) => c.includes('Domain=.shaary.net')));
  assert.ok(shaary.slice(2).every((c) => c.includes('Max-Age=0')
    && !c.includes('Domain=')));
  const legacyClears = legacyHostOnlyClearCookies(
    'https://api.shaary.net/api/auth/x/callback', null);
  assert.equal(legacyClears.length, 2);
  assert.ok(legacyClears.every((c) => c.includes('Max-Age=0')
    && !c.includes('Domain=')));
  assert.deepEqual(legacyHostOnlyClearCookies(
    'https://api.example.com/api/auth/x/callback', null), []);
  const shaaryCleared = clearSessionCookies(
    'https://www.shaary.net/api/auth/logout', null);
  assert.equal(shaaryCleared.length, 4); // shared + legacy host-only
  assert.ok(shaaryCleared.every((c) => c.includes('Max-Age=0')));
});

test('CSRF gate: cookie mutations need client header or trusted Origin; WS needs Origin', () => {
  const h = (o) => new Headers(o);
  const base = { requestUrl: 'https://api.example.com/api/listings', originAllowed: false };
  assert.equal(cookieAuthAllowed({ ...base, method: 'GET', headers: h({}) }), true);
  assert.equal(cookieAuthAllowed({ ...base, method: 'POST', headers: h({}) }), false);
  assert.equal(cookieAuthAllowed({ ...base, method: 'POST', headers: h({ 'x-shaary-client': 'web' }) }), true);
  assert.equal(cookieAuthAllowed({ ...base, method: 'POST', headers: h({ origin: 'https://evil.test' }) }), false);
  assert.equal(cookieAuthAllowed({ ...base, method: 'POST', headers: h({ origin: 'https://api.example.com' }) }), true);
  assert.equal(cookieAuthAllowed({
    ...base, method: 'GET',
    headers: h({ upgrade: 'websocket', origin: 'https://evil.test' }),
  }), false);
  assert.equal(cookieAuthAllowed({
    ...base, method: 'GET', originAllowed: true,
    headers: h({ upgrade: 'websocket', origin: 'https://app.example.com' }),
  }), true);
});

test('cookie-only GET /api/auth/me succeeds; guest still 401', async () => {
  const { env, access } = await makeEnv();
  const ok = await handleRequest(req('/api/auth/me', {
    headers: { cookie: `hp_access=${access}`, 'x-shaary-client': 'web' },
  }), env);
  assert.equal(ok.status, 200);
  const guest = await handleRequest(req('/api/auth/me'), env);
  assert.equal(guest.status, 401);
});

test('cookie mutation without CSRF proof is refused, with client header passes gate', async () => {
  const { env, access } = await makeEnv();
  const forged = await handleRequest(req('/api/listings', {
    method: 'POST',
    headers: { cookie: `hp_access=${access}`, origin: 'https://evil.test' },
  }), env);
  assert.equal(forged.status, 401);
  const legit = await handleRequest(req('/api/listings', {
    method: 'POST',
    headers: { cookie: `hp_access=${access}`, 'x-shaary-client': 'web' },
  }), env);
  // Past the auth gate, the empty body is what fails (400), not auth.
  assert.equal(legit.status, 400);
});

test('refresh by cookie: tokens move to HttpOnly cookies, body is token-free', async () => {
  const { env, refresh } = await makeEnv();
  const res = await handleRequest(req('/api/auth/refresh', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-shaary-client': 'web',
      cookie: `hp_refresh=${refresh}`,
    },
    body: '{}',
  }), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.access_token, undefined);
  assert.equal(body.refresh_token, undefined);
  assert.equal(body.token_type, 'cookie');
  const cookies = res.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.ok(cookies.every((c) => c.includes('HttpOnly') && c.includes('Secure')));
  assert.match(cookies[0], /^hp_access=/);
  assert.match(cookies[1], /^hp_refresh=/);
});

test('native refresh keeps Bearer body contract (no web header, no cookies)', async () => {
  const { env, refresh } = await makeEnv();
  const res = await handleRequest(req('/api/auth/refresh', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: refresh }),
  }), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.access_token && body.refresh_token);
  assert.equal(res.headers.getSetCookie().length, 0);
});

test('logout clears both session cookies for web clients', async () => {
  const { env, access } = await makeEnv();
  const res = await handleRequest(req('/api/auth/logout', {
    method: 'POST',
    headers: { cookie: `hp_access=${access}`, 'x-shaary-client': 'web' },
  }), env);
  assert.equal(res.status, 200);
  const cookies = res.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.ok(cookies.every((c) => c.includes('Max-Age=0')));
});

test('duplicate refresh jar heals: host-only twin cleared, retry succeeds', async () => {
  // Owner jar after the Domain widening: legacy host-only hp_refresh
  // (www, planted by the pre-widening callback exchange) next to the
  // shared Domain=.shaary.net one. cookieValue refuses the pair, so
  // the refresh arrives tokenless; the response must retire ONLY the
  // host-only twins and flag the heal, then the client's single
  // retry (shared cookie only) rotates normally.
  const { env, refresh } = await makeEnv();
  const shaaryReq = (cookie) => new Request(
    'https://www.shaary.net/api/auth/refresh', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-shaary-client': 'web',
        origin: 'https://www.shaary.net', cookie,
      },
      body: '{}',
    });
  const dup = await handleRequest(
    shaaryReq(`hp_refresh=legacy.stale; hp_refresh=${refresh}`), env);
  assert.equal(dup.status, 400);
  assert.equal(dup.headers.get('x-shaary-cookie-heal'), '1');
  const clears = dup.headers.getSetCookie();
  assert.equal(clears.length, 2);
  assert.ok(clears.every((c) => c.includes('Max-Age=0')
    && !c.includes('Domain=')));
  // Healed jar: only the shared-domain refresh cookie remains.
  const healed = await handleRequest(shaaryReq(`hp_refresh=${refresh}`), env);
  assert.equal(healed.status, 200);
  const planted = healed.headers.getSetCookie();
  assert.equal(planted.length, 4); // domain pair + host-only clears
  assert.ok(planted.slice(0, 2).every((c) => c.includes('Domain=.shaary.net')));
  assert.ok(planted.slice(2).every((c) => c.includes('Max-Age=0')));
});

test('jwtExpired reads exp only; malformed tokens are not expired', async () => {
  const now = Date.now();
  const live = await signSessionJwt(
    { sub: 'u', country: 'EG', role: 'user', sid: 's', type: 'access' },
    KEY, { nowMs: now, ttlSeconds: 3600 });
  const dead = await signSessionJwt(
    { sub: 'u', country: 'EG', role: 'user', sid: 's', type: 'access' },
    KEY, { nowMs: now - 2 * 3600 * 1000, ttlSeconds: 3600 });
  assert.equal(jwtExpired(live, now), false);
  assert.equal(jwtExpired(dead, now), true);
  assert.equal(jwtExpired('not-a-jwt', now), false);
  assert.equal(jwtExpired(null, now), false);
});

test('expired social-fragment Bearer does not shadow the fresh access cookie', async () => {
  const { env, access } = await makeEnv();
  const expiredBearer = await signSessionJwt(
    { sub: 'user-eg', country: 'EG', role: 'user', sid: 'stale', type: 'access' },
    KEY, { nowMs: Date.now() - 2 * 3600 * 1000, ttlSeconds: 3600 });
  const res = await handleRequest(req('/api/auth/me', {
    headers: {
      cookie: `hp_access=${access}`,
      authorization: `Bearer ${expiredBearer}`,
      'x-shaary-client': 'web',
    },
  }), env);
  assert.equal(res.status, 200);
  // A live Bearer still wins over the cookie (explicit credential).
  const liveBearer = await signSessionJwt(
    { sub: 'user-eg', country: 'EG', role: 'user', sid: 'nope', type: 'access' },
    KEY, { nowMs: Date.now(), ttlSeconds: 3600 });
  const refused = await handleRequest(req('/api/auth/me', {
    headers: {
      cookie: `hp_access=${access}`,
      authorization: `Bearer ${liveBearer}`,
      'x-shaary-client': 'web',
    },
  }), env);
  assert.equal(refused.status, 401);
});
