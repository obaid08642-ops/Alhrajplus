// Final sweep A adjacent helpers: bundle totals mirror the backend
// law (2-10 items, 1-90% discount), rental days are inclusive,
// reserved/mode reads never invent state.
import {
    bundleTotals, isReserved, labelOf, modeOf, rentalDays,
    MODE_LABELS,
} from "../lib/adjacent";

describe("adjacent helpers", () => {
    test("bundle totals apply the discount once", () => {
        expect(bundleTotals([100, 200], 10)).toEqual({
            subtotal: 300, discountAmount: 30, total: 270,
        });
    });

    test("bundle bounds refuse out-of-law inputs", () => {
        expect(bundleTotals([100], 10)).toBeNull();
        expect(bundleTotals(Array(11).fill(10), 10)).toBeNull();
        expect(bundleTotals([100, 100], 0)).toBeNull();
        expect(bundleTotals([100, 100], 91)).toBeNull();
        expect(bundleTotals([100, 1], 10)).toBeNull();
    });

    test("rental days are inclusive and validated", () => {
        expect(rentalDays("2026-12-20", "2026-12-22")).toBe(3);
        expect(rentalDays("2026-12-22", "2026-12-20")).toBeNull();
        expect(rentalDays("", "2026-12-20")).toBeNull();
    });

    test("reserved only while the hold is live", () => {
        const future = new Date(Date.now() + 3600e3).toISOString();
        const past = new Date(Date.now() - 3600e3).toISOString();
        expect(isReserved({
            reservation: { status: "reserved", expires_at: future },
        })).toBe(true);
        expect(isReserved({
            reservation: { status: "reserved", expires_at: past },
        })).toBe(false);
        expect(isReserved({})).toBe(false);
    });

    test("mode defaults to standard, labels resolve", () => {
        expect(modeOf({})).toBe("standard");
        expect(modeOf({ listing_mode: "barter" })).toBe("barter");
        expect(modeOf({ listing_mode: "bogus" })).toBe("standard");
        expect(labelOf(MODE_LABELS, "rental")).toBeTruthy();
        expect(labelOf(MODE_LABELS, "bogus")).toBeNull();
    });
});
