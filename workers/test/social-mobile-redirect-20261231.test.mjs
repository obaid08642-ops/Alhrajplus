// Mobile OAuth deep-link return (2026-12-31): Workers must honour the
// allowlisted mobile_redirect the app sends, and the provider callback
// (no oauth_state cookie can exist in the in-app browser) must land on
// shaary://auth/callback with tokens + echoed state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeMobileRedirect,
  buildAuthorizationUrl,
  handleSocialAuthRequest,
} from '../src/social-auth.mjs';

const NOW = 1_800_000_000_000;
const env = {
  SESSION_SIGNING_KEY: 'test-session-signing-key-0123456789',
  ENVIRONMENT: 'production',
  PUBLIC_SITE_URL: 'https://www.shaary.net',
  X_CLIENT_ID: 'x-client-id',
  X_CLIENT_SECRET: 'x-secret-value',
  X_REDIRECT_URI: 'https://api.shaary.net/api/auth/x/callback',
};

test('mobile redirect allowlist', () => {
  assert.equal(sanitizeMobileRedirect('shaary://auth/callback', env), 'shaary://auth/callback');
  assert.equal(sanitizeMobileRedirect('harajplus://auth/callback', env), 'harajplus://auth/callback');
  assert.equal(sanitizeMobileRedirect('https://evil.example/auth/callback', env), null);
  assert.equal(sanitizeMobileRedirect('shaary://auth/callback?next=https://evil.example', env), null);
  assert.equal(sanitizeMobileRedirect('exp://192.168.1.5:8081/--/auth/callback', env), null);
  assert.equal(
    sanitizeMobileRedirect('exp://192.168.1.5:8081/--/auth/callback', { ENVIRONMENT: 'development' }),
    'exp://192.168.1.5:8081/--/auth/callback',
  );
});

test('invalid mobile_redirect fails the start honestly', async () => {
  const r = await buildAuthorizationUrl({
    env, provider: 'x', country: 'SA', nowMs: NOW,
    mobileRedirect: 'https://evil.example/auth/callback',
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'invalid_mobile_redirect');
});

test('mobile callback without cookie redirects to the app scheme', async () => {
  const start = await buildAuthorizationUrl({
    env, provider: 'x', country: 'SA', nowMs: NOW,
    mobileRedirect: 'shaary://auth/callback',
  });
  assert.equal(start.ok, true);
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/token')) {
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
    { headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' } },
  );
  const res = await handleSocialAuthRequest(cb, env, deps);
  assert.equal(res.status, 302);
  const location = res.headers.get('location');
  assert.ok(location.startsWith('shaary://auth/callback#'), location);
  const frag = new URLSearchParams(location.split('#')[1]);
  assert.equal(frag.get('access_token'), 'app-access');
  assert.equal(frag.get('state'), start.state);
});

test('web callback without cookie still fails closed', async () => {
  const start = await buildAuthorizationUrl({
    env, provider: 'x', country: 'SA', nowMs: NOW,
  });
  const cb = new Request(
    `https://api.shaary.net/api/auth/x/callback?code=code-1&state=${encodeURIComponent(start.state)}`,
    { headers: { accept: 'application/json' } },
  );
  const res = await handleSocialAuthRequest(cb, env, { nowMs: NOW });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'invalid_state');
});
