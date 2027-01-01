// Shared semi-static client cache (web + mobile identical copy:
// frontend/src/lib/semiStaticCache.js, mobile/src/semiStaticCache.js).
//
// D1 rows_read budget (2027-01-01): categories / countries / theme /
// banner / locations-children were refetched on every mount and every
// reload on both platforms (31 category callsites). These payloads
// change rarely and are identical for every visitor of a country+lang,
// so they are cached here with an explicit allowlist only:
//
//   meta/* (named routes), locations children/get/path, site/banner
//
// Never cached: anything private/auth/account/admin, any request
// carrying an explicit Authorization header, any non-GET. Callers can
// opt out per request with `semiStatic: false`, or force a network
// refresh (still updating the cache) with `semiStatic: "refresh"`.
//
// Layers: in-flight dedupe (parallel mounts share one request) +
// in-memory session cache + persisted stale-while-revalidate
// (localStorage web / AsyncStorage mobile, injected by api.js).
// Fresh (< soft TTL): no network at all. Stale but usable (< hard
// TTL): served immediately, one background revalidation. Expired:
// network first, stale copy only as an offline/429/5xx fallback.
// Underlying fetches run with retry:false; a 429/503 Retry-After is
// honoured as a per-key revalidation cooldown instead of retrying
// into the rate limit.

const ALLOWLIST = [
    /^\/meta\/(categories|countries|theme|feature-flags|client-contract|taxonomy-legacy-map|lifecycle|car-models|car-trims|phone-models|phone-variants)$/,
    /^\/meta\/catalog\/[A-Za-z0-9_-]{1,64}$/,
    /^\/locations\/(children|get\/[^/]{1,128}|path\/[^/]{1,128})$/,
    /^\/site\/banner$/,
];

const MIN = 60 * 1000;
// [softMs, hardMs] per family. Theme/banner/flags are admin-flipped
// surfaces: short soft TTL so a flip propagates within minutes, and
// the admin save path clears the cache explicitly.
function ttlFor(path) {
    if (path === "/meta/theme" || path === "/site/banner"
        || path === "/meta/feature-flags") return [5 * MIN, 60 * MIN];
    if (path.startsWith("/locations/")) return [60 * MIN, 7 * 24 * 60 * MIN];
    return [15 * MIN, 24 * 60 * MIN];
}

export const SEMI_STATIC_STORAGE_PREFIX = "hp_semi_static_v1:";
const MAX_PERSIST_CHARS = 1000000;
const MAX_PERSIST_ENTRIES = 48;
const MAX_MEMORY_ENTRIES = 96;

// Normalised api-relative path for an allowlisted semi-static GET,
// or null. Absolute URLs and a leading /api are tolerated; query
// strings are handled by the caller (params merge into the key).
export function semiStaticPath(url) {
    try {
        if (typeof url !== "string" || !url) return null;
        let path = url.split(/[?#]/)[0];
        const scheme = path.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)?$/i);
        if (scheme) path = scheme[1] || "/";
        if (path === "/api") return null;
        if (path.startsWith("/api/")) path = path.slice(4);
        if (!path.startsWith("/")) path = `/${path}`;
        path = path.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
        return ALLOWLIST.some((re) => re.test(path)) ? path : null;
    } catch (_) {
        return null;
    }
}

function headerValue(headers, name) {
    try {
        if (!headers || typeof headers !== "object") return undefined;
        if (typeof headers.get === "function") {
            const v = headers.get(name);
            if (v != null) return v;
        }
        const lower = name.toLowerCase();
        for (const key of Object.keys(headers)) {
            if (key.toLowerCase() === lower) return headers[key];
        }
    } catch (_) { /* hostile headers */ }
    return undefined;
}

// True when this GET may use the cache. Fail closed on anything odd.
export function isSemiStaticGet(url, config) {
    try {
        if (!semiStaticPath(url)) return false;
        const cfg = config && typeof config === "object" ? config : {};
        if (cfg.semiStatic === false) return false;
        if (cfg.cache === "no-store" || cfg.cache === "no-cache") return false;
        // A caller-pinned credential means a non-public variant.
        if (headerValue(cfg.headers, "Authorization")) return false;
        return true;
    } catch (_) {
        return false;
    }
}

