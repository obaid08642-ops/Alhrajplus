// Phase 1 slice tests: social OAuth (Google/Apple/Snapchat/X).
// Fake fetch + WebCrypto-generated keys only: no network, no real secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SOCIAL_PROVIDERS,
  STATE_TTL_MS,
  providerConfig,
  socialProviderFlags,
  sanitizeReturnTo,
  generateCodeVerifier,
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
  handleSocialAuthRequest,
  handleSocialAuthStart,
  handleSocialAuthCallback,
} from '../src/social-auth.mjs';

const NOW = 1_800_000_000_000;
const SIGNING_KEY = 'test-session-signing-key-0123456789';

function b64url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}
function b64urlJson(obj) {
  return b64url(Buffer.from(JSON.stringify(obj)));
}

// --- RSA keypair for Google/Apple ID tokens + JWKS -------------------------
const rsa = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
);
const rsaPublicJwk = await crypto.subtle.exportKey('jwk', rsa.publicKey);
rsaPublicJwk.kid = 'test-kid-1';
rsaPublicJwk.alg = 'RS256';
rsaPublicJwk.use = 'sig';

async function signIdToken(claims, { kid = 'test-kid-1', alg = 'RS256', key = rsa.privateKey } = {}) {
  const input = b64urlJson({ alg, kid, typ: 'JWT' }) + '.' + b64urlJson(claims);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, Buffer.from(input));
  return input + '.' + b64url(new Uint8Array(sig));
}

function googleClaims(overrides = {}) {
  return {
    iss: 'https://accounts.google.com',
    aud: 'google-client-id',
    sub: 'google-sub-1',
    email: 'User@Example.com',
    email_verified: true,
    name: 'Test User',
    picture: 'https://example.com/avatar.png',
    nonce: 'nonce-1',
    iat: Math.floor(NOW / 1000) - 10,
    exp: Math.floor(NOW / 1000) + 3600,
    ...overrides,
  };
}

// --- EC keypair for Apple client secret ------------------------------------
const ec = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const ecPkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', ec.privateKey));
const applePem =
  '-----BEGIN PRIVATE KEY-----\n' +
  Buffer.from(ecPkcs8).toString('base64').replace(/(.{64})/g, '$1\n') +
  '\n-----END PRIVATE KEY-----\n';

const fullEnv = {
  SESSION_SIGNING_KEY: SIGNING_KEY,
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  GOOGLE_REDIRECT_URI: 'https://app.example.com/api/auth/google/callback',
  APPLE_CLIENT_ID: 'com.example.app',
  APPLE_TEAM_ID: 'TEAM123456',
  APPLE_KEY_ID: 'KEY1234567',
  APPLE_PRIVATE_KEY: applePem,
  APPLE_REDIRECT_URI: 'https://app.example.com/api/auth/apple/callback',
  X_CLIENT_ID: 'x-client-id',
  X_CLIENT_SECRET: 'x-secret',
  X_REDIRECT_URI: 'https://app.example.com/api/auth/x/callback',
  SNAPCHAT_CLIENT_ID: 'snap-client-id',
  SNAPCHAT_CLIENT_SECRET: 'snap-secret',
  SNAPCHAT_REDIRECT_URI: 'https://app.example.com/api/auth/snapchat/callback',
};

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// Fake provider fetch; records calls. Token/userinfo/JWKS behavior is
// overridable per test.
function fakeFetch(overrides = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const u = String(url);
    if (overrides.handler) {
      const r = await overrides.handler(u, init, calls);
      if (r) return r;
    }
    if (u.includes('oauth2/v3/certs') || u.includes('appleid.apple.com/auth/keys')) {
      return jsonRes({ keys: [rsaPublicJwk] });
    }
    if (u.includes('/token')) {
      return jsonRes(overrides.tokenBody ?? { access_token: 'at-1', id_token: overrides.idToken ?? 'x' });
    }
    if (u.includes('api.twitter.com/2/users/me')) {
      return jsonRes({ data: { id: 'x-1', name: 'X User', username: 'xuser', profile_image_url: 'https://example.com/x.png' } });
    }
    if (u.includes('kit.snapchat.com')) {
      return jsonRes({ data: { me: { externalId: 'snap-1', displayName: 'Snap User', bitmoji: { avatar: 'https://example.com/s.png' } } } });
    }
    return jsonRes({ error: 'unexpected_url' }, 404);
  };
  impl.calls = calls;
  return impl;
}

// ---------------------------------------------------------------------------
// Configuration honesty
// ---------------------------------------------------------------------------

test('unconfigured providers: flags false, config lists missing names only', () => {
  assert.deepEqual(socialProviderFlags({}), { google: false, apple: false, snapchat: false, x: false });
  assert.deepEqual(socialProviderFlags(fullEnv), { google: true, apple: true, snapchat: true, x: true });
  const cfg = providerConfig({ GOOGLE_CLIENT_ID: 'id' }, 'google');
  assert.equal(cfg.configured, false);
  assert.deepEqual(cfg.missing, ['GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI']);
  assert.equal(providerConfig(fullEnv, 'myspace').unknown, true);
  assert.deepEqual([...SOCIAL_PROVIDERS], ['google', 'apple', 'snapchat', 'x']);
});

