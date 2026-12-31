// Auth login fix (2026-12-31): Email/Telegram OTP request->session
// defects that blocked sign-in.
//  * Arabic-keyboard digits (Arabic-Indic / Eastern Arabic /
//    fullwidth) for an email OTP were rejected as invalid_code even
//    when the code was read correctly.
//  * providerFlags reported email/telegram ready for malformed
//    secrets the OTP routes answer 503 for (dead sign-in button).
// No real OTP is sent anywhere: challenges are minted in-process.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOtpChallenge, verifyOtpChallenge, isOtpCodeShape, foldOtpDigits,
} from '../src/auth.mjs';
import { providerFlags, telegramOtpReady } from '../src/logic.mjs';

const toArabicIndic = (s) => s.replace(/\d/g,
  (d) => String.fromCodePoint(0x0660 + Number(d)));
const toEastern = (s) => s.replace(/\d/g,
  (d) => String.fromCodePoint(0x06f0 + Number(d)));
const toFullwidth = (s) => s.replace(/\d/g,
  (d) => String.fromCodePoint(0xff10 + Number(d)));

test('otp verify accepts Arabic-script digits for the same code', async () => {
  const now = Date.now();
  for (const fold of [toArabicIndic, toEastern, toFullwidth]) {
    const ch = await createOtpChallenge({
      channel: 'email', destination: 'user@example.com', nowMs: now,
    });
    const verdict = await verifyOtpChallenge(
      { channel: ch.channel, destination: ch.destination,
        codeHash: ch.codeHash, attempts: 0,
        maxAttempts: ch.maxAttempts, expiresAtMs: ch.expiresAtMs,
        consumedAtMs: null },
      fold(ch.code), now);
    assert.equal(verdict.ok, true);
    assert.equal(isOtpCodeShape(fold(ch.code)), true);
  }
  // Mixed scripts and a wrong Arabic-digit code still behave.
  assert.equal(foldOtpDigits('١2۳４'), '1234');
  const ch = await createOtpChallenge({
    channel: 'email', destination: 'user@example.com', nowMs: now,
  });
  const wrong = ch.code === '000000' ? '111111' : '000000';
  const verdict = await verifyOtpChallenge(
    { channel: ch.channel, destination: ch.destination,
      codeHash: ch.codeHash, attempts: 0, maxAttempts: ch.maxAttempts,
      expiresAtMs: ch.expiresAtMs, consumedAtMs: null },
    toArabicIndic(wrong), now);
  assert.equal(verdict.ok, false);
});

test('providerFlags: malformed OTP secrets do not read ready', () => {
  // Whitespace/control in the Resend key or sender: the OTP route
  // answers 503 provider_not_configured, so the flag must be false.
  assert.equal(providerFlags({
    EMAIL_OTP_FROM: 'a@b.co', RESEND_API_KEY: 'key with space',
  }).email_otp, false);
  assert.equal(providerFlags({
    EMAIL_OTP_FROM: 'a@b.co\nBcc: x@y.z', RESEND_API_KEY: 'k',
  }).email_otp, false);
  assert.equal(providerFlags({
    EMAIL_OTP_FROM: 'a@b.co', RESEND_API_KEY: 'k',
  }).email_otp, true);
  // A bot token with path separators cannot be interpolated into
  // the Telegram API URL (route: not configured).
  const tg = {
    TELEGRAM_WEBHOOK_SECRET: 's'.repeat(16),
    TELEGRAM_BOT_USERNAME: '@ShaaryTestBot',
  };
  assert.equal(telegramOtpReady({ ...tg, TELEGRAM_BOT_TOKEN: 'a/b' }), false);
  assert.equal(telegramOtpReady({ ...tg, TELEGRAM_BOT_TOKEN: 'a b' }), false);
  assert.equal(telegramOtpReady({ ...tg, TELEGRAM_BOT_TOKEN: 'abc:def' }), true);
});
