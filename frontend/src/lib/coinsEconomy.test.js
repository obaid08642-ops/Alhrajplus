import { fill, featureProducts, levelProgress, quoteBlock, pendingSummary, purposeLabelKey } from "./coinsEconomy";

test("featureProducts keeps only 1h/2h/24h, sorted, with fallback", () => {
    const products = featureProducts([
        { id: "boost_7d", cost: 500, duration_hours: 168 },
        { id: "feature_24h", cost: 100, duration_hours: 24 },
        { id: "feature_1h", cost: 15, duration_hours: 1 },
        { id: "boost_72h", cost: 250, duration_hours: 72 },
        { id: "feature_2h", cost: 25, duration_hours: 2 },
    ]);
    expect(products.map((p) => p.id)).toEqual(["feature_1h", "feature_2h", "feature_24h"]);
    expect(featureProducts([]).map((p) => p.duration_hours)).toEqual([1, 2, 24]);
    expect(featureProducts(null).map((p) => p.cost)).toEqual([15, 25, 100]);
});

test("levelProgress mirrors backend thresholds", () => {
    expect(levelProgress({ level: 1, approved_listings: 5, qualified_invites: 0 }))
        .toMatchObject({ nextLevel: 2, percent: 50, needApproved: 5, needInvites: 5 });
    expect(levelProgress({ level: 1, approved_listings: 0, qualified_invites: 4 }).percent).toBe(80);
    expect(levelProgress({ level: 2, approved_listings: 25, qualified_invites: 5 }))
        .toMatchObject({ nextLevel: 3, percent: 50, needApproved: 25, needInvites: 20 });
    expect(levelProgress({ level: 3, approved_listings: 60, qualified_invites: 10 }))
        .toMatchObject({ nextLevel: 4, percent: 40, needInvites: 15 });
    expect(levelProgress({ level: 4, approved_listings: 0, qualified_invites: 30 }))
        .toMatchObject({ nextLevel: null, percent: 100 });
    expect(levelProgress(null)).toMatchObject({ level: 1, percent: 0 });
});

test("quoteBlock prioritises spend lock, concurrent, cap, balance", () => {
    const base = { balance: 200, final_cost: 100, spend_gate: { allowed: true } };
    expect(quoteBlock(null)).toBe("loading");
    expect(quoteBlock(base)).toBeNull();
    expect(quoteBlock({ ...base, spend_gate: { allowed: false } })).toBe("spend_locked");
    expect(quoteBlock({ ...base, concurrent_reached: true, cap_reached: true })).toBe("concurrent");
    expect(quoteBlock({ ...base, cap_reached: true })).toBe("cap");
    expect(quoteBlock({ ...base, balance: 99 })).toBe("insufficient");
    // Scarcity price is confirmable, never a block by itself.
    expect(quoteBlock({ ...base, scarcity_applied: true, final_cost: 150 })).toBeNull();
});

test("pendingSummary totals holds and finds earliest release", () => {
    const summary = pendingSummary({
        pending_coins: 45,
        pending_publish: [{ amount: 25, release_at: "2026-12-14T00:00:00Z" }],
        pending_rollover: [{ amount: 20, release_at: "2027-01-01T00:00:00Z" }],
    });
    expect(summary).toEqual({ total: 45, earliestRelease: "2026-12-14T00:00:00Z", count: 2 });
    expect(pendingSummary(null)).toEqual({ total: 0, earliestRelease: null, count: 0 });
});

test("purposeLabelKey maps earn/spend purposes, unknown falls back", () => {
    expect(purposeLabelKey({ purpose: "publish_reward" })).toBe("مكافأة نشر إعلان معتمد"); // i18n-data
    expect(purposeLabelKey({ purpose: "listing_boost" })).toBe("تمييز إعلان"); // i18n-data
    expect(purposeLabelKey({ purpose: "coins_expired" })).toBe("انتهاء صلاحية Coins"); // i18n-data
    expect(purposeLabelKey({ purpose: "mystery" })).toBeNull();
    expect(fill("كسبت {earned} من {cap}", { earned: 5, cap: 600 })).toBe("كسبت 5 من 600"); // i18n-data
});

test("malformed config/quote/ledger shapes fail closed, never truncate", () => {
    // bool is not a 1-coin/1h product; fractional/negative cost unusable.
    expect(featureProducts([
        { id: "x", cost: true, duration_hours: true },
        { id: "y", cost: 1.9, duration_hours: 2 },
        { id: "z", cost: -5, duration_hours: 24 },
        { id: "ok", cost: 15, duration_hours: 1 },
    ]).map((p) => p.id)).toEqual(["ok"]);
    // NaN/bool/negative quote numbers must not open the confirm gate.
    expect(quoteBlock({ balance: "abc", final_cost: 100 })).toBe("insufficient");
    expect(quoteBlock({ balance: 0, final_cost: "abc" })).toBe("insufficient");
    expect(quoteBlock({ balance: true, final_cost: true })).toBe("insufficient");
    expect(quoteBlock({ balance: 0, final_cost: -100 })).toBe("insufficient");
    expect(quoteBlock({ balance: 100, final_cost: 100 })).toBeNull();
    // Fractional level/counts do not invent progress.
    expect(levelProgress({ level: 2.5, approved_listings: 25, qualified_invites: 5 }))
        .toMatchObject({ level: 1, nextLevel: 2 });
    expect(levelProgress({ level: 1, approved_listings: Infinity, qualified_invites: 1.9 }))
        .toMatchObject({ approved: 0, invites: 0, percent: 0, needInvites: 5 });
    expect(pendingSummary({
        pending_coins: "abc",
        pending_publish: [{ amount: 1.9, release_at: "2027-01-01T00:00:00Z" }],
    })).toEqual({ total: 0, earliestRelease: "2027-01-01T00:00:00Z", count: 1 });
    // Inherited Object members are not ledger purposes.
    expect(purposeLabelKey({ purpose: "toString" })).toBeNull();
    expect(purposeLabelKey({ purpose: "constructor" })).toBeNull();
    expect(purposeLabelKey({ purpose: "__proto__" })).toBeNull();
    expect(purposeLabelKey({ purpose: "toString", type: "listing_boost" }))
        .toBe("تمييز إعلان"); // i18n-data
});
