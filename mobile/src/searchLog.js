// Search-event logging (web + mobile identical copy:
// frontend/src/lib/searchLog.js, mobile/src/searchLog.js).
//
// Before: every search fired up to four POSTs (/search/log +
// /search/empty + guest /search/event + /users/me/search-event),
// TopBar pre-logged the same query before navigating to the search
// page that logged it again, and guests always fired
// /users/me/search-event into a guaranteed 401 (plus its refresh
// attempt). Mobile fired BOTH the guest and the signed-in event.
//
// Now: one coalesced log per settled search. Rapid successive
// searches (typing/refining, filter toggles re-running the same
// query) collapse into the latest one after a short idle window;
// an identical query+country+result-count inside a minute is not
// re-logged. Guests send /search/log + /search/event; signed-in
// users send /search/log + /users/me/search-event; /search/empty
// only when the settled search returned nothing. Fire-and-forget:
// logging must never block or break search itself.

const FLUSH_DELAY_MS = 5000; // was 1.5s: wider coalescing of rapid refinements
const DEDUPE_WINDOW_MS = 60 * 1000;

let pending = null; // { api, payload, key }
let timer = null;
const recent = new Map(); // key -> epoch ms

function cleanText(v, cap) {
    return typeof v === "string" ? v.trim().slice(0, cap) : "";
}

function flush() {
    timer = null;
    const job = pending;
    pending = null;
    if (!job) return;
    const now = Date.now();
    for (const [k, at] of recent) {
        if (now - at > DEDUPE_WINDOW_MS) recent.delete(k);
    }
    if (recent.has(job.key)) return;
    recent.set(job.key, now);
    const { api, payload } = job;
    const apiPost = (path, body) => {
        try {
            const r = api.post(path, body);
            if (r && typeof r.catch === "function") r.catch(() => {});
        } catch (_) { /* logging is best-effort */ }
    };
    apiPost("/search/log", {
        query: payload.query,
        country_code: payload.countryCode || undefined,
        results: payload.resultsCount,
    });
    if (payload.resultsCount === 0) {
        apiPost("/search/empty", {
            term: payload.query,
            result_count: 0,
            category: payload.category || undefined,
            city: payload.city || undefined,
        });
    }
    if (payload.signedIn) {
        apiPost("/users/me/search-event", {
            query: payload.query,
            city: payload.city || "",
            results_count: payload.resultsCount,
        });
    } else {
        apiPost("/search/event", {
            q: payload.query,
            country_code: payload.countryCode || undefined,
        });
    }
}

// Queue one settled search for logging. `signedIn` must reflect a
// real session: guests never touch /users/me/search-event.
export function queueSearchLog(api, input = {}) {
    try {
        if (!api || typeof api.post !== "function") return;
        const query = cleanText(input.query, 200);
        if (query.length < 2) return;
        const countryCode = typeof input.countryCode === "string"
            && /^[A-Za-z]{2}$/.test(input.countryCode.trim())
            ? input.countryCode.trim().toUpperCase() : "";
        const resultsCount = Number.isSafeInteger(input.resultsCount)
            && input.resultsCount >= 0 ? input.resultsCount : 0;
        const payload = {
            query,
            countryCode,
            resultsCount,
            signedIn: input.signedIn === true,
            category: cleanText(input.category, 64),
            city: cleanText(input.city, 120),
        };
        pending = {
            api,
            payload,
            key: [countryCode, payload.signedIn ? "u" : "g",
                query.toLowerCase(), resultsCount].join("|"),
        };
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, FLUSH_DELAY_MS);
        // Node/test environments: never hold the process open.
        if (timer && typeof timer.unref === "function") timer.unref();
    } catch (_) { /* logging is best-effort */ }
}

// Immediate flush (page hide / screen blur / tests).
export function flushSearchLog() {
    if (timer) clearTimeout(timer);
    flush();
}
