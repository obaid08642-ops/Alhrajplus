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
// Counts are also capped: page/offset/loaded of 1e308 used to be sent
// straight back to the backend, and an unbounded cursor string (or
// one carrying whitespace/control characters) breaks the request URL.
const MAX_COUNT = 1000000000;
const MAX_CURSOR_LENGTH = 4096;
const MAX_PAGE_ITEMS = 1000;
const MAX_APPEND_SCAN = 5000;
const MAX_ID_LENGTH = 256;

const cleanLimit = (value, fallback) => (
    typeof value === "number" && Number.isFinite(value) && Math.floor(value) >= 1
        ? Math.min(fallback, Math.floor(value))
        : fallback
);
const cleanCount = (value, fallback = 0) => (
    typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.min(MAX_COUNT, Math.floor(value))
        : fallback
);
const cleanCursor = (value) => {
    if (typeof value !== "string") return null;
    const cursor = value.trim();
    if (!cursor || cursor.length > MAX_CURSOR_LENGTH) return null;
    // Opaque cursors never legitimately contain whitespace or control
    // characters; sending one back only earns a 422 / broken URL.
    if (/[\s\u0000-\u001f\u007f]/.test(cursor)) return null;
    return cursor;
};

// One throwing getter (response, options, item id) must not crash the
// feed: every field is read in isolation.
const readField = (source, key) => {
    try {
        return source == null ? undefined : source[key];
    } catch (_) {
        return undefined;
    }
};
const asOptions = (value) => (
    value && typeof value === "object" ? value : {}
);

// Bounded copy of a response page: a malformed/huge items array must
// not be handed to the renderer (or retained by reference, so caller
// mutation rewrites the response) wholesale. The raw length still
// drives hasMore, so a legitimately full page behaves as before.
const pageItems = (data) => {
    const raw = Array.isArray(data) ? data : readField(data, "items");
    if (!Array.isArray(raw)) return { items: [], rawLength: 0 };
    let rawLength = 0;
    try {
        rawLength = raw.length;
    } catch (_) {
        rawLength = 0;
    }
    let items;
    try {
        items = raw.slice(0, MAX_PAGE_ITEMS);
    } catch (_) {
        items = [];
    }
    return { items, rawLength: Number.isFinite(rawLength) ? rawLength : items.length };
};

export function cursorSortSupported(sort) {
    return sort == null || sort === "" || sort === "newest" || sort === "oldest";
}

// Normalise one /listings response into { items, nextCursor, hasMore }.
// `loaded` = items already on screen before this page (for the exact
// total check; approximate totals never end a cursor chain).
export function listingPageState(data, options) {
    const opts = asOptions(options);
    const limit = cleanLimit(readField(opts, "limit"), LISTINGS_PAGE_LIMIT);
    const loaded = cleanCount(readField(opts, "loaded"));
    const { items, rawLength } = pageItems(data);
    let nextCursor = Array.isArray(data) ? null : cleanCursor(readField(data, "next_cursor"));
    const total = Array.isArray(data) ? undefined : readField(data, "total");
    let hasMore;
    if (!rawLength || (!Array.isArray(data) && readField(data, "fuzzy") === true)) {
        hasMore = false;
    } else if (typeof total === "number" && Number.isSafeInteger(total)
        && total >= 0 && readField(data, "total_approx") !== true
        && loaded + rawLength >= total) {
        hasMore = false;
    } else if (nextCursor) {
        hasMore = true;
    } else {
        // Full page without a cursor: offset fallback page exists.
        // Short page: feed exhausted.
        hasMore = rawLength >= limit;
    }
    if (!hasMore) nextCursor = null;
    return { items, nextCursor, hasMore };
}

// Params for the page after `page` (1-based count of pages fetched).
// Uses the cursor when one is held and the sort supports it; otherwise
// the legacy offset page. Never sends both.
export function nextListingPageParams(options) {
    const opts = asOptions(options);
    const limit = cleanLimit(readField(opts, "limit"), LISTINGS_PAGE_LIMIT);
    const cursor = cleanCursor(readField(opts, "cursor"));
    if (cursor && cursorSortSupported(readField(opts, "sort"))) return { limit, cursor };
    return { limit, page: cleanCount(readField(opts, "page"), 1) + 1 };
}

// Only string / finite-number ids can be list keys; object, boolean,
// NaN or oversized ids are treated as "no id" (item kept, never
// deduped against a fabricated key). 1 and "1" stay distinct, as
// they were under the previous Set-of-raw-ids behaviour.
const idKey = (item) => {
    const id = readField(item, "id");
    if (typeof id === "string") {
        return id && id.length <= MAX_ID_LENGTH && !/[\u0000-\u001f\u007f]/.test(id)
            ? `s:${id}`
            : null;
    }
    if (typeof id === "number" && Number.isFinite(id)) return `n:${id}`;
    return null;
};

// Append a page without duplicating ids already shown (offset pages
// can overlap when new listings land between fetches; FlatList/grid
// keys must stay unique either way). Duplicates already inside `prev`
// are dropped too (first occurrence wins), a throwing id getter keeps
// its item instead of crashing, and the incoming scan is bounded —
// contract pages are 20/50 items, never thousands.
export function appendUniqueById(prev, next) {
    const before = Array.isArray(prev) ? prev : [];
    const incoming = Array.isArray(next) ? next : [];
    const seen = new Set();
    const result = [];
    for (const item of before) {
        const key = idKey(item);
        if (key !== null) {
            if (seen.has(key)) continue;
            seen.add(key);
        }
        result.push(item);
    }
    let scanned = 0;
    for (const item of incoming) {
        if (scanned >= MAX_APPEND_SCAN) break;
        scanned += 1;
        const key = idKey(item);
        if (key !== null) {
            if (seen.has(key)) continue;
            seen.add(key);
        }
        result.push(item);
    }
    return result;
}

// ---- Job applications cursor paging -----------------------------------
// Backend contract (backend/job_applications.py): passing cursor
// ("" = first page) returns {items, next_cursor}; omitting it keeps
// the legacy bare-array offset shape. Clients always opt in, and a
// bare-array reply (older backend) falls back to offset paging so a
// full first page is never silently truncated at the page size.
export const JOBS_PAGE_LIMIT = 50;

export function applicationPageState(data, options) {
    const limit = cleanLimit(readField(asOptions(options), "limit"), JOBS_PAGE_LIMIT);
    const { items, rawLength } = pageItems(data);
    if (Array.isArray(data)) {
        return { items, nextCursor: null, hasMore: rawLength >= limit };
    }
    const nextCursor = cleanCursor(readField(data, "next_cursor"));
    const hasMore = Boolean(rawLength && nextCursor);
    return { items, nextCursor: hasMore ? nextCursor : null, hasMore };
}

// First page opts into cursor mode; later pages pass the opaque
// cursor back, or offset when the backend answered the legacy shape.
export function applicationPageParams(options) {
    const opts = asOptions(options);
    const limit = cleanLimit(readField(opts, "limit"), JOBS_PAGE_LIMIT);
    const cursor = cleanCursor(readField(opts, "cursor"));
    if (cursor) return { limit, cursor };
    const offset = cleanCount(readField(opts, "offset"));
    if (offset > 0) return { limit, offset };
    return { limit, cursor: "" };
}
