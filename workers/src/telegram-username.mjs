// Telegram bot identity resolution + webhook self-registration
// (2026-12-28).
//
// The bot-first OTP flow needs the bot's public username so clients can
// link the user to https://t.me/<username>. The owner may plant it as
// the TELEGRAM_BOT_USERNAME Variable (public, with or without a leading
// @), but planting it is OPTIONAL: the username is also derived from
// Telegram's getMe, which returns the bot's own username for the
// planted TELEGRAM_BOT_TOKEN.
//
// Two separate questions, kept separate after the 2026-12-28 live bug
// (providers telegram_otp=false / username=null while the planted
// username TELE_BOT_TOKENOTP_BOT was in fact the real bot):
//   - username: public, from the planted Variable and/or getMe.
//   - verified: getMe succeeded for the planted token, so the token
//     really controls a bot and OTP can actually be sent. Readiness
//     (telegram_otp) requires verified; a correct planted username
//     with a wrong/invalid token reads username=<planted>,
//     telegram_otp=false -- honest, and diagnosable.
// The token is used only inside api.telegram.org URLs, is never
// logged, and never leaves this module.
//
// getMe results are cached per isolate: a derived username for 1 hour,
// a failure for 60 seconds, so the public /api/auth/providers route
// cannot be used to hammer api.telegram.org.
//
// ensureTelegramWebhook() registers the /start webhook from the
// planted token+secret (hourly cron in index.ts), so the owner never
// calls setWebhook by hand: replanting the token secret is the only
// owner step and a rotated token/secret self-heals within the hour.

import {
  normalizeTelegramBotUsername, normalizeTrustedTelegramBotUsername,
} from './logic.mjs';

export { normalizeTelegramBotUsername, normalizeTrustedTelegramBotUsername };

export const TELEGRAM_WEBHOOK_URL =
  'https://api.shaary.net/api/telegram/webhook';

function cleanBotToken(value) {
  // Same malformed-deployment rule as auth-routes providerConfigured():
  // the token is interpolated into a URL path, so whitespace, control
  // characters or path/query separators mean "not configured".
  return typeof value === 'string' && value.length > 0 &&
    !/[\s\u0000-\u001f\u007f/?#\\]/.test(value)
    ? value
    : null;
}

function cleanWebhookSecret(value) {
  // Same rule telegramOtpReady / handleTelegramWebhook enforce.
  return typeof value === 'string' && value.length >= 16 &&
    !/[\s\u0000-\u001f\u007f]/.test(value)
    ? value
    : null;
}

const CACHE_OK_MS = 60 * 60 * 1000;
const CACHE_FAIL_MS = 60 * 1000;
// token -> { username: string|null, expiresAt: number }. The token is a
// Map key in isolate memory only; it is never serialized or returned.
const cache = new Map();

export function clearTelegramUsernameCache() {
  cache.clear();
}

async function deriveUsername(token, fetchImpl) {
  const now = Date.now();
  const hit = cache.get(token);
  if (hit && hit.expiresAt > now) return hit.username;

  let username = null;
  try {
    const doFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch;
    const init = {};
    try { init.signal = AbortSignal.timeout(3000); } catch { /* older runtime */ }
    const res = await doFetch(
      'https://api.telegram.org/bot' + token + '/getMe', init);
    if (res && res.ok) {
      const body = await res.json();
      username = normalizeTrustedTelegramBotUsername(
        body && body.ok === true && body.result ? body.result.username : null);
    }
  } catch {
    username = null;
  }

  // Bound the cache: one bot per deployment in practice; drop stale
  // entries so a rotated token cannot grow it without limit.
  if (cache.size > 8) {
    for (const [k, v] of cache) if (v.expiresAt <= now) cache.delete(k);
  }
  cache.set(token, {
    username,
    expiresAt: now + (username ? CACHE_OK_MS : CACHE_FAIL_MS),
  });
  return username;
}

// env: { TELEGRAM_BOT_TOKEN?, TELEGRAM_BOT_USERNAME? }
// fetchImpl: injectable for tests; defaults to global fetch.
// Returns { username: string|null, verified: boolean }. Never throws.
// username is the getMe-derived name when available (that is the bot
// the token actually controls, so the t.me link and the OTP sender
// agree even if the planted Variable has a typo), else the planted
// name. verified is true only when getMe succeeded for the token.
export async function resolveTelegramBotIdentity(env = {}, fetchImpl) {
  try {
    const e = env && typeof env === 'object' ? env : {};
    const planted = normalizeTelegramBotUsername(e.TELEGRAM_BOT_USERNAME);
    const token = cleanBotToken(e.TELEGRAM_BOT_TOKEN);
    if (!token) return { username: planted, verified: false };
    const derived = await deriveUsername(token, fetchImpl);
    if (derived) return { username: derived, verified: true };
    return { username: planted, verified: false };
  } catch {
    return { username: null, verified: false };
  }
}

// Public username only (planted and/or derived). Never throws.
export async function resolveTelegramBotUsername(env = {}, fetchImpl) {
  const identity = await resolveTelegramBotIdentity(env, fetchImpl);
  return identity.username;
}

// Register the bot webhook with Telegram from the planted secrets.
// Idempotent (setWebhook with the same URL/secret is a no-op success),
// so the hourly cron can call it unconditionally. Returns true only
// when Telegram confirms; false when unconfigured or rejected (e.g.
// token not yet replanted). Never throws, never logs the token/secret.
export async function ensureTelegramWebhook(env = {}, fetchImpl) {
  try {
    const e = env && typeof env === 'object' ? env : {};
    const token = cleanBotToken(e.TELEGRAM_BOT_TOKEN);
    const secret = cleanWebhookSecret(e.TELEGRAM_WEBHOOK_SECRET);
    if (!token || !secret) return false;
    const doFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch;
    const init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: TELEGRAM_WEBHOOK_URL,
        secret_token: secret,
        allowed_updates: ['message'],
      }),
    };
    try { init.signal = AbortSignal.timeout(5000); } catch { /* older runtime */ }
    const res = await doFetch(
      'https://api.telegram.org/bot' + token + '/setWebhook', init);
    if (!res || !res.ok) return false;
    const body = await res.json();
    return body && body.ok === true;
  } catch {
    return false;
  }
}
