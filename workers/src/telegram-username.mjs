// Telegram bot username resolution (2026-12-28).
//
// The bot-first OTP flow needs the bot's public username so clients can
// link the user to https://t.me/<username>. The owner may plant it as the
// TELEGRAM_BOT_USERNAME Variable (public, with or without a leading @),
// but planting it is OPTIONAL: when only TELEGRAM_BOT_TOKEN (secret) is
// planted, the username is derived from Telegram's getMe, which returns
// the bot's own username for that token. The token is used only inside
// the getMe URL, is never logged, and never leaves this module; only the
// public username is returned.
//
// Results are cached per isolate: a derived username for 1 hour, a
// failure for 60 seconds, so the public /api/auth/providers route cannot
// be used to hammer api.telegram.org. A planted valid username always
// wins and costs no network call.

import {
  normalizeTelegramBotUsername, normalizeTrustedTelegramBotUsername,
} from './logic.mjs';

export { normalizeTelegramBotUsername, normalizeTrustedTelegramBotUsername };

function cleanBotToken(value) {
  // Same malformed-deployment rule as auth-routes providerConfigured():
  // the token is interpolated into a URL path, so whitespace, control
  // characters or path/query separators mean "not configured".
  return typeof value === 'string' && value.length > 0 &&
    !/[\s\u0000-\u001f\u007f/?#\\]/.test(value)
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

// env: { TELEGRAM_BOT_TOKEN?, TELEGRAM_BOT_USERNAME? }
// fetchImpl: injectable for tests; defaults to global fetch.
// Returns the public username (no @) or null. Never throws.
export async function resolveTelegramBotUsername(env = {}, fetchImpl) {
  try {
    const e = env && typeof env === 'object' ? env : {};
    const planted = normalizeTelegramBotUsername(e.TELEGRAM_BOT_USERNAME);
    if (planted) return planted;

    const token = cleanBotToken(e.TELEGRAM_BOT_TOKEN);
    if (!token) return null;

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
        // getMe is authoritative for this token: a real bot name may
        // contain token/secret/... and must not be rejected as a
        // mis-plant (only the planted Variable gets that check).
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
  } catch {
    return null;
  }
}
