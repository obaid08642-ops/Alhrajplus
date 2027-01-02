import axios from "axios";
import { AUTH_ERROR_KEYS } from "./authErrors";
import { applyBrowseCountry } from "./browseCountry";
import { dialectize } from "@/i18n/dialect";
import { createSemiStaticCache, isSemiStaticGet } from "./semiStaticCache";
import { createPublicReadCache, isPublicReadGet } from "./publicReadCache";

// Backend URL resolution order:
//   1. Runtime override (window.__APP_CONFIG__.BACKEND_URL) — set by
//      /public/config.js so ops can change the host WITHOUT rebuilding.
//   2. Build-time REACT_APP_BACKEND_URL (default).
// Allows the same bundle to point at staging vs production by swapping one
// static file on the host (CDN cache-busted via ?v=timestamp).
function validBackendUrl(raw) {
    try {
        const text = String(raw || "").trim();
        if (!text) return null;
        if (text.startsWith("/") && !text.startsWith("//")) {
            const path = text.split(/[?#]/)[0].replace(/\/+$/, "");
            return path && !path.includes("\\") ? path : null;
        }
        const u = new URL(text);
        const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
        if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
        if (u.username || u.password) return null;
        return u.origin + u.pathname.replace(/\/+$/, "");
    } catch (_) { return null; }
}
function backendCandidate(read) {
    try { return validBackendUrl(read()); } catch (_) { return null; }
}
const BACKEND_URL =
    backendCandidate(() => typeof window !== "undefined"
        && window.__APP_CONFIG__ && typeof window.__APP_CONFIG__ === "object"
        ? window.__APP_CONFIG__.BACKEND_URL : "") ||
    backendCandidate(() => process.env.REACT_APP_BACKEND_URL) ||
    "";
// Accept either https://host or https://host/api; empty means same-origin /api.
export const API_BASE = BACKEND_URL ? (BACKEND_URL.endsWith("/api") ? BACKEND_URL : `${BACKEND_URL}/api`) : "/api";

// Surface in console so misconfig is obvious during smoke-test.
if (typeof window !== "undefined") {
    console.info("[api] API_BASE =", API_BASE);
}

const ACCESS_KEY = "hp_access";
const REFRESH_KEY = "hp_refresh";
// Session hint (quota audit post-757): "1" = a session was proven on
// this browser, "0" = the server proved guest (401) or logout ran,
// absent = unknown (first visit / pre-hint deploy / storage cleared).
// The hint is NOT a credential: it only lets a proven guest skip the
// /auth/me + doomed /auth/refresh pair on every page load (mobile
// already fast-paths guests with no stored credential). Absent
// always probes, so existing cookie sessions survive the deploy.
export const SESSION_HINT_KEY = "hp_session_hint";
export function readSessionHint() {
    try {
        const v = localStorage.getItem(SESSION_HINT_KEY);
        return v === "1" || v === "0" ? v : null;
    } catch (_) { return null; }
}
export function writeSessionHint(hasSession) {
    try { localStorage.setItem(SESSION_HINT_KEY, hasSession ? "1" : "0"); }
    catch (_) { /* storage unavailable: probe path still works */ }
}
export const CLIENT_CONTRACT_VERSION = "2026.08.19.1";
export const CLIENT_PLATFORM = "web";

const preferredLanguage = () => {
    try {
        const value = String(localStorage.getItem("hp_lang") || "")
            .trim().toLowerCase().split(/[-_]/)[0];
        return ["ar", "en", "ur", "hi", "bn", "fr"].includes(value) ? value : "ar";
    } catch (_) {
        return "ar";
    }
};

function validToken(v) {
    return typeof v === "string" && v.length >= 1 && v.length <= 8192
        && !/[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/.test(v);
}
let sessionGeneration = 0;
// HttpOnly cookie session (2026-12-24): the server sets hp_access /
// hp_refresh as HttpOnly cookies for web clients and strips tokens
// from auth bodies, so nothing XSS-readable persists. Tokens that
// still arrive in a body (OAuth hash callback, legacy backend) live
// in memory only for this page session (chat socket / XHR upload);
// the refresh credential is never kept client-side at all. Legacy
// localStorage copies from before this change are purged on load.
let memoryAccess = "";
try {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
} catch (_) { /* storage unavailable: nothing to purge */ }
function writeTokens(tokens) {
    try {
        if (validToken(tokens?.access_token)) memoryAccess = tokens.access_token;
    } catch (_) { /* hostile tokens object */ }
}
export const tokenStore = {
    getAccess: () => memoryAccess,
    getRefresh: () => "",
    save: (tokens) => {
        sessionGeneration += 1;
        writeTokens(tokens);
        writeSessionHint(true);
    },
    clear: () => {
        sessionGeneration += 1;
        memoryAccess = "";
        writeSessionHint(false);
        try { localStorage.removeItem(ACCESS_KEY); } catch (_) {}
        try { localStorage.removeItem(REFRESH_KEY); } catch (_) {}
    },
};

const api = axios.create({
    baseURL: API_BASE,
    withCredentials: true,   // sends cookies when browser allows (first-party / same-site contexts)
    timeout: 30000,
});


// --- retry-budget:start ---
// Bounded client retry budget (identical semantics on web + mobile; keep
// this block byte-identical in frontend/src/lib/api.js and mobile/src/api.js).
//
// Only requests that are safe to replay are retried:
//   - GETs (idempotent reads), or
//   - any method carrying an explicit idempotency key the server already
//     deduplicates on: an `Idempotency-Key` header, or an `idempotency_key`
//     field in the body (object, JSON string, FormData/URLSearchParams) --
//     e.g. draft publish, admin broadcast.
// Unkeyed mutations (login, register, plain POST/PUT/DELETE, the 401
// refresh call itself) are NEVER auto-retried: a replay could duplicate
// the effect. Callers can opt out per request with `retry: false`.
//
// Retryable failures: network errors (no response) and 429/502/503/504.
// Never retried: other 4xx, 500, cancellations/aborts, setup errors.
// At most 2 retries (3 attempts). Delay is exponential backoff with equal
// jitter, except 429/503 with a Retry-After header, which is honoured as
// a minimum wait. A retry is only scheduled if elapsed time since the
// first attempt plus the delay fits the total budget -- so a request that
// already burned its full per-attempt timeout is not retried, and a
// Retry-After longer than the remaining budget is not waited out (the
// error surfaces instead of retrying early against the server's wishes).
// The caller's signal/timeout are never altered; aborting during the
// backoff wait rejects immediately with a canceled error.
export const RETRY_POLICY = Object.freeze({
    maxRetries: 2,
    baseDelayMs: 300,
    maxDelayMs: 4000,
    totalBudgetMs: 8000,
    retryAfterJitterMs: 250,
    retryableStatuses: Object.freeze([429, 502, 503, 504]),
});

function retryHeaderValue(headers, name) {
    if (!headers) return undefined;
    if (typeof headers.get === "function") {
        try {
            const v = headers.get(name);
            if (v != null) return v;
        } catch (_) { /* fall through to plain-object scan */ }
    }
    const lower = name.toLowerCase();
    try {
        for (const key of Object.keys(headers)) {
            if (key.toLowerCase() === lower) return headers[key];
        }
    } catch (_) { /* hostile headers object */ }
    return undefined;
}

function idempotencyKeyText(v) {
    if (typeof v !== "string" && typeof v !== "number") return false;
    const cleaned = String(v).replace(/[\s\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "");
    return cleaned !== "" && cleaned.length <= 256;
}
function hasIdempotencyKey(config) {
    try {
        if (idempotencyKeyText(retryHeaderValue(config.headers, "Idempotency-Key"))) return true;
        let data = config.data;
        if (typeof data === "string") {
            try { data = JSON.parse(data); } catch (_) { return false; }
        }
        if (data && typeof data === "object") {
            if (typeof data.get === "function") {
                try {
                    if (idempotencyKeyText(data.get("idempotency_key"))) return true;
                } catch (_) { /* not form-like; fall through */ }
            }
            if (idempotencyKeyText(data.idempotency_key)) return true;
        }
    } catch (_) { return false; }
    return false;
}

export function isRetryableRequest(config) {
    try {
        if (!config || typeof config !== "object") return false;
        const raw = config.method;
        const method = typeof raw === "string" && raw.trim() ? raw.trim().toLowerCase() : "get";
        if (method === "get") return true;
        return hasIdempotencyKey(config);
    } catch (_) { return false; }
}

function parseRetryAfterMs(headers, now) {
    const raw = retryHeaderValue(headers, "Retry-After");
    if (typeof raw !== "string" && typeof raw !== "number") return null;
    const text = String(raw).trim();
    if (/^\d+(\.\d+)?$/.test(text)) {
        const seconds = Number(text);
        return seconds <= 86400 ? seconds * 1000 : null;
    }
    if (/^[A-Za-z]{3},/.test(text)) {
        const when = Date.parse(text);
        if (Number.isFinite(when)) return Math.max(0, when - now);
    }
    return null;
}

function isCanceledError(err, config) {
    try {
        if (config?.signal?.aborted) return true;
        return err?.code === "ERR_CANCELED" || err?.name === "CanceledError" || err?.name === "AbortError";
    } catch (_) { return false; }
}

// Returns the delay (ms) before the next attempt, or null to surface the
// error. Pure given (err, config, now, random) so it is unit-testable;
// retry state lives on the config (__retryCount, __retryStartedAt).
export function planRetry(err, config, opts = {}) {
    try {
        if (!config || typeof config !== "object" || config.retry === false) return null;
        if (isCanceledError(err, config)) return null;
        if (!isRetryableRequest(config)) return null;
        const rawAttempt = Number(config.__retryCount);
        const attempt = Number.isFinite(rawAttempt) ? Math.max(0, Math.floor(rawAttempt)) : 0;
        if (attempt >= RETRY_POLICY.maxRetries) return null;
        const now = Number.isFinite(opts?.now) ? opts.now : Date.now();
        let rand = 0.5;
        try { rand = typeof opts?.random === "function" ? Number(opts.random()) : Math.random(); } catch (_) {}
        if (!Number.isFinite(rand)) rand = 0.5;
        rand = Math.min(1, Math.max(0, rand));

        const status = err?.response?.status;
        if (status != null) {
            if (!RETRY_POLICY.retryableStatuses.includes(status)) return null;
            // Polling / suggest / semi-static GETs never retry into a
            // 429/503: the next poll tick, keystroke or cache
            // revalidation is the retry, and it honours Retry-After
            // as a cooldown (semiStaticCache / searchSuggest). Three
            // attempts per tick was pure amplification under load.
            if ((status === 429 || status === 503)
                && isNoRetryOnThrottle(config)) return null;
        } else if (!err?.request && !["ERR_NETWORK", "ECONNABORTED", "ETIMEDOUT", "ECONNRESET"].includes(err?.code)) {
            return null; // setup/programming error: replaying cannot help
        }

        const startedAt = Number(config.__retryStartedAt);
        const elapsedMs = Number.isFinite(startedAt) && startedAt > 0 ? Math.max(0, now - startedAt) : 0;
        let delayMs;
        const retryAfterMs = status === 429 || status === 503
            ? parseRetryAfterMs(err.response.headers, now)
            : null;
        if (retryAfterMs != null) {
            delayMs = retryAfterMs + Math.floor(rand * RETRY_POLICY.retryAfterJitterMs);
        } else {
            const cap = Math.min(RETRY_POLICY.maxDelayMs, RETRY_POLICY.baseDelayMs * 2 ** attempt);
            delayMs = cap / 2 + rand * (cap / 2); // equal jitter
        }
        if (!Number.isFinite(delayMs) || elapsedMs + delayMs > RETRY_POLICY.totalBudgetMs) return null;
        return delayMs;
    } catch (_) { return null; }
}

const NO_THROTTLE_RETRY_RE = /(^|\/)(search\/(suggest|trending)|meta\/[^/?]+(\/[^/?]+)?|locations\/(children|get\/[^/?]+|path\/[^/?]+)|site\/banner|voice\/calls\/[^/]+\/signals|notifications|chat\/(conversations|messages|presence)|auctions\/([^/]+\/bids|active)|listings(\/(trending|stories|recent|recommended))?|discovery\/listings|deals\/today)(\/|$|\?)/;
function isNoRetryOnThrottle(config) {
    try {
        return typeof config?.url === "string"
            && NO_THROTTLE_RETRY_RE.test(config.url);
    } catch (_) { return false; }
}

export function retrySleep(delayMs, signal) {
    const wait = Number.isFinite(Number(delayMs))
        ? Math.min(60000, Math.max(0, Number(delayMs))) : 0;
    return new Promise((resolve, reject) => {
        const canceled = () => {
            const e = new Error("canceled");
            e.name = "CanceledError";
            e.code = "ERR_CANCELED";
            return e;
        };
        try {
            if (signal?.aborted) { reject(canceled()); return; }
        } catch (_) { /* hostile signal: just sleep */ }
        const onAbort = () => { clearTimeout(timer); reject(canceled()); };
        const timer = setTimeout(() => {
            try { signal?.removeEventListener?.("abort", onAbort); } catch (_) {}
            resolve();
        }, wait);
        try { signal?.addEventListener?.("abort", onAbort, { once: true }); } catch (_) {}
    });
}
// --- retry-budget:end ---

// Attach Bearer token to every request as a fallback for browsers that block
// third-party cookies (Safari ITP, iOS, Brave, strict tracking protection).
// ALSO attach the BROWSING country to public browse reads only
// (browseCountry.js): account/admin/auth surfaces never receive it.
function setHeader(config, name, value) {
    try {
        if (typeof config.headers.set === "function") config.headers.set(name, value);
        else config.headers[name] = value;
    } catch (_) { /* noop */ }
}
function setParam(config, key, value) {
    try {
        if (config.params && typeof config.params === "object"
            && typeof config.params.set === "function" && typeof config.params.has === "function") {
            if (!config.params.has(key)) config.params.set(key, value);
            return;
        }
        if (!config.params || typeof config.params !== "object" || Array.isArray(config.params)) {
            if (config.params != null) return; // string params: leave untouched
            config.params = {};
        }
        if (config.params[key] === undefined) config.params[key] = value;
    } catch (_) { /* noop */ }
}
api.interceptors.request.use((config) => {
    try {
        if (!config || typeof config !== "object") return config;
        const startedAt = Number(config.__retryStartedAt);
        if (!Number.isFinite(startedAt) || startedAt <= 0) config.__retryStartedAt = Date.now();
        if (config.__sessionGeneration == null) config.__sessionGeneration = sessionGeneration;
        if (!config.headers || typeof config.headers !== "object") config.headers = {};
        const t = tokenStore.getAccess();
        if (t && !retryHeaderValue(config.headers, "Authorization")) {
            setHeader(config, "Authorization", `Bearer ${t}`);
        }
        let cc = null;
        try {
            const raw = typeof localStorage !== "undefined" ? localStorage.getItem("hp_country") : "";
            // Exactly the 7 marketplace countries: an unsupported
            // stored code must never reach the API as a filter.
            if (typeof raw === "string" && /^(SA|AE|KW|QA|BH|OM|EG)$/i.test(raw.trim())) {
                cc = raw.trim().toUpperCase();
            }
        } catch (_) { /* noop */ }
        // Browsing country rides PUBLIC browse surfaces only; account
        // surfaces are scoped by the account country server-side and
        // refuse a differing browsing country (409/400). See
        // browseCountry.js (one mechanism, web + mobile identical).
        applyBrowseCountry(config, cc);
        const existingLang = retryHeaderValue(config.headers, "X-Shaary-Language");
        const language = typeof existingLang === "string"
            && /^[A-Za-z]{2}(-[A-Za-z]{2})?$/.test(existingLang.trim())
            ? existingLang.trim() : preferredLanguage();
        if (existingLang !== language) setHeader(config, "X-Shaary-Language", language);
        // Phase B edge cache: language must be in the URL (the CDN
        // cache key), not only in a header Cloudflare does not key on
        // -- same law as country_code above. GETs only, never clobber.
        const method = typeof config.method === "string" ? config.method.trim().toLowerCase() : "get";
        if (method === "get") setParam(config, "lang", language);
        if (!retryHeaderValue(config.headers, "X-Shaary-Client")) {
            setHeader(config, "X-Shaary-Client", CLIENT_PLATFORM);
        }
        if (!retryHeaderValue(config.headers, "X-Shaary-Contract-Version")) {
            setHeader(config, "X-Shaary-Contract-Version", CLIENT_CONTRACT_VERSION);
        }
    } catch (_) { /* a storage/header hiccup must never kill the request */ }
    return config;
});

// Auto refresh on 401 once. Try refresh via cookie + Bearer; persist new tokens.
let refreshPromise = null;
// Every session-issuing auth surface: password, refresh, social
// callbacks (google/x/snapchat/apple POST finish), email-OTP verify,
// Telegram status completion and MFA login verify. Token capture /
// cookie-session clearing below must see all of them, not just
// login/register/refresh.
const AUTH_TOKEN_URL = /(^|\/)auth\/(login|register|refresh|oauth|callback|otp|telegram|mfa|(google|x|snapchat|apple)\/callback)(\/|$|\?)/;
const AUTH_NO_REFRESH_URL = /(^|\/)auth\/(login|register|refresh)(\/|$|\?)/;
function configUrl(config) {
    try { return typeof config?.url === "string" ? config.url : ""; } catch (_) { return ""; }
}

// ONE refresh flight for every caller (401 interceptor, chat-socket
// refreshSession): refresh ROTATES the credential, so two parallel
// POSTs spend the same cookie token twice -- the loser used to read
// as token theft server-side and revoke every session, which is how
// a live session died inside the 1h access window. Across tabs the
// Web Locks API serializes the POST where available; the waiting
// tab then refreshes with the successor cookie the winner planted.
// Two failures earn a bounded retry, because the first response
// itself repairs the jar the retry reads:
//   - 409 refresh_concurrent: another tab/socket won the rotation;
//     its Set-Cookie is in the shared jar by retry time. Up to
//     two retries: without Web Locks several tabs can chain
//     rotations, each loser re-reading the newest cookie.
//   - 400 refresh_token_required + cookie-heal: a legacy host-only
//     cookie duplicated the Domain cookie and both were refused;
//     the response cleared the host-only twin. Exactly one heal
//     retry -- a second identical 400 means no cookie survived.
function refreshFailure(err) {
    try {
        const status = err?.response?.status;
        const data = err?.response?.data;
        const code = data && typeof data === "object"
            ? (typeof data.code === "string" ? data.code
                : typeof data.detail === "string" ? data.detail : "")
            : "";
        const heal = err?.response?.headers?.["x-shaary-cookie-heal"];
        return { status, code, heal: heal === "1" || heal === 1 };
    } catch (_) {
        return { status: undefined, code: "", heal: false };
    }
}
async function postRefreshWithHealRetry(gen) {
    const post = () => {
        const rt = tokenStore.getRefresh();
        return api.post("/auth/refresh", rt ? { refresh_token: rt } : {});
    };
    let healRetried = false;
    for (let attempt = 0; ; attempt += 1) {
        try {
            return await post();
        } catch (err) {
            const { status, code, heal } = refreshFailure(err);
            const concurrent = status === 409 && code === "refresh_concurrent";
            const healable = status === 400 && !healRetried
                && (heal || code === "refresh_token_required");
            if ((!concurrent && !healable) || attempt >= 2
                || gen !== sessionGeneration) {
                throw err;
            }
            if (healable) healRetried = true;
            await new Promise((resolve) => {
                setTimeout(resolve, 350 * (attempt + 1));
            });
        }
    }
}
function withRefreshLock(fn) {
    try {
        const locks = typeof navigator !== "undefined" ? navigator.locks : null;
        if (locks && typeof locks.request === "function") {
            // A lock-acquisition failure must not kill the refresh:
            // fall back to the single-flight + 409 retry guard. But
            // once fn has started, its rejection is the refresh
            // result -- never re-run it (that would re-spend the
            // rotating credential).
            let started = false;
            return locks.request("shaary-session-refresh", () => {
                started = true;
                return fn();
            }).catch((err) => {
                if (started) throw err;
                return fn();
            });
        }
    } catch (_) { /* no lock support: single-flight + 409 retry still guard */ }
    return fn();
}
function performRefresh() {
    if (refreshPromise) return refreshPromise;
    const gen = sessionGeneration;
    const p = (async () => {
        try {
            const r = await withRefreshLock(
                () => postRefreshWithHealRetry(gen));
            if (gen !== sessionGeneration) {
                return { ok: false, authRejected: false }; // logged out meanwhile
            }
            const at = r?.data?.access_token;
            // A present-but-malformed token is a broken refresh;
            // no token at all may still mean cookie refresh.
            if (at != null && !validToken(at)) {
                return { ok: false, authRejected: false };
            }
            writeSessionHint(true);
            if (validToken(at)) {
                writeTokens({ access_token: at });
            } else {
                memoryAccess = ""; // cookie-mode: drop stale Bearer
            }
            return { ok: true, authRejected: false };
        } catch (refreshErr) {
            // Only an auth rejection ends the session; a
            // network/5xx failure must not log the user out.
            const { status } = refreshFailure(refreshErr);
            const authRejected = status === 401 || status === 403;
            if (authRejected && gen === sessionGeneration) {
                sessionGeneration += 1;
                memoryAccess = "";
                writeSessionHint(false);
                try { localStorage.removeItem(ACCESS_KEY); } catch (_) {}
                try { localStorage.removeItem(REFRESH_KEY); } catch (_) {}
            }
            return { ok: false, authRejected };
        } finally {
            if (refreshPromise === p) refreshPromise = null;
        }
    })();
    refreshPromise = p;
    return p;
}

// Social fragment/body completion: exchange the one-time refresh
// token through the same-origin API so the server plants HttpOnly
// cookies (rotation). Without this the refresh credential is
// discarded (memory-only access) and the session dies at 1h/reload.
// A 409 means a parallel exchange already planted the successor
// cookie; a 400 cookie-heal means the duplicate host-only twin was
// just retired. Either way the single-flight cookie-only refresh
// above confirms the healed jar. Returns success.
export async function plantSessionCookies(refreshToken) {
    if (!validToken(refreshToken)) return false;
    try {
        await api.post("/auth/refresh", { refresh_token: refreshToken });
        return true;
    } catch (e) {
        const { status, code, heal } = refreshFailure(e);
        if ((status === 409 && code === "refresh_concurrent")
            || (status === 400 && (heal || code === "refresh_token_required"))) {
            const { ok } = await performRefresh();
            return ok;
        }
        return false;
    }
}

api.interceptors.response.use(
    (res) => {
        // S21: public read-cache stamp from the service worker —
        // surface "last updated" instead of pretending stale is live.
        try {
            const cachedAt = res?.headers?.["x-shaary-cached-at"];
            if (cachedAt && typeof window !== "undefined") {
                window.__shaaryCachedAt = Number(cachedAt) || null;
                window.dispatchEvent(new CustomEvent("shaary:cached-data", {
                    detail: { cachedAt: window.__shaaryCachedAt },
                }));
            }
        } catch (_) {}
        try {
            // Capture tokens ONLY from auth endpoints (login, register,
            // refresh, google/oauth callback): any other response carrying
            // access_token must not overwrite the session. Skipped if
            // logout/login changed the session while in flight.
            const cfg = res?.config;
            const stamp = cfg?.__sessionGeneration;
            if (AUTH_TOKEN_URL.test(configUrl(cfg))
                && (stamp == null || stamp === sessionGeneration)) {
                const data = res?.data;
                if (data && typeof data === "object") {
                    // Cookie session (token_type "cookie", tokens
                    // stripped into HttpOnly cookies): any access
                    // token still in memory belongs to the PREVIOUS
                    // (now rotated/revoked) session -- the social
                    // fragment token after AuthCallback exchanges
                    // the refresh token, or a pre-rotation bearer.
                    // Keeping it poisons every later request: the
                    // request interceptor re-attaches it and the
                    // server prefers Authorization over the cookie,
                    // so /auth/me 401s and the user looks logged
                    // out until reload. Drop it; the cookie is the
                    // session now.
                    if (data.token_type === "cookie" && !validToken(data.access_token)) {
                        memoryAccess = "";
                        // Cookie session proven: a stale guest hint
                        // must not suppress the next 401 refresh.
                        writeSessionHint(true);
                    }
                    writeTokens({
                        access_token: data.access_token,
                        refresh_token: data.refresh_token,
                    });
                }
            }
        } catch (_) { /* never fail a good response over token storage */ }
        return res;
    },
    async (err) => {
        let original = {};
        let status;
        try {
            original = err?.config && typeof err.config === "object" ? err.config : {};
            status = err?.response?.status;
        } catch (_) { /* hostile error object */ }
        const url = configUrl(original);
        if (status === 401 && !original._retry && !AUTH_NO_REFRESH_URL.test(url)
            && readSessionHint() !== "0") {
            original._retry = true;
            const { ok } = await performRefresh();
            if (ok) {
                original.__sessionGeneration = sessionGeneration;
                // Drop the stale bearer so the request interceptor
                // attaches the refreshed token on replay.
                try {
                    if (original.headers && typeof original.headers === "object") {
                        if (typeof original.headers.delete === "function") {
                            original.headers.delete("Authorization");
                        }
                        delete original.headers.Authorization;
                        delete original.headers.authorization;
                    }
                } catch (_) {}
                return api(original);
            }
        }
        const retryDelay = planRetry(err, original);
        if (retryDelay != null) {
            const n = Number(original.__retryCount);
            original.__retryCount = (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0) + 1;
            await retrySleep(retryDelay, original.signal);
            return api(original);
        }
        return Promise.reject(err);
    }
);

// Semi-static GET cache (semiStaticCache.js): categories/countries/
// theme/banner/locations-children/catalogs are deduped in-flight,
// served from a session cache, and persisted stale-while-revalidate
// in localStorage, keyed by browsing country + language + params.
// Allowlist only; private/auth/account reads never enter it.
const rawApiGet = api.get.bind(api);
const semiStaticCache = createSemiStaticCache({
    storage: {
        get: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } },
        set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} },
        remove: (k) => { try { localStorage.removeItem(k); } catch (_) {} },
        keys: () => {
            try { return Object.keys(localStorage); } catch (_) { return []; }
        },
    },
    fetchFresh: (url, cfg) => rawApiGet(url, cfg),
});
function browsingCountryCode() {
    try {
        const raw = localStorage.getItem("hp_country");
        return typeof raw === "string"
            && /^(SA|AE|KW|QA|BH|OM|EG)$/i.test(raw.trim())
            ? raw.trim().toUpperCase() : "";
    } catch (_) { return ""; }
}
// Public-read dedupe + 30s TTL (publicReadCache.js): home/search
// rails and existence probes shared across mounts/revisits.
const publicReadCache = createPublicReadCache({
    fetchFresh: (url, cfg) => rawApiGet(url, cfg),
});
api.get = (url, config) => (isSemiStaticGet(url, config)
    ? semiStaticCache.get(url, config, browsingCountryCode(), preferredLanguage())
    : isPublicReadGet(url, config)
        ? publicReadCache.get(url, config, browsingCountryCode(),
            preferredLanguage(), sessionGeneration)
        : rawApiGet(url, config));
