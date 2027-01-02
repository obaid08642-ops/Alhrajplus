// Shared public-read dedupe + short-TTL cache (web + mobile
// identical copy: frontend/src/lib/publicReadCache.js,
// mobile/src/publicReadCache.js).
//
// Request-amplification audit (2027-01-02): the semi-static cache
// covered meta/locations/banner, but every home/search revisit
// refetched the same public listing rails (main feed, stories,
// trending, latest, deals/auctions existence probes) and parallel
// mounts of the same rail issued duplicate GETs. These payloads are
// identical for every visitor of a country+lang and tolerate a
// 30s client TTL; anything personalized/private/auth is excluded
// by allowlist, and any successful mutation clears the cache so a
// user's own post/edit/favorite is never hidden behind it.
//
// Layers: in-flight dedupe (parallel identical GETs share one
// request, per-caller abort races outside) + 30s memory TTL with
// stale-on-429/503/network fallback. Underlying fetches run with
// retry:false: the next mount/poll is the retry, and a 429 earns a
// per-key cooldown instead of a 3-attempt retry storm. Callers opt
// out with `publicCache: false` or force network with
// `publicCache: "refresh"` (explicit user refresh).

const ALLOWLIST = [
    /^\/listings$/,
    /^\/listings\/(trending|stories)$/,
    /^\/listings\/[^/]{1,128}\/(similar|neighbors)$/,
    /^\/discovery\/listings$/,
    /^\/deals\/today$/,
    /^\/auctions\/active$/,
    /^\/search\/trending$/,
    /^\/sellers\/[^/]{1,128}\/(trust|response-time|ratings)$/,
];

export const PUBLIC_READ_TTL_MS = 30 * 1000;
const MAX_ENTRIES = 64;

export function publicReadPath(url) {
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

export function isPublicReadGet(url, config) {
    try {
        if (!publicReadPath(url)) return false;
        const cfg = config && typeof config === "object" ? config : {};
        if (cfg.publicCache === false) return false;
        if (cfg.cache === "no-store" || cfg.cache === "no-cache") return false;
        // A caller-pinned credential means a non-public variant.
        if (headerValue(cfg.headers, "Authorization")) return false;
        // Geo-personalized reads are per-device, never shared/TTL'd.
        const params = cfg.params;
        if (params && typeof params === "object"
            && (params.lat !== undefined || params.lng !== undefined)) {
            return false;
        }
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
        if (params && typeof params === "object" && !Array.isArray(params)) {
            for (const k of Object.keys(params)) out.set(k, params[k]);
        }
    } catch (_) { /* hostile params */ }
    return out;
}

// Key: path + every param (sorted, empties dropped) + browsing
// country/lang + session generation, so a country/language/account
// switch can never serve the previous variant (country isolation).
export function publicReadKey(url, config, country, lang, sessionGen) {
    const path = publicReadPath(url);
    if (!path) return null;
    const entries = [...paramEntries(url, config).entries()]
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)])
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const cc = typeof country === "string" && /^[A-Za-z]{2}$/.test(country.trim())
        ? country.trim().toUpperCase() : "";
    const lg = typeof lang === "string" && /^[A-Za-z]{2}(-[A-Za-z]{2})?$/.test(lang.trim())
        ? lang.trim().toLowerCase() : "";
    const gen = Number.isSafeInteger(sessionGen) ? sessionGen : 0;
    return [path, `cc=${cc}`, `lang=${lg}`, `gen=${gen}`,
        ...entries.map(([k, v]) => `${k}=${v}`)].join("|");
}

function abortError() {
    const e = new Error("canceled");
    e.name = "CanceledError";
    e.code = "ERR_CANCELED";
    return e;
}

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

// fetchFresh(url, config) performs the real GET (api.js passes its
// raw axios get; retry:false is forced here).
export function createPublicReadCache({ fetchFresh, now, ttlMs } = {}) {
    const clock = typeof now === "function" ? now : () => Date.now();
    const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : PUBLIC_READ_TTL_MS;
    const memory = new Map(); // key -> { json, at, status }
    const inFlight = new Map(); // key -> Promise<entry>
    const cooldownUntil = new Map(); // key -> epoch ms

    const cloneResponse = (entry, cacheState) => ({
        data: JSON.parse(entry.json),
        status: entry.status || 200,
        statusText: "OK",
        headers: { "x-shaary-client-cache": cacheState },
        config: {},
    });

    function fetchAndStore(key, url, config) {
        const pending = inFlight.get(key);
        if (pending) return pending;
        const cfg = config && typeof config === "object" ? { ...config } : {};
        delete cfg.signal; // shared fetch: per-caller abort races outside
        delete cfg.publicCache;
        cfg.retry = false; // public rails never retry-amplify
        const promise = (async () => {
            try {
                const res = await fetchFresh(url, cfg);
                const entry = {
                    json: JSON.stringify(res?.data ?? null),
                    at: clock(),
                    status: Number(res?.status) || 200,
                };
                if (memory.size >= MAX_ENTRIES && !memory.has(key)) {
                    memory.delete(memory.keys().next().value);
                }
                memory.set(key, entry);
                cooldownUntil.delete(key);
                return entry;
            } catch (err) {
                const status = err?.response?.status;
                if (status === 429 || status === 503) {
                    const raw = headerValue(err.response.headers, "Retry-After");
                    const secs = typeof raw === "string" || typeof raw === "number"
                        ? Number(raw) : NaN;
                    cooldownUntil.set(key, clock()
                        + (Number.isFinite(secs) && secs >= 0 && secs <= 86400
                            ? secs * 1000 : 60 * 1000));
                }
                throw err;
            } finally {
                if (inFlight.get(key) === promise) inFlight.delete(key);
            }
        })();
        inFlight.set(key, promise);
        return promise;
    }

    async function get(url, config, country, lang, sessionGen) {
        const key = publicReadKey(url, config, country, lang, sessionGen);
        const signal = config && typeof config === "object" ? config.signal : null;
        const forceRefresh = !!config && typeof config === "object"
            && (config.publicCache === "refresh" || config.cache === "reload");
        const run = (async () => {
            const entry = memory.get(key) || null;
            const age = entry ? clock() - entry.at : Infinity;
            if (entry && !forceRefresh && age < ttl) {
                return cloneResponse(entry, "hit");
            }
            if (entry && !forceRefresh
                && (cooldownUntil.get(key) || 0) > clock()) {
                return cloneResponse(entry, "stale-cooldown");
            }
            try {
                const fresh = await fetchAndStore(key, url, config);
                return cloneResponse(fresh, "miss");
            } catch (err) {
                // Rate-limited / offline / 5xx with a copy on hand:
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

    function clear() {
        memory.clear();
        cooldownUntil.clear();
    }

    return { get, clear };
}
