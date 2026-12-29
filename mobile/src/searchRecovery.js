// Zero-result recovery (mobile parity with web lib/searchRecovery).
// A dead-end "no results" screen is the highest-intent bounce point
// in classifieds, and in a still-empty market it is most searches:
// recovery actions are derived deterministically from the query and
// filter state already on screen, and the demand actions (saved
// search alert / buy request) reuse the existing backend flows.
// Direct classifieds only: no payment/escrow/shipping surface.

const MAX_QUERY = 120;

function cleanQuery(value) {
    if (typeof value !== "string") return "";
    const start = value.search(/\S/);
    if (start < 0) return "";
    return value.slice(start, start + 4096)
        .replace(/[\u0000-\u001f\u007f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e01ef}]/gu, " ")
        .replace(/\s+/g, " ").trim().slice(0, MAX_QUERY)
        .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
        .trim();
}

// Broadening drops the last token (usually the most specific: model
// trim, year, colour); a single long token is shortened to a prefix
// the backend prefix index can match.
export function broadenQueryMobile(query) {
    const q = cleanQuery(query);
    if (!q) return "";
    const tokens = q.split(" ");
    if (tokens.length > 1) return tokens.slice(0, -1).join(" ");
    if (q.length > 5) {
        let cut = Math.max(3, q.length - 2);
        const code = q.charCodeAt(cut - 1);
        if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
        return q.slice(0, cut).trim();
    }
    return "";
}

// input: { query, activeFilters } -> ordered action ids the screen
// renders as buttons: clear_filters, broaden, save_alert,
// buy_request, browse_all. Malformed input degrades to browse_all.
export function zeroResultActionsMobile(input) {
    const rec = input && typeof input === "object" && !Array.isArray(input)
        ? input : {};
    let rawQuery;
    let rawFilters;
    try { rawQuery = rec.query; } catch (_) { rawQuery = undefined; }
    try { rawFilters = rec.activeFilters; } catch (_) { rawFilters = 0; }
    const q = cleanQuery(rawQuery);
    const active = typeof rawFilters === "number"
        && Number.isFinite(rawFilters) && rawFilters > 0;
    const broadened = broadenQueryMobile(q);
    const actions = [];
    if (active) actions.push({ id: "clear_filters" });
    if (broadened && broadened !== q) {
        actions.push({ id: "broaden", query: broadened });
    }
    if (q) {
        actions.push({ id: "save_alert", query: q });
        actions.push({ id: "buy_request", query: q });
    }
    actions.push({ id: "browse_all" });
    return actions;
}
