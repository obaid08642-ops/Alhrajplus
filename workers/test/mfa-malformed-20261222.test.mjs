import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  base32Decode, base32Encode, beginMfaEnrollment, buildOtpauthUri,
  confirmMfaEnrollment, createMfaChallengeToken, decryptTotpSecret,
  disableMfa, encryptTotpSecret, generateRecoveryCodes, hotp,
  normalizeRecoveryCode, normalizeTotpCode, parseMfaEncryptionKey,
  regenerateRecoveryCodes, timingSafeEqualBytes, totp, totpCounter,
  verifyLoginMfa, verifyMfaChallengeToken, verifyMfaCode,
  verifyRecoveryCode, verifyTotp,
} from '../src/mfa.mjs';

const NOW = 1_800_000_000_000;
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'; // 20 bytes
const ENC_KEY = Buffer.alloc(32, 7).toString('base64');
const SIGN_KEY = 'test-signing-key-at-least-32-chars-long!!';

async function activeRecord(extra = {}) {
  const enc = await encryptTotpSecret(SECRET, ENC_KEY, { userId: 'u1' });
  return {
    user_id: 'u1', secret_encrypted: enc, enabled_at: NOW - 86400000,
    last_counter: null, failed_attempts: 0, locked_until: null,
    created_at: NOW - 86400000, updated_at: NOW - 86400000, ...extra,
  };
}

test('timingSafeEqualBytes never equates non-byte inputs', () => {
  assert.equal(timingSafeEqualBytes('abc', 'xyz'), false);
  assert.equal(timingSafeEqualBytes(null, null), false);
  assert.equal(timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2])), true);
  assert.equal(timingSafeEqualBytes(new Uint8Array([1]), new Uint8Array([1, 0])), false);
});

test('base32 rejects case-fold fabrication, non-canonical and unbounded input', () => {
  assert.equal(base32Encode('ABC'), null);
  assert.equal(base32Decode('\u00df\u00df'), null); // sharp-s uppercases to SS
  assert.equal(base32Decode('MZ'), null); // non-canonical trailing bits
  assert.equal(base32Decode('A'.repeat(100000)), null);
  assert.equal(base32Decode('MY======')[0], 0x66);
});

test('hotp rejects hostile options/counter/algorithm and weak secrets', async () => {
  assert.equal(await hotp(SECRET, 5, null), null);
  assert.equal(await hotp(SECRET, 2n ** 64n), null); // must not wrap to 0
  assert.equal(await hotp(SECRET, '5'), null);
  assert.equal(await hotp(SECRET, true), null);
  assert.equal(await hotp(SECRET, [5]), null);
  assert.equal(await hotp(SECRET, 5, { algorithm: Symbol('x') }), null);
  assert.equal(await hotp('MY', 5), null); // 1-byte secret
  assert.notEqual(await hotp(SECRET, 5), null);
});

test('totpCounter rejects hostile period and out-of-range time', () => {
  assert.equal(totpCounter(NOW, 0), null);
  assert.equal(totpCounter(NOW, Number.NaN), null);
  assert.equal(totpCounter(NOW, -30), null);
  assert.equal(totpCounter(NOW, '30'), null);
  assert.equal(totpCounter(1e20), null);
  assert.equal(totpCounter(NOW), Math.floor(NOW / 30000));
});

test('normalizeTotpCode rejects hostile digits, strips zero-width paste', () => {
  assert.equal(normalizeTotpCode('123456', Symbol('x')), null);
  assert.equal(normalizeTotpCode('', 0), null);
  assert.equal(normalizeTotpCode('123456', 6.5), null);
  assert.equal(normalizeTotpCode(' '.repeat(100000) + '123456'), null);
  assert.equal(normalizeTotpCode('12\u200b3456'), '123456');
});

test('verifyTotp hostile config is malformed, replay cannot be bypassed', async () => {
  const code = await totp(SECRET, NOW);
  for (const input of [
    { secret: SECRET, code, nowMs: NOW, lastCounter: Number.NaN },
    { secret: SECRET, code, nowMs: NOW, windowSteps: '0' },
    { secret: SECRET, code, nowMs: NOW, periodSeconds: 0 },
    { secret: SECRET, code, nowMs: NOW, algorithm: 'SHA512' },
    Object.create({ secret: SECRET, code, nowMs: NOW }),
    { get secret() { throw new Error('x'); }, code, nowMs: NOW },
  ]) {
    const v = await verifyTotp(input);
    assert.equal(v.ok, false);
    assert.equal(v.reason, 'malformed');
  }
});