test('start handler: unconfigured -> honest 503 provider_not_configured (all providers)', async () => {
  for (const p of SOCIAL_PROVIDERS) {
    const res = await handleSocialAuthStart(
      new Request(`https://app.example.com/api/auth/${p}/start`),
      { SESSION_SIGNING_KEY: SIGNING_KEY },
      p,
      { nowMs: NOW },
    );
    assert.equal(res.status, 503, p);
    const body = await res.json();
    assert.equal(body.code, 'provider_not_configured');
    // Public responses must not list missing env var names (2026-12-28).
    assert.equal(body.missing, undefined);
    assert.ok(!/CLIENT_ID|CLIENT_SECRET|REDIRECT_URI|PRIVATE_KEY/.test(JSON.stringify(body)));
    assert.ok(!JSON.stringify(body).includes('secret-value'));
  }
});

test('start handler: missing SESSION_SIGNING_KEY -> 503, unknown provider -> 404', async () => {
  const env = { ...fullEnv };
  delete env.SESSION_SIGNING_KEY;
  const res = await handleSocialAuthStart(new Request('https://a/api/auth/google/start'), env, 'google', { nowMs: NOW });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'state_signing_not_configured');
  const bad = await buildAuthorizationUrl({ env: fullEnv, provider: 'myspace', nowMs: NOW });
  assert.equal(bad.status, 404);
  assert.equal(bad.code, 'unknown_provider');
});

// ---------------------------------------------------------------------------
// Authorization URLs + PKCE
// ---------------------------------------------------------------------------

test('google auth URL: params, nonce, S256 challenge matches verifier in state', async () => {
  const r = await buildAuthorizationUrl({ env: fullEnv, provider: 'google', country: 'eg', returnTo: '/listings', nowMs: NOW });
  assert.equal(r.ok, true);
  const url = new URL(r.url);
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), 'google-client-id');
  assert.equal(url.searchParams.get('redirect_uri'), fullEnv.GOOGLE_REDIRECT_URI);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('scope'), 'openid email profile');
  assert.equal(url.searchParams.get('nonce'), r.nonce);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('state'), r.state);
  assert.equal(r.country, 'EG');
  // Verifier is not in the URL; it round-trips encrypted inside state and
  // hashes to the advertised challenge.
  const verified = await verifyStateToken(r.state, { signingKey: SIGNING_KEY, nowMs: NOW, expectedProvider: 'google' });
  assert.equal(verified.ok, true);
  assert.equal(verified.payload.country, 'EG');
  assert.equal(verified.payload.returnTo, '/listings');
  assert.ok(!r.url.includes(verified.payload.codeVerifier));
  assert.equal(await computeCodeChallenge(verified.payload.codeVerifier), url.searchParams.get('code_challenge'));
});

test('x + snapchat auth URLs carry PKCE S256 and their scopes, no nonce', async () => {
  for (const p of ['x', 'snapchat']) {
    const r = await buildAuthorizationUrl({ env: fullEnv, provider: p, nowMs: NOW });
    assert.equal(r.ok, true, p);
    const url = new URL(r.url);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(url.searchParams.get('code_challenge'));
    assert.equal(url.searchParams.get('nonce'), null);
    assert.ok(url.searchParams.get('scope').length > 0);
  }
  const snap = new URL((await buildAuthorizationUrl({ env: fullEnv, provider: 'snapchat', nowMs: NOW })).url);
  assert.ok(snap.searchParams.get('scope').includes('user.display_name'));
  // externalId is the identity subject: its scope must be requested
  // or userinfo returns no subject and Snapchat login always fails.
  assert.ok(snap.searchParams.get('scope').includes('user.external_id'));
});

test('apple auth URL: form_post, name+email scope, nonce, no PKCE', async () => {
  const r = await buildAuthorizationUrl({ env: fullEnv, provider: 'apple', country: 'SA', nowMs: NOW });
  const url = new URL(r.url);
  assert.equal(url.origin + url.pathname, 'https://appleid.apple.com/auth/authorize');
  assert.equal(url.searchParams.get('response_mode'), 'form_post');
  assert.equal(url.searchParams.get('scope'), 'name email');
  assert.equal(url.searchParams.get('nonce'), r.nonce);
  assert.equal(url.searchParams.get('code_challenge'), null);
});

test('unsupported country at start -> 400, never substituted; returnTo sanitized', async () => {
  const r = await buildAuthorizationUrl({ env: fullEnv, provider: 'google', country: 'US', nowMs: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.status, 400);
  assert.equal(r.code, 'unsupported_country');
  assert.equal(sanitizeReturnTo('/ok/path?x=1'), '/ok/path?x=1');
  for (const bad of ['https://evil.example', '//evil.example', '/\\evil', 'relative', '', null, 42]) {
    assert.equal(sanitizeReturnTo(bad), null, String(bad));
  }
});

test('PKCE verifier shape + challenge is SHA-256 b64url', async () => {
  const v = generateCodeVerifier();
  assert.match(v, /^[A-Za-z0-9_-]{43}$/);
  const expected = Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(v))).toString('base64url');
  assert.equal(await computeCodeChallenge(v), expected);
});

