import {
    normRating, normRatingsPage, ratingPayload, ownRatingFor, mergeRatingItems,
} from "./sellerRatings";

const row = {
    id: "r1", seller_id: "s1", listing_id: "l1", stars: 4, body: "Great dealing",
    status: "visible", buyer: { id: "b1", display_name: "Ahmed" },
    created_at: 1767000000000, updated_at: 1767000000000,
};

test("real backend page shape normalizes (items/body/buyer/aggregate)", () => {
    const page = normRatingsPage({
        seller: { id: "s1" },
        aggregate: { count: 3, average: 4.333, distribution: { 5: 2, 3: 1 } },
        items: [row],
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
        id: "r1", stars: 4, body: "Great dealing",
        buyer: { id: "b1", display_name: "Ahmed" },
    });
    expect(page.aggregate).toEqual({
        count: 3, average: 4.33,
        distribution: { 1: 0, 2: 0, 3: 1, 4: 0, 5: 2 },
    });
});

test("old broken shape (bare array, comment/author) yields honest empty", () => {
    expect(normRatingsPage([{ id: "x", stars: 5, comment: "hi",
        author: { name: "n" } }]).items).toEqual([]);
    expect(normRatingsPage(null).aggregate)
        .toEqual({ count: 0, average: null,
                   distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });
    // average is null when there are no ratings, never a fake 0
    expect(normRatingsPage({ aggregate: { count: 0, average: 0 },
        items: [] }).aggregate.average).toBeNull();
});

test("malformed rows dropped, never crash or invent stars", () => {
    expect(normRating(null)).toBeNull();
    expect(normRating({ id: "a", stars: 0 })).toBeNull();
    expect(normRating({ id: "a", stars: 6 })).toBeNull();
    expect(normRating({ id: "a", stars: "5" })).toBeNull();
    expect(normRating({ stars: 5 })).toBeNull();
    expect(normRating({ id: "a b", stars: 5 })).toBeNull();
    const page = normRatingsPage({ items: [row, row, "junk", null,
        { id: "r2", stars: 5, body: 42, buyer: "x" }] });
    expect(page.items.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(page.items[1].body).toBe("");
    expect(page.items[1].buyer.display_name).toBe("");
});

test("payload requires listing context and valid stars/body", () => {
    expect(ratingPayload({ listingId: "l1", stars: 5, body: " excellent " }))
        .toEqual({ listing_id: "l1", stars: 5, body: "excellent" });
    expect(ratingPayload({ stars: 5, body: "x" })).toBeNull();
    expect(ratingPayload({ listingId: "l1", stars: 0 })).toBeNull();
    expect(ratingPayload({ listingId: "l1", stars: 3.5 })).toBeNull();
    expect(ratingPayload({ listingId: "l1", stars: 5,
        body: "x".repeat(1001) })).toBeNull();
    expect(ratingPayload()).toBeNull();
});

test("own rating found only for same buyer + listing", () => {
    const items = normRatingsPage({ items: [row] }).items;
    expect(ownRatingFor(items, "b1", "l1")?.id).toBe("r1");
    expect(ownRatingFor(items, "b2", "l1")).toBeNull();
    expect(ownRatingFor(items, "b1", "l2")).toBeNull();
    expect(ownRatingFor(items, null, "l1")).toBeNull();
});

test("merge dedupes by id across pages", () => {
    const merged = mergeRatingItems([row],
        [row, { ...row, id: "r2", stars: 2 }]);
    expect(merged.map((r) => r.id)).toEqual(["r1", "r2"]);
});