test('buildOtpauthUri rejects hostile digits/period/issuer/account/secret', () => {
  const base = { secretBase32: SECRET, account: 'a@b.c' };
  assert.equal(buildOtpauthUri({ ...base, digits: 999 }), null);
  assert.equal(buildOtpauthUri({ ...base, periodSeconds: -1 }), null);
  assert.equal(buildOtpauthUri({ ...base, issuer: Symbol('x') }), null);
  assert.equal(buildOtpauthUri({ ...base, account: 'a\u202eb' }), null);
  assert.equal(buildOtpauthUri({ ...base, account: 'a'.repeat(10000) }), null);
  assert.equal(buildOtpauthUri({ secretBase32: 'MY', account: 'a@b.c' }), null);
  assert.ok(buildOtpauthUri(base).startsWith('otpauth://totp/'));
});

test('encryption key parsing is bounded and single-alphabet', () => {
  assert.equal(parseMfaEncryptionKey(ENC_KEY).length, 32);
  assert.equal(parseMfaEncryptionKey(' '.repeat(100000) + ENC_KEY), null);
  assert.equal(parseMfaEncryptionKey(Symbol('x')), null);
});

test('encrypt/decrypt require the user-id AAD binding', async () => {
  const enc = await encryptTotpSecret(SECRET, ENC_KEY, { userId: 'u1' });
  assert.equal(await encryptTotpSecret(SECRET, ENC_KEY, {}), null);
  assert.equal(await encryptTotpSecret(SECRET, ENC_KEY, null), null);
  assert.equal(await encryptTotpSecret('MY', ENC_KEY, { userId: 'u1' }), null);
  assert.equal(await decryptTotpSecret(enc, ENC_KEY, {}), null);
  assert.equal(await decryptTotpSecret(enc, ENC_KEY, null), null);
  assert.equal(await decryptTotpSecret('v1.' + 'A'.repeat(100000) + '.AAAA', ENC_KEY, { userId: 'u1' }), null);
  assert.equal(await decryptTotpSecret(enc, ENC_KEY, { userId: 'u1' }), SECRET);
});

test('normalizeRecoveryCode rejects ligature fabrication and unbounded input', () => {
  assert.equal(normalizeRecoveryCode('\ufb00'.repeat(8)), null);
  assert.equal(normalizeRecoveryCode('A'.repeat(100000)), null);
  assert.equal(normalizeRecoveryCode('ABCD\u200bEFGHJKMNPQRS'), 'ABCDEFGHJKMNPQRS');
});

test('generateRecoveryCodes throws on hostile count/user/time', async () => {
  await assert.rejects(() => generateRecoveryCodes('u1', { count: 0, nowMs: NOW }));
  await assert.rejects(() => generateRecoveryCodes('u1', { count: 10000, nowMs: NOW }));
  await assert.rejects(() => generateRecoveryCodes('u1', { count: '10', nowMs: NOW }));
  await assert.rejects(() => generateRecoveryCodes(null, { nowMs: NOW }));
  await assert.rejects(() => generateRecoveryCodes('u1', { nowMs: Number.NaN }));
  await assert.rejects(() => generateRecoveryCodes('u1', null));
  assert.equal((await generateRecoveryCodes('u1', { nowMs: NOW })).codes.length, 10);
});

test('verifyRecoveryCode exact salt/hash shape, id 0 works, inherited rejected', async () => {
  const gen = await generateRecoveryCodes('u1', { nowMs: NOW });
  const code = gen.codes[0];
  const idZero = gen.records.map((r, i) => (i === 0 ? { ...r, id: 0 } : r));
  const okZero = await verifyRecoveryCode({ records: idZero, userId: 'u1', code, nowMs: NOW });
  assert.equal(okZero.ok, true);
  assert.equal(okZero.recordId, 0);
  const norm = normalizeRecoveryCode(code);
  const digest = new Uint8Array(await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(`recovery:u1:${norm}`)));
  const unsalted = [{
    id: 'x', user_id: 'u1', used_at: null, created_at: NOW,
    code_hash: `v1::${Buffer.from(digest).toString('base64url')}`,
  }];
  assert.equal((await verifyRecoveryCode({ records: unsalted, userId: 'u1', code, nowMs: NOW })).ok, false);
  assert.equal((await verifyRecoveryCode({
    records: [Object.create(gen.records[0])], userId: 'u1', code, nowMs: NOW,
  })).ok, false);
  assert.equal((await verifyRecoveryCode({
    records: gen.records, userId: 'u1', code, nowMs: Number.NaN,
  })).ok, false);
  assert.equal((await verifyRecoveryCode({
    records: new Array(10001).fill(null), userId: 'u1', code, nowMs: NOW,
  })).ok, false);
});

test('lockout survives NaN nowMs and corrupt failed_attempts/locked_until', async () => {
  const code = await totp(SECRET, NOW);
  const wrong = code === '000000' ? '111111' : '000000';
  const locked = await activeRecord({ failed_attempts: 5, locked_until: NOW + 600000 });
  const a = await verifyMfaCode({ record: locked, code, encryptionKey: ENC_KEY, nowMs: Number.NaN });
  assert.equal(a.ok, false);
  assert.equal(a.record.locked_until, NOW + 600000);
  for (const extra of [{ failed_attempts: Number.NaN }, { failed_attempts: -100 }]) {
    const r = await verifyMfaCode({
      record: await activeRecord(extra), code: wrong, encryptionKey: ENC_KEY, nowMs: NOW,
    });
    assert.equal(r.ok, false);
    assert.ok(r.record.locked_until > NOW);
  }
  const d = await verifyMfaCode({
    record: await activeRecord({ locked_until: 'garbage' }),
    code, encryptionKey: ENC_KEY, nowMs: NOW,
  });
  assert.equal(d.ok, false);
  assert.equal(d.status, 423);
});

