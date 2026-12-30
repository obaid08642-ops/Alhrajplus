// S32b (U-082/U-083): card decision stats honesty + giveaway label.
const { cardStatsOf, giveawayBlockOf, CLAIM_STATUS_LABELS } = require("../lib/freeGrowth");

describe("cardStatsOf", () => {
    test("missing counters render nothing, never invented zeros", () => {
        expect(cardStatsOf({})).toBeNull();
        expect(cardStatsOf({ card_stats: { views: null } })).toBeNull();
        const s = cardStatsOf({ card_stats: { views: 0, favorites: 3 } });
        expect(s.views).toBe(0);
        expect(s.favorites).toBe(3);
        expect(s.ageDays).toBeNull();
    });
    test("response time needs >=3 measured samples", () => {
        const low = cardStatsOf({ card_stats: {
            views: 1, response: { bucket: "within_hour", samples: 2 } } });
        expect(low.responseBucket).toBeNull();
        const ok = cardStatsOf({ card_stats: {
            response: { bucket: "same_day", samples: 7 } } });
        expect(ok.responseBucket).toBe("same_day");
        expect(ok.responseSamples).toBe(7);
    });
    test("malformed payloads degrade to null", () => {
        expect(cardStatsOf(null)).toBeNull();
        expect(cardStatsOf({ card_stats: "x" })).toBeNull();
        expect(cardStatsOf({ card_stats: { views: "x" } })).toBeNull();
    });
});

describe("giveawayBlockOf", () => {
    test("only labelled intentional zero earns the badge", () => {
        expect(giveawayBlockOf({ price: null })).toBeNull();
        expect(giveawayBlockOf({ price: 1 })).toBeNull();
        const b = giveawayBlockOf({ giveaway_block: {
            kind: "reuse", pickup_only: true, state: "available" } });
        expect(b.kind).toBe("reuse");
        expect(b.claimed).toBe(false);
    });
});

describe("claim lifecycle labels", () => {
    test("every claim status has a label, none ends at pending only", () => {
        expect(Object.keys(CLAIM_STATUS_LABELS).sort()).toEqual(
            ["accepted", "cancelled", "declined", "pending"]);
        for (const label of Object.values(CLAIM_STATUS_LABELS)) {
            expect(typeof label).toBe("string");
            expect(label.length).toBeGreaterThan(0);
        }
    });
});
