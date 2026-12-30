// S15 web contracts: compare set cap/merge, favorite check-batch
// coalescing, buy/follow notification deep links.
import api from "@/lib/api";
import {
    compareIds, setCompareIds, toggleCompareId, syncCompareFromAccount,
} from "@/lib/compareStore";
import {
    checkFavoriteBatched, clearFavoriteCache,
} from "@/lib/favoriteBatcher";
import { notificationUrl } from "@/lib/notificationLinks";

jest.mock("@/lib/api", () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(() => Promise.resolve({})) },
}));

beforeEach(() => {
    localStorage.clear();
    clearFavoriteCache();
    jest.clearAllMocks();
    api.put.mockResolvedValue({});
});

test("compare set caps at 4 and toggles", () => {
    for (const id of ["a", "b", "c", "d"]) toggleCompareId(id);
    expect(compareIds()).toEqual(["a", "b", "c", "d"]);
    expect(toggleCompareId("e").full).toBe(true);
    expect(compareIds()).toHaveLength(4);
    toggleCompareId("b");
    expect(compareIds()).toEqual(["a", "c", "d"]);
});

test("compare sync merges account + local without loss", async () => {
    setCompareIds(["local1"], { sync: false });
    api.get.mockResolvedValue({ data: { ids: ["acct1", "acct2"] } });
    const merged = await syncCompareFromAccount();
    expect(merged).toEqual(["acct1", "acct2", "local1"]);
});

test("favorite checks coalesce into one check-batch", async () => {
    api.get.mockResolvedValue({
        data: { checks: { a: true, b: false }, favorited_ids: ["a"] },
    });
    const [a, b] = await Promise.all([
        checkFavoriteBatched("a"), checkFavoriteBatched("b"),
    ]);
    expect([a, b]).toEqual([true, false]);
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith("/favorites/check-batch",
        { params: { ids: "a,b" } });
});

test("buy and follow notifications deep-link correctly", () => {
    expect(notificationUrl({
        type: "buy_request_match", deep_link: "/buy-requests?request=r1",
    })).toBe("/buy-requests?request=r1");
    expect(notificationUrl({ type: "buy_request_response" }))
        .toBe("/buy-requests");
    expect(notificationUrl({
        type: "follow_new_listing", listing_id: "l9",
    })).toBe("/listing/l9");
});
