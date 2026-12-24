// Cursor (keyset) pagination for GET /listings — listing/job search.
//
// Backend contract (backend/server.py list_listings +
// backend/search_engine.py search_listings_page):
// - limit is hard-capped at 20 per request, whatever the client asks.
// - sort=newest|oldest pages by an opaque keyset cursor: a full page
//   carries `next_cursor`; pass it back as ?cursor= for the next page
//   (no skip(), stable under inserts, total is null in cursor mode).
// - Other sorts (price_asc/price_desc/popular/nearest/farthest) never
//   emit next_cursor and must never be sent a cursor (the q-engine
//   422s; the feed would restart at page 1) — they keep offset paging
//   via ?page=.
// - Fuzzy text-search fallback returns next_cursor=null with
//   fuzzy=true; it is a single best-effort page, never paged further.
//
// Fallback rule: a full page with no next_cursor (offset-only sort, or
// an older backend) still has a next page via ?page=. A short page,
// an exact total already reached, or a fuzzy page ends the feed.
export const LISTINGS_PAGE_LIMIT = 20;

// Malformed numbers (bool/string/NaN/Infinity/fraction/negative) must
// never drive paging: a limit of 0 made every short page look full
// (endless paging), NaN truncated a full feed, and page "2" produced
// page "21". Limits clamp to the backend hard cap; counts fall back.
const cleanLimit = (value, fallback) => (
    typeof value === "number" && Number.isFinite(value) && Math.floor(value) >= 1
        ? Math.min(fallback, Math.floor(value))
        : fallback
);
// Counts are capped well above any real feed (100M items) so a corrupt
// page/offset/loaded (e.g. 1e15) can never drive paging arithmetic or a
// backend query to absurd values.
const MAX_COUNT = 100000000;
const cleanCount = (value, fallback = 0) => (
    typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.min(MAX_COUNT, Math.floor(value))
        : fallback
);
// A cursor is an opaque backend token (base64-ish, no whitespace). A
// huge or whitespace/control-bearing value is corrupt state, not a
// cursor: sending it verbatim bloats/breaks the query string and can
// wedge the feed, so it is dropped and paging falls back to offset.
const cleanCursor = (value) => (
    typeof value === "string" && value.length >= 1 && value.length <= 2048
        && /^[A-Za-z0-9._~+\/=\-]+$/.test(value)
        ? value
        : null
);
// A corrupt/huge page (or a proxy array whose length/slice throws)
// must not crash paging or be scanned/copied unboundedly. Real pages
// are <=50 items; 1000 is generous. Returns a copy so callers cannot
// mutate the backend payload (or vice versa) through the state.
const MAX_PAGE_ITEMS = 1000;
const safeIsArray = (value) => {
    // Array.isArray on a revoked proxy throws; a corrupt payload
    // must degrade to an empty page, never crash the feed.
    try { return Array.isArray(value); } catch { return false; }
};
const safeItems = (value) => {
    if (!safeIsArray(value)) return [];
    try {
        const n = value.length;
        if (!Number.isSafeInteger(n) || n < 0) return [];
        return value.slice(0, Math.min(n, MAX_PAGE_ITEMS));
    } catch { return []; }
};
const asOptions = (value) => (
    value && typeof value === "object" ? value : {}
);
// Field reads on caller/backend objects must never crash paging: a
// throwing getter is treated as an absent field (fail closed).
const safeGet = (obj, key) => {
    try { return obj == null ? undefined : obj[key]; } catch { return undefined; }
};

export function cursorSortSupported(sort) {
    return sort == null || sort === "" || sort === "newest" || sort === "oldest";
}

// Normalise one /listings response into { items, nextCursor, hasMore }.
// `loaded` = items already on screen before this page (for the exact
// total check; approximate totals never end a cursor chain).
export function listingPageState(data, options) {
    const opts = asOptions(options);
    const limit = cleanLimit(safeGet(opts, "limit"), LISTINGS_PAGE_LIMIT);
    const loaded = cleanCount(safeGet(opts, "loaded"));
    const items = safeItems(safeIsArray(data) ? data : safeGet(data, "items"));
    let nextCursor = safeIsArray(data) ? null : cleanCursor(safeGet(data, "next_cursor"));
    const total = safeGet(data, "total");
    let hasMore;
    if (!items.length || safeGet(data, "fuzzy") === true) {
        hasMore = false;
    } else if (typeof total === "number" && Number.isInteger(total)
        && total >= 0 && total <= MAX_COUNT
        && safeGet(data, "total_approx") !== true
        && loaded + items.length >= total) {
        hasMore = false;
    } else if (nextCursor) {
        hasMore = true;
    } else {
        // Full page without a cursor: offset fallback page exists.
        // Short page: feed exhausted.
        hasMore = items.length >= limit;
    }
    if (!hasMore) nextCursor = null;
    return { items, nextCursor, hasMore };
}

