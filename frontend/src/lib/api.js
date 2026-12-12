import axios from "axios";

// Backend URL resolution order:
//   1. Runtime override (window.__APP_CONFIG__.BACKEND_URL) — set by
//      /public/config.js so ops can change the host WITHOUT rebuilding.
//   2. Build-time REACT_APP_BACKEND_URL (default).
// Allows the same bundle to point at staging vs production by swapping one
// static file on the host (CDN cache-busted via ?v=timestamp).
const runtimeConfig = typeof window !== "undefined" && window.__APP_CONFIG__ && typeof window.__APP_CONFIG__ === "object" ? window.__APP_CONFIG__ : {};
const configuredBackend = runtimeConfig.BACKEND_URL || process.env.REACT_APP_BACKEND_URL || "";
const BACKEND_URL = String(configuredBackend).trim().replace(/\/+$/, "");
// Accept either https://host or https://host/api; empty means same-origin /api.
export const API_BASE = BACKEND_URL ? (BACKEND_URL.endsWith("/api") ? BACKEND_URL : `${BACKEND_URL}/api`) : "/api";

// Surface in console so misconfig is obvious during smoke-test.
if (typeof window !== "undefined") {
    // eslint-disable-next-line no-console
    console.info("[api] API_BASE =", API_BASE);
}

const ACCESS_KEY = "hp_access";
const REFRESH_KEY = "hp_refresh";
export const CLIENT_CONTRACT_VERSION = "2026.08.19.1";
export const CLIENT_PLATFORM = "web";

const preferredLanguage = () => {
    try {
        const value = String(localStorage.getItem("hp_lang") || "").toLowerCase();
        return ["ar", "en", "ur", "hi", "bn", "fr"].includes(value) ? value : "ar";
    } catch (_) {
        return "ar";
    }
};

export const tokenStore = {
    getAccess: () => {
        try { return localStorage.getItem(ACCESS_KEY) || ""; } catch (_) { return ""; }
    },
    getRefresh: () => {
        try { return localStorage.getItem(REFRESH_KEY) || ""; } catch (_) { return ""; }
    },
    save: ({ access_token, refresh_token } = {}) => {
        try {
            if (access_token) localStorage.setItem(ACCESS_KEY, access_token);
            if (refresh_token) localStorage.setItem(REFRESH_KEY, refresh_token);
        } catch (_) {}
    },
    clear: () => {
        try {
            localStorage.removeItem(ACCESS_KEY);
            localStorage.removeItem(REFRESH_KEY);
        } catch (_) {}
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
//     e.g. draft publish, boost, wallet/coins, admin broadcast.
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
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === lower) return headers[key];
    }
    return undefined;
}

function hasIdempotencyKey(config) {
    const header = retryHeaderValue(config.headers, "Idempotency-Key");
    if (header != null && String(header).trim() !== "") return true;
    let data = config.data;
    if (typeof data === "string") {
        try { data = JSON.parse(data); } catch (_) { return false; }
    }
    if (data && typeof data === "object") {
        if (typeof data.get === "function") {
            try {
                const v = data.get("idempotency_key");
                if (v != null && String(v).trim() !== "") return true;
            } catch (_) { /* not form-like; fall through */ }
        }
        const v = data.idempotency_key;
        if (v != null && String(v).trim() !== "") return true;
    }
    return false;
}

export function isRetryableRequest(config) {
    if (!config) return false;
    const method = String(config.method || "get").toLowerCase();
    if (method === "get") return true;
    return hasIdempotencyKey(config);
}

function parseRetryAfterMs(headers, now) {
    const raw = retryHeaderValue(headers, "Retry-After");
    if (raw == null || String(raw).trim() === "") return null;
    const seconds = Number(raw);
    if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : null;
    const when = Date.parse(String(raw));
    if (Number.isFinite(when)) return Math.max(0, when - now);
    return null;
}

function isCanceledError(err, config) {
    if (config?.signal?.aborted) return true;
    return err?.code === "ERR_CANCELED" || err?.name === "CanceledError" || err?.name === "AbortError";
}

// Returns the delay (ms) before the next attempt, or null to surface the
// error. Pure given (err, config, now, random) so it is unit-testable;
// retry state lives on the config (__retryCount, __retryStartedAt).
export function planRetry(err, config, { now = Date.now(), random = Math.random } = {}) {
    if (!config || config.retry === false) return null;
    if (isCanceledError(err, config)) return null;
    if (!isRetryableRequest(config)) return null;
    const attempt = config.__retryCount || 0;
    if (attempt >= RETRY_POLICY.maxRetries) return null;

    const status = err?.response?.status;
    if (status != null) {
        if (!RETRY_POLICY.retryableStatuses.includes(status)) return null;
    } else if (!err?.request && !["ERR_NETWORK", "ECONNABORTED", "ETIMEDOUT", "ECONNRESET"].includes(err?.code)) {
        return null; // setup/programming error: replaying cannot help
    }

    const elapsedMs = config.__retryStartedAt != null ? Math.max(0, now - config.__retryStartedAt) : 0;
    let delayMs;
    const retryAfterMs = status === 429 || status === 503
        ? parseRetryAfterMs(err.response.headers, now)
        : null;
    if (retryAfterMs != null) {
        delayMs = retryAfterMs + Math.floor(random() * RETRY_POLICY.retryAfterJitterMs);
    } else {
        const cap = Math.min(RETRY_POLICY.maxDelayMs, RETRY_POLICY.baseDelayMs * 2 ** attempt);
        delayMs = cap / 2 + random() * (cap / 2); // equal jitter
    }
    if (elapsedMs + delayMs > RETRY_POLICY.totalBudgetMs) return null;
    return delayMs;
}

