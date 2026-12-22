// Malformed-input hardening gate for social-auth.mjs (2026-12-22 audit).
// Every case here was proven against the original module with a probe:
// throws, NaN/Infinity expiry bypasses, truthy-string account linking,
// zero-width duplicate identities, and unbounded inputs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SOCIAL_PROVIDERS,
  PROVIDER_META,
  providerConfig,
  socialProviderFlags,
  sanitizeReturnTo,
  computeCodeChallenge,
  createStateToken,
  verifyStateToken,
  buildAuthorizationUrl,
  createAppleClientSecret,
  exchangeCode,
  createJwksCache,
  verifyIdToken,
  normalizeProfile,
  fetchUserProfile,
  resolveAccountPlan,
  handleSocialAuthStart,
  handleSocialAuthCallback,
  handleSocialAuthRequest,
} from '../src/social-auth.mjs';

const NOW = 1_800_000_000_000;
const KEY = 'test-session-signing-key-0123456789';
const env = {
  SESSION_SIGNING_KEY: KEY,
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'g-secret',
  GOOGLE_REDIRECT_URI: 'https://app.example.com/api/auth/google/callback',
  X_CLIENT_ID: 'x-client-id',
  X_CLIENT_SECRET: 'x-secret',
  X_REDIRECT_URI: 'https://app.example.com/api/auth/x/callback',
};
const getter = (obj, key) => {
  Object.defineProperty(obj, key, { enumerable: true, get() { throw new Error('getter boom'); } });
  return obj;
};
const jsonRes = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// RSA keypair for ID tokens + JWKS.
const rsa = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const rsaJwk = await crypto.subtle.exportKey('jwk', rsa.publicKey);
rsaJwk.kid = 'test-kid-1'; rsaJwk.alg = 'RS256'; rsaJwk.use = 'sig';
const b64j = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
async function signIdToken(claims, header = {}) {
  const input = b64j({ alg: 'RS256', kid: 'test-kid-1', typ: 'JWT', ...header }) + '.' + b64j(claims);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', rsa.privateKey, Buffer.from(input));
  return input + '.' + Buffer.from(new Uint8Array(sig)).toString('base64url');
}
const claims = (over = {}) => ({
  iss: 'https://accounts.google.com', aud: 'google-client-id', sub: 'sub-1',
  email: 'a@b.co', email_verified: true, nonce: 'nonce-1',
  iat: NOW / 1000 - 10, exp: NOW / 1000 + 3600, ...over,
});
const jwksFetch = async () => jsonRes({ keys: [rsaJwk] });

// EC keypair for the Apple client secret.
const ec = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const ecPkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', ec.privateKey));
const appleEnv = {
  APPLE_CLIENT_ID: 'com.example.app', APPLE_TEAM_ID: 'TEAM123456', APPLE_KEY_ID: 'KEY1234567',
  APPLE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\n' +
    Buffer.from(ecPkcs8).toString('base64').replace(/(.{64})/g, '$1\n') +
    '\n-----END PRIVATE KEY-----\n',
  APPLE_REDIRECT_URI: 'https://app.example.com/cb',
};

test('config: null/getter env, junk redirect, unbounded secret, frozen meta', () => {
  assert.equal(providerConfig(null, 'google').configured, false);
  assert.deepEqual(socialProviderFlags(null), { google: false, apple: false, snapchat: false, x: false });
  assert.equal(providerConfig(getter({ ...env }, 'GOOGLE_CLIENT_ID'), 'google').configured, false);
  const junk = providerConfig(
    { GOOGLE_CLIENT_ID: 'id\ninjected', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REDIRECT_URI: 'javascript:alert(1)' },
    'google',
  );
  assert.equal(junk.configured, false);
  assert.equal(junk.redirectUri, null);
  assert.equal(
    providerConfig({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'x'.repeat(100000), GOOGLE_REDIRECT_URI: 'https://a.co/cb' }, 'google').configured,
    false,
  );
  assert.equal(sanitizeReturnTo('/\u200b/evil'), null);
  assert.equal(sanitizeReturnTo('/\u202eevil'), null);
  assert.equal(sanitizeReturnTo('/%2f%2fevil.com'), null);
  assert.equal(sanitizeReturnTo('/listings?x=1'), '/listings?x=1');
  assert.ok(Object.isFrozen(SOCIAL_PROVIDERS));
  assert.ok(Object.isFrozen(PROVIDER_META.google));
});

