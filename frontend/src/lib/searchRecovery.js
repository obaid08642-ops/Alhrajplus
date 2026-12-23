// Zero-result recovery + guest recent searches (growth/retention).
// Pure, malformed-safe helpers: a dead-end "no results" page is the
// highest-intent bounce point in classifieds, so recovery actions are
// derived deterministically from the query/filters already on screen.
// No payments/escrow/shipping/guarantee surface is introduced; the
// alert/wanted actions only link to the existing saved-search and
// buy-request flows.

const MAX_QUERY = 120;
const MAX_RECENT = 8;
// Bounded scans: stored/caller data is untrusted-shaped, so a huge
// filter object, recent list or JSON blob must never be walked whole
// on the zero-result page (millions-scale traffic, cheap per request).
const MAX_FILTER_SCAN = 100;
const MAX_RECENT_SCAN = 200;
const MAX_RECENT_JSON = 65536;
const MAX_FILTER_KEY = 64;

// Guarded field read: objects with throwing getters degrade to
// undefined instead of crashing the recovery render.
function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}

function cleanQuery(value) {
    if (typeof value !== "string") return "";
    // Cap the regex scan, strip bidi/zero-width controls (they spoof
    // the displayed query and ride into hrefs), and drop lone
    // surrogates left by the length slice (encodeURIComponent throws
    // URIError on them, crashing zeroResultRecovery).
    return value.slice(0, 4096)
        .replace(/[\u0000-\u001f\u007f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, " ")
        .replace(/\s+/g, " ").trim().slice(0, MAX_QUERY)
        .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
        .trim();
}

function activeFilterKeys(filters) {
    if (!filters || typeof filters !== "object" || Array.isArray(filters)) return [];
    let keys;
    try {
        keys = Object.keys(filters);
    } catch (_) {
        return [];
    }
    const out = [];
    for (const key of keys.slice(0, MAX_FILTER_SCAN)) {
        // Huge/control/bidi key names never reach the UI or hrefs.
        if (key.length > MAX_FILTER_KEY
            || /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(key)) continue;
        const v = field(filters, key);
        let active = false;
        try {
            if (v === true) active = true;
            else if (typeof v === "string") active = v.slice(0, 4096).trim() !== "";
            else if (typeof v === "number") active = Number.isFinite(v) && v !== 0;
            else if (Array.isArray(v)) active = v.length > 0;
            else if (v && typeof v === "object") active = Object.keys(v).length > 0;
        } catch (_) {
            active = false;
        }
        if (active) out.push(key);
    }
    return out;
}

// Broadening drops the last token (usually the most specific: model
// trim, year, colour); a single long token is shortened to a prefix
// the backend prefix index can match. Returns "" when nothing sane
// can be broadened.
export function broadenQuery(query) {
    const q = cleanQuery(query);
    if (!q) return "";
    const tokens = q.split(" ");
    if (tokens.length > 1) return tokens.slice(0, -1).join(" ");
    if (q.length > 5) return q.slice(0, Math.max(3, q.length - 2));
    return "";
}

export function zeroResultRecovery(input = {}) {
    const q = cleanQuery(field(input, "query"));
    const filterKeys = activeFilterKeys(field(input, "filters"));
    const broadened = broadenQuery(q);
    const actions = [];
    if (filterKeys.length) actions.push({ id: "clear_filters", filterKeys });
    if (broadened && broadened !== q) actions.push({ id: "broaden", query: broadened });
    if (q) {
        actions.push({ id: "save_alert", href: `/saved-searches?q=${encodeURIComponent(q)}` });
        actions.push({ id: "buy_request", href: `/buy-requests?q=${encodeURIComponent(q)}` });
    }
    actions.push({ id: "browse_all", href: "/search" });
    return actions;
}

// Recent searches are country-scoped by the caller (key includes the
// country code) so isolation holds on a shared device.
export function normalizeRecentSearches(raw) {
    let list = raw;
    if (typeof raw === "string") {
        if (raw.length > MAX_RECENT_JSON) return [];
        try { list = JSON.parse(raw); } catch (_) { return []; }
    }
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    let scanned = 0;
    for (const item of list) {
        if (++scanned > MAX_RECENT_SCAN) break;
        const q = cleanQuery(item);
        const key = q.toLowerCase();
        if (!q || seen.has(key)) continue;
        seen.add(key);
        out.push(q);
        if (out.length >= MAX_RECENT) break;
    }
    return out;
}

export function pushRecentSearch(raw, query) {
    const q = cleanQuery(query);
    if (q.length < 2) return normalizeRecentSearches(raw);
    return normalizeRecentSearches([q, ...normalizeRecentSearches(raw)]);
}
