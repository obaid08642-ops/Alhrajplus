import {
    labelOf, MODE_LABELS, bundleTotals, rentalDays, isReserved,
} from "./adjacent";

test("healthy labels, bundle, rental and reservation unchanged", () => {
    expect(labelOf(MODE_LABELS, "barter")).not.toBeNull();
    expect(bundleTotals([100, 50], 10)).toEqual({
        subtotal: 150, discountAmount: 15, total: 135 });
    expect(rentalDays("2026-01-01", "2026-01-03")).toBe(3);
    expect(isReserved({ reservation: { status: "reserved" } }))
        .toBe(true);
});

test("inherited keys are unknown codes, never functions/objects", () => {
    expect(labelOf(MODE_LABELS, "toString")).toBeNull();
    expect(labelOf(MODE_LABELS, "constructor")).toBeNull();
    expect(labelOf(MODE_LABELS, "__proto__")).toBeNull();
    expect(labelOf(null, "barter")).toBeNull();
});

test("malformed bundle inputs give no preview, never crash/invent", () => {
    expect(bundleTotals("100", 10)).toBeNull();
    expect(bundleTotals({ 0: 100, 1: 50, length: 2 }, 10)).toBeNull();
    expect(bundleTotals([100, 100], true)).toBeNull();
    expect(bundleTotals([100, 100], "10")).toBeNull();
    expect(bundleTotals(["100", 50], 10)).toBeNull();
    expect(bundleTotals([100, 2e12], 10)).toBeNull();
    expect(bundleTotals([100, NaN], 10)).toBeNull();
});

test("impossible rental dates are null, not rolled over", () => {
    expect(rentalDays("2026-02-30", "2026-03-02")).toBeNull();
    expect(rentalDays("2026-13-01", "2026-13-02")).toBeNull();
    expect(rentalDays(null, "2026-01-02")).toBeNull();
    expect(rentalDays("2026-01-03", "2026-01-01")).toBeNull();
});

test("malformed reservation expiry never frees a held listing", () => {
    expect(isReserved({ reservation: {
        status: "reserved", expires_at: "garbage" } })).toBe(true);
    expect(isReserved({ reservation: {
        status: "reserved",
        expires_at: "2000-01-01T00:00:00Z" } })).toBe(false);
});