// A successful content mutation (post/edit/favorite/bid/login...)
// clears the public-read TTL so the user's own change is visible
// immediately; telemetry/presence/view beacons must not clear it
// (they fire constantly and change no public payload).
const CACHE_KEEP_MUTATION_RE = /(^|\/)(analytics\/events|chat\/presence|search\/(log|event|empty)|users\/me\/search-event)(\/|$|\?)|\/(view|click|open|receipts)(\?|$)/;
for (const method of ["post", "put", "patch", "delete"]) {
    const raw = api[method].bind(api);
    api[method] = async (url, ...rest) => {
        const res = await raw(url, ...rest);
        try {
            if (typeof url !== "string" || !CACHE_KEEP_MUTATION_RE.test(url)) {
                publicReadCache.clear();
            }
        } catch (_) { /* cache hygiene never fails a mutation */ }
        return res;
    };
}
export const clearPublicReadCache = () => publicReadCache.clear();
// Admin theme/banner saves and logout hygiene: drop every cached
// semi-static copy so the next read is network-fresh.
export const clearSemiStaticCache = () => semiStaticCache.clear();

// Explicit session refresh for transports that bypass the axios 401
// interceptor (chat/auction WebSockets): the access cookie lives 1h,
// so a socket that keeps failing after that must refresh the cookie
// before reconnecting instead of looping "reconnecting" forever.
// Returns true when the session is usable, false on auth rejection.
let lastRefreshAttemptAt = 0;
export async function refreshSession(force = false) {
    const now = Date.now();
    // Join an in-flight refresh instead of spending the same
    // rotating credential a second time (see performRefresh).
    if (!refreshPromise && !force && now - lastRefreshAttemptAt < 30000) {
        return null;
    }
    lastRefreshAttemptAt = now;
    const { ok, authRejected } = await performRefresh();
    return ok ? true : authRejected ? false : null;
}

