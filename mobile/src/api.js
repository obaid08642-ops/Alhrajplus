import axios from "axios";
import Constants from "expo-constants";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { tr } from "./I18nContext";
import { arabicErrorKey } from "./accountJourney";
import { applyBrowseCountry } from "./browseCountry";
import { createSemiStaticCache, isSemiStaticGet } from "./semiStaticCache";
import { createPublicReadCache, isPublicReadGet } from "./publicReadCache";

function validBackendUrl(raw) {
    try {
        const u = new URL(String(raw || "").trim());
        const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
        if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
        // Retired pre-Shaary backend (Render). The e2e-mobile workflow
        // still falls back to it when E2E_BACKEND_URL is unset, which
        // silently pointed CI builds at the old database while the
        // phone-listing resolver queried api.shaary.net -- reject it
        // here so every candidate falls through to api.shaary.net.
        if (u.hostname === "onrender.com" || u.hostname.endsWith(".onrender.com")) return null;
        return u.origin + u.pathname.replace(/\/+$/, "");
    } catch (_) { return null; }
}
function backendCandidate(read) {
    try { return validBackendUrl(read()); } catch (_) { return null; }
}
const BACKEND_URL =
    backendCandidate(() => process.env.EXPO_PUBLIC_BACKEND_URL) ||
    backendCandidate(() => Constants.expoConfig?.extra?.backendUrl) ||
    backendCandidate(() => Constants.manifest?.extra?.backendUrl) ||
    "https://api.shaary.net";

