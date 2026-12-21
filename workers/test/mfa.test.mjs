// Phase 1 MFA slice tests: RFC vectors, window/replay, enrollment,
// recovery codes, lockout, envelope encryption, challenge token.
// Run: node --test test/mfa.test.mjs   (from workers/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  base32Encode, base32Decode, generateTotpSecret, hotp, totp, verifyTotp,
  buildOtpauthUri, encryptTotpSecret, decryptTotpSecret,
  isMfaEncryptionConfigured, MfaConfigError,
  generateRecoveryCodes, verifyRecoveryCode, regenerateRecoveryCodes,
  beginMfaEnrollment, confirmMfaEnrollment, verifyMfaCode, verifyLoginMfa,
  disableMfa, createMfaChallengeToken, verifyMfaChallengeToken,
  MFA_MAX_FAILED_ATTEMPTS, MFA_LOCKOUT_MS,
} from '../src/mfa.mjs';

const NOW = 1_700_000_000_000; // fixed epoch ms
const ENC_KEY = Buffer.alloc(32, 7).toString('base64'); // test-only key
const SIGNING_KEY = 'test-session-signing-key-at-least-32-chars';
const enc = new TextEncoder();

// RFC 6238 Appendix B test secrets (ASCII) and 8-digit vectors.
const SHA1_SECRET = enc.encode('12345678901234567890');
const SHA256_SECRET = enc.encode('12345678901234567890123456789012');
const RFC_VECTORS = [
  // [timeSeconds, sha1, sha256]
  [59, '94287082', '46119246'],
  [1111111109, '07081804', '68084774'],
  [1111111111, '14050471', '67062674'],
  [1234567890, '89005924', '91819424'],
  [2000000000, '69279037', '90698825'],
  [20000000000, '65353130', '77737706'],
];

test('RFC 6238 known vectors, SHA-1 and SHA-256 (8 digits)', async () => {
  for (const [t, sha1, sha256] of RFC_VECTORS) {
    assert.equal(await totp(SHA1_SECRET, t * 1000, { digits: 8 }), sha1, `SHA1 t=${t}`);
    assert.equal(
      await totp(SHA256_SECRET, t * 1000, { digits: 8, algorithm: 'SHA256' }),
      sha256, `SHA256 t=${t}`,
    );
  }
  // 6-digit form is the low 6 digits of the 8-digit form.
  assert.equal(await totp(SHA1_SECRET, 59_000), '287082');
  // HOTP counter 0 for the SHA-1 secret (RFC 4226 Appendix D: 755224).
  assert.equal(await hotp(SHA1_SECRET, 0), '755224');
  assert.equal(await hotp(SHA1_SECRET, 1), '287082');
});

test('base32 roundtrip, known value, tolerant decode, malformed rejected', () => {
  assert.equal(base32Encode(SHA1_SECRET), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'), SHA1_SECRET);
  assert.deepEqual(base32Decode('gezd gnbv-gy3t qojq'), base32Decode('GEZDGNBVGY3TQOJQ'));
  for (const bad of ['', 'A', 'ABC', 'GEZD!', '0189', null, 42, undefined]) {
    assert.equal(base32Decode(bad), null, String(bad));
  }
  const secret = generateTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/); // 160-bit
  assert.equal(base32Decode(secret).length, 20);
  assert.notEqual(generateTotpSecret(), generateTotpSecret());
});