function paramEntries(url, config) {
    const out = new Map();
    try {
        const q = typeof url === "string" && url.includes("?")
            ? url.split("?")[1].split("#")[0] : "";
        if (q) {
            for (const [k, v] of new URLSearchParams(q)) out.set(k, v);
        }
    } catch (_) { /* malformed query: params below still key */ }
    try {
        const params = config && typeof config === "object" ? config.params : null;
        if (params && typeof params === "object") {
            if (typeof params.forEach === "function"
                && typeof params.get === "function") {
                params.forEach((v, k) => out.set(String(k), v));
            } else if (!Array.isArray(params)) {
                for (const k of Object.keys(params)) out.set(k, params[k]);
            }
        }
    } catch (_) { /* hostile params */ }
    return out;
}

// Cache key: path + every param (sorted, empties dropped) + the
// browsing country/lang the interceptor would attach, so a country
// or language switch can never serve the previous market's payload
// (strict country isolation) even when the callsite pinned neither.
export function semiStaticKey(url, config, country, lang) {
    const path = semiStaticPath(url);
    if (!path) return null;
    const entries = [...paramEntries(url, config).entries()]
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)])
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const cc = typeof country === "string" && /^[A-Za-z]{2}$/.test(country.trim())
        ? country.trim().toUpperCase() : "";
    const lg = typeof lang === "string" && /^[A-Za-z]{2}(-[A-Za-z]{2})?$/.test(lang.trim())
        ? lang.trim().toLowerCase() : "";
    return [path, `cc=${cc}`, `lang=${lg}`,
        ...entries.map(([k, v]) => `${k}=${v}`)].join("|");
}

export function retryAfterMs(headers, now) {
    try {
        const raw = headerValue(headers, "Retry-After");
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
    } catch (_) { /* fall through */ }
    return null;
}

function abortError() {
    const e = new Error("canceled");
    e.name = "CanceledError";
    e.code = "ERR_CANCELED";
    return e;
}

// One caller's abort must not cancel the shared fetch for the other
// mounts waiting on it: race the shared promise against the signal.
function withCallerSignal(promise, signal) {
    if (!signal || typeof signal !== "object") return promise;
    try {
        if (signal.aborted) return Promise.reject(abortError());
        if (typeof signal.addEventListener !== "function") return promise;
    } catch (_) { return promise; }
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(abortError());
        try { signal.addEventListener("abort", onAbort, { once: true }); }
        catch (_) { /* resolve path below still works */ }
        promise.then(
            (v) => {
                try { signal.removeEventListener?.("abort", onAbort); } catch (_) {}
                resolve(v);
            },
            (e) => {
                try { signal.removeEventListener?.("abort", onAbort); } catch (_) {}
                reject(e);
            });
    });
}

