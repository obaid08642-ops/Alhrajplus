// Snapchat Login Kit canonical registration regression (2027-01-01):
// one confidential-client redirect serves web + mobile; legacy or
// foreign redirect values must fail closed in BOTH flag views and
// the authorization URL builder, and docs/wrangler/mobile must all
// name the same Shaary values. Owner portal steps live in
// docs/SNAPCHAT-LOGIN-KIT-AR.md (no secrets anywhere here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PROVIDER_META,
  SNAPCHAT_APP_DISPLAY_NAME,
  SNAPCHAT_APP_DOMAIN,
  SNAPCHAT_CANONICAL_REDIRECT_URI,
  buildAuthorizationUrl,
  isCanonicalSnapchatRedirectUri,
  providerConfig,
  socialProviderFlags,
} from '../src/social-auth.mjs';
import { providerFlags } from '../src/logic.mjs';

const CANONICAL = 'https://api.shaary.net/api/auth/snapchat/callback';
const envWith = (redirect) => ({
  SNAPCHAT_CLIENT_ID: 'snap-client-id',
  SNAPCHAT_CLIENT_SECRET: 'snap-secret',
  SNAPCHAT_REDIRECT_URI: redirect,
  SESSION_SIGNING_KEY: 'test-signing-key-0123456789abcdef',
});

test('snapchat canonical name/domain/redirect/scopes are exact', () => {
  assert.equal(SNAPCHAT_APP_DISPLAY_NAME, 'Shaary');
  assert.equal(SNAPCHAT_APP_DOMAIN, 'shaary.net');
  assert.equal(SNAPCHAT_CANONICAL_REDIRECT_URI, CANONICAL);
  assert.equal(PROVIDER_META.snapchat.displayName, 'Shaary');
  assert.equal(PROVIDER_META.snapchat.domain, 'shaary.net');
  assert.equal(PROVIDER_META.snapchat.canonicalRedirectUri, CANONICAL);
  assert.deepEqual(PROVIDER_META.snapchat.scope.split(' '), [
    'https://auth.snapchat.com/oauth2/api/user.external_id',
    'https://auth.snapchat.com/oauth2/api/user.display_name',
    'https://auth.snapchat.com/oauth2/api/user.bitmoji.avatar',
  ]);
  assert.deepEqual([...PROVIDER_META.snapchat.envVars], [
    'SNAPCHAT_CLIENT_ID', 'SNAPCHAT_CLIENT_SECRET', 'SNAPCHAT_REDIRECT_URI',
  ]);
});

test('canonical redirect configures web and mobile from one value', async () => {
  const env = envWith(CANONICAL);
  assert.equal(providerFlags(env).snapchat, true);
  assert.equal(socialProviderFlags(env).snapchat, true);
  assert.equal(providerConfig(env, 'snapchat').configured, true);
  for (const mobileRedirect of [undefined, 'shaary://auth/callback']) {
    const built = await buildAuthorizationUrl({
      env, provider: 'snapchat', country: 'SA', mobileRedirect,
      nowMs: 1767225600000,
    });
    assert.equal(built.ok, true);
    const url = new URL(built.url);
    assert.equal(url.origin + url.pathname,
      'https://accounts.snapchat.com/accounts/oauth2/auth');
    assert.equal(url.searchParams.get('redirect_uri'), CANONICAL);
    assert.equal(url.searchParams.get('client_id'), 'snap-client-id');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  }
});

test('legacy/foreign/malformed snapchat redirects fail closed everywhere', async () => {
  const bad = [
    'https://shaary.net/auth/snapchat/callback',
    'https://www.shaary.net/auth/snapchat/callback',
    'https://api.shaary.net/api/auth/snapchat/callback-redirect',
    'https://api.shaary.net/api/auth/snapchat/callback/',
    CANONICAL + '?x=1',
    CANONICAL + '#frag',
    'https://evil.example.com/api/auth/snapchat/callback',
    'https://api.oldbrand.example/api/auth/snapchat/callback',
    'http://api.shaary.net/api/auth/snapchat/callback',
    'shaary://auth/callback',
    '',
    undefined,
  ];
  for (const redirect of bad) {
    const env = envWith(redirect);
    assert.equal(isCanonicalSnapchatRedirectUri(redirect), false, String(redirect));
    assert.equal(providerFlags(env).snapchat, false, String(redirect));
    assert.equal(socialProviderFlags(env).snapchat, false, String(redirect));
    assert.equal(providerConfig(env, 'snapchat').configured, false, String(redirect));
    const built = await buildAuthorizationUrl({
      env, provider: 'snapchat', country: 'SA', nowMs: 1767225600000,
    });
    assert.equal(built.ok, false, String(redirect));
    assert.equal(built.code, 'provider_not_configured', String(redirect));
  }
});

test('localhost dev redirect is the only non-production exception', () => {
  for (const ok of [
    'http://localhost/api/auth/snapchat/callback',
    'http://localhost:8787/api/auth/snapchat/callback',
    'http://127.0.0.1:8787/api/auth/snapchat/callback',
  ]) {
    assert.equal(isCanonicalSnapchatRedirectUri(ok), true, ok);
    assert.equal(providerFlags(envWith(ok)).snapchat, true, ok);
  }
});

test('wrangler, docs and mobile name the same Shaary registration', () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  const wrangler = read('../wrangler.toml');
  assert.ok(wrangler.includes(`SNAPCHAT_REDIRECT_URI = "${CANONICAL}"`));
  const doc = read('../../docs/SNAPCHAT-LOGIN-KIT-AR.md');
  for (const needle of [
    'Shaary', 'https://shaary.net', CANONICAL, 'shaary://auth/callback',
    'https://shaary.net/privacy', 'https://shaary.net/terms',
    'SNAPCHAT_CLIENT_ID', 'SNAPCHAT_CLIENT_SECRET', 'SNAPCHAT_REDIRECT_URI',
    'https://auth.snapchat.com/oauth2/api/user.external_id',
  ]) assert.ok(doc.includes(needle), needle);
  const push = read('../../PUSH_AND_OAUTH_SETUP.md');
  assert.ok(push.includes(CANONICAL));
  assert.ok(!push.includes('| **Snapchat** | `https://shaary.net/auth/snapchat/callback`'));
  const appJson = JSON.parse(read('../../mobile/app.json'));
  assert.equal(appJson.expo.name, 'شاري');
  assert.deepEqual(appJson.expo.scheme, ['shaary']);
  const socialAuth = read('../../mobile/src/socialAuth.js');
  assert.ok(socialAuth.includes('signInWithSnapchat'));
  assert.ok(socialAuth.includes('shaary://auth/callback'));
});
