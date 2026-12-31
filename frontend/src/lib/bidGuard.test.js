import { bidReference, bidSummary, isTenfoldBid, TENFOLD_FACTOR }
    from "./bidGuard";

describe("P4 bid guard", () => {
    test("reference prefers current, then starting, then minimum", () => {
        expect(bidReference({ current: 500, starting: 100, minRequired: 510 })).toBe(500);
        expect(bidReference({ current: 0, starting: 100, minRequired: 110 })).toBe(100);
        expect(bidReference({ minRequired: 110 })).toBe(110);
        expect(bidReference({})).toBe(0);
        expect(bidReference({ current: "x", starting: -5 })).toBe(0);
    });

    test("tenfold boundary is inclusive (extra-zero typo)", () => {
        expect(TENFOLD_FACTOR).toBe(10);
        expect(isTenfoldBid(9999, 1000)).toBe(false);
        expect(isTenfoldBid(10000, 1000)).toBe(true);
        expect(isTenfoldBid(10001, 1000)).toBe(true);
        expect(isTenfoldBid(1000, 0)).toBe(false);
        expect(isTenfoldBid(0, 1000)).toBe(false);
    });

    test("summary carries amount, reference, increase and flag", () => {
        expect(bidSummary({ amount: 1200, current: 1000, minRequired: 1050 }))
            .toEqual({ amount: 1200, reference: 1000, increase: 200, ratio: 1.2, tenfold: false });
        const big = bidSummary({ amount: 10000, current: 1000 });
        expect(big.tenfold).toBe(true);
        expect(big.ratio).toBe(10);
        expect(bidSummary({ amount: "bad" }).amount).toBe(0);
    });
});