let clientContractPromise = null;

// Fetches a public compatibility descriptor shared with Mobile.  It is opt-in
// so existing startup paths stay fast; callers cache the promise per session.
export const getClientContract = (options) => {
    const force = !!(options && typeof options === "object" && options.force);
    if (force) clientContractPromise = null;
    if (!clientContractPromise) {
        const p = api.get("/meta/client-contract").then(({ data }) => data).catch((error) => {
            if (clientContractPromise === p) clientContractPromise = null;
            throw error;
        });
        clientContractPromise = p;
    }
    return clientContractPromise;
};

let featureFlagsPromise = null;

// Rollout controls are public bootstrap metadata and intentionally stay lazy.
// A caller keeps the last fulfilled promise for the page session; force is only
// for an explicit admin/support refresh, not normal navigation.
export const getFeatureFlags = (options) => {
    const force = !!(options && typeof options === "object" && options.force);
    if (force) featureFlagsPromise = null;
    if (!featureFlagsPromise) {
        const p = api.get("/meta/feature-flags").then(({ data }) => data).catch((error) => {
            if (featureFlagsPromise === p) featureFlagsPromise = null;
            throw error;
        });
        featureFlagsPromise = p;
    }
    return featureFlagsPromise;
};

const DEFAULT_API_ERROR = "حدث خطأ. يرجى المحاولة مرة أخرى."; // i18n-allow: last-resort fallback when server sends no message
function cleanDetailText(s) {
    return s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "")
        .slice(0, 512);
}
function normalizeApiDetail(value, depth = 0, seen = new Set()) {
    try {
        if (value == null || depth > 3) return "";
        if (typeof value === "string") return cleanDetailText(value);
        if (typeof value === "number" || typeof value === "boolean") return String(value);
        if (typeof value === "object") {
            if (seen.has(value)) return "";
            seen.add(value);
            if (Array.isArray(value)) {
                return value.slice(0, 8)
                    .map((v) => normalizeApiDetail(v, depth + 1, seen))
                    .filter(Boolean).join(" • ").slice(0, 512);
            }
            if (typeof value.msg === "string") return cleanDetailText(value.msg);
            if (typeof value.message === "string") return cleanDetailText(value.message);
        }
    } catch (_) { /* hostile detail object */ }
    return "";
}
// Server Arabic errors speak the selected country's dialect too
// (EG موبايل/دلوقتي, Gulf جوال/الحين); non-Arabic text is untouched. [i18n-allow: dialect example in comment]
function _dialectError(text) {
    try {
        if (!/[\u0600-\u06FF]/.test(text)) return text;
        const raw = localStorage.getItem("hp_country");
        const code = typeof raw === "string" ? raw.trim().toUpperCase() : "";
        return dialectize(text, /^[A-Z]{2}$/.test(code) ? code : "");
    } catch (_) { return text; }
}
export const formatApiError = (detail) => {
    const text = normalizeApiDetail(detail).trim();
    if (!text) return DEFAULT_API_ERROR;
    // S10: a bare snake_case server code is never user copy. Known
    // codes become their Arabic message; unknown codes fail closed
    // to the generic message instead of leaking raw English.
    if (/^[a-z][a-z0-9_]{0,63}$/.test(text)) {
        return _dialectError(AUTH_ERROR_KEYS[text] || DEFAULT_API_ERROR);
    }
    return _dialectError(text);
};

export default api;
