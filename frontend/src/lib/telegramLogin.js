// Telegram one-tap sign-in client (web + mobile share this logic;
// mobile/src/telegramLogin.js is the same module for the Expo app).
//
// Owner rule: site/app -> bot -> press Start once -> auto sign-in,
// NO code typed anywhere. The Worker mints a single-use nonce
// (POST /auth/telegram/start), returns the t.me deep link carrying it
// as the /start parameter, the bot webhook approves it, and this
// client polls POST /auth/telegram/status until the session (or an
// MFA challenge) comes back. The nonce is a bearer secret: it is
// never stored, logged, or put in a URL we control -- only inside
// the t.me link the server minted.
//
// Scale: polling is adaptive (2s -> 5s cap, doubled while the tab is
// hidden because the user is in Telegram then), single-flight via
// the caller's auth guard, and hard-stops at the nonce expiry. A
// full 5-minute wait costs ~70 status reads instead of 300 at a
// naive 1s interval, and each read is one indexed D1 lookup
// (nonce_hash is UNIQUE).

export const TELEGRAM_NONCE_RE = /^[A-Za-z0-9_-]{32,64}$/;
const BOT_USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
const COUNTRIES = ["EG", "SA", "AE", "KW", "QA", "BH", "OM"];
const PLATFORMS = ["web", "android", "ios"];

function isRecord(v) {
    try { return !!v && typeof v === "object" && !Array.isArray(v); }
    catch (_) { return false; }
}
function get(o, k) { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } }

// Fail closed: the button renders only when /auth/providers says
// telegram_otp is truly configured (token + webhook secret +
// verified bot username on the server), never on a truthy string.
export function isTelegramEnabled(providers) {
    return isRecord(providers) && get(providers, "telegram_otp") === true;
}

// Validate the /start answer before opening anything: the bot URL
// must be exactly https://t.me/<bot>?start=<the nonce we were
// given>, so a poisoned response can never send the user (or the
// nonce) to a look-alike host.
export function cleanTelegramStart(data) {
    if (!isRecord(data) || get(data, "ok") !== true) return null;
    const nonce = get(data, "nonce");
    if (typeof nonce !== "string" || !TELEGRAM_NONCE_RE.test(nonce)) return null;
    const rawUrl = get(data, "bot_url");
    if (typeof rawUrl !== "string" || rawUrl.length > 512 || /[\s\\]/.test(rawUrl)) return null;
    let url;
    try { url = new URL(rawUrl); } catch (_) { return null; }
    if (url.protocol !== "https:" || url.hostname !== "t.me"
        || url.username || url.password || url.hash) return null;
    const bot = url.pathname.replace(/^\//, "");
    if (!BOT_USERNAME_RE.test(bot) || !/bot$/i.test(bot)) return null;
    if (url.searchParams.get("start") !== nonce) return null;
    const declared = get(data, "telegram_bot_username");
    if (typeof declared === "string" && declared
        && declared.replace(/^@/, "") !== bot) return null;
    const expRaw = get(data, "expires_in_seconds");
    const expiresIn = typeof expRaw === "number" && Number.isFinite(expRaw)
        ? Math.min(300, Math.max(30, Math.floor(expRaw))) : 300;
    return { nonce, botUrl: url.href, botUsername: bot, expiresIn };
}

// What a /status body means. "done" carries the session shape,
// "mfa" carries a challenge; anything unrecognised is invalid and
// must not be retried as if it were pending.
export function classifyTelegramStatus(data) {
    if (!isRecord(data)) return "invalid";
    if (get(data, "status") === "pending" && get(data, "ok") === true) return "pending";
    const mfa = get(data, "mfa_required");
    if (mfa === true || mfa === 1 || mfa === "true" || mfa === "1") return "mfa";
    if (isRecord(get(data, "user"))) return "done";
    return "invalid";
}

export function telegramPollDelayMs(attempt, visible = true) {
    const n = typeof attempt === "number" && Number.isFinite(attempt)
        ? Math.max(0, Math.floor(attempt)) : 0;
    const base = Math.min(5000, 2000 + n * 500);
    return visible === false ? Math.min(10000, base * 2) : base;
}

function errorWithCode(code) {
    const err = new Error(code);
    err.code = code;
    return err;
}
function httpStatusOf(err) {
    const s = get(get(err, "response"), "status") ?? get(err, "status");
    return typeof s === "number" && Number.isFinite(s) ? s : 0;
}

// Drive start -> open bot -> poll -> session/MFA body.
// post(path, body) must resolve to the response BODY (callers adapt
// their api client). openUrl(botUrl) / onBotUrl(botUrl) let the UI
// open Telegram and also show a tappable fallback link (popup
// blockers). isCancelled() aborts between polls. Throws an Error
// with .code one of: cancelled, expired, not_configured,
// invalid_response, network.
export async function runTelegramOneTap(opts) {
    const o = isRecord(opts) ? opts : {};
    const post = get(o, "post");
    if (typeof post !== "function") throw errorWithCode("invalid_response");
    const countryRaw = get(o, "country");
    const country = COUNTRIES.includes(countryRaw) ? countryRaw : "EG";
    const platformRaw = get(o, "platform");
    const platform = PLATFORMS.includes(platformRaw) ? platformRaw : "web";
    const sleep = typeof get(o, "sleep") === "function"
        ? get(o, "sleep")
        : (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
    const now = typeof get(o, "now") === "function" ? get(o, "now") : () => Date.now();
    const isCancelled = typeof get(o, "isCancelled") === "function"
        ? get(o, "isCancelled") : () => false;
    const isVisible = typeof get(o, "isVisible") === "function"
        ? get(o, "isVisible") : () => true;

    let startBody;
    try {
        startBody = await post("/auth/telegram/start", { country });
    } catch (err) {
        const status = httpStatusOf(err);
        if (status === 501 || status === 503) throw errorWithCode("not_configured");
        throw errorWithCode(status ? "invalid_response" : "network");
    }
    const start = cleanTelegramStart(startBody);
    if (!start) throw errorWithCode("invalid_response");
    if (isCancelled()) throw errorWithCode("cancelled");
    try { const cb = get(o, "onBotUrl"); if (typeof cb === "function") cb(start.botUrl); } catch (_) {}
    try { const open = get(o, "openUrl"); if (typeof open === "function") await open(start.botUrl); } catch (_) {}

    const deadline = now() + start.expiresIn * 1000;
    let attempt = 0;
    let transientFailures = 0;
    while (now() < deadline) {
        if (isCancelled()) throw errorWithCode("cancelled");
        await sleep(telegramPollDelayMs(attempt, isVisible() !== false));
        attempt += 1;
        if (isCancelled()) throw errorWithCode("cancelled");
        if (now() >= deadline) break;
        let body;
        try {
            body = await post("/auth/telegram/status",
                { nonce: start.nonce, platform });
        } catch (err) {
            const status = httpStatusOf(err);
            if (status === 410) throw errorWithCode("expired");
            if (status === 400 || status === 401 || status === 403) {
                throw errorWithCode("invalid_response");
            }
            // Network blip / 5xx: a few retries, then give up honestly
            // instead of polling a dead connection until expiry.
            transientFailures += 1;
            if (transientFailures >= 3) throw errorWithCode("network");
            continue;
        }
        transientFailures = 0;
        const kind = classifyTelegramStatus(body);
        if (kind === "pending") continue;
        if (kind === "done" || kind === "mfa") return body;
        throw errorWithCode("invalid_response");
    }
    throw errorWithCode("expired");
}
