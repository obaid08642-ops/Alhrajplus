// Discover slice 1 (2027-01-01): home/browse/search/detail/similar/
// favorites/compare defects found by inspection, pinned as regressions.
import { readFileSync } from "fs";
import { join } from "path";
import api from "@/lib/api";
import { checkFavoriteBatched, clearFavoriteCache } from "@/lib/favoriteBatcher";

jest.mock("@/lib/api", () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(() => Promise.resolve({})) },
}));

const src = (rel) => readFileSync(join(__dirname, "..", rel), "utf8");

beforeEach(() => {
    localStorage.clear();
    clearFavoriteCache();
    jest.clearAllMocks();
});

test("favorite check-batch chunks past 100 instead of hanging waiters", async () => {
    api.get.mockImplementation((_url, { params }) => Promise.resolve({
        data: {
            checks: Object.fromEntries(
                params.ids.split(",").map((id) => [id, id === "id-150"])),
            favorited_ids: ["id-150"],
        },
    }));
    const ids = Array.from({ length: 150 }, (_, i) => `id-${i + 1}`);
    const values = await Promise.all(
        ids.map((id) => checkFavoriteBatched(id, "user-1")));
    expect(values).toHaveLength(150);
    expect(values[149]).toBe(true);
    expect(values[0]).toBe(false);
    expect(api.get).toHaveBeenCalledTimes(2);
    for (const call of api.get.mock.calls) {
        expect(call[1].params.ids.split(",").length).toBeLessThanOrEqual(100);
    }
});

test("country-prefixed search/map/favorites routes exist", () => {
    const app = src("App.js");
    for (const seg of ["search", "map", "favorites"]) {
        expect(app).toContain("path={`/${cc}/" + seg + "`}");
    }
    // Public search/map sync browsing country from the link;
    // favorites (account) must not appear in the sync alternation.
    // Combined: legal pages (privacy slice) sit between compare and
        // search|map in the one country-sync alternation.
        expect(app).toContain("compare|terms|privacy|refunds|safety|about|contact|search|map");
    const collection = src("pages/AccountCollectionPage.js");
    expect(collection).toContain("barePathOf(safeStr(location?.pathname");
});

test("search load-more keeps the condition filter", () => {
    const search = src("pages/SearchAndMap.js");
    expect(search).toContain(
        "if (CONDITION_VALUES.includes(rawBase.condition)) base.condition = rawBase.condition;");
});

test("viewing a compare link never writes the viewer's set", () => {
    const compare = src("pages/ComparePage.js");
    expect(compare).not.toContain("syncCompareFromAccount");
    expect(compare).not.toContain(
        "setCompareIds(payload.items");
    expect(compare).toContain('data-testid="compare-clear"');
    expect(compare).toContain("compare-remove-${id}");
    // Duplicate ids dedupe before the >=2 gate (no server 422).
    expect(compare).toContain("new Set((searchParams.get(\"ids\")");
});

test("compare-full tap and favorite toggles give feedback/cache sync", () => {
    expect(src("components/listings/ListingCard.js"))
        .toContain("if (result.full) toast.error");
    const detail = src("pages/ListingDetail.js");
    expect(detail).toContain("if (r.full) toast.error");
    expect(detail).toContain("setFavoriteCached(listing.id");
    expect(src("pages/AccountCollectionPage.js"))
        .toContain("setFavoriteCached(id, false, userId)");
});

test("home wide layout reuses the real card actions", () => {
    const home = src("pages/HomePage.js");
    expect(home).toContain('<ListingCard listing={l} layout="list" />');
    expect(home).not.toContain("function WideListingCard");
});
