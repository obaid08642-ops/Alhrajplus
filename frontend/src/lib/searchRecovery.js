// Zero-result recovery + guest recent searches (growth/retention).
// Pure, malformed-safe helpers: a dead-end "no results" page is the
// highest-intent bounce point in classifieds, so recovery actions are
// derived deterministically from the query/filters already on screen.
// No payments/escrow/shipping/guarantee surface is introduced; the
// alert/wanted actions only link to the existing saved-search and
// buy-request flows.

const MAX_QUERY = 120;
const MAX_RECENT = 8;

function cleanQuery(value) {
    if (typeof value !== "string") return "";
    return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_QUERY);
}

function activeFilterKeys(filters) {
    if (!filters || typeof filters !== "object" || Array.isArray(filters)) return [];
    return Object.keys(filters).filter((key) => {
        const v = filters[key];
        if (v === true) return true;
        if (typeof v === "string") return v.trim() !== "";
        if (typeof v === "number") return Number.isFinite(v) && v !== 0;
        if (Array.isArray(v)) return v.length > 0;
        if (v && typeof v === "object") return Object.keys(v).length > 0;
        return false;
    });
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

export function zeroResultRecovery({ query, filters } = {}) {
    const q = cleanQuery(query);
    const filterKeys = activeFilterKeys(filters);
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
        try { list = JSON.parse(raw); } catch (_) { return []; }
    }
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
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
