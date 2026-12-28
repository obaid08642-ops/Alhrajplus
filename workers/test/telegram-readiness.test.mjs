// Telegram readiness honesty: providerFlags must not report
// telegram_otp ready on the bot token alone — without the webhook
// secret the user can never learn their chat id, and without the
// public bot username there is no bot-first link to open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { providerFlags } from '../src/logic.mjs';

test('token alone is not ready', () => {
  assert.equal(providerFlags({ TELEGRAM_BOT_TOKEN: 'x' }).telegram_otp, false);
});
test('token + short webhook secret is not ready', () => {
  assert.equal(providerFlags({
    TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_WEBHOOK_SECRET: 'short',
    TELEGRAM_BOT_USERNAME: 'ShaaryBot',
  }).telegram_otp, false);
});
test('token + secret without username is not ready', () => {
  assert.equal(providerFlags({
    TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_WEBHOOK_SECRET: '0123456789abcdef',
  }).telegram_otp, false);
});
test('all three planted is ready and exposes the username', () => {
  const flags = providerFlags({
    TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_WEBHOOK_SECRET: '0123456789abcdef',
    TELEGRAM_BOT_USERNAME: '@ShaaryBot',
  });
  assert.equal(flags.telegram_otp, true);
  assert.equal(flags.telegram_bot_username, 'ShaaryBot');
});
test('nothing planted: not ready, username null', () => {
  const flags = providerFlags({});
  assert.equal(flags.telegram_otp, false);
  assert.equal(flags.telegram_bot_username, null);
});