test('state create: short key, NaN now, junk fields, ttl sanitized', async () => {
  assert.equal((await createStateToken(null)).ok, false);
  assert.equal((await createStateToken({ provider: 'google', nonce: 'n', signingKey: 'x', nowMs: NOW })).ok, false);
  assert.equal((await createStateToken({ provider: 'google', nonce: 'n', signingKey: KEY, nowMs: NaN })).code, 'invalid_now_ms');
  assert.equal((await createStateToken({ provider: '__proto__', nonce: 'n', signingKey: KEY, nowMs: NOW })).ok, false);
  assert.equal((await createStateToken({ provider: 'google', nonce: { x: 1 }, signingKey: KEY, nowMs: NOW })).code, 'invalid_nonce');
  assert.equal((await createStateToken({ provider: 'google', nonce: 'n', country: 'XX', signingKey: KEY, nowMs: NOW })).code, 'invalid_country');
  assert.equal((await createStateToken({ provider: 'google', nonce: 'n', codeVerifier: Symbol('v'), signingKey: KEY, nowMs: NOW })).code, 'invalid_code_verifier');
  for (const ttlMs of [NaN, Infinity, -5, '600000']) {
    const r = await createStateToken({ provider: 'google', nonce: 'n', signingKey: KEY, nowMs: NOW, ttlMs });
    assert.equal(r.payload.exp, NOW + 600000, String(ttlMs));
  }
  const capped = await createStateToken({ provider: 'google', nonce: 'n', signingKey: KEY, nowMs: NOW, ttlMs: 1e12 });
  assert.equal(capped.payload.exp, NOW + 30 * 60 * 1000);
  assert.equal(await computeCodeChallenge(''), null);
  assert.equal(await computeCodeChallenge({}), null);
  assert.equal(await computeCodeChallenge(Symbol('x')), null);
});

test('state verify: NaN now and Infinity exp never accept expired state', async () => {
  const good = await createStateToken({
    provider: 'google', nonce: 'nonce-1', codeVerifier: 'verifier-abc',
    country: 'SA', signingKey: KEY, nowMs: NOW,
  });
  assert.equal((await verifyStateToken(good.state, { signingKey: KEY, nowMs: NaN })).reason, 'invalid_now_ms');
  assert.equal((await verifyStateToken(good.state, { signingKey: KEY, nowMs: 'x' })).reason, 'invalid_now_ms');
  assert.equal((await verifyStateToken(good.state, null)).ok, false);
  assert.equal((await verifyStateToken('a'.repeat(2000000) + '.b', { signingKey: KEY, nowMs: NOW })).reason, 'malformed');
  // Hand-signed payload with exp 1e999 (JSON.parse -> Infinity).
  const macRaw = new Uint8Array(await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode('alhrajplus:social-state-mac:v1:' + KEY)));
  const macKey = await crypto.subtle.importKey('raw', macRaw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const payloadB64 = Buffer.from(
    '{"v":1,"purpose":"social_oauth","provider":"GOOGLE","nonce":"n","country":"SA","returnTo":null,"cv":null,"iat":' +
    NOW + ',"exp":1e999}').toString('base64url');
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', macKey, new TextEncoder().encode(payloadB64)));
  const forged = payloadB64 + '.' + Buffer.from(sig).toString('base64url');
  assert.equal((await verifyStateToken(forged, { signingKey: KEY, nowMs: NOW + 10 * 365 * 86400000 })).ok, false);
});

test('authorization URL: NaN now, empty/short verifier, object nonce/country', async () => {
  assert.equal((await buildAuthorizationUrl(null)).ok, false);
  assert.equal((await buildAuthorizationUrl({ env: null, provider: 'google', nowMs: NOW })).status, 503);
  assert.equal((await buildAuthorizationUrl({ env, provider: 'google', nowMs: NaN })).code, 'invalid_now_ms');
  assert.equal((await buildAuthorizationUrl({ env, provider: 'google', nowMs: NOW, codeVerifier: '' })).code, 'invalid_code_verifier');
  assert.equal((await buildAuthorizationUrl({ env, provider: 'google', nowMs: NOW, codeVerifier: 'a' })).code, 'invalid_code_verifier');
  assert.equal((await buildAuthorizationUrl({ env, provider: 'google', nowMs: NOW, nonce: { x: 1 } })).code, 'invalid_nonce');
  assert.equal(
    (await buildAuthorizationUrl({ env, provider: 'google', nowMs: NOW, country: { toString: () => 'SA' } })).code,
    'unsupported_country',
  );
  assert.equal((await buildAuthorizationUrl({ env, provider: 'google', nowMs: NOW, nonce: 'n'.repeat(100000) })).ok, false);
});