// storage: { get(k), set(k, v), remove(k), keys() } — sync or async,
// best-effort. fetchFresh(config) performs the real GET (api.js
// passes its raw axios get with retry:false already forced).
export function createSemiStaticCache({ storage, fetchFresh, now } = {}) {
    const clock = typeof now === "function" ? now : () => Date.now();
    const memory = new Map(); // key -> { json, at, status }
    const inFlight = new Map(); // key -> Promise<entry>
    const cooldownUntil = new Map(); // key -> epoch ms
    const persistedChecked = new Set();

    const cloneResponse = (entry, cacheState) => ({
        data: JSON.parse(entry.json),
        status: entry.status || 200,
        statusText: "OK",
        headers: { "x-shaary-client-cache": cacheState },
        config: {},
    });

    async function persist(key, entry) {
        if (!storage) return;
        try {
            const value = JSON.stringify({ at: entry.at, data: JSON.parse(entry.json) });
            if (value.length > MAX_PERSIST_CHARS) return;
            await storage.set(SEMI_STATIC_STORAGE_PREFIX + key, value);
            const keys = await storage.keys();
            const ours = (Array.isArray(keys) ? keys : [])
                .filter((k) => typeof k === "string"
                    && k.startsWith(SEMI_STATIC_STORAGE_PREFIX));
            if (ours.length > MAX_PERSIST_ENTRIES) {
                // Oldest-first prune; only runs on the rare overflow.
                const stamped = [];
                for (const k of ours) {
                    let at = 0;
                    try {
                        const raw = await storage.get(k);
                        at = Number(JSON.parse(raw)?.at) || 0;
                    } catch (_) { at = 0; }
                    stamped.push([at, k]);
                }
                stamped.sort((a, b) => a[0] - b[0]);
                for (const [, k] of stamped.slice(0, ours.length - MAX_PERSIST_ENTRIES)) {
                    try { await storage.remove(k); } catch (_) {}
                }
            }
        } catch (_) { /* quota/private mode: memory cache still serves */ }
    }

    async function loadPersisted(key) {
        if (!storage || persistedChecked.has(key)) return null;
        persistedChecked.add(key);
        try {
            const raw = await storage.get(SEMI_STATIC_STORAGE_PREFIX + key);
            if (typeof raw !== "string" || !raw || raw.length > MAX_PERSIST_CHARS + 64) {
                return null;
            }
            const parsed = JSON.parse(raw);
            const at = Number(parsed?.at);
            if (!Number.isFinite(at) || at <= 0 || at > clock() + MIN
                || !("data" in parsed)) return null;
            const entry = { json: JSON.stringify(parsed.data), at, status: 200 };
            remember(key, entry);
            return entry;
        } catch (_) {
            return null;
        }
    }

    function remember(key, entry) {
        if (memory.size >= MAX_MEMORY_ENTRIES && !memory.has(key)) {
            memory.delete(memory.keys().next().value);
        }
        memory.set(key, entry);
    }

    function fetchAndStore(key, url, config) {
        const pending = inFlight.get(key);
        if (pending) return pending;
        const cfg = config && typeof config === "object" ? { ...config } : {};
        delete cfg.signal; // shared fetch: per-caller abort races outside
        delete cfg.semiStatic;
        cfg.retry = false; // semi-static GETs never retry-amplify
        const promise = (async () => {
            try {
                const res = await fetchFresh(url, cfg);
                const entry = {
                    json: JSON.stringify(res?.data ?? null),
                    at: clock(),
                    status: Number(res?.status) || 200,
                };
                remember(key, entry);
                cooldownUntil.delete(key);
                persist(key, entry);
                return entry;
            } catch (err) {
                const status = err?.response?.status;
                if (status === 429 || status === 503) {
                    const wait = retryAfterMs(err.response.headers, clock());
                    cooldownUntil.set(key, clock() + (wait != null ? wait : MIN));
                } else {
                    // Background revalidation backoff: a failing
                    // endpoint is retried at most once a minute
                    // while a stale copy keeps serving.
                    cooldownUntil.set(key, clock() + MIN);
                }
                throw err;
            } finally {
                if (inFlight.get(key) === promise) inFlight.delete(key);
            }
        })();
        inFlight.set(key, promise);
        return promise;
    }

    function revalidateInBackground(key, url, config) {
        if (inFlight.has(key)) return;
        if ((cooldownUntil.get(key) || 0) > clock()) return;
        fetchAndStore(key, url, config).catch(() => {});
    }

    async function get(url, config, country, lang) {
        const path = semiStaticPath(url);
        const key = semiStaticKey(url, config, country, lang);
        const signal = config && typeof config === "object" ? config.signal : null;
        const forceRefresh = !!config && typeof config === "object"
            && (config.semiStatic === "refresh" || config.cache === "reload");
        const [softMs, hardMs] = ttlFor(path);
        const run = (async () => {
            let entry = memory.get(key) || null;
            if (!entry && !forceRefresh) entry = await loadPersisted(key);
            const age = entry ? clock() - entry.at : Infinity;
            if (entry && !forceRefresh && age < softMs) {
                return cloneResponse(entry, "hit");
            }
            if (entry && !forceRefresh && age < hardMs) {
                revalidateInBackground(key, url, config);
                return cloneResponse(entry, "stale");
            }
            try {
                const fresh = await fetchAndStore(key, url, config);
                return cloneResponse(fresh, "miss");
            } catch (err) {
                // Offline / rate-limited / 5xx with any copy on hand:
                // stale beats blank. A definitive 4xx surfaces.
                const status = err?.response?.status;
                if (entry && (status == null || status === 429 || status >= 500)) {
                    return cloneResponse(entry, "stale-error");
                }
                throw err;
            }
        })();
        return withCallerSignal(run, signal);
    }

    async function clear() {
        memory.clear();
        cooldownUntil.clear();
        persistedChecked.clear();
        if (!storage) return;
        try {
            const keys = await storage.keys();
            for (const k of Array.isArray(keys) ? keys : []) {
                if (typeof k === "string"
                    && k.startsWith(SEMI_STATIC_STORAGE_PREFIX)) {
                    try { await storage.remove(k); } catch (_) {}
                }
            }
        } catch (_) { /* best-effort */ }
    }

    return { get, clear };
}
