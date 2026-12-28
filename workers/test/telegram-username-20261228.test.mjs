// Telegram bot username: planted Variable OR derived from the bot token
// via getMe, so the owner only has to plant TELEGRAM_BOT_TOKEN (secret)
// and TELEGRAM_WEBHOOK_SECRET (secret); TELEGRAM_BOT_USERNAME is optional.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  providerFlags, telegramOtpReady, normalizeTelegramBotUsername,
  normalizeTrustedTelegramBotUsername,
} from '../src/logic.mjs';
import {
  resolveTelegramBotUsername, resolveTelegramBotIdentity,
  ensureTelegramWebhook, clearTelegramUsernameCache,
} from '../src/telegram-username.mjs';

const SECRET = '1234567890abcdef'; // 16 chars, webhook-secret minimum

test('normalize: with/without @, must end in bot, 5-32 chars', () => {
  assert.equal(normalizeTelegramBotUsername('ShaaryBot'), 'ShaaryBot');
  assert.equal(normalizeTelegramBotUsername('@ShaaryBot'), 'ShaaryBot');
  assert.equal(normalizeTelegramBotUsername('  @shaary_otp_bot '), 'shaary_otp_bot');
  assert.equal(normalizeTelegramBotUsername('Shaary'), null); // no bot suffix
  assert.equal(normalizeTelegramBotUsername('bot'), null); // too short
  assert.equal(normalizeTelegramBotUsername('1ShaaryBot'), null); // starts digit
  assert.equal(normalizeTelegramBotUsername('Shaary-Bot'), null); // hyphen
  assert.equal(normalizeTelegramBotUsername(''), null);
  assert.equal(normalizeTelegramBotUsername(null), null);
  // Keyword-containing names are REAL bots (owner's bot is literally
  // TELE_BOT_TOKENOTP_BOT, confirmed 2026-12-28): shape only, no
  // token/secret keyword rejection. Token validity is getMe's job.
  assert.equal(
    normalizeTelegramBotUsername('TELE_BOT_TOKENOTP_BOT'),
    'TELE_BOT_TOKENOTP_BOT');
  assert.equal(normalizeTelegramBotUsername('my_secret_bot'), 'my_secret_bot');
  assert.equal(normalizeTelegramBotUsername(42), null);
});

test('providerFlags: token alone is NOT telegram-ready', () => {
  assert.equal(providerFlags({ TELEGRAM_BOT_TOKEN: 'x' }).telegram_otp, false);
  assert.equal(providerFlags({
    TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_WEBHOOK_SECRET: SECRET,
  }).telegram_otp, false); // username still unknown (sync view)
  assert.equal(providerFlags({
    TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_BOT_USERNAME: 'ShaaryBot',
  }).telegram_otp, false); // webhook secret missing
  assert.equal(providerFlags({
    TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_WEBHOOK_SECRET: 'short',
    TELEGRAM_BOT_USERNAME: 'ShaaryBot',
  }).telegram_otp, false);
  const ok = providerFlags({
    TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_WEBHOOK_SECRET: SECRET,
    TELEGRAM_BOT_USERNAME: '@ShaaryBot',
  });
  assert.equal(ok.telegram_otp, true);
  assert.equal(ok.telegram_bot_username, 'ShaaryBot'); // exposed without @
  assert.equal(providerFlags({}).telegram_bot_username, null);
});

test('telegramOtpReady accepts a getMe-derived username override', () => {
  const env = { TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_WEBHOOK_SECRET: SECRET };
  assert.equal(telegramOtpReady(env), false);
  assert.equal(telegramOtpReady(env, 'ShaaryBot'), true);
  assert.equal(telegramOtpReady(env, 'not-a-bot-name'), false);
  assert.equal(telegramOtpReady({}, 'ShaaryBot'), false);
});

test('resolve: planted username shown even when getMe fails, unverified', async () => {
  // 2026-12-28 live case: correct planted username, token fails
  // getMe. Username must still surface; verified must stay false so
  // telegram_otp reads not-ready instead of ready or username=null.
  clearTelegramUsernameCache();
  const fetchImpl = async () => { throw new Error('down'); };
  const env = {
    TELEGRAM_BOT_TOKEN: '111:AAA',
    TELEGRAM_BOT_USERNAME: 'TELE_BOT_TOKENOTP_BOT',
  };
  assert.deepEqual(await resolveTelegramBotIdentity(env, fetchImpl),
    { username: 'TELE_BOT_TOKENOTP_BOT', verified: false });
  assert.equal(await resolveTelegramBotUsername(env, fetchImpl),
    'TELE_BOT_TOKENOTP_BOT');
  const readyEnv = { ...env, TELEGRAM_WEBHOOK_SECRET: SECRET };
  assert.equal(telegramOtpReady(readyEnv, null), false);
  assert.equal(telegramOtpReady(readyEnv, 'TELE_BOT_TOKENOTP_BOT'), true);
});

test('resolve: getMe-verified identity wins over planted typo', async () => {
  clearTelegramUsernameCache();
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ ok: true, result: { username: 'RealShaaryBot' } }),
  });
  assert.deepEqual(await resolveTelegramBotIdentity(
    { TELEGRAM_BOT_TOKEN: '111:AAA', TELEGRAM_BOT_USERNAME: 'TypoBot' },
    fetchImpl), { username: 'RealShaaryBot', verified: true });
  assert.deepEqual(await resolveTelegramBotIdentity(
    { TELEGRAM_BOT_USERNAME: 'ShaaryBot' },
    async () => { throw new Error('must not fetch'); }),
    { username: 'ShaaryBot', verified: false });
});

