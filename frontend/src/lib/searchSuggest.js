// Search suggestions (web + mobile identical copy:
// frontend/src/lib/searchSuggest.js, mobile/src/searchSuggest.js).
//
// One suggest request per distinct prefix per session instead of one
// per keystroke burst on every mount: exact-prefix session cache
// (5 min, country+lang keyed), previous in-flight request aborted
// when a newer prefix arrives, minimum 2 characters, retry:false,
// and a 429/503 Retry-After honoured as a cooldown during which no
// suggest request is issued at all (D1/request budget 2027-01-01).
import { retryAfterMs } from "./semiStaticCache";

export const SUGGEST_MIN_LENGTH = 2;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 100;

const cache = new Map(); // key -> { at, data }
let inFlight = null; // { key, controller, promise }
let cooldownUntil = 0;

function keyFor(query, country, lang) {
    const cc = typeof country === "string" && /^[A-Za-z]{2}$/.test(country.trim())
        ? country.trim().toUpperCase() : "";
    const lg = typeof lang === "string" && /^[A-Za-z]{2}(-[A-Za-z]{2})?$/.test(lang.trim())
        ? lang.trim().toLowerCase() : "";
    return `${cc}|${lg}|${query.toLowerCase()}`;
}

// Returns the response data, or null when the query is too short,
// a newer query superseded this one, the endpoint is cooling down
// after 429/503, or the request failed. Callers keep their previous
// suggestion list on null (no flicker) and still guard with their
// own sequence counter.
export async function fetchSuggestions(api, rawQuery, opts = {}) {
    const query = typeof rawQuery === "string" ? rawQuery.trim().slice(0, 200) : "";
    if (query.length < SUGGEST_MIN_LENGTH) return null;
    const key = keyFor(query, opts.country, opts.lang);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
    if (Date.now() < cooldownUntil) return null;
    if (inFlight && inFlight.key === key) return inFlight.promise;
    if (inFlight) {
        try { inFlight.controller.abort(); } catch (_) {}
        inFlight = null;
    }
    const controller = typeof AbortController !== "undefined"
        ? new AbortController() : null;
    const promise = (async () => {
        try {
            const res = await api.get("/search/suggest", {
                params: { q: query, limit: 8 },
                retry: false,
                ...(controller ? { signal: controller.signal } : {}),
            });
            const data = res?.data ?? null;
            if (cache.size >= MAX_ENTRIES && !cache.has(key)) {
                cache.delete(cache.keys().next().value);
            }
            cache.set(key, { at: Date.now(), data });
            return data;
        } catch (err) {
            const status = err?.response?.status;
            if (status === 429 || status === 503) {
                const wait = retryAfterMs(err.response.headers, Date.now());
                cooldownUntil = Date.now() + (wait != null ? wait : 60000);
            }
            return null;
        } finally {
            if (inFlight && inFlight.promise === promise) inFlight = null;
        }
    })();
    inFlight = { key, controller, promise };
    return promise;
}

// Test/logout hygiene: drop cached prefixes and any cooldown.
export function clearSuggestionCache() {
    cache.clear();
    cooldownUntil = 0;
    if (inFlight) {
        try { inFlight.controller.abort(); } catch (_) {}
        inFlight = null;
    }
}

// Trending + history panel cache (quota audit post-757): focusing
// the web search field refetched /search/trending (+ /search/history
// signed-in) on EVERY focus, and the mobile search screen refetched
// both on every mount. Trending is country+lang shaped and changes
// slowly (5 min); history is per-account (60s, keyed by userKey so
// an account switch can never serve the previous account's rows).
// Deletes must call clearSearchPanelCache() so a removed row does
// not reappear from cache on the next focus.
const TRENDING_TTL_MS = 5 * 60 * 1000;
const HISTORY_TTL_MS = 60 * 1000;
const panelCache = new Map(); // key -> { at, data }
const panelInFlight = new Map(); // key -> Promise<data>

async function panelFetch(key, ttlMs, fetcher) {
    const hit = panelCache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.data;
    if (panelInFlight.has(key)) return panelInFlight.get(key);
    const promise = (async () => {
        try {
            const res = await fetcher();
            const data = res?.data ?? null;
            panelCache.set(key, { at: Date.now(), data });
            return data;
        } catch (_) {
            return null; // caller keeps previous rows
        } finally {
            if (panelInFlight.get(key) === promise) {
                panelInFlight.delete(key);
            }
        }
    })();
    panelInFlight.set(key, promise);
    return promise;
}

// Returns { trending, history } raw payloads (null = keep previous).
export async function fetchSearchPanel(api, opts = {}) {
    const cc = typeof opts.country === "string"
        && /^[A-Za-z]{2}$/.test(opts.country.trim())
        ? opts.country.trim().toUpperCase() : "";
    const lg = typeof opts.lang === "string"
        && /^[A-Za-z]{2}(-[A-Za-z]{2})?$/.test(opts.lang.trim())
        ? opts.lang.trim().toLowerCase() : "";
    const userKey = typeof opts.userKey === "string" && opts.userKey
        ? opts.userKey.slice(0, 128) : "";
    const [trending, history] = await Promise.all([
        panelFetch(`t|${cc}|${lg}`, TRENDING_TTL_MS,
            () => api.get("/search/trending", {
                params: { limit: 8 }, retry: false,
            })),
        userKey
            ? panelFetch(`h|${userKey}`, HISTORY_TTL_MS,
                () => api.get("/search/history", {
                    params: { limit: 8 }, retry: false,
                }))
            : Promise.resolve(null),
    ]);
    return { trending, history };
}

export function clearSearchPanelCache() {
    panelCache.clear();
    panelInFlight.clear();
}