// Params for the page after `page` (1-based count of pages fetched).
// Uses the cursor when one is held and the sort supports it; otherwise
// the legacy offset page. Never sends both.
export function nextListingPageParams(options) {
    const opts = asOptions(options);
    const limit = cleanLimit(safeGet(opts, "limit"), LISTINGS_PAGE_LIMIT);
    const cursor = cleanCursor(safeGet(opts, "cursor"));
    if (cursor && cursorSortSupported(safeGet(opts, "sort"))) return { limit, cursor };
    const fetched = safeGet(opts, "page");
    // Only a real non-negative integer page count advances the feed.
    // A corrupt count (negative, fractional, string) used to resolve
    // to page 2, silently skipping page 1's remainder; restarting at
    // page 1 is safe because appendUniqueById de-duplicates overlap.
    if (typeof fetched !== "number" || !Number.isInteger(fetched) || fetched < 0) {
        return { limit, page: 1 };
    }
    // Cap at MAX_COUNT itself: fetched == MAX_COUNT used to emit
    // page MAX_COUNT + 1, past the documented count ceiling.
    return { limit, page: Math.min(MAX_COUNT, fetched + 1) };
}

// Append a page without duplicating ids already shown (offset pages
// can overlap when new listings land between fetches; FlatList/grid
// keys must stay unique either way).
export function appendUniqueById(prev, next) {
    let before;
    try { before = safeIsArray(prev) ? prev.slice() : []; }
    catch { before = []; }
    const incoming = safeItems(next);
    const keyOf = (it) => {
        const id = safeGet(it, "id");
        return typeof id === "string" || typeof id === "number"
            || typeof id === "boolean" ? String(id) : null;
    };
    const seen = new Set();
    // De-duplicate the existing rows too, first occurrence wins: a
    // prev list that already carried duplicate ids (double append,
    // restored state) kept them forever, so FlatList keys stayed
    // non-unique despite this helper's contract. Id-less rows are
    // kept as-is (nothing safe to key them by).
    const kept = before.filter((it) => {
        const key = keyOf(it);
        if (key == null) return true;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    const fresh = incoming.filter((it) => {
        const key = keyOf(it);
        if (key == null) return true;
        if (seen.has(key)) return false;
        seen.add(key); // duplicates inside one page stay unique too
        return true;
    });
    return [...kept, ...fresh];
}

// ---- Job applications cursor paging -----------------------------------
// Backend contract (backend/job_applications.py): passing cursor
// ("" = first page) returns {items, next_cursor}; omitting it keeps
// the legacy bare-array offset shape. Clients always opt in, and a
// bare-array reply (older backend) falls back to offset paging so a
// full first page is never silently truncated at the page size.
export const JOBS_PAGE_LIMIT = 50;

export function applicationPageState(data, options) {
    const limit = cleanLimit(safeGet(asOptions(options), "limit"), JOBS_PAGE_LIMIT);
    if (safeIsArray(data)) {
        const items = safeItems(data);
        return { items, nextCursor: null, hasMore: items.length >= limit };
    }
    const items = safeItems(safeGet(data, "items"));
    let nextCursor = cleanCursor(safeGet(data, "next_cursor"));
    // A full object page with no cursor (older backend shape, or a
    // cursor the cleaner rejected as corrupt) still has a next page
    // via offset -- applicationPageParams sends offset>0 then. The
    // old rule ended the feed here, silently truncating applications
    // at the first 50. A short page ends it, as with listings.
    const hasMore = Boolean(items.length && (nextCursor || items.length >= limit));
    // Mirror listingPageState: an exhausted feed must not hand back
    // a live cursor a caller could loop on despite hasMore=false.
    if (!hasMore) nextCursor = null;
    return { items, nextCursor, hasMore };
}

// First page opts into cursor mode; later pages pass the opaque
// cursor back, or offset when the backend answered the legacy shape.
export function applicationPageParams(options) {
    const opts = asOptions(options);
    const limit = cleanLimit(safeGet(opts, "limit"), JOBS_PAGE_LIMIT);
    const cursor = cleanCursor(safeGet(opts, "cursor"));
    if (cursor) return { limit, cursor };
    const offset = cleanCount(safeGet(opts, "offset"));
    if (offset > 0) return { limit, offset };
    return { limit, cursor: "" };
}
