import {
    LISTINGS_PAGE_LIMIT,
    cursorSortSupported,
    listingPageState,
    nextListingPageParams,
    appendUniqueById,
    JOBS_PAGE_LIMIT,
    applicationPageParams,
    applicationPageState,
} from "../lib/cursorPaging";

const page = (n, extra = {}) => ({
    items: Array.from({ length: n }, (_, i) => ({ id: `l${i}` })),
    ...extra,
});

test("only newest/oldest (or the default sort) support a cursor", () => {
    expect(cursorSortSupported(undefined)).toBe(true);
    expect(cursorSortSupported("newest")).toBe(true);
    expect(cursorSortSupported("oldest")).toBe(true);
    for (const sort of ["price_asc", "price_desc", "popular", "nearest", "farthest"]) {
        expect(cursorSortSupported(sort)).toBe(false);
    }
});

test("full page with next_cursor keeps paging by cursor", () => {
    const state = listingPageState(
        page(LISTINGS_PAGE_LIMIT, { next_cursor: "abc", total: null }));
    expect(state.hasMore).toBe(true);
    expect(state.nextCursor).toBe("abc");
    expect(nextListingPageParams({ cursor: state.nextCursor, page: 1, sort: "newest" }))
        .toEqual({ limit: LISTINGS_PAGE_LIMIT, cursor: "abc" });
});

test("cursor is never sent for offset-only sorts; page fallback instead", () => {
    expect(nextListingPageParams({ cursor: "abc", page: 2, sort: "price_asc" }))
        .toEqual({ limit: LISTINGS_PAGE_LIMIT, page: 3 });
    expect(nextListingPageParams({ cursor: null, page: 1, sort: "newest" }))
        .toEqual({ limit: LISTINGS_PAGE_LIMIT, page: 2 });
});

test("full page without next_cursor falls back to offset paging", () => {
    // Offset-only sort, or an older backend that emits no cursor.
    const state = listingPageState(page(LISTINGS_PAGE_LIMIT, { next_cursor: null }));
    expect(state.hasMore).toBe(true);
    expect(state.nextCursor).toBeNull();
});

test("short or empty page ends the feed", () => {
    expect(listingPageState(page(3, { next_cursor: null })).hasMore).toBe(false);
    expect(listingPageState(page(0, { next_cursor: "abc" })))
        .toMatchObject({ hasMore: false, nextCursor: null });
    expect(listingPageState(null)).toMatchObject({ items: [], hasMore: false });
    expect(listingPageState([{ id: "x" }]).items).toHaveLength(1);
});

test("exact total reached ends the feed even on a full cursor page", () => {
    const state = listingPageState(
        page(LISTINGS_PAGE_LIMIT, { next_cursor: "abc", total: 40 }),
        { loaded: 20 });
    expect(state).toMatchObject({ hasMore: false, nextCursor: null });
});

test("approximate total never ends a cursor chain", () => {
    const state = listingPageState(
        page(LISTINGS_PAGE_LIMIT,
            { next_cursor: "abc", total: 1000, total_approx: true }),
        { loaded: 1000 });
    expect(state).toMatchObject({ hasMore: true, nextCursor: "abc" });
});

test("fuzzy fallback page is never paged further", () => {
    const state = listingPageState(
        page(LISTINGS_PAGE_LIMIT, { next_cursor: null, fuzzy: true }));
    expect(state.hasMore).toBe(false);
});

test("appendUniqueById drops overlap from shifted offset pages", () => {
    const prev = [{ id: "a" }, { id: "b" }];
    expect(appendUniqueById(prev, [{ id: "b" }, { id: "c" }, { title: "no-id" }])
        .map((it) => it.id)).toEqual(["a", "b", "c", undefined]);
    expect(appendUniqueById(null, null)).toEqual([]);
});

test("job applications opt into cursor mode on the first page", () => {
    expect(applicationPageParams()).toEqual({ limit: JOBS_PAGE_LIMIT, cursor: "" });
    expect(applicationPageParams({ cursor: "abc", offset: 50 }))
        .toEqual({ limit: JOBS_PAGE_LIMIT, cursor: "abc" });
    // Legacy bare-array backend: offset fallback, never truncated.
    expect(applicationPageParams({ cursor: null, offset: 50 }))
        .toEqual({ limit: JOBS_PAGE_LIMIT, offset: 50 });
});

test("applicationPageState reads cursor and legacy shapes", () => {
    const full = Array.from({ length: JOBS_PAGE_LIMIT }, (_, i) => ({ id: `a${i}` }));
    expect(applicationPageState({ items: full, next_cursor: "n" }))
        .toMatchObject({ hasMore: true, nextCursor: "n" });
    expect(applicationPageState({ items: full, next_cursor: null }))
        .toMatchObject({ hasMore: false, nextCursor: null });
    expect(applicationPageState({ items: [], next_cursor: "n" }).hasMore).toBe(false);
    expect(applicationPageState(full)).toMatchObject({ hasMore: true, nextCursor: null });
    expect(applicationPageState([{ id: "a" }]).hasMore).toBe(false);
    expect(applicationPageState(null)).toMatchObject({ items: [], hasMore: false });
});

test("short-videos shape: total null + next_cursor pages, exact total ends", () => {
    // Backend /listings/short-videos (axis B): total is null while a
    // next page exists, exact only when the chain is exhausted.
    const p1 = listingPageState(page(LISTINGS_PAGE_LIMIT,
        { next_cursor: "sv1", total: null }));
    expect(p1).toMatchObject({ hasMore: true, nextCursor: "sv1" });
    const last = listingPageState(page(3, { next_cursor: null, total: 3 }));
    expect(last).toMatchObject({ hasMore: false, nextCursor: null });
    // Reels append: overlapping ids from the supplementary feed drop.
    expect(appendUniqueById([{ id: "r1" }], [{ id: "r1" }, { id: "r2" }])
        .map((it) => it.id)).toEqual(["r1", "r2"]);
});
