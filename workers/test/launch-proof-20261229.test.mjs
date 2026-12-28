// Launch-proof slice (2026-12-29): /health build identity + seller
// E2E harness guards. Plain `node --test`, no network, no credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { healthBody, sanitizeBuildSha } from '../src/logic.mjs';
import {
  assertSafeBase, planSteps, redact, runSellerE2e,
} from '../scripts/seller-e2e.mjs';

test('sanitizeBuildSha echoes only a hex git SHA', () => {
  assert.equal(sanitizeBuildSha('b8bc209989abcdef'), 'b8bc209989abcdef');
  assert.equal(sanitizeBuildSha('  B8BC209  '), 'b8bc209');
  assert.equal(sanitizeBuildSha('a'.repeat(40)), 'a'.repeat(40));
  assert.equal(sanitizeBuildSha('a'.repeat(41)), 'unknown');
  assert.equal(sanitizeBuildSha('TELE_BOT_TOKENOTP_BOT'), 'unknown');
  assert.equal(sanitizeBuildSha(''), 'unknown');
  assert.equal(sanitizeBuildSha(undefined), 'unknown');
  assert.equal(sanitizeBuildSha(null), 'unknown');
  assert.equal(sanitizeBuildSha(1234567), 'unknown');
  assert.equal(sanitizeBuildSha({}), 'unknown');
});

test('healthBody carries build, honest unknown when unplanted', () => {
  const planted = healthBody(new Date('2026-12-29T00:00:00Z'), 'b8bc209989');
  assert.equal(planted.status, 'ok');
  assert.equal(planted.service, 'shaary-workers');
  assert.equal(planted.build, 'b8bc209989');
  assert.equal(healthBody().build, 'unknown');
  assert.equal(healthBody(new Date('junk'), 'not-a-sha').build, 'unknown');
});

test('seller-e2e refuses production without explicit go-ahead', () => {
  assert.throws(() => assertSafeBase('https://api.shaary.net', undefined),
    /Refusing production/);
  assert.throws(() => assertSafeBase('https://www.shaary.net/', '0'),
    /Refusing production/);
  assert.equal(assertSafeBase('https://api.shaary.net', '1'),
    'https://api.shaary.net');
  assert.equal(assertSafeBase('https://staging.example.com/', undefined),
    'https://staging.example.com');
  assert.throws(() => assertSafeBase('', undefined), /BASE is required/);
  assert.throws(() => assertSafeBase('http://staging.example.com', undefined),
    /must be https/);
});

test('planSteps marks missing inputs as skipped, never passed', () => {
  const guest = planSteps({});
  assert.equal(guest.find((s) => s.id === 'health-build').missing.length, 0);
  assert.deepEqual(guest.find((s) => s.id === 'create-listing').missing,
    ['SELLER_TOKEN', 'E2E_CATEGORY_ID', 'E2E_CITY_ID']);
  const full = planSteps({ SELLER_TOKEN: 'x', ADMIN_TOKEN: 'y',
    E2E_CATEGORY_ID: 'c', E2E_CITY_ID: 't' });
  assert.ok(full.every((s) => s.missing.length === 0));
});

test('redact never leaves a token in a report line', () => {
  assert.equal(redact('Authorization: Bearer abc.def.ghi'),
    'Authorization: Bearer <redacted>');
  assert.ok(!redact('{"token":"supersecret"}').includes('supersecret'));
});

test('runSellerE2e full proof against a fake staging API', async () => {
  const calls = [];
  const fake = async (base, method, path, token, body) => {
    calls.push(method + ' ' + path);
    if (path === '/health') return { status: 200, json: { status: 'ok', build: 'b8bc209989' } };
    if (path === '/api/auth/providers') return { status: 200, json: { email_otp: true, telegram_otp: true } };
    if (path === '/api/meta/countries') return { status: 200, json: { countries: [] } };
    if (path.startsWith('/api/listings?')) return { status: 200, json: { items: [] } };
    if (path === '/api/auth/me') return { status: 200, json: { id: 'seller-1' } };
    if (method === 'POST' && path === '/api/listings') {
      assert.equal(body.category_id, 'cat-1');
      return { status: 201, json: { id: 'lst-1', status: 'pending' } };
    }
    if (path === '/api/listings/me/mine') return { status: 200, json: { items: [{ id: 'lst-1' }] } };
    if (method === 'POST' && path === '/api/listings/lst-1/moderate') {
      assert.equal(body.decision, 'reject');
      return { status: 200, json: { id: 'lst-1', status: 'rejected' } };
    }
    if (method === 'GET' && path === '/api/listings/lst-1') {
      return { status: 200, json: { id: 'lst-1', status: 'rejected' } };
    }
    if (method === 'DELETE' && path === '/api/listings/lst-1') {
      return { status: 200, json: { deleted: true } };
    }
    return { status: 404, json: {} };
  };
  const report = await runSellerE2e({
    BASE: 'https://staging.example.com', SELLER_TOKEN: 's', ADMIN_TOKEN: 'a',
    E2E_CATEGORY_ID: 'cat-1', E2E_CITY_ID: 'city-1',
    EXPECT_BUILD: 'b8bc209989',
  }, fake);
  assert.equal(report.failed, 0, JSON.stringify(report.results));
  assert.equal(report.skipped, 0);
  assert.equal(report.exitCode, 0);
  assert.ok(calls.includes('DELETE /api/listings/lst-1'));
});

test('runSellerE2e fails health when live build differs from expected', async () => {
  const fake = async (base, method, path) => {
    if (path === '/health') return { status: 200, json: { status: 'ok', build: 'unknown' } };
    if (path === '/api/auth/providers') return { status: 200, json: { email_otp: true } };
    if (path.startsWith('/api/listings?')) return { status: 200, json: { items: [] } };
    return { status: 200, json: {} };
  };
  const report = await runSellerE2e({
    BASE: 'https://staging.example.com', EXPECT_BUILD: 'b8bc209989',
  }, fake);
  assert.equal(report.results[0].status, 'fail');
  assert.equal(report.exitCode, 1);
});