const api = axios.create({
    baseURL: `${BACKEND_URL}/api`,
    timeout: 20000,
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

const TOKEN_KEY = "hp_access_token";
const REFRESH_KEY = "hp_refresh_token";
const LANGUAGE_KEY = "hp_lang";
export const CLIENT_CONTRACT_VERSION = "2026.08.19.1";
export const CLIENT_PLATFORM = "mobile";
const SUPPORTED_LANGUAGES = new Set(["ar", "en", "ur", "hi", "bn", "fr"]);

// Secure-first storage: keychain on iOS, EncryptedSharedPreferences on Android.
// Fall back to AsyncStorage when SecureStore isn't available (web / older sims).
function validToken(v) {
    return typeof v === "string" && v.length >= 1 && v.length <= 8192
        && !/[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/.test(v);
}
let sessionGeneration = 0;
async function getStored(key) {
    try {
        if (SecureStore.isAvailableAsync && await SecureStore.isAvailableAsync()) {
            const v = await SecureStore.getItemAsync(key);
            if (validToken(v)) return v;
        }
    } catch (_) {}
    try {
        const v = await AsyncStorage.getItem(key);
        return validToken(v) ? v : null;
    } catch (_) {
        return null;
    }
}
async function setStored(key, value) {
    if (!validToken(value)) return false;
    let secureOk = false;
    try {
        if (SecureStore.isAvailableAsync && await SecureStore.isAvailableAsync()) {
            await SecureStore.setItemAsync(key, value);
            secureOk = true;
        }
    } catch (_) {}
    if (secureOk) {
        // Never keep a plaintext AsyncStorage copy next to the keychain one.
        try { await AsyncStorage.removeItem(key); } catch (_) {}
        return true;
    }
    try {
        await AsyncStorage.setItem(key, value);
        return true;
    } catch (_) { return false; }
}
async function delStored(key) {
    try {
        if (SecureStore.isAvailableAsync && await SecureStore.isAvailableAsync()) {
            await SecureStore.deleteItemAsync(key);
        }
    } catch (_) {}
    try {
        await AsyncStorage.removeItem(key);
    } catch (_) {}
}

// Attach bearer token + selected country on every request. The country query
// param enforces STRICT country isolation across all reads (listings, stories,
// auctions, search) without each screen having to remember to send it.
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
api.interceptors.request.use(async (config) => {
    try {
        if (!config || typeof config !== "object") return config;
        if (config.__retryStartedAt == null) config.__retryStartedAt = Date.now();
        if (config.__sessionGeneration == null) config.__sessionGeneration = sessionGeneration;
        config.headers = config.headers || {};
        const token = await getStored(TOKEN_KEY);
        if (token && !retryHeaderValue(config.headers, "Authorization")) {
            config.headers.Authorization = `Bearer ${token}`;
        }
        const ccRaw = await AsyncStorage.getItem("hp_country");
        const cc = typeof ccRaw === "string" && /^(SA|AE|KW|QA|BH|OM|EG)$/i.test(ccRaw.trim())
            ? ccRaw.trim().toUpperCase() : null;
        // Browsing country rides PUBLIC browse surfaces only; account
        // surfaces are scoped by the account country server-side and
        // refuse a differing browsing country (409/400). See
        // browseCountry.js (one mechanism, web + mobile identical).
        applyBrowseCountry(config, cc);
        const langRaw = await AsyncStorage.getItem(LANGUAGE_KEY);
        const language = (typeof langRaw === "string" ? langRaw : "ar")
            .trim().toLowerCase().split(/[-_]/)[0];
        if (!config.headers["X-Shaary-Language"]) config.headers["X-Shaary-Language"] = SUPPORTED_LANGUAGES.has(language) ? language : "ar";
        // Phase B edge cache: language in the URL (CDN cache key),
        // not only in a header -- same law as country_code. GETs
        // only, never clobber an explicit lang.
        const method = typeof config.method === "string" ? config.method.trim().toLowerCase() : "get";
        if (method === "get") setParam(config, "lang", config.headers["X-Shaary-Language"]);
        if (!config.headers["X-Shaary-Client"]) config.headers["X-Shaary-Client"] = CLIENT_PLATFORM;
        if (!config.headers["X-Shaary-Contract-Version"]) config.headers["X-Shaary-Contract-Version"] = CLIENT_CONTRACT_VERSION;
    } catch (_) { /* a storage/header hiccup must never kill the request */ }
    return config;
});

// Auto-refresh on 401 (once). Mobile mirrors web logic so the user stays
// logged in indefinitely as long as the 30-day refresh token is valid.
let refreshPromise = null;
const AUTH_TOKEN_URL = /(^|\/)auth\/(login|register|refresh|oauth|google|apple|snapchat|x)(\/|$|\?)/;
function configUrl(config) {
    try { return typeof config?.url === "string" ? config.url : ""; } catch (_) { return ""; }
}
api.interceptors.response.use(
    async (res) => {
        try {
            // Save tokens ONLY from auth endpoints: any other response
            // carrying access_token must not overwrite the session.
            // Awaited so the next request never races the write, and
            // skipped if logout/login changed the session meanwhile.
            const cfg = res?.config;
            const stamp = cfg?.__sessionGeneration;
            if (AUTH_TOKEN_URL.test(configUrl(cfg))
                && (stamp == null || stamp === sessionGeneration)) {
                const d = res?.data;
                if (d && typeof d === "object") {
                    // Refresh first: a crash between the two writes
                    // must leave (old access + new refresh), which
                    // refreshes cleanly, never (new access + spent
                    // refresh), whose replay revokes every session.
                    if (validToken(d.refresh_token)) await setStored(REFRESH_KEY, d.refresh_token);
                    if (validToken(d.access_token)) await setStored(TOKEN_KEY, d.access_token);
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
        if (status === 401 && !original._retry && !AUTH_TOKEN_URL.test(url)
            && !/(^|\/)account\/ban-appeal(\/|$|\?)/.test(url)) {
            original._retry = true;
            if (!refreshPromise) {
                const gen = sessionGeneration;
                const p = (async () => {
                    try {
                        let r = null;
                        for (let attempt = 0; attempt < 3; attempt += 1) {
                            const rt = await getStored(REFRESH_KEY);
                            try {
                                r = await api.post("/auth/refresh", rt ? { refresh_token: rt } : {});
                                break;
                            } catch (e) {
                                // Concurrent rotation (parallel surface
                                // spent the same refresh): re-read the
                                // store -- the winner may have saved
                                // the successor -- and retry on it
                                // instead of treating it as theft.
                                if (e?.response?.status === 409
                                    && e?.response?.data?.code === "refresh_concurrent"
                                    && attempt < 2) {
                                    await new Promise((resolve) => {
                                        setTimeout(resolve, 400 * (attempt + 1));
                                    });
                                    continue;
                                }
                                throw e;
                            }
                        }
                        if (gen !== sessionGeneration) return false; // logged out meanwhile
                        const at = r?.data?.access_token;
                        if (!validToken(at)) return false;
                        const rotated = r?.data?.refresh_token;
                        if (validToken(rotated)) await setStored(REFRESH_KEY, rotated);
                        await setStored(TOKEN_KEY, at);
                        return true;
                    } catch (refreshErr) {
                        // Only an auth rejection ends the session; a
                        // network/5xx failure must not log the user out.
                        const rs = refreshErr?.response?.status;
                        if ((rs === 401 || rs === 403) && gen === sessionGeneration) {
                            await delStored(TOKEN_KEY);
                            await delStored(REFRESH_KEY);
                        }
                        return false;
                    } finally {
                        if (refreshPromise === p) refreshPromise = null;
                    }
                })();
                refreshPromise = p;
            }
            const ok = await refreshPromise;
            if (ok) {
                original.__sessionGeneration = sessionGeneration;
                // Drop the stale bearer so the request interceptor
                // attaches the refreshed token.
                try {
                    if (original.headers && typeof original.headers === "object") {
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
// in AsyncStorage, keyed by browsing country + language + params.
// Allowlist only; private/auth/account reads never enter it.
const rawApiGet = api.get.bind(api);
const semiStaticCache = createSemiStaticCache({
    storage: {
        get: (k) => AsyncStorage.getItem(k).catch(() => null),
        set: (k, v) => AsyncStorage.setItem(k, v).catch(() => {}),
        remove: (k) => AsyncStorage.removeItem(k).catch(() => {}),
        keys: () => AsyncStorage.getAllKeys().catch(() => []),
    },
    fetchFresh: (url, cfg) => rawApiGet(url, cfg),
});
// /auth/me in-flight dedupe: AuthContext and CountryContext both
// restore the session at cold start; parallel callers share one
// request. In-flight only (never cached), keyed by session
// generation so a login/logout can never join a stale flight.
let authMeInFlight = null;
// Public-read dedupe + 30s TTL (publicReadCache.js, web parity).
const publicReadCache = createPublicReadCache({
    fetchFresh: (url, cfg) => rawApiGet(url, cfg),
});
api.get = async (url, config) => {
    if (isSemiStaticGet(url, config) || isPublicReadGet(url, config)) {
        let cc = "";
        let lang = "ar";
        try {
            const pairs = await AsyncStorage.multiGet(["hp_country", LANGUAGE_KEY]);
            const rawCc = pairs?.[0]?.[1];
            if (typeof rawCc === "string"
                && /^(SA|AE|KW|QA|BH|OM|EG)$/i.test(rawCc.trim())) {
                cc = rawCc.trim().toUpperCase();
            }
            const rawLang = pairs?.[1]?.[1];
            if (typeof rawLang === "string" && rawLang.trim()) {
                lang = rawLang.trim().toLowerCase().split(/[-_]/)[0];
            }
        } catch (_) { /* key falls back to params-only */ }
        return isSemiStaticGet(url, config)
            ? semiStaticCache.get(url, config, cc, lang)
            : publicReadCache.get(url, config, cc, lang, sessionGeneration);
    }
    if (url === "/auth/me" && !(config && typeof config === "object"
        && (config.params || config.signal))) {
        if (authMeInFlight && authMeInFlight.gen === sessionGeneration) {
            return authMeInFlight.promise;
        }
        const gen = sessionGeneration;
        const promise = rawApiGet(url, config).finally(() => {
            if (authMeInFlight && authMeInFlight.promise === promise) {
                authMeInFlight = null;
            }
        });
        authMeInFlight = { gen, promise };
        return promise;
    }
    return rawApiGet(url, config);
};
// Admin theme/banner saves and logout hygiene: drop every cached
// semi-static copy so the next read is network-fresh.
export const clearSemiStaticCache = () => semiStaticCache.clear();
// Successful content mutations clear the public-read TTL (own
// post/edit/favorite visible immediately); telemetry/presence/view
// beacons keep it. Web parity: frontend/src/lib/api.js.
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

const BAN_APPEAL_TOKEN_KEY = "shaary_ban_appeal_token";
export async function saveBanAppealToken(token) {
    if (!validToken(token)) return false;
    return setStored(BAN_APPEAL_TOKEN_KEY, token);
}
export async function getBanAppealToken() {
    return getStored(BAN_APPEAL_TOKEN_KEY);
}
export async function clearBanAppealToken() {
    await delStored(BAN_APPEAL_TOKEN_KEY);
}
export async function saveToken(token, refreshToken) {
    if (!validToken(token)) return;
    sessionGeneration += 1;
    // Refresh first (crash-ordering, see interceptor) and never keep
    // a previous session's refresh token when this login issued
    // none: replaying that spent credential at access expiry would
    // revoke every session. A failed write is an honest login
    // failure, not a session that silently dies in an hour.
    if (validToken(refreshToken)) {
        if (!await setStored(REFRESH_KEY, refreshToken)) {
            throw new Error("session_storage_failed");
        }
    } else {
        await delStored(REFRESH_KEY);
    }
    if (!await setStored(TOKEN_KEY, token)) {
        throw new Error("session_storage_failed");
    }
}
export async function clearToken() {
    sessionGeneration += 1;
    await delStored(TOKEN_KEY);
    await delStored(REFRESH_KEY);
}
// True when any session credential is stored. Lets cold start skip the
// /auth/me round-trip for guests: Navigation gates the whole UI on auth
// loading, and a guest call against a sleeping backend (401 -> refresh
// attempt -> second request) held the splash spinner past Maestro's
// home wait in e2e runs 49077702640 / 49100590264.
export async function hasStoredSession() {
    try {
        if (await getStored(TOKEN_KEY)) return true;
        return !!(await getStored(REFRESH_KEY));
    } catch (_) {
        return false;
    }
}

// D1: keep the server profile language (notification/email language) in sync
// with the language picked on this device. Fire-and-forget: a failed sync
// must never block a language pick or a login, and it is a no-op when logged
// out (no stored token) so guests never trigger an auth error.
let languageSyncChain = Promise.resolve();
export function syncProfileLanguage(language) {
    const lang = (typeof language === "string" ? language : "")
        .trim().toLowerCase().split(/[-_]/)[0];
    if (!SUPPORTED_LANGUAGES.has(lang)) return Promise.resolve(false);
    const run = async () => {
        try {
            const token = await getStored(TOKEN_KEY);
            if (!token) return false;
            await api.put("/users/me", { language: lang });
            return true;
        } catch (_) {
            return false;
        }
    };
    // Serialised: rapid picks land on the server in pick order.
    const result = languageSyncChain.then(run, run);
    languageSyncChain = result.then(() => {}, () => {});
    return result;
}

let clientContractPromise = null;

// Uses the same public compatibility descriptor as Web.  The request is lazy
// and cached so it does not add work to cold app startup.
export function getClientContract(options) {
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
}

let featureFlagsPromise = null;

export function getFeatureFlags(options) {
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
}

function cleanDetailText(s) {
    return s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "")
        .slice(0, 512);
}
function normalizeApiDetail(value, depth = 0, seen = new Set()) {
    try {
        if (!value || depth > 3) return "";
        if (typeof value === "string") return cleanDetailText(value);
        if (typeof value === "object") {
            if (seen.has(value)) return "";
            seen.add(value);
            if (Array.isArray(value)) {
                return value.slice(0, 8)
                    .map((v) => normalizeApiDetail(v, depth + 1, seen))
                    .filter(Boolean).join(" • ").slice(0, 512);
            }
            if (typeof value.msg === "string") return cleanDetailText(value.msg);
        }
    } catch (_) { /* hostile detail object */ }
    return "";
}

function safeRetryAfter(headers) {
    const raw = retryHeaderValue(headers, "Retry-After");
    if (typeof raw !== "string" && typeof raw !== "number") return null;
    const text = String(raw).trim();
    if (!/^\d+(\.\d+)?$/.test(text)) return null;
    const seconds = Number(text);
    return seconds <= 86400 ? seconds : null;
}
function safeRead(obj, key) {
    try { return obj?.[key]; } catch (_) { return undefined; }
}

/**
 * Normalizes transport failures for native screens. Shaary has no
 * payments at all: a 402 from any service is an unavailable action,
 * never a checkout, provider offer or authorization prompt.
 */
export function getApiErrorContract(err) {
    const response = safeRead(err, "response");
    const rawStatus = Number(safeRead(response, "status"));
    const status = Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
        ? rawStatus : null;
    const headers = safeRead(response, "headers") || {};
    const body = safeRead(response, "data");
    const detail = normalizeApiDetail(
        safeRead(body, "detail") ?? safeRead(body, "message")
        ?? safeRead(err, "message") ?? (typeof err === "string" ? err : ""));
    const rawChallenge = retryHeaderValue(headers, "WWW-Authenticate");
    const challenge = typeof rawChallenge === "string"
        ? rawChallenge.slice(0, 256).toLowerCase() : "";

    let kind = "request_failed";
    if (!response) kind = "network_unavailable";
    else if (status === 401 || (status === 403 && challenge.includes("bearer"))) kind = "authentication_required";
    else if (status === 402) kind = "payment_required";
    else if (status === 403) kind = "authorization_denied";
    else if (status === 422) kind = "validation_failed";
    else if (status === 429) kind = "rate_limited";
    else if (status === 503) kind = "service_busy";
    else if (status >= 500) kind = "service_unavailable";

    return {
        kind,
        status,
        detail,
        retryAfterSeconds: safeRetryAfter(headers),
        retryable: kind === "network_unavailable" || kind === "rate_limited" || kind === "service_unavailable" || kind === "service_busy",
        requiresSignIn: kind === "authentication_required",
        // State marker only: no payment URL, amount, token or provider
        // is ever exposed, because no payment flow exists to open.
        paymentRequired: kind === "payment_required",
    };
}

export function formatApiError(err) {
    const contract = getApiErrorContract(err);
    if (contract.paymentRequired) return tr("هذه العملية غير متاحة — كل ميزات شاري مجانية ولا توجد مدفوعات داخل المنصة.");
    // S10 (U-119): errors are always translated. The server code wins,
    // Arabic server detail passes through, raw English/snake_case
    // detail never reaches the user.
    const body = safeRead(safeRead(err, "response"), "data");
    const code = safeRead(body, "code");
    const localMessage = typeof err === "string" ? err : safeRead(err, "message");
    return tr(arabicErrorKey({
        code: typeof code === "string" ? code : "",
        detail: contract.detail || (typeof localMessage === "string" ? localMessage : ""),
        kind: contract.kind,
    }));
}

export { BACKEND_URL };
export default api;