// ---------------------------------------------------------------------------
// State token
// ---------------------------------------------------------------------------

test('state: tamper, expiry, wrong key, provider mismatch all rejected', async () => {
  const created = await createStateToken({
    provider: 'google', nonce: 'n1', codeVerifier: 'verifier-1', country: 'EG',
    signingKey: SIGNING_KEY, nowMs: NOW,
  });
  assert.equal(created.ok, true);
  // Verifier must not be readable in the token (encrypted, not just signed).
  assert.ok(!created.state.includes('verifier-1'));
  assert.ok(!Buffer.from(created.state.split('.')[0], 'base64url').toString().includes('verifier-1'));

  const ok = await verifyStateToken(created.state, { signingKey: SIGNING_KEY, nowMs: NOW });
  assert.equal(ok.payload.codeVerifier, 'verifier-1');

  const [payloadB64, sig] = created.state.split('.');
  const tamperedPayload = b64urlJson({ ...JSON.parse(Buffer.from(payloadB64, 'base64url')), country: 'SA' }) + '.' + sig;
  assert.equal((await verifyStateToken(tamperedPayload, { signingKey: SIGNING_KEY, nowMs: NOW })).reason, 'bad_signature');
  const tamperedSig = payloadB64 + '.' + b64url(Buffer.alloc(32, 9));
  assert.equal((await verifyStateToken(tamperedSig, { signingKey: SIGNING_KEY, nowMs: NOW })).reason, 'bad_signature');
  assert.equal((await verifyStateToken(created.state, { signingKey: 'other-key', nowMs: NOW })).ok, false);
  assert.equal(
    (await verifyStateToken(created.state, { signingKey: SIGNING_KEY, nowMs: NOW + STATE_TTL_MS })).reason,
    'expired',
  );
  assert.equal(
    (await verifyStateToken(created.state, { signingKey: SIGNING_KEY, nowMs: NOW, expectedProvider: 'x' })).reason,
    'provider_mismatch',
  );
  assert.equal((await verifyStateToken('garbage', { signingKey: SIGNING_KEY, nowMs: NOW })).reason, 'malformed');
  assert.equal((await verifyStateToken(null, { signingKey: SIGNING_KEY, nowMs: NOW })).ok, false);
});

// ---------------------------------------------------------------------------
// Apple client secret (ES256)
// ---------------------------------------------------------------------------

test('apple client secret: ES256 JWT verifiable with the public key', async () => {
  const r = await createAppleClientSecret(fullEnv, { nowMs: NOW });
  assert.equal(r.ok, true);
  const [h, c, s] = r.clientSecret.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEY1234567', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.equal(claims.iss, 'TEAM123456');
  assert.equal(claims.sub, 'com.example.app');
  assert.equal(claims.aud, 'https://appleid.apple.com');
  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' }, ec.publicKey,
    Buffer.from(s, 'base64url'), Buffer.from(h + '.' + c),
  );
  assert.equal(valid, true);
});

test('apple client secret: unconfigured 503, garbage key honest 503', async () => {
  assert.equal((await createAppleClientSecret({}, { nowMs: NOW })).code, 'provider_not_configured');
  const bad = await createAppleClientSecret({ ...fullEnv, APPLE_PRIVATE_KEY: 'not-a-key' }, { nowMs: NOW });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'apple_key_invalid');
});

// ---------------------------------------------------------------------------
// Token exchange
// ---------------------------------------------------------------------------

