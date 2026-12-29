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
    // Skip a long leading-whitespace run before capping the scan, so
    // "        camry" pasted from elsewhere is not cleaned to "".
    const start = value.search(/\S/);
    if (start < 0) return "";
    // Cap the regex scan, strip bidi/zero-width controls (they spoof
    // the displayed query and ride into hrefs), and drop lone
    // surrogates left by the length slice (encodeURIComponent throws
    // URIError on them, crashing zeroResultRecovery). ZWNJ/ZWJ
    // (\u200c/\u200d) are kept: they are load-bearing inside Persian
    // and Arabic words, and stripping them changed the searched
    // word. Arabic letter mark and Unicode tag characters, which
    // spoof invisibly, are stripped.
    return value.slice(start, start + 4096)
        .replace(/[\u0000-\u001f\u007f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e01ef}]/gu, " ")
        .replace(/\s+/g, " ").trim().slice(0, MAX_QUERY)
        .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
        .trim();
}

function activeFilterKeys(filters) {
    if (!filters || typeof filters !== "object") return [];
    try { if (Array.isArray(filters)) return []; } catch (_) { return []; }
    const out = [];
    // Enumerate with an early stop instead of Object.keys(): a huge
    // filter object must not be fully materialized to scan 100 keys.
    let scanned = 0;
    try {
        for (const key in filters) {
            if (++scanned > MAX_FILTER_SCAN) break;
            if (!Object.prototype.hasOwnProperty.call(filters, key)) continue;
            // Huge/control/bidi key names never reach the UI or hrefs,
            // and prototype-polluting names never reach downstream
            // filter-state assignment.
            if (key.length > MAX_FILTER_KEY
                || key === "__proto__" || key === "constructor" || key === "prototype"
                || /[\u0000-\u001f\u007f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/.test(key)) continue;
            const v = field(filters, key);
            let active = false;
            try {
                if (v === true) active = true;
                else if (typeof v === "string") active = /\S/.test(v.slice(0, 65536));
                else if (typeof v === "number") active = Number.isFinite(v) && v !== 0;
                else if (typeof v === "bigint") active = v !== 0n;
                else if (Array.isArray(v)) active = v.length > 0;
                else if (v && typeof v === "object") {
                    // First own key decides; never count a huge object.
                    for (const inner in v) {
                        if (Object.prototype.hasOwnProperty.call(v, inner)) { active = true; break; }
                    }
                }
            } catch (_) {
                active = false;
            }
            if (active) out.push(key);
        }
    } catch (_) {
        // Hostile enumeration (throwing Proxy traps): keep what was
        // already proven active instead of crashing the render.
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
    if (q.length > 5) {
        // Never cut through a surrogate pair: a lone surrogate in the
        // broadened query throws in downstream encodeURIComponent.
        let cut = Math.max(3, q.length - 2);
        const code = q.charCodeAt(cut - 1);
        if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
        return q.slice(0, cut).trim();
    }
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

// Demand-capture prefill: the zero-result CTAs link to
// /saved-searches?q=... and /buy-requests?q=...; the target pages
// parse the query back out with this so the user's words are never
// lost between the dead end and the alert/wanted form. Malformed
// input (non-string, huge, bad %-escapes) degrades to "".
export function demandPrefillQuery(search) {
    if (typeof search !== "string" || search.length > 4096) return "";
    try {
        const raw = new URLSearchParams(search).get("q") || "";
        // URLSearchParams lossy-decodes bad %-escapes to U+FFFD;
        // a mangled query must not prefill a form or an alert.
        return raw.includes("\ufffd") ? "" : cleanQuery(raw);
    } catch (_) {
        return "";
    }
}

// Recent searches are country-scoped by the caller (key includes the
// country code) so isolation holds on a shared device.
export function normalizeRecentSearches(raw) {
    let list = raw;
    if (typeof raw === "string") {
        if (raw.length > MAX_RECENT_JSON) return [];
        try { list = JSON.parse(raw); } catch (_) { return []; }
    }
    try { if (!Array.isArray(list)) return []; } catch (_) { return []; }
    const seen = new Set();
    const out = [];
    // Indexed bounded reads, not the iterator protocol: a stored
    // list with a throwing element getter, a hostile custom
    // iterator, or a revoked Proxy must degrade entry-by-entry.
    let length = 0;
    try { length = Math.min(list.length, MAX_RECENT_SCAN); } catch (_) { return []; }
    for (let i = 0; i < length; i += 1) {
        let item;
        try { item = list[i]; } catch (_) { continue; }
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
    // A single CJK/kana/hangul character is a complete meaningful
    // search; the 2-char floor is for Latin/Arabic fragments only.
    if (q.length < 2 && !/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(q)) {
        return normalizeRecentSearches(raw);
    }
    return normalizeRecentSearches([q, ...normalizeRecentSearches(raw)]);
}