test('apple client secret: NaN now rejected, ttl sanitized', async () => {
  assert.equal((await createAppleClientSecret(appleEnv, null)).code, 'invalid_now_ms');
  assert.equal((await createAppleClientSecret(appleEnv, { nowMs: NaN })).code, 'invalid_now_ms');
  for (const ttlSeconds of [NaN, -100, '3600', Infinity]) {
    const r = await createAppleClientSecret(appleEnv, { nowMs: NOW, ttlSeconds });
    assert.equal(r.claims.exp, r.claims.iat + 3600, String(ttlSeconds));
  }
});

test('exchange: null res, getter body, junk numbers, unicode Basic, huge code', async () => {
  assert.equal((await exchangeCode(null)).ok, false);
  const base = { env, provider: 'google', code: 'c', codeVerifier: 'v', nowMs: NOW };
  assert.equal((await exchangeCode({ ...base, fetchImpl: async () => null })).code, 'token_exchange_failed');
  assert.equal(
    (await exchangeCode({ ...base, fetchImpl: async () => ({ ok: true, status: 200, json: async () => getter({ access_token: 'a' }, 'access_token') }) })).code,
    'token_exchange_failed',
  );
  for (const expires_in of [NaN, Infinity, -5, 1e15]) {
    const r = await exchangeCode({ ...base, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ access_token: 'at', expires_in }) }) });
    assert.equal(r.tokens.expiresIn, null, String(expires_in));
  }
  assert.equal((await exchangeCode({ ...base, code: 'c'.repeat(100000), fetchImpl: async () => jsonRes({ access_token: 'at' }) })).code, 'missing_code');
  const x = await exchangeCode({
    env: { ...env, X_CLIENT_SECRET: 's\u00e9cret-\u2603' }, provider: 'x', code: 'c',
    codeVerifier: 'v', nowMs: NOW, fetchImpl: async () => jsonRes({ access_token: 'at' }),
  });
  assert.equal(x.ok, true);
});

test('jwks cache: NaN ttl refreshes, key count capped, invalid args null', async () => {
  assert.ok(createJwksCache(null));
  let calls = 0;
  const cache = createJwksCache({
    ttlMs: NaN,
    fetchImpl: async () => { calls++; return jsonRes({ keys: [{ kid: 'k1', kty: 'RSA' }] }); },
  });
  assert.ok(await cache.getKey('https://jwks.example', 'k1', NOW));
  assert.ok(await cache.getKey('https://jwks.example', 'k1', NOW + 2 * 3600000));
  assert.equal(calls, 2);
  const huge = createJwksCache({
    fetchImpl: async () => jsonRes({ keys: Array.from({ length: 100000 }, (_, i) => ({ kid: 'k' + i })) }),
  });
  assert.equal(await huge.getKey('https://jwks.example', 'k99999', NOW), null);
  assert.equal(await cache.getKey('javascript:alert(1)', 'k1', NOW), null);
  assert.equal(await cache.getKey('https://jwks.example', 'k1', NaN), null);
});

test('id token: expired+NaN now, nbf, string iat, Infinity exp, null aud, zw sub', async () => {
  const verify = (tok, over = {}) => verifyIdToken({
    provider: 'google', idToken: tok, clientId: 'google-client-id',
    nonce: 'nonce-1', nowMs: NOW, fetchImpl: jwksFetch, ...over,
  });
  assert.equal((await verifyIdToken(null)).ok, false);
  assert.equal((await verify(await signIdToken(claims({ exp: NOW / 1000 - 99999 })), { nowMs: NaN })).reason, 'invalid_now_ms');
  assert.equal((await verify(await signIdToken(claims({ nbf: NOW / 1000 + 99999 })))).reason, 'not_yet_valid');
  assert.equal((await verify(await signIdToken(claims({ iat: String(NOW / 1000 + 99999) })))).reason, 'missing_iat');
  const infInput = b64j({ alg: 'RS256', kid: 'test-kid-1', typ: 'JWT' }) + '.' +
    Buffer.from(JSON.stringify(claims()).replace(/"exp":[^}]+/, '"exp":1e999')).toString('base64url');
  const infSig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', rsa.privateKey, Buffer.from(infInput));
  const infTok = infInput + '.' + Buffer.from(new Uint8Array(infSig)).toString('base64url');
  assert.equal((await verify(infTok, { nowMs: NOW + 10 * 365 * 86400000 })).ok, false);
  assert.equal((await verify(await signIdToken(claims({ aud: null })), { clientId: null })).reason, 'missing_client_id');
  assert.equal((await verify(await signIdToken(claims({ sub: 'sub-1\u200b' })))).reason, 'missing_sub');
  assert.equal((await verify(await signIdToken(claims()))).ok, true);
});