test('exchange google: form body carries code+verifier+secret; success shape', async () => {
  const fetchImpl = fakeFetch({ tokenBody: { access_token: 'at', id_token: 'idt', expires_in: 3600 } });
  const r = await exchangeCode({ env: fullEnv, provider: 'google', code: 'code-1', codeVerifier: 'ver-1', nowMs: NOW, fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.tokens.accessToken, 'at');
  assert.equal(r.tokens.idToken, 'idt');
  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://oauth2.googleapis.com/token');
  const form = new URLSearchParams(call.init.body);
  assert.equal(form.get('grant_type'), 'authorization_code');
  assert.equal(form.get('code'), 'code-1');
  assert.equal(form.get('code_verifier'), 'ver-1');
  assert.equal(form.get('client_secret'), 'google-secret');
});

test('exchange x: HTTP Basic client auth, no secret in body', async () => {
  const fetchImpl = fakeFetch({ tokenBody: { access_token: 'at' } });
  const r = await exchangeCode({ env: fullEnv, provider: 'x', code: 'c', codeVerifier: 'v', nowMs: NOW, fetchImpl });
  assert.equal(r.ok, true);
  const call = fetchImpl.calls[0];
  assert.equal(call.init.headers.authorization, 'Basic ' + Buffer.from('x-client-id:x-secret').toString('base64'));
  assert.equal(new URLSearchParams(call.init.body).get('client_secret'), null);
});

test('exchange apple: client_secret is the ES256 JWT', async () => {
  const fetchImpl = fakeFetch({ tokenBody: { access_token: 'at', id_token: 'idt' } });
  const r = await exchangeCode({ env: fullEnv, provider: 'apple', code: 'c', nowMs: NOW, fetchImpl });
  assert.equal(r.ok, true);
  const form = new URLSearchParams(fetchImpl.calls[0].init.body);
  assert.equal(form.get('client_secret').split('.').length, 3);
  assert.equal(form.get('code_verifier'), null);
});

test('exchange failures: provider 400, network throw, missing code/verifier, unconfigured', async () => {
  const bad = await exchangeCode({
    env: fullEnv, provider: 'google', code: 'bad', codeVerifier: 'v', nowMs: NOW,
    fetchImpl: async () => jsonRes({ error: 'invalid_grant', error_description: 'leaky detail' }, 400),
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'token_exchange_failed');
  assert.equal(bad.providerError, 'invalid_grant');
  assert.ok(!JSON.stringify(bad).includes('leaky'));

  const down = await exchangeCode({
    env: fullEnv, provider: 'google', code: 'c', codeVerifier: 'v', nowMs: NOW,
    fetchImpl: async () => { throw new Error('boom'); },
  });
  assert.equal(down.code, 'provider_unreachable');

  assert.equal((await exchangeCode({ env: fullEnv, provider: 'google', code: '', codeVerifier: 'v', nowMs: NOW })).code, 'missing_code');
  assert.equal((await exchangeCode({ env: fullEnv, provider: 'google', code: 'c', nowMs: NOW })).code, 'missing_code_verifier');
  const unc = await exchangeCode({ env: {}, provider: 'x', code: 'c', codeVerifier: 'v', nowMs: NOW });
  assert.equal(unc.status, 503);
  assert.equal(unc.code, 'provider_not_configured');
});

// ---------------------------------------------------------------------------
// ID token verification
// ---------------------------------------------------------------------------

test('verifyIdToken: valid google token passes, claims returned', async () => {
  const idToken = await signIdToken(googleClaims());
  const r = await verifyIdToken({
    provider: 'google', idToken, clientId: 'google-client-id', nonce: 'nonce-1',
    nowMs: NOW, fetchImpl: fakeFetch(),
  });
  assert.equal(r.ok, true);
  assert.equal(r.claims.sub, 'google-sub-1');
});

test('verifyIdToken: bad iss/aud/exp/nonce/sig/alg/kid each rejected', async () => {
  const fetchImpl = fakeFetch();
  const base = { provider: 'google', clientId: 'google-client-id', nonce: 'nonce-1', nowMs: NOW, fetchImpl };
  const cases = [
    ['bad_iss', await signIdToken(googleClaims({ iss: 'https://evil.example' }))],
    ['bad_aud', await signIdToken(googleClaims({ aud: 'someone-else' }))],
    ['expired', await signIdToken(googleClaims({ exp: Math.floor(NOW / 1000) - 3600 }))],
    ['bad_nonce', await signIdToken(googleClaims({ nonce: 'other' }))],
    ['missing_sub', await signIdToken(googleClaims({ sub: '' }))],
  ];
  for (const [reason, idToken] of cases) {
    const r = await verifyIdToken({ ...base, idToken });
    assert.equal(r.ok, false, reason);
    assert.equal(r.reason, reason);
  }
  // Tampered payload after signing -> bad signature.
  const good = await signIdToken(googleClaims());
  const [h, , s] = good.split('.');
  const forged = h + '.' + b64urlJson(googleClaims({ sub: 'attacker' })) + '.' + s;
  assert.equal((await verifyIdToken({ ...base, idToken: forged })).reason, 'bad_signature');
  // alg confusion refused before key use.
  const noneAlg = b64urlJson({ alg: 'none', kid: 'test-kid-1' }) + '.' + b64urlJson(googleClaims()) + '.';
  assert.equal((await verifyIdToken({ ...base, idToken: noneAlg })).reason, 'bad_alg');
  const hs = await signIdToken(googleClaims(), { alg: 'HS256' });
  assert.equal((await verifyIdToken({ ...base, idToken: hs })).reason, 'bad_alg');
  // Unknown kid even after one JWKS refresh.
  const unknownKid = await signIdToken(googleClaims(), { kid: 'nope' });
  assert.equal((await verifyIdToken({ ...base, idToken: unknownKid })).reason, 'unknown_kid');
  assert.equal((await verifyIdToken({ ...base, idToken: null })).reason, 'missing_id_token');
});

test('JWKS cache: cached within TTL, refresh once on unknown kid', async () => {
  let fetches = 0;
  const cache = createJwksCache({
    fetchImpl: async () => { fetches++; return jsonRes({ keys: [rsaPublicJwk] }); },
  });
  assert.ok(await cache.getKey('https://jwks.example', 'test-kid-1', NOW));
  assert.ok(await cache.getKey('https://jwks.example', 'test-kid-1', NOW + 1000));
  assert.equal(fetches, 1);
  assert.equal(await cache.getKey('https://jwks.example', 'rotated', NOW + 2000), null);
  assert.equal(fetches, 2); // exactly one forced refresh
});

// ---------------------------------------------------------------------------
// Profile normalization + userinfo
// ---------------------------------------------------------------------------

test('normalizeProfile: google/apple/x/snapchat shapes, nothing invented', () => {
  assert.deepEqual(normalizeProfile('google', googleClaims()), {
    provider: 'google', subject: 'google-sub-1', email: 'user@example.com',
    emailVerified: true, name: 'Test User', avatar: 'https://example.com/avatar.png',
  });
  const apple = normalizeProfile(
    'apple',
    { sub: 'apple-sub', email: 'relay@privaterelay.appleid.com', email_verified: 'true' },
    { appleUser: { name: { firstName: 'Amina', lastName: 'Ali' } } },
  );
  assert.equal(apple.name, 'Amina Ali');
  assert.equal(apple.emailVerified, true);
  assert.equal(apple.avatar, null);
  const x = normalizeProfile('x', { data: { id: 'x-1', username: 'xuser' } });
  assert.deepEqual(x, { provider: 'x', subject: 'x-1', email: null, emailVerified: false, name: 'xuser', avatar: null });
  const snap = normalizeProfile('snapchat', { data: { me: { externalId: 's1', displayName: 'Snap' } } });
  assert.equal(snap.subject, 's1');
  assert.equal(snap.email, null);
  // Unverified / malformed email never becomes verified.
  const unv = normalizeProfile('google', googleClaims({ email_verified: false }));
  assert.equal(unv.emailVerified, false);
  assert.equal(normalizeProfile('google', { email: 'a@b.com' }), null); // no sub
  assert.equal(normalizeProfile('google', googleClaims({ picture: 'http://insecure.example/a.png' })).avatar, null);
});

test('fetchUserProfile: x and snapchat via bearer token; failure honest', async () => {
  const fetchImpl = fakeFetch();
  const x = await fetchUserProfile({ env: fullEnv, provider: 'x', accessToken: 'at', fetchImpl });
  assert.equal(x.ok, true);
  assert.equal(x.profile.subject, 'x-1');
  assert.equal(fetchImpl.calls[0].init.headers.authorization, 'Bearer at');
  const snap = await fetchUserProfile({ env: fullEnv, provider: 'snapchat', accessToken: 'at', fetchImpl: fakeFetch() });
  assert.equal(snap.profile.subject, 'snap-1');
  const bad = await fetchUserProfile({
    env: fullEnv, provider: 'x', accessToken: 'at',
    fetchImpl: async () => jsonRes({ error: 'unauthorized' }, 401),
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'userinfo_failed');
});

// ---------------------------------------------------------------------------
// Account resolution rules
// ---------------------------------------------------------------------------

const profile = (overrides = {}) => ({
  provider: 'google', subject: 'sub-1', email: 'user@example.com',
  emailVerified: true, name: 'U', avatar: null, ...overrides,
});

test('resolve: existing identity logs in, home country fixed despite request', () => {
  const plan = resolveAccountPlan({
    profile: profile(),
    identityUser: { id: 'u1', country_code: 'EG', status: 'active' },
    requestedCountry: 'SA',
  });
  assert.equal(plan.action, 'login');
  assert.equal(plan.userId, 'u1');
  assert.equal(plan.homeCountry, 'EG'); // never moved
  assert.equal(plan.countryMismatch, true);
  const suspended = resolveAccountPlan({
    profile: profile(),
    identityUser: { id: 'u1', country_code: 'EG', status: 'suspended' },
  });
  assert.equal(suspended.code, 'account_not_active');
});

test('resolve: verified email links, unverified email conflicts (no auto-link)', () => {
  const emailUser = { id: 'u2', countryCode: 'SA', status: 'active', email_verified_at: 1700000000000 };
  const link = resolveAccountPlan({ profile: profile(), emailUser, requestedCountry: 'EG' });
  assert.equal(link.action, 'link_and_login');
  assert.equal(link.homeCountry, 'SA'); // existing user's home wins
  const conflict = resolveAccountPlan({
    profile: profile({ emailVerified: false }), emailUser, requestedCountry: 'EG',
  });
  assert.equal(conflict.action, 'conflict');
  assert.equal(conflict.code, 'email_conflict_unverified');
});

test('resolve: new user needs supported country; unsupported rejected, missing asked', () => {
  const create = resolveAccountPlan({ profile: profile(), requestedCountry: 'kw' });
  assert.equal(create.action, 'create_user');
  assert.equal(create.homeCountry, 'KW');
  assert.equal(create.emailVerified, true);
  assert.equal(resolveAccountPlan({ profile: profile() }).action, 'needs_country');
  const bad = resolveAccountPlan({ profile: profile(), requestedCountry: 'US' });
  assert.equal(bad.action, 'reject');
  assert.equal(bad.code, 'unsupported_country');
  assert.deepEqual(bad.supportedCountries, ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']);
  // No-email provider (x) still creates, with email null.
  const xCreate = resolveAccountPlan({
    profile: profile({ provider: 'x', email: null, emailVerified: false }),
    requestedCountry: 'AE',
  });
  assert.equal(xCreate.action, 'create_user');
  assert.equal(xCreate.email, null);
});

// ---------------------------------------------------------------------------
// Callback handler end-to-end (fake fetch + fake persistence)
// ---------------------------------------------------------------------------

async function startState(provider, country = 'EG') {
  const r = await buildAuthorizationUrl({ env: fullEnv, provider, country, nowMs: NOW });
  assert.equal(r.ok, true);
  return r;
}

test('callback google: full flow creates user, returns profile, no tokens leaked', async () => {
  const started = await startState('google');
  const idToken = await signIdToken(googleClaims({ nonce: started.nonce }));
  let createdPlan = null;
  const res = await handleSocialAuthCallback(
    new Request(`https://app.example.com/api/auth/google/callback?code=c1&state=${encodeURIComponent(started.state)}`, { headers: { cookie: 'oauth_state=' + started.state } }),
    fullEnv,
    'google',
    {
      nowMs: NOW,
      fetchImpl: fakeFetch({ tokenBody: { access_token: 'secret-at', id_token: idToken } }),
      findIdentityUser: async () => null,
      findUserByEmail: async () => null,
      createUser: async (plan) => { createdPlan = plan; return { id: 'new-u', country_code: plan.homeCountry }; },
      issueSession: async (user) => ({ access_token: 'session-for-' + user.id }),
    },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.action, 'create_user');
  assert.equal(body.user_id, 'new-u');
  assert.equal(body.home_country, 'EG');
  assert.equal(body.profile.email, 'user@example.com');
  assert.equal(body.session.access_token, 'session-for-new-u');
  assert.ok(!JSON.stringify(body).includes('secret-at'));
  assert.equal(createdPlan.profile.subject, 'google-sub-1');
});

test('callback google: existing identity in another country logs in, home fixed', async () => {
  const started = await startState('google', 'SA');
  const idToken = await signIdToken(googleClaims({ nonce: started.nonce }));
  const res = await handleSocialAuthCallback(
    new Request(`https://app.example.com/api/auth/google/callback?code=c1&state=${encodeURIComponent(started.state)}`, { headers: { cookie: 'oauth_state=' + started.state } }),
    fullEnv, 'google',
    {
      nowMs: NOW,
      fetchImpl: fakeFetch({ tokenBody: { access_token: 'at', id_token: idToken } }),
      findIdentityUser: async () => ({ id: 'u-eg', country_code: 'EG', status: 'active' }),
      findUserByEmail: async () => { throw new Error('must not be called'); },
    },
  );
  const body = await res.json();
  assert.equal(body.action, 'login');
  assert.equal(body.home_country, 'EG');
  assert.equal(body.country_mismatch, true);
});

test('callback: unverified email conflict -> 409, verified -> link', async () => {
  for (const [verified, expectedStatus, expectedAction] of [[false, 409, null], [true, 200, 'link_and_login']]) {
    const started = await startState('google');
    const idToken = await signIdToken(googleClaims({ nonce: started.nonce, email_verified: verified }));
    let linked = null;
    const res = await handleSocialAuthCallback(
      new Request(`https://app.example.com/api/auth/google/callback?code=c1&state=${encodeURIComponent(started.state)}`, { headers: { cookie: 'oauth_state=' + started.state } }),
      fullEnv, 'google',
      {
        nowMs: NOW,
        fetchImpl: fakeFetch({ tokenBody: { access_token: 'at', id_token: idToken } }),
        findIdentityUser: async () => null,
        findUserByEmail: async () => ({ id: 'u-existing', country_code: 'SA', status: 'active', email_verified_at: 1700000000000 }),
        linkIdentity: async (userId) => { linked = userId; },
      },
    );
    assert.equal(res.status, expectedStatus, String(verified));
    if (expectedAction) {
      assert.equal((await res.json()).action, expectedAction);
      assert.equal(linked, 'u-existing');
    } else {
      assert.equal((await res.json()).code, 'email_conflict_unverified');
      assert.equal(linked, null);
    }
  }
});

test('callback apple: form_post body, name from first-auth user JSON', async () => {
  const started = await startState('apple', 'SA');
  const idToken = await signIdToken({
    iss: 'https://appleid.apple.com', aud: 'com.example.app', sub: 'apple-sub-1',
    email: 'relay@privaterelay.appleid.com', email_verified: 'true', nonce: started.nonce,
    iat: Math.floor(NOW / 1000) - 5, exp: Math.floor(NOW / 1000) + 600,
  });
  const form = new URLSearchParams({
    code: 'apple-code',
    state: started.state,
    user: JSON.stringify({ name: { firstName: 'Amina', lastName: 'Ali' }, email: 'relay@privaterelay.appleid.com' }),
  });
  const res = await handleSocialAuthCallback(
    new Request('https://app.example.com/api/auth/apple/callback', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: 'oauth_state=' + started.state },
      body: form.toString(),
    }),
    fullEnv, 'apple',
    {
      nowMs: NOW,
      fetchImpl: fakeFetch({ tokenBody: { access_token: 'at', id_token: idToken } }),
      findIdentityUser: async () => null,
      findUserByEmail: async () => null,
      createUser: async (plan) => ({ id: 'apple-u', country_code: plan.homeCountry }),
    },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.profile.name, 'Amina Ali');
  assert.equal(body.home_country, 'SA');
});

test('callback x: userinfo profile, new user in requested country', async () => {
  const started = await startState('x', 'QA');
  const res = await handleSocialAuthCallback(
    new Request(`https://app.example.com/api/auth/x/callback?code=c1&state=${encodeURIComponent(started.state)}`, { headers: { cookie: 'oauth_state=' + started.state } }),
    fullEnv, 'x',
    {
      nowMs: NOW,
      fetchImpl: fakeFetch({ tokenBody: { access_token: 'at' } }),
      findIdentityUser: async () => null,
      findUserByEmail: async () => null,
      createUser: async (plan) => ({ id: 'x-u', country_code: plan.homeCountry }),
    },
  );
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.profile.subject, 'x-1');
  assert.equal(body.profile.email, null);
  assert.equal(body.home_country, 'QA');
});

test('callback failures: bad state, provider error, unconfigured, no persistence', async () => {
  const deps = { nowMs: NOW, fetchImpl: fakeFetch(), findIdentityUser: async () => null, findUserByEmail: async () => null };
  const badState = await handleSocialAuthCallback(
    new Request('https://a/api/auth/google/callback?code=c&state=forged.state'), fullEnv, 'google', deps,
  );
  assert.equal(badState.status, 400);
  assert.equal((await badState.json()).code, 'invalid_state');

  const started = await startState('google');
  const providerErr = await handleSocialAuthCallback(
    new Request(`https://a/api/auth/google/callback?error=access_denied&state=${encodeURIComponent(started.state)}`, { headers: { cookie: 'oauth_state=' + started.state } }),
    fullEnv, 'google', deps,
  );
  assert.equal(providerErr.status, 400);
  assert.equal((await providerErr.json()).code, 'provider_error');

  const unc = await handleSocialAuthCallback(
    new Request('https://a/api/auth/snapchat/callback?code=c&state=x.y'),
    { SESSION_SIGNING_KEY: SIGNING_KEY }, 'snapchat', deps,
  );
  assert.equal(unc.status, 503);
  assert.equal((await unc.json()).code, 'provider_not_configured');

  // Valid flow but persistence not wired -> honest 501, no fake account.
  const started2 = await startState('x', 'EG');
  const noPersist = await handleSocialAuthCallback(
    new Request(`https://a/api/auth/x/callback?code=c&state=${encodeURIComponent(started2.state)}`, { headers: { cookie: 'oauth_state=' + started2.state } }),
    fullEnv, 'x', { nowMs: NOW, fetchImpl: fakeFetch({ tokenBody: { access_token: 'at' } }) },
  );
  assert.equal(noPersist.status, 501);
  assert.equal((await noPersist.json()).code, 'persistence_not_wired');
});

test('callback: new user without country -> 400 country_required with allowlist', async () => {
  const started = await buildAuthorizationUrl({ env: fullEnv, provider: 'x', nowMs: NOW });
  const res = await handleSocialAuthCallback(
    new Request(`https://a/api/auth/x/callback?code=c&state=${encodeURIComponent(started.state)}`, { headers: { cookie: 'oauth_state=' + started.state } }),
    fullEnv, 'x',
    {
      nowMs: NOW,
      fetchImpl: fakeFetch({ tokenBody: { access_token: 'at' } }),
      findIdentityUser: async () => null,
      findUserByEmail: async () => null,
      createUser: async () => { throw new Error('must not create without country'); },
    },
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.code, 'country_required');
  assert.deepEqual(body.supported_countries, ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']);
});

test('router: matches contract routes, ignores others, 405 on wrong method', async () => {
  const start = await handleSocialAuthRequest(
    new Request('https://a/api/auth/google/start?country=EG&format=json'), fullEnv, { nowMs: NOW },
  );
  assert.equal(start.status, 200);
  assert.ok((await start.json()).authorization_url.includes('accounts.google.com'));
  const redirect = await handleSocialAuthRequest(
    new Request('https://a/api/auth/x/start?country=EG'), fullEnv, { nowMs: NOW },
  );
  assert.equal(redirect.status, 302);
  assert.ok(redirect.headers.get('location').includes('x.com/i/oauth2/authorize'));
  assert.equal(await handleSocialAuthRequest(new Request('https://a/api/listings'), fullEnv, {}), null);
  assert.equal(await handleSocialAuthRequest(new Request('https://a/api/auth/apple/native', { method: 'POST' }), fullEnv, {}), null);
  const wrong = await handleSocialAuthRequest(
    new Request('https://a/api/auth/google/start', { method: 'POST' }), fullEnv, { nowMs: NOW },
  );
  assert.equal(wrong.status, 405);
});

// ---------------------------------------------------------------------------
// 2026-12-29 X-button contract: XHR start JSON, binder callback,
// browser-navigation callback redirect to the web origin.
// ---------------------------------------------------------------------------

test('start: XHR/JSON request returns auth_url+state+browser_binder for every provider', async () => {
  for (const provider of SOCIAL_PROVIDERS) {
    const res = await handleSocialAuthRequest(
      new Request(`https://api.example.com/api/auth/${provider}/start?country=EG`, {
        headers: { accept: 'application/json, text/plain, */*', 'sec-fetch-mode': 'cors' },
      }),
      fullEnv, { nowMs: NOW },
    );
    assert.equal(res.status, 200, provider);
    const body = await res.json();
    assert.equal(body.provider, provider);
    assert.equal(typeof body.auth_url, 'string', provider);
    assert.equal(body.authorization_url, body.auth_url, provider);
    assert.equal(typeof body.state, 'string', provider);
    assert.ok(body.state.length > 20, provider);
    assert.equal(typeof body.browser_binder, 'string', provider);
    assert.ok(body.browser_binder.length >= 32, provider);
    assert.ok(!body.auth_url.includes(body.browser_binder), provider);
    assert.ok((res.headers.get('set-cookie') ?? '').includes('oauth_state_' + provider + '=' + body.state), provider);
    const authUrl = new URL(body.auth_url);
    assert.equal(authUrl.searchParams.get('state'), body.state, provider);
  }
});

test('start: browser navigation and browser_redirect=1 keep the 302', async () => {
  const nav = await handleSocialAuthRequest(
    new Request('https://api.example.com/api/auth/x/start?country=EG', {
      headers: { accept: 'text/html,application/xhtml+xml', 'sec-fetch-mode': 'navigate' },
    }),
    fullEnv, { nowMs: NOW },
  );
  assert.equal(nav.status, 302);
  assert.ok(nav.headers.get('location').includes('x.com/i/oauth2/authorize'));
  const forced = await handleSocialAuthRequest(
    new Request('https://api.example.com/api/auth/google/start?browser_redirect=1&country=SA', {
      headers: { accept: 'application/json' },
    }),
    fullEnv, { nowMs: NOW },
  );
  assert.equal(forced.status, 302);
  assert.ok(forced.headers.get('location').includes('accounts.google.com'));
});

test('callback x: presented browser_binder completes without cookie, top-level tokens', async () => {
  const start = await handleSocialAuthRequest(
    new Request('https://api.example.com/api/auth/x/start?country=EG', {
      headers: { accept: 'application/json' },
    }),
    fullEnv, { nowMs: NOW },
  );
  const started = await start.json();
  const deps = {
    nowMs: NOW,
    fetchImpl: fakeFetch({ tokenBody: { access_token: 'provider-at' } }),
    findIdentityUser: async () => ({ id: 'x-u', country_code: 'EG', status: 'active' }),
    findUserByEmail: async () => null,
    issueSession: async () => ({
      session: { id: 's1', token_hash: 'must-not-leak' },
      access_token: 'web-at', refresh_token: 'web-rt', token_type: 'Bearer', expires_in: 900,
    }),
  };
  const res = await handleSocialAuthRequest(
    new Request('https://api.example.com/api/auth/x/callback', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ code: 'c1', state: started.state, browser_binder: started.browser_binder }),
    }),
    fullEnv, deps,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.access_token, 'web-at');
  assert.equal(body.refresh_token, 'web-rt');
  assert.equal(body.session.access_token, 'web-at');
  assert.ok(!JSON.stringify(body).includes('must-not-leak'));
  assert.ok(!JSON.stringify(body).includes('provider-at'));

  const forged = await handleSocialAuthRequest(
    new Request('https://api.example.com/api/auth/x/callback', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ code: 'c1', state: started.state, browser_binder: 'forged-binder-value' }),
    }),
    fullEnv, deps,
  );
  assert.equal(forged.status, 400);
  assert.equal((await forged.json()).code, 'invalid_state');
});

