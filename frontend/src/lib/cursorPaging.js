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

export function cursorSortSupported(sort) {
    return !sort || sort === "newest" || sort === "oldest";
}

// Normalise one /listings response into { items, nextCursor, hasMore }.
// `loaded` = items already on screen before this page (for the exact
// total check; approximate totals never end a cursor chain).
export function listingPageState(data, { limit = LISTINGS_PAGE_LIMIT, loaded = 0 } = {}) {
    const items = Array.isArray(data)
        ? data
        : (Array.isArray(data?.items) ? data.items : []);
    let nextCursor = (!Array.isArray(data)
        && typeof data?.next_cursor === "string" && data.next_cursor)
        ? data.next_cursor : null;
    let hasMore;
    if (!items.length || data?.fuzzy) {
        hasMore = false;
    } else if (typeof data?.total === "number" && !data?.total_approx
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
export function nextListingPageParams({ cursor, page = 1, sort, limit = LISTINGS_PAGE_LIMIT } = {}) {
    if (cursor && cursorSortSupported(sort)) return { limit, cursor };
    return { limit, page: page + 1 };
}

// Append a page without duplicating ids already shown (offset pages
// can overlap when new listings land between fetches; FlatList/grid
// keys must stay unique either way).
export function appendUniqueById(prev, next) {
    const seen = new Set((prev || []).map((it) => it?.id).filter((id) => id != null));
    const fresh = (next || []).filter((it) => it?.id == null || !seen.has(it.id));
    return [...(prev || []), ...fresh];
}

// ---- Job applications cursor paging -----------------------------------
// Backend contract (backend/job_applications.py): passing cursor
// ("" = first page) returns {items, next_cursor}; omitting it keeps
// the legacy bare-array offset shape. Clients always opt in, and a
// bare-array reply (older backend) falls back to offset paging so a
// full first page is never silently truncated at the page size.
export const JOBS_PAGE_LIMIT = 50;

export function applicationPageState(data, { limit = JOBS_PAGE_LIMIT } = {}) {
    if (Array.isArray(data)) {
        return { items: data, nextCursor: null, hasMore: data.length >= limit };
    }
    const items = Array.isArray(data?.items) ? data.items : [];
    const nextCursor = (typeof data?.next_cursor === "string" && data.next_cursor)
        ? data.next_cursor : null;
    return { items, nextCursor, hasMore: Boolean(items.length && nextCursor) };
}

// First page opts into cursor mode; later pages pass the opaque
// cursor back, or offset when the backend answered the legacy shape.
export function applicationPageParams({ cursor, offset = 0, limit = JOBS_PAGE_LIMIT } = {}) {
    if (cursor) return { limit, cursor };
    if (offset > 0) return { limit, offset };
    return { limit, cursor: "" };
}
