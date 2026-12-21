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
const cleanCount = (value, fallback = 0) => (
    typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.floor(value)
        : fallback
);
const cleanCursor = (value) => (
    typeof value === "string" && value ? value : null
);
const asOptions = (value) => (
    value && typeof value === "object" ? value : {}
);

export function cursorSortSupported(sort) {
    return sort == null || sort === "" || sort === "newest" || sort === "oldest";
}

// Normalise one /listings response into { items, nextCursor, hasMore }.
// `loaded` = items already on screen before this page (for the exact
// total check; approximate totals never end a cursor chain).
export function listingPageState(data, options) {
    const { limit: rawLimit, loaded: rawLoaded } = asOptions(options);
    const limit = cleanLimit(rawLimit, LISTINGS_PAGE_LIMIT);
    const loaded = cleanCount(rawLoaded);
    const items = Array.isArray(data)
        ? data
        : (Array.isArray(data?.items) ? data.items : []);
    let nextCursor = Array.isArray(data) ? null : cleanCursor(data?.next_cursor);
    let hasMore;
    if (!items.length || data?.fuzzy === true) {
        hasMore = false;
    } else if (typeof data?.total === "number" && Number.isInteger(data.total)
        && data.total >= 0 && data?.total_approx !== true
        && loaded + items.length >= data.total) {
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
    const { cursor: rawCursor, page: rawPage, sort, limit: rawLimit } = asOptions(options);
    const limit = cleanLimit(rawLimit, LISTINGS_PAGE_LIMIT);
    const cursor = cleanCursor(rawCursor);
    if (cursor && cursorSortSupported(sort)) return { limit, cursor };
    return { limit, page: Math.max(1, cleanCount(rawPage, 1)) + 1 };
}

// Append a page without duplicating ids already shown (offset pages
// can overlap when new listings land between fetches; FlatList/grid
// keys must stay unique either way).
export function appendUniqueById(prev, next) {
    const before = Array.isArray(prev) ? prev : [];
    const incoming = Array.isArray(next) ? next : [];
    const seen = new Set(before.map((it) => it?.id).filter((id) => id != null));
    const fresh = incoming.filter((it) => {
        if (it?.id == null) return true;
        if (seen.has(it.id)) return false;
        seen.add(it.id); // duplicates inside one page stay unique too
        return true;
    });
    return [...before, ...fresh];
}

// ---- Job applications cursor paging -----------------------------------
// Backend contract (backend/job_applications.py): passing cursor
// ("" = first page) returns {items, next_cursor}; omitting it keeps
// the legacy bare-array offset shape. Clients always opt in, and a
// bare-array reply (older backend) falls back to offset paging so a
// full first page is never silently truncated at the page size.
export const JOBS_PAGE_LIMIT = 50;

export function applicationPageState(data, options) {
    const limit = cleanLimit(asOptions(options).limit, JOBS_PAGE_LIMIT);
    if (Array.isArray(data)) {
        return { items: data, nextCursor: null, hasMore: data.length >= limit };
    }
    const items = Array.isArray(data?.items) ? data.items : [];
    const nextCursor = cleanCursor(data?.next_cursor);
    return { items, nextCursor, hasMore: Boolean(items.length && nextCursor) };
}

// First page opts into cursor mode; later pages pass the opaque
// cursor back, or offset when the backend answered the legacy shape.
export function applicationPageParams(options) {
    const { cursor: rawCursor, offset: rawOffset, limit: rawLimit } = asOptions(options);
    const limit = cleanLimit(rawLimit, JOBS_PAGE_LIMIT);
    const cursor = cleanCursor(rawCursor);
    if (cursor) return { limit, cursor };
    const offset = cleanCount(rawOffset);
    if (offset > 0) return { limit, offset };
    return { limit, cursor: "" };
}