export function retrySleep(delayMs, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            const e = new Error("canceled");
            e.name = "CanceledError";
            e.code = "ERR_CANCELED";
            reject(e);
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            const e = new Error("canceled");
            e.name = "CanceledError";
            e.code = "ERR_CANCELED";
            reject(e);
        };
        const timer = setTimeout(() => {
            if (signal?.removeEventListener) signal.removeEventListener("abort", onAbort);
            resolve();
        }, delayMs);
        if (signal?.addEventListener) signal.addEventListener("abort", onAbort, { once: true });
    });
}
// --- retry-budget:end ---

// Attach Bearer token to every request as a fallback for browsers that block
// third-party cookies (Safari ITP, iOS, Brave, strict tracking protection).
// ALSO attach the user's selected country as a query parameter so the backend
// can apply STRICT country isolation across all reads (listings, stories,
// auctions, search) without each component having to remember to send it.
api.interceptors.request.use((config) => {
    if (config.__retryStartedAt == null) config.__retryStartedAt = Date.now();
    const t = tokenStore.getAccess();
    if (t) {
        config.headers = config.headers || {};
        if (!config.headers.Authorization) config.headers.Authorization = `Bearer ${t}`;
    }
    try {
        const cc = (typeof localStorage !== "undefined" && localStorage.getItem("hp_country")) || "";
        if (cc) {
            config.params = config.params || {};
            // Don't clobber explicit overrides from callers.
            if (config.params.country_code === undefined && config.params.country === undefined) {
                config.params.country_code = cc;
            }
        }
    } catch (_) { /* noop */ }
    config.headers = config.headers || {};
    if (!config.headers["X-Haraj-Language"]) config.headers["X-Haraj-Language"] = preferredLanguage();
    // Phase B edge cache: language must be in the URL (the CDN
    // cache key), not only in a header Cloudflare does not key on
    // -- same law as country_code above. GETs only, never clobber.
    if (!config.method || String(config.method).toLowerCase() === "get") {
        config.params = config.params || {};
        if (config.params.lang === undefined) config.params.lang = config.headers["X-Haraj-Language"];
    }
    if (!config.headers["X-Haraj-Client"]) config.headers["X-Haraj-Client"] = CLIENT_PLATFORM;
    if (!config.headers["X-Haraj-Contract-Version"]) config.headers["X-Haraj-Contract-Version"] = CLIENT_CONTRACT_VERSION;
    return config;
});

// Auto refresh on 401 once. Try refresh via cookie + Bearer; persist new tokens.
let isRefreshing = false;
let refreshPromise = null;
api.interceptors.response.use(
    (res) => {
        // Opportunistically capture tokens from any response body (login, register, refresh, google callback redirect, etc.)
        const data = res?.data;
        if (data && typeof data === "object" && (data.access_token || data.refresh_token)) {
            tokenStore.save({ access_token: data.access_token, refresh_token: data.refresh_token });
        }
        return res;
    },
    async (err) => {
        const original = err.config;
        const status = err.response?.status;
        const url = original?.url || "";

        if (status === 401 && !original._retry && !url.includes("/auth/login") && !url.includes("/auth/register") && !url.includes("/auth/refresh")) {
            original._retry = true;
            if (!refreshPromise) {
                isRefreshing = true;
                refreshPromise = (async () => {
                    try {
                        const rt = tokenStore.getRefresh();
                        const body = rt ? { refresh_token: rt } : {};
                        const r = await api.post("/auth/refresh", body);
                        const at = r?.data?.access_token;
                        if (at) tokenStore.save({ access_token: at });
                        return true;
                    } catch (e) {
                        tokenStore.clear();
                        return false;
                    } finally {
                        isRefreshing = false;
                        refreshPromise = null;
                    }
                })();
            }
            const ok = await refreshPromise;
            if (ok) return api(original);
        }
        const retryDelay = planRetry(err, original);
        if (retryDelay != null) {
            original.__retryCount = (original.__retryCount || 0) + 1;
            await retrySleep(retryDelay, original.signal);
            return api(original);
        }
        return Promise.reject(err);
    }
);

let clientContractPromise = null;

// Fetches a public compatibility descriptor shared with Mobile.  It is opt-in
// so existing startup paths stay fast; callers cache the promise per session.
export const getClientContract = ({ force = false } = {}) => {
    if (force) clientContractPromise = null;
    if (!clientContractPromise) {
        clientContractPromise = api.get("/meta/client-contract").then(({ data }) => data).catch((error) => {
            clientContractPromise = null;
            throw error;
        });
    }
    return clientContractPromise;
};

let featureFlagsPromise = null;

// Rollout controls are public bootstrap metadata and intentionally stay lazy.
// A caller keeps the last fulfilled promise for the page session; force is only
// for an explicit admin/support refresh, not normal navigation.
export const getFeatureFlags = ({ force = false } = {}) => {
    if (force) featureFlagsPromise = null;
    if (!featureFlagsPromise) {
        featureFlagsPromise = api.get("/meta/feature-flags").then(({ data }) => data).catch((error) => {
            featureFlagsPromise = null;
            throw error;
        });
    }
    return featureFlagsPromise;
};

export const formatApiError = (detail) => {
    if (detail == null) return "حدث خطأ. يرجى المحاولة مرة أخرى.";
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail))
        return detail.map((e) => (e && typeof e.msg === "string" ? e.msg : JSON.stringify(e))).filter(Boolean).join(" • ");
    if (detail && typeof detail.msg === "string") return detail.msg;
    return String(detail);
};

export default api;
