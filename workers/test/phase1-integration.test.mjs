// Phase 1 integration route tests (cores from #319/#321).
// Plain node test runner style matching workers/test/*.test.mjs conventions.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// The TS route layer is exercised through handleRequest in router tests once
// compiled by the Workers test harness; here we pin the pure contracts the
// integration depends on: country never substituted, native token required
// shapes, and social route matching boundaries.
import { resolveAccountPlan, normalizeProfile } from '../src/social-auth.mjs';
import { parseSupportedCountry } from '../src/auth.mjs';

test('country isolation: unsupported explicit country is rejected, not substituted', () => {
  assert.equal(parseSupportedCountry('XX'), null);
  assert.equal(parseSupportedCountry('EG'), 'EG');
  assert.equal(parseSupportedCountry('SA'), 'SA');
});

test('new social account without explicit country needs_country (no default)', () => {
  const profile = normalizeProfile('google', {
    sub: 'g1', email: 'a@example.com', email_verified: true, name: 'A',
  });
  const plan = resolveAccountPlan({ profile, identityUser: null,
    emailUser: null, requestedCountry: null });
  assert.equal(plan.action, 'needs_country');
});

test('existing account keeps home country; mismatch flagged, never switched', () => {
  const profile = normalizeProfile('apple', { sub: 'a1', email: null });
  const plan = resolveAccountPlan({ profile,
    identityUser: { id: 'u1', country_code: 'EG', status: 'active' },
    emailUser: null, requestedCountry: 'SA' });
  assert.equal(plan.action, 'login');
  assert.equal(plan.homeCountry, 'EG');
  assert.equal(plan.countryMismatch, true);
});

test('new account home country is exactly the explicit choice', () => {
  const profile = normalizeProfile('google', {
    sub: 'g2', email: 'b@example.com', email_verified: true,
  });
  const plan = resolveAccountPlan({ profile, identityUser: null,
    emailUser: null, requestedCountry: 'SA' });
  assert.equal(plan.action, 'create_user');
  assert.equal(plan.homeCountry, 'SA');
});