test('callback: browser navigation redirects to web /auth/callback fragment, errors as code', async () => {
  const env = { ...fullEnv, PUBLIC_SITE_URL: 'https://www.example.com' };
  const start = await handleSocialAuthRequest(
    new Request('https://api.example.com/api/auth/x/start?country=EG', {
      headers: { accept: 'application/json' },
    }),
    env, { nowMs: NOW },
  );
  const started = await start.json();
  const deps = {
    nowMs: NOW,
    fetchImpl: fakeFetch({ tokenBody: { access_token: 'provider-at' } }),
    findIdentityUser: async () => ({ id: 'x-u', country_code: 'EG', status: 'active' }),
    findUserByEmail: async () => null,
    issueSession: async () => ({ access_token: 'web-at', refresh_token: 'web-rt' }),
  };
  const res = await handleSocialAuthRequest(
    new Request(
      `https://api.example.com/api/auth/x/callback?code=c1&state=${encodeURIComponent(started.state)}`,
      { headers: { cookie: 'oauth_state=' + started.state, accept: 'text/html', 'sec-fetch-mode': 'navigate' } },
    ),
    env, deps,
  );
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, 'https://www.example.com/auth/callback');
  const frag = new URLSearchParams(loc.hash.slice(1));
  assert.equal(frag.get('access_token'), 'web-at');
  assert.equal(frag.get('refresh_token'), 'web-rt');
  assert.equal(frag.get('login'), 'x');
  assert.ok(!loc.search.includes('web-at'));

  const err = await handleSocialAuthRequest(
    new Request('https://api.example.com/api/auth/x/callback?code=c&state=forged.state', {
      headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' },
    }),
    env, deps,
  );
  assert.equal(err.status, 302);
  const errLoc = new URL(err.headers.get('location'));
  assert.equal(errLoc.origin + errLoc.pathname, 'https://www.example.com/auth/callback');
  assert.equal(errLoc.searchParams.get('error'), 'invalid_state');
  assert.equal(errLoc.hash, '');
});