test('resolve: derives username from getMe when only token planted', async () => {
  clearTelegramUsernameCache();
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return {
      ok: true,
      json: async () => ({ ok: true, result: { username: 'ShaaryOtpBot' } }),
    };
  };
  const env = { TELEGRAM_BOT_TOKEN: '222:BBB' };
  assert.equal(await resolveTelegramBotUsername(env, fetchImpl), 'ShaaryOtpBot');
  assert.deepEqual(seen, ['https://api.telegram.org/bot222:BBB/getMe']);
  // Cached per isolate: a second resolve costs no network call.
  assert.equal(await resolveTelegramBotUsername(env, fetchImpl), 'ShaaryOtpBot');
  assert.equal(seen.length, 1);
});

test('resolve: malformed planted username falls back to getMe', async () => {
  clearTelegramUsernameCache();
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ ok: true, result: { username: 'RealBot' } }),
  });
  assert.equal(await resolveTelegramBotUsername(
    { TELEGRAM_BOT_TOKEN: '333:CCC', TELEGRAM_BOT_USERNAME: 'bogus name!' },
    fetchImpl), 'RealBot');
});

test('resolve: failures are null, never throw, and briefly cached', async () => {
  clearTelegramUsernameCache();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error('down'); };
  const env = { TELEGRAM_BOT_TOKEN: '444:DDD' };
  assert.equal(await resolveTelegramBotUsername(env, fetchImpl), null);
  assert.equal(await resolveTelegramBotUsername(env, fetchImpl), null);
  assert.equal(calls, 1); // failure cache shields api.telegram.org

  clearTelegramUsernameCache();
  const badBody = async () => ({
    ok: true, json: async () => ({ ok: false }),
  });
  assert.equal(await resolveTelegramBotUsername(
    { TELEGRAM_BOT_TOKEN: '555:EEE' }, badBody), null);
  // No token / malformed token: no fetch at all.
  assert.equal(await resolveTelegramBotUsername({}, fetchImpl), null);
  assert.equal(await resolveTelegramBotUsername(
    { TELEGRAM_BOT_TOKEN: 'x/../../getMe' }, fetchImpl), null);
  assert.equal(await resolveTelegramBotUsername(null, fetchImpl), null);
});

test('keyword-containing bot names accepted planted and derived', async () => {
  assert.equal(normalizeTrustedTelegramBotUsername('ShaaryTokenBot'), 'ShaaryTokenBot');
  assert.equal(normalizeTrustedTelegramBotUsername('@my_secret_bot'), 'my_secret_bot');
  assert.equal(normalizeTelegramBotUsername('ShaaryTokenBot'), 'ShaaryTokenBot');
  assert.equal(normalizeTrustedTelegramBotUsername('ShaaryToken'), null);
  assert.equal(normalizeTrustedTelegramBotUsername('1TokenBot'), null);
  assert.equal(normalizeTrustedTelegramBotUsername(null), null);

  clearTelegramUsernameCache();
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ ok: true, result: { username: 'ShaaryTokenBot' } }),
  });
  const env = { TELEGRAM_BOT_TOKEN: '333:CCC', TELEGRAM_BOT_USERNAME: 'TELE_BOT_TOKENOTP_BOT' };
  assert.deepEqual(await resolveTelegramBotIdentity(env, fetchImpl),
    { username: 'ShaaryTokenBot', verified: true });
  const readyEnv = { ...env, TELEGRAM_WEBHOOK_SECRET: SECRET };
  assert.equal(telegramOtpReady(readyEnv, 'ShaaryTokenBot'), true);
  assert.equal(telegramOtpReady(readyEnv, null), false);
});

test('ensureTelegramWebhook registers from planted secrets only', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([url, init]);
    return { ok: true, json: async () => ({ ok: true, result: true }) };
  };
  assert.equal(await ensureTelegramWebhook(
    { TELEGRAM_BOT_TOKEN: '444:DDD', TELEGRAM_WEBHOOK_SECRET: SECRET },
    fetchImpl), true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], 'https://api.telegram.org/bot444:DDD/setWebhook');
  const body = JSON.parse(seen[0][1].body);
  assert.equal(body.url, 'https://api.shaary.net/api/telegram/webhook');
  assert.equal(body.secret_token, SECRET);
  assert.deepEqual(body.allowed_updates, ['message']);
  let calls = 0;
  const counting = async () => { calls += 1; throw new Error('down'); };
  assert.equal(await ensureTelegramWebhook({}, counting), false);
  assert.equal(await ensureTelegramWebhook(
    { TELEGRAM_BOT_TOKEN: '444:DDD', TELEGRAM_WEBHOOK_SECRET: 'short' },
    counting), false);
  assert.equal(calls, 0);
  assert.equal(await ensureTelegramWebhook(
    { TELEGRAM_BOT_TOKEN: '444:DDD', TELEGRAM_WEBHOOK_SECRET: SECRET },
    async () => ({ ok: false, json: async () => ({ ok: false }) })), false);
});