test('profile/resolve: zw identity, avatar creds, false-string never links', () => {
  assert.equal(normalizeProfile('apple', { sub: 'a1' }, null).subject, 'a1');
  assert.equal(normalizeProfile('google', getter({ sub: 'g1' }, 'sub')), null);
  assert.equal(normalizeProfile('google', { sub: 'g1\u200b' }), null);
  const p = normalizeProfile('google', {
    sub: 'g1', name: '\u202eAdmin', email: 'a\u200b@b.co', email_verified: true,
    picture: 'https://user:pass@example.com/a.png',
  });
  assert.equal(p.email, null);
  assert.equal(p.emailVerified, false);
  assert.equal(p.name, null);
  assert.equal(p.avatar, null);
  assert.equal(normalizeProfile('x', { data: { id: 12345, name: 'X' } }).subject, '12345');

  const profile = { provider: 'google', subject: 'sub-1', email: 'a@b.co', emailVerified: true, name: 'A', avatar: null };
  const emailUser = { id: 'u1', country_code: 'SA', status: 'active' };
  assert.equal(resolveAccountPlan(null).action, 'reject');
  assert.equal(resolveAccountPlan({ profile: { ...profile, emailVerified: 'false' }, emailUser }).action, 'conflict');
  assert.equal(resolveAccountPlan({ profile: { ...profile, emailVerified: 1 }, emailUser }).action, 'conflict');
  assert.equal(resolveAccountPlan({ profile: { ...profile, provider: '__proto__', subject: { x: 1 } }, requestedCountry: 'SA' }).action, 'reject');
  assert.equal(resolveAccountPlan({ profile, identityUser: { country_code: 'SA', status: 'active' } }).code, 'invalid_user');
  assert.equal(resolveAccountPlan({ profile: getter({ ...profile }, 'email') }).action, 'reject');
  assert.equal(resolveAccountPlan({ profile, identityUser: getter({ id: 'u1', country_code: 'SA' }, 'status') }).code, 'account_not_active');
  assert.equal(resolveAccountPlan({ profile: { ...profile, email: null }, requestedCountry: { toString: () => 'SA' } }).action, 'reject');
});

test('handlers: null request/deps, NaN clock, junk callbacks, circular session', async () => {
  assert.equal((await handleSocialAuthStart(null, env, 'google', {})).status, 400);
  assert.equal((await handleSocialAuthRequest(null, env, {})).status, 400);
  const startReq = () => new Request('https://app.example.com/api/auth/google/start?country=SA&format=json');
  assert.equal((await handleSocialAuthStart(startReq(), env, 'google', null)).status, 200);
  assert.equal((await handleSocialAuthStart(startReq(), env, 'google', { nowMs: () => NaN })).status, 500);
  assert.equal((await handleSocialAuthRequest(new Request('https://app.example.com/api/auth/google/start'), null, {})).status, 503);

  const built = await buildAuthorizationUrl({ env, provider: 'google', country: 'SA', nowMs: NOW, nonce: 'nonce-1' });
  const tok = await signIdToken(claims());
  const fetchImpl = async (u) => String(u).includes('certs') ? jwksFetch() : jsonRes({ access_token: 'at', id_token: tok });
  const mk = () => new Request(
    'https://app.example.com/api/auth/google/callback?code=c&state=' + encodeURIComponent(built.state),
    { headers: { cookie: 'oauth_state=' + built.state } },
  );
  const deps = {
    nowMs: NOW, fetchImpl,
    findIdentityUser: async () => null, findUserByEmail: async () => null,
    createUser: async () => ({ id: 'u9', country_code: 'SA' }),
  };
  assert.equal(
    (await handleSocialAuthCallback(mk(), env, 'google', { ...deps, findIdentityUser: 'yes' })).status,
    501,
  );
  const circ = {}; circ.self = circ;
  assert.equal(
    (await handleSocialAuthCallback(mk(), env, 'google', { ...deps, issueSession: async () => circ })).status,
    500,
  );
  assert.equal(
    (await handleSocialAuthCallback(mk(), env, 'google', { ...deps, createUser: async () => null, issueSession: async () => ({ token: 't' }) })).status,
    500,
  );
  const dup = new Request(
    'https://app.example.com/api/auth/google/callback?code=c&state=' +
      encodeURIComponent(built.state) + '&state=' + encodeURIComponent(built.state),
    { headers: { cookie: 'oauth_state=' + built.state } },
  );
  assert.equal((await handleSocialAuthCallback(dup, env, 'google', deps)).status, 400);
  assert.equal((await fetchUserProfile(null)).ok, false);
  assert.equal(
    (await fetchUserProfile({ env, provider: 'x', accessToken: 't'.repeat(100000), fetchImpl: async () => jsonRes({ data: { id: 'x1' } }) })).code,
    'missing_access_token',
  );
});
