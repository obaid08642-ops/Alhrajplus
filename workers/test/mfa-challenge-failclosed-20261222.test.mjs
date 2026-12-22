import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createMfaChallengeToken, verifyMfaChallengeToken,
  normalizeTotpCode, totp, verifyTotp,
} from '../src/mfa.mjs';

const KEY = 'test-signing-key-at-least-32-chars-long!!';
const NOW = 1_800_000_000_000;
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const fold = (code, zero) => [...code].map((c) => String.fromCodePoint(zero + Number(c))).join('');

async function issued(extra = {}) {
  const r = await createMfaChallengeToken({
    userId: 'u1', intent: 'login', signingKey: KEY, nowMs: NOW, ...extra,
  });
  assert.equal(r.ok, true);
  return r.token;
}

test('legit challenge token verifies inside its 5-minute window', async () => {
  const token = await issued();
  const v = await verifyMfaChallengeToken(token, KEY, { nowMs: NOW + 60_000, expectedUserId: 'u1', expectedIntent: 'login' });
  assert.equal(v.ok, true);
});

test('expired challenge token is rejected when nowMs is given', async () => {
  const token = await issued();
  const v = await verifyMfaChallengeToken(token, KEY, { nowMs: NOW + 301_000 });
  assert.equal(v.ok, false);
});

test('expired challenge token is rejected when nowMs is missing (fail closed)', async () => {
  const token = await issued();
  const v = await verifyMfaChallengeToken(token, KEY, {});
  assert.equal(v.ok, false);
});

test('expired challenge token is rejected when nowMs is NaN (fail closed)', async () => {
  const token = await issued();
  const v = await verifyMfaChallengeToken(token, KEY, { nowMs: Number.NaN });
  assert.equal(v.ok, false);
});

test('challenge token cannot be minted with a 10-year TTL', async () => {
  const r = await createMfaChallengeToken({
    userId: 'u1', intent: 'login', signingKey: KEY, nowMs: NOW, ttlSeconds: 10 * 365 * 24 * 3600,
  });
  assert.equal(r.ok, false);
});

test('challenge token cannot be minted with zero/negative/NaN TTL or NaN nowMs', async () => {
  for (const extra of [{ ttlSeconds: 0 }, { ttlSeconds: -5 }, { ttlSeconds: Number.NaN }, { nowMs: Number.NaN }]) {
    const r = await createMfaChallengeToken({
      userId: 'u1', intent: 'login', signingKey: KEY, nowMs: NOW, ...extra,
    });
    assert.equal(r.ok, false, JSON.stringify(extra));
  }
});

test('future-issued challenge token is not yet valid', async () => {
  const token = await issued({ nowMs: NOW + 24 * 3600 * 1000 });
  const v = await verifyMfaChallengeToken(token, KEY, { nowMs: NOW });
  assert.equal(v.ok, false);
});

test('Arabic-Indic TOTP digits normalize and verify', async () => {
  const code = await totp(SECRET, NOW);
  const folded = fold(code, 0x0660);
  assert.equal(normalizeTotpCode(folded), code);
  const v = await verifyTotp({ secret: SECRET, code: folded, nowMs: NOW });
  assert.equal(v.ok, true);
});

test('Eastern Arabic TOTP digits normalize and verify', async () => {
  const code = await totp(SECRET, NOW);
  const folded = fold(code, 0x06f0);
  assert.equal(normalizeTotpCode(folded), code);
  const v = await verifyTotp({ secret: SECRET, code: folded, nowMs: NOW });
  assert.equal(v.ok, true);
});

test('fullwidth TOTP digits normalize and verify', async () => {
  const code = await totp(SECRET, NOW);
  const folded = fold(code, 0xff10);
  assert.equal(normalizeTotpCode(folded), code);
  const v = await verifyTotp({ secret: SECRET, code: folded, nowMs: NOW });
  assert.equal(v.ok, true);
});

test('wrong Arabic-Indic TOTP code is still a mismatch, not accepted', async () => {
  const code = await totp(SECRET, NOW);
  const wrong = fold(code === '000000' ? '111111' : '000000', 0x0660);
  const v = await verifyTotp({ secret: SECRET, code: wrong, nowMs: NOW });
  assert.equal(v.ok, false);
  assert.equal(v.reason, 'mismatch');
});

test('ASCII TOTP still verifies and replay is still rejected', async () => {
  const code = await totp(SECRET, NOW);
  const v = await verifyTotp({ secret: SECRET, code, nowMs: NOW });
  assert.equal(v.ok, true);
  const replay = await verifyTotp({ secret: SECRET, code, nowMs: NOW, lastCounter: v.counter });
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'replay');
});
