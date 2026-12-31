// Mobile OAuth error return (2026-12-31): a provider cancel /
// conflict / banned outcome in the in-app browser must redirect to
// the app scheme with the echoed state, exactly like success.
// Error bodies previously carried no mobile_redirect, so the router
// sent the browser to the web /auth/callback error page and
// openAuthSessionAsync never returned. The mobile deep link also
// must not depend on PUBLIC_SITE_URL being configured.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAuthorizationUrl,
  handleSocialAuthRequest,
} from '../src/social-auth.mjs';
import { providerFlags } from '../src/logic.mjs';

const NOW = 1_800_000_000_000;
const env = {
  SESSION_SIGNING_KEY: 'test-session-signing-key-0123456789',
  ENVIRONMENT: 'production',
  // Deliberately no PUBLIC_SITE_URL: mobile must still complete.
  X_CLIENT_ID: 'x-client-id',
  X_CLIENT_SECRET: 'x-client-secret',
  X_REDIRECT_URI: 'https://api.shaary.net/api/auth/x/callback',
};

async function mobileStart() {
  const start = await buildAuthorizationUrl({
    env, provider: 'x', country: 'SA', nowMs: NOW,
    mobileRedirect: 'shaary://auth/callback',
  });
  assert.equal(start.ok, true);
  return start;
}

const navigate = { headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' } };

test('provider cancel redirects to the app scheme with state', async () => {
  const start = await mobileStart();
  const cb = new Request(
    'https://api.shaary.net/api/auth/x/callback?error=access_denied&state=' +
      encodeURIComponent(start.state),
    navigate,
  );
  const res = await handleSocialAuthRequest(cb, env, { nowMs: NOW });
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get('location'));
  assert.equal(loc.protocol, 'shaary:');
  assert.equal(loc.searchParams.get('error'), 'provider_error');
  assert.equal(loc.searchParams.get('state'), start.state);
});

test('mobile success needs no PUBLIC_SITE_URL', async () => {
  const start = await mobileStart();
  const fetchImpl = async (url) => {
    if (String(url).includes('/token')) {
      return new Response(JSON.stringify({ access_token: 'provider-token' }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      data: { id: 'x-1', name: 'X User', username: 'xuser' },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const deps = {
    nowMs: NOW,
    fetchImpl,
    findIdentityUser: async () => null,
    findUserByEmail: async () => null,
    createUser: async (plan) => ({ id: 'user-1', country_code: plan.homeCountry, status: 'active' }),
    issueSession: async () => ({ access_token: 'app-access', refresh_token: 'app-refresh' }),
  };
  const cb = new Request(
    `https://api.shaary.net/api/auth/x/callback?code=code-1&state=${encodeURIComponent(start.state)}`,
    navigate,
  );
  const res = await handleSocialAuthRequest(cb, env, deps);
  assert.equal(res.status, 302);
  const loc = res.headers.get('location');
  assert.ok(loc.startsWith('shaary://auth/callback#'), loc);
  const frag = new URLSearchParams(loc.split('#')[1]);
  assert.equal(frag.get('access_token'), 'app-access');
  assert.equal(frag.get('state'), start.state);
});

test('mobile conflict error redirects to the app, not the web page', async () => {
  const start = await mobileStart();
  const fetchImpl = async (url) => {
    if (String(url).includes('/token')) {
      return new Response(JSON.stringify({ access_token: 'provider-token' }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      data: { id: 'x-1', name: 'X User', username: 'xuser' },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const deps = {
    nowMs: NOW,
    fetchImpl,
    findIdentityUser: async () => ({
      id: 'user-9', country_code: 'SA', status: 'banned',
    }),
    findUserByEmail: async () => null,
    createUser: async () => { throw new Error('must not create'); },
    issueSession: async () => { throw new Error('must not issue'); },
  };
  const cb = new Request(
    `https://api.shaary.net/api/auth/x/callback?code=code-1&state=${encodeURIComponent(start.state)}`,
    navigate,
  );
  const res = await handleSocialAuthRequest(cb, env, deps);
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get('location'));
  assert.equal(loc.protocol, 'shaary:');
  assert.equal(loc.searchParams.get('error'), 'account_not_active');
  assert.equal(loc.searchParams.get('state'), start.state);
});

test('apple_native flag needs only a bundle-id audience', () => {
  assert.equal(providerFlags({ APPLE_BUNDLE_ID: 'com.harajplus.app' }).apple_native, true);
  assert.equal(providerFlags({ APPLE_BUNDLE_ID: 'not a bundle' }).apple_native, false);
  assert.equal(providerFlags({}).apple_native, false);
  // Web Apple still requires the full trio + redirect.
  assert.equal(providerFlags({ APPLE_BUNDLE_ID: 'com.harajplus.app' }).apple, false);
});