test('otpauth URI shape and encoding', () => {
  const uri = buildOtpauthUri({
    secretBase32: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', account: 'user@example.com',
  });
  assert.ok(uri.startsWith('otpauth://totp/Alhrajplus:user%40example.com?'));
  const params = new URL(uri).searchParams;
  assert.equal(params.get('secret'), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(params.get('issuer'), 'Alhrajplus');
  assert.equal(params.get('algorithm'), 'SHA1');
  assert.equal(params.get('digits'), '6');
  assert.equal(params.get('period'), '30');
  assert.equal(buildOtpauthUri({ secretBase32: '!!', account: 'a@b.c' }), null);
  assert.equal(buildOtpauthUri({ secretBase32: 'GEZDGNBV', account: '' }), null);
});

test('verifyTotp: +-1 window accepted, outside rejected, replay rejected', async () => {
  const secret = generateTotpSecret();
  const codeAt = (offsetMs) => totp(secret, NOW + offsetMs);
  for (const offset of [-30_000, 0, 30_000]) {
    const v = await verifyTotp({ secret, code: await codeAt(offset), nowMs: NOW });
    assert.equal(v.ok, true, `offset ${offset}`);
  }
  for (const offset of [-60_000, 60_000]) {
    const v = await verifyTotp({ secret, code: await codeAt(offset), nowMs: NOW });
    assert.deepEqual([v.ok, v.reason], [false, 'mismatch'], `offset ${offset}`);
  }
  // Replay: same code again with lastCounter seeded from first acceptance.
  const code = await codeAt(0);
  const first = await verifyTotp({ secret, code, nowMs: NOW });
  const replay = await verifyTotp({
    secret, code, nowMs: NOW, lastCounter: first.counter,
  });
  assert.deepEqual([replay.ok, replay.reason], [false, 'replay']);
  // An older in-window code is also replay once a newer counter was accepted.
  const older = await verifyTotp({
    secret, code: await codeAt(-30_000), nowMs: NOW, lastCounter: first.counter,
  });
  assert.equal(older.reason, 'replay');
  // Next step's fresh code still works.
  const next = await verifyTotp({
    secret, code: await codeAt(30_000), nowMs: NOW, lastCounter: first.counter,
  });
  assert.equal(next.ok, true);
});

test('verifyTotp: malformed inputs never throw and never pass', async () => {
  const secret = generateTotpSecret();
  for (const code of ['', '12345', '1234567', 'abcdef', null, undefined, {}, '12 34']) {
    const v = await verifyTotp({ secret, code, nowMs: NOW });
    assert.deepEqual([v.ok, v.reason], [false, 'malformed'], String(code));
  }
  assert.equal((await verifyTotp({ secret: '!!', code: '123456', nowMs: NOW })).reason, 'bad_secret');
  assert.equal((await verifyTotp({ secret, code: '123456', nowMs: NaN })).ok, false);
  assert.equal(await hotp(secret, -1), null);
  assert.equal(await hotp(secret, 0, { algorithm: 'MD5' }), null);
});

test('envelope encryption: roundtrip, random IV, tamper/wrong-key/wrong-user fail', async () => {
  const secret = generateTotpSecret();
  const stored = await encryptTotpSecret(secret, ENC_KEY, { userId: 'u1' });
  assert.match(stored, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(!stored.includes(secret));
  assert.equal(await decryptTotpSecret(stored, ENC_KEY, { userId: 'u1' }), secret);
  // Random IV: same secret encrypts differently each time.
  assert.notEqual(await encryptTotpSecret(secret, ENC_KEY, { userId: 'u1' }), stored);
  // Tampered ciphertext, wrong user (AAD), wrong key, malformed forms.
  const [v, iv, ct] = stored.split('.');
  const flipped = `${v}.${iv}.${ct.slice(0, -2)}${ct.endsWith('A') ? 'B' : 'A'}${ct.slice(-1)}`;
  assert.equal(await decryptTotpSecret(flipped, ENC_KEY, { userId: 'u1' }), null);
  assert.equal(await decryptTotpSecret(stored, ENC_KEY, { userId: 'u2' }), null);
  const otherKey = Buffer.alloc(32, 9).toString('base64');
  assert.equal(await decryptTotpSecret(stored, otherKey, { userId: 'u1' }), null);
  for (const bad of ['', 'v1..', 'v2.x.y', 'plaintext-secret', null, 42]) {
    assert.equal(await decryptTotpSecret(bad, ENC_KEY, { userId: 'u1' }), null, String(bad));
  }
});

test('encryption key honesty: missing/invalid key is a 503, never plaintext', async () => {
  assert.equal(isMfaEncryptionConfigured(ENC_KEY), true);
  for (const bad of [undefined, '', 'not-base64!!', Buffer.alloc(16).toString('base64')]) {
    assert.equal(isMfaEncryptionConfigured(bad), false, String(bad));
    await assert.rejects(
      encryptTotpSecret(generateTotpSecret(), bad, { userId: 'u1' }),
      (err) => err instanceof MfaConfigError && err.status === 503,
    );
    const begin = await beginMfaEnrollment({
      userId: 'u1', accountLabel: 'a@b.c', encryptionKey: bad, nowMs: NOW,
    });
    assert.deepEqual([begin.ok, begin.status, begin.reason],
      [false, 503, 'encryption_unavailable']);
  }
});

async function enrolledUser(nowMs = NOW) {
  const begin = await beginMfaEnrollment({
    userId: 'u1', accountLabel: 'user@example.com', encryptionKey: ENC_KEY, nowMs,
  });
  assert.equal(begin.ok, true);
  assert.equal(begin.record.enabled_at, null); // pending
  assert.ok(!begin.record.secret_encrypted.includes(begin.secretBase32));
  const confirmCode = await totp(begin.secretBase32, nowMs);
  const confirm = await confirmMfaEnrollment({
    record: begin.record, code: confirmCode, encryptionKey: ENC_KEY, nowMs,
  });
  assert.equal(confirm.ok, true);
  return { begin, confirm, record: confirm.record };
}

test('enroll flow: pending -> confirm activates, issues 10 recovery codes', async () => {
  const { begin, confirm, record } = await enrolledUser();
  assert.equal(record.enabled_at, NOW);
  assert.equal(confirm.recoveryCodes.length, 10);
  assert.equal(confirm.recoveryRecords.length, 10);
  for (const code of confirm.recoveryCodes) assert.match(code, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  for (const r of confirm.recoveryRecords) {
    assert.match(r.code_hash, /^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    assert.equal(r.used_at, null);
  }
  // Confirm code cannot be replayed as a login code (last_counter seeded).
  const replay = await verifyMfaCode({
    record, code: await totp(begin.secretBase32, NOW), encryptionKey: ENC_KEY, nowMs: NOW,
  });
  assert.deepEqual([replay.ok, replay.reason], [false, 'replay']);
  // Fresh next-step code logs in and advances last_counter.
  const fresh = await verifyMfaCode({
    record, code: await totp(begin.secretBase32, NOW + 30_000),
    encryptionKey: ENC_KEY, nowMs: NOW + 30_000,
  });
  assert.equal(fresh.ok, true);
  assert.ok(fresh.record.last_counter > record.last_counter);
  // Pending (unconfirmed) enrollment cannot satisfy login.
  const pending = await verifyMfaCode({
    record: begin.record, code: await totp(begin.secretBase32, NOW),
    encryptionKey: ENC_KEY, nowMs: NOW,
  });
  assert.equal(pending.reason, 'not_enabled');
  // Re-enrolling over an active enrollment is refused, not silent replace.
  const again = await beginMfaEnrollment({
    userId: 'u1', accountLabel: 'user@example.com', encryptionKey: ENC_KEY,
    nowMs: NOW, existingRecord: record,
  });
  assert.deepEqual([again.ok, again.status], [false, 409]);
});

test('enroll flow: wrong confirm code counts, expired pending refused', async () => {
  const begin = await beginMfaEnrollment({
    userId: 'u1', accountLabel: 'a@b.c', encryptionKey: ENC_KEY, nowMs: NOW,
  });
  const wrong = await confirmMfaEnrollment({
    record: begin.record, code: '000000', encryptionKey: ENC_KEY, nowMs: NOW,
  });
  // '000000' could theoretically be the real code (1e-6); accept either path
  // but the failure path must count the attempt and stay pending.
  if (!wrong.ok) {
    assert.equal(wrong.record.failed_attempts, 1);
    assert.equal(wrong.record.enabled_at, null);
  }
  const expired = await confirmMfaEnrollment({
    record: begin.record, code: await totp(begin.secretBase32, NOW + 11 * 60_000),
    encryptionKey: ENC_KEY, nowMs: NOW + 11 * 60_000,
  });
  assert.deepEqual([expired.ok, expired.reason], [false, 'pending_expired']);
});

test('recovery codes: single-use, wrong user/code rejected, hashes only', async () => {
  const { codes, records } = await generateRecoveryCodes('u1', { nowMs: NOW });
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  const stored = JSON.stringify(records);
  for (const code of codes) assert.ok(!stored.includes(code.replaceAll('-', '')));
  const used = await verifyRecoveryCode({
    records, userId: 'u1', code: codes[0].toLowerCase(), nowMs: NOW,
  });
  assert.equal(used.ok, true);
  assert.equal(used.records.find((r) => r.id === used.recordId).used_at, NOW);
  // Single-use: the same code against the updated set fails.
  const reuse = await verifyRecoveryCode({
    records: used.records, userId: 'u1', code: codes[0], nowMs: NOW,
  });
  assert.equal(reuse.ok, false);
  // Bound to the user; malformed shapes rejected.
  assert.equal((await verifyRecoveryCode({
    records, userId: 'u2', code: codes[1], nowMs: NOW,
  })).ok, false);
  for (const bad of ['', 'XXXX', 'IIII-IIII-IIII-IIII', null, 123456]) {
    assert.equal((await verifyRecoveryCode({
      records, userId: 'u1', code: bad, nowMs: NOW,
    })).ok, false, String(bad));
  }
});

test('recovery regeneration invalidates all old codes', async () => {
  const first = await generateRecoveryCodes('u1', { nowMs: NOW });
  const regen = await regenerateRecoveryCodes({
    userId: 'u1', nowMs: NOW, previousRecords: first.records,
  });
  assert.equal(regen.invalidatedCount, 10);
  assert.equal(regen.codes.length, 10);
  for (const old of first.codes) {
    assert.equal((await verifyRecoveryCode({
      records: regen.records, userId: 'u1', code: old, nowMs: NOW,
    })).ok, false);
  }
  assert.equal((await verifyRecoveryCode({
    records: regen.records, userId: 'u1', code: regen.codes[0], nowMs: NOW,
  })).ok, true);
});

test('lockout: 5 failures lock 15 min, correct code refused, then resets', async () => {
  const { begin, record } = await enrolledUser();
  let current = record;
  const wrongCode = async (nowMs) => {
    const real = await totp(begin.secretBase32, nowMs);
    return real === '000000' ? '000001' : '000000';
  };
  for (let i = 1; i <= MFA_MAX_FAILED_ATTEMPTS; i++) {
    const v = await verifyMfaCode({
      record: current, code: await wrongCode(NOW), encryptionKey: ENC_KEY, nowMs: NOW,
    });
    assert.equal(v.ok, false);
    current = v.record;
    assert.equal(current.failed_attempts, i);
  }
  assert.equal(current.locked_until, NOW + MFA_LOCKOUT_MS);
  // Correct code while locked is still refused, without extending the lock.
  const during = await verifyMfaCode({
    record: current, code: await totp(begin.secretBase32, NOW + 60_000),
    encryptionKey: ENC_KEY, nowMs: NOW + 60_000,
  });
  assert.deepEqual([during.ok, during.reason, during.status], [false, 'locked', 423]);
  assert.equal(during.record.locked_until, NOW + MFA_LOCKOUT_MS);
  // After the lock expires a fresh code succeeds and clears counters.
  const afterMs = NOW + MFA_LOCKOUT_MS + 30_000;
  const after = await verifyMfaCode({
    record: current, code: await totp(begin.secretBase32, afterMs),
    encryptionKey: ENC_KEY, nowMs: afterMs,
  });
  assert.equal(after.ok, true);
  assert.equal(after.record.failed_attempts, 0);
  assert.equal(after.record.locked_until, null);
  // Malformed submissions also count toward lockout (no shape-fuzz bypass).
  const malformed = await verifyLoginMfa({
    record, recoveryRecords: [], code: '!!', encryptionKey: ENC_KEY, nowMs: NOW,
  });
  assert.equal(malformed.record.failed_attempts, 1);
});

test('login accepts recovery code once; disable needs fresh TOTP or recovery', async () => {
  const { begin, confirm, record } = await enrolledUser();
  const login = await verifyLoginMfa({
    record, recoveryRecords: confirm.recoveryRecords,
    code: confirm.recoveryCodes[0], encryptionKey: ENC_KEY, nowMs: NOW,
  });
  assert.deepEqual([login.ok, login.method], [true, 'recovery']);
  const loginReuse = await verifyLoginMfa({
    record: login.record, recoveryRecords: login.recoveryRecords,
    code: confirm.recoveryCodes[0], encryptionKey: ENC_KEY, nowMs: NOW,
  });
  assert.equal(loginReuse.ok, false);
  // Disable with no/wrong proof fails and keeps the enrollment.
  const noProof = await disableMfa({
    record, recoveryRecords: confirm.recoveryRecords, code: '000000',
    encryptionKey: ENC_KEY, nowMs: NOW + 30_000,
  });
  if (!noProof.ok) assert.equal(noProof.action, null);
  // Disable with a fresh TOTP code succeeds and asks caller to delete rows.
  const byTotp = await disableMfa({
    record, recoveryRecords: confirm.recoveryRecords,
    code: await totp(begin.secretBase32, NOW + 30_000),
    encryptionKey: ENC_KEY, nowMs: NOW + 30_000,
  });
  assert.deepEqual([byTotp.ok, byTotp.action, byTotp.record], [true, 'delete', null]);
  // Disable with a recovery code also succeeds.
  const byRecovery = await disableMfa({
    record, recoveryRecords: confirm.recoveryRecords,
    code: confirm.recoveryCodes[1], encryptionKey: ENC_KEY, nowMs: NOW,
  });
  assert.deepEqual([byRecovery.ok, byRecovery.method], [true, 'recovery']);
});

test('challenge token: binds user+intent+session, expires, tamper rejected', async () => {
  const issued = await createMfaChallengeToken({
    userId: 'u1', intent: 'login', sessionId: 'sess-1',
    signingKey: SIGNING_KEY, nowMs: NOW,
  });
  assert.equal(issued.ok, true);
  assert.match(issued.token, /^mfa1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const ok = await verifyMfaChallengeToken(issued.token, SIGNING_KEY, {
    nowMs: NOW + 60_000, expectedUserId: 'u1',
    expectedIntent: 'login', expectedSessionId: 'sess-1',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.claims.sub, 'u1');
  for (const [opts, reason] of [
    [{ expectedUserId: 'u2' }, 'user_mismatch'],
    [{ expectedIntent: 'disable' }, 'intent_mismatch'],
    [{ expectedSessionId: 'sess-2' }, 'session_mismatch'],
  ]) {
    const v = await verifyMfaChallengeToken(issued.token, SIGNING_KEY, { nowMs: NOW, ...opts });
    assert.deepEqual([v.ok, v.reason], [false, reason]);
  }
  const expired = await verifyMfaChallengeToken(issued.token, SIGNING_KEY, {
    nowMs: NOW + 5 * 60_000,
  });
  assert.equal(expired.reason, 'expired');
  const tampered = issued.token.slice(0, -2) + (issued.token.endsWith('A') ? 'B' : 'A')
    + issued.token.slice(-1);
  assert.equal((await verifyMfaChallengeToken(tampered, SIGNING_KEY, { nowMs: NOW })).ok, false);
  assert.equal((await verifyMfaChallengeToken(
    issued.token, 'another-signing-key-that-is-long-enough', { nowMs: NOW },
  )).reason, 'bad_signature');
  for (const bad of ['', 'mfa1.x', 'a.b.c', null, 42]) {
    assert.equal((await verifyMfaChallengeToken(bad, SIGNING_KEY, { nowMs: NOW })).ok, false);
  }
  // Unconfigured signing key: honest 503 on both sides.
  assert.equal((await createMfaChallengeToken({
    userId: 'u1', intent: 'login', signingKey: undefined, nowMs: NOW,
  })).status, 503);
  assert.equal((await verifyMfaChallengeToken(issued.token, 'short', { nowMs: NOW })).status, 503);
});
