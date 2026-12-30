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
    ['SELLER_TOKEN|E2E_SELLER_EMAIL', 'E2E_OTP_CODE',
     'E2E_CATEGORY_ID', 'E2E_CITY_ID']);
  assert.ok(guest.find((s) => s.id === 'appeal-approve')
    .missing.includes('ADMIN_TOKEN'));
  const tokenMode = planSteps({ SELLER_TOKEN: 's', ADMIN_TOKEN: 'a',
    E2E_CATEGORY_ID: 'c', E2E_CITY_ID: 't' });
  assert.ok(tokenMode.every((s) => s.missing.length === 0));
  assert.ok(!tokenMode.some((s) => s.id === 'cleanup-delete-account'),
    'supplied-token seller is never account-deleted');
  const otpMode = planSteps({ E2E_SELLER_EMAIL: 'e@example.invalid',
    E2E_OTP_CODE: '123456', ADMIN_TOKEN: 'a',
    E2E_CATEGORY_ID: 'c', E2E_CITY_ID: 't' });
  assert.deepEqual(otpMode.find((s) => s.id === 'cleanup-delete-account').missing,
    ['E2E_DELETE_ACCOUNT=1']);
  const deleteMode = planSteps({ E2E_SELLER_EMAIL: 'e@example.invalid',
    E2E_OTP_CODE: '123456', ADMIN_TOKEN: 'a', E2E_DELETE_ACCOUNT: '1',
    E2E_CATEGORY_ID: 'c', E2E_CITY_ID: 't' });
  // Deletion re-auth: without a fresh verify_contact code the step
  // is skipped (proof incomplete), never passed on confirm alone.
  assert.deepEqual(
    deleteMode.find((s) => s.id === 'cleanup-delete-account').missing,
    ['E2E_DELETE_OTP_CODE']);
  const deleteReady = planSteps({ E2E_SELLER_EMAIL: 'e@example.invalid',
    E2E_OTP_CODE: '123456', E2E_DELETE_OTP_CODE: '654321',
    ADMIN_TOKEN: 'a', E2E_DELETE_ACCOUNT: '1',
    E2E_CATEGORY_ID: 'c', E2E_CITY_ID: 't' });
  assert.deepEqual(
    deleteReady.find((s) => s.id === 'cleanup-delete-account').missing,
    []);
});

test('redact never leaves a token in a report line', () => {
  assert.equal(redact('Authorization: Bearer <redacted>'),
    'Authorization: Bearer <redacted>');
  assert.ok(!redact('{"token":"supersecret"}').includes('supersecret'));
});

test('runSellerE2e full proof against a fake staging API', async () => {
  const calls = [];
  let status = 'pending_review';
  const fake = async (base, method, path, token, body, raw) => {
    calls.push(method + ' ' + path);
    if (path === '/health') return { status: 200, json: { status: 'ok', build: 'b8bc209989' } };
    if (path === '/api/auth/providers') return { status: 200, json: { email_otp: true, telegram_otp: true } };
    if (path === '/api/meta/countries') return { status: 200, json: { countries: [] } };
    if (path.startsWith('/api/listings?')) {
      return { status: 200, json: { items: status === 'active' ? [{ id: 'lst-1' }] : [] } };
    }
    if (path === '/api/auth/me') return { status: 200, json: { id: 'seller-1' } };
    if (method === 'POST' && path === '/api/listings') {
      assert.equal(body.category_id, 'cat-1');
      return { status: 201, json: { id: 'lst-1', status } };
    }
    if (path === '/api/media/upload/intent') {
      assert.equal(body.listing_id, 'lst-1');
      return { status: 201, json: { media: { id: 'med-1', status: 'uploading' },
        upload: { url: 'https://r2.example.invalid/put', method: 'PUT' } } };
    }
    if (method === 'PUT' && path === 'https://r2.example.invalid/put') {
      assert.ok(raw.bytes.length > 0);
      return { status: 200, json: null };
    }
    if (path === '/api/media/upload/complete') {
      return { status: 200, json: { media: { id: 'med-1', status: 'ready',
        url: 'https://media.example.invalid/med-1.png' } } };
    }
    if (path === '/api/listings/me/mine') return { status: 200, json: { items: [{ id: 'lst-1' }] } };
    if (method === 'POST' && path === '/api/listings/lst-1/moderate') {
      status = body.decision === 'reject' ? 'rejected' : 'active';
      return { status: 200, json: { id: 'lst-1', status } };
    }
    if (method === 'POST' && path === '/api/listings/lst-1/appeal') {
      return { status: 200, json: { appeal_id: 'apl-1', status: 'pending' } };
    }
    if (method === 'POST' && path.startsWith('/api/admin/listings/appeals/apl-1/decide')) {
      status = 'pending_review';
      return { status: 200, json: { id: 'apl-1', status: 'approved' } };
    }
    if (method === 'GET' && path === '/api/listings/lst-1') {
      return { status: 200, json: { id: 'lst-1', status,
        images: ['https://media.example.invalid/med-1.png'],
        ...(status === 'rejected'
          ? { moderation_reason: 'seller-e2e proof' } : {}) } };
    }
    if (method === 'DELETE' && path === '/api/listings/lst-1') {
      return { status: 200, json: { deleted: true } };
    }
    if (method === 'DELETE' && path === '/api/media/med-1') {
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
  assert.equal(report.skipped, 0, JSON.stringify(report.results));
  assert.equal(report.exitCode, 0);
  assert.equal(report.passed, 22);
  assert.ok(calls.includes('DELETE /api/listings/lst-1'));
  assert.ok(calls.includes('DELETE /api/media/med-1'));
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