test('corrupt enabled_at/created_at fail closed', async () => {
  const code = await totp(SECRET, NOW);
  const a = await verifyMfaCode({
    record: await activeRecord({ enabled_at: 'yes' }),
    code, encryptionKey: ENC_KEY, nowMs: NOW,
  });
  assert.equal(a.ok, false);
  assert.equal(a.status, 404);
  for (const created_at of [Number.NaN, NOW + 86400000]) {
    const r = await confirmMfaEnrollment({
      record: await activeRecord({ enabled_at: null, created_at }),
      code, encryptionKey: ENC_KEY, nowMs: NOW,
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 410);
  }
});

test('beginMfaEnrollment hostile inputs 400, inherited existing ignored', async () => {
  const base = { userId: 'u1', accountLabel: 'a@b.c', encryptionKey: ENC_KEY, nowMs: NOW };
  assert.equal((await beginMfaEnrollment({ ...base, userId: Symbol('x') })).status, 400);
  assert.equal((await beginMfaEnrollment({ ...base, issuer: Symbol('x') })).status, 400);
  assert.equal((await beginMfaEnrollment({ ...base, accountLabel: 'a'.repeat(10000) })).status, 400);
  assert.equal((await beginMfaEnrollment({ ...base, nowMs: Number.NaN })).status, 400);
  const e = await beginMfaEnrollment({
    ...base, existingRecord: Object.create({ enabled_at: NOW }),
  });
  assert.equal(e.ok, true);
});

test('challenge token hostile inputs and crafted claims rejected', async () => {
  assert.equal((await createMfaChallengeToken({
    userId: Symbol('x'), intent: 'login', signingKey: SIGN_KEY, nowMs: NOW,
  })).ok, false);
  assert.equal((await createMfaChallengeToken({
    userId: 'u1', intent: 'x'.repeat(10000), signingKey: SIGN_KEY, nowMs: NOW,
  })).ok, false);
  const good = await createMfaChallengeToken({
    userId: 'u1', intent: 'login', signingKey: SIGN_KEY, nowMs: NOW,
  });
  assert.equal((await verifyMfaChallengeToken(good.token, SIGN_KEY, null)).ok, false);
  assert.equal((await verifyMfaChallengeToken(
    'mfa1.' + 'A'.repeat(100000) + '.AAAA', SIGN_KEY, { nowMs: NOW })).ok, false);
  async function craft(claims) {
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SIGN_KEY),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key,
      new TextEncoder().encode(`alhrajplus:mfa-challenge:v1.${payload}`)));
    return `mfa1.${payload}.${Buffer.from(sig).toString('base64url')}`;
  }
  const iat = Math.floor(NOW / 1000);
  const base = {
    typ: 'mfa_challenge', sub: 'u1', intent: 'login', sid: null,
    jti: 'a'.repeat(32), iat, exp: iat + 300,
  };
  for (const claims of [
    { ...base, jti: undefined }, { ...base, iat: iat + 0.5, exp: iat + 300.5 },
    { ...base, sub: '' }, { ...base, sid: 123 },
  ]) {
    const v = await verifyMfaChallengeToken(await craft(claims), SIGN_KEY, { nowMs: NOW });
    assert.equal(v.ok, false);
  }
});

test('verifyLoginMfa/disableMfa NaN nowMs is 400 and does not mutate state', async () => {
  const rec = await activeRecord({ failed_attempts: 4 });
  const a = await verifyLoginMfa({
    record: rec, recoveryRecords: [], code: 'garbage!', encryptionKey: ENC_KEY, nowMs: Number.NaN,
  });
  assert.equal(a.status, 400);
  assert.equal(a.record.failed_attempts, 4);
  const b = await disableMfa({
    record: rec, recoveryRecords: [], code: 'garbage!', encryptionKey: ENC_KEY, nowMs: Number.NaN,
  });
  assert.equal(b.status, 400);
  assert.equal(b.record.failed_attempts, 4);
});

test('regenerateRecoveryCodes hostile inputs throw, count is safe', async () => {
  await assert.rejects(() => regenerateRecoveryCodes({ userId: null, nowMs: NOW }));
  await assert.rejects(() => regenerateRecoveryCodes({ userId: 'u1', nowMs: Number.NaN }));
  const r = await regenerateRecoveryCodes({
    userId: 'u1', nowMs: NOW, previousRecords: { length: 999 },
  });
  assert.equal(r.invalidatedCount, 0);
  assert.equal(r.codes.length, 10);
});
