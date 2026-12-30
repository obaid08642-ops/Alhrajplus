import {
  featuredState, inviteLink, normalizeAdminReferrals, normalizeCoinsMe,
  normalizeEconomyConfig, normalizeLedger, normalizeReferral,
  normalizeSpendResult, purposeLabelKey, referralOpenPayload, spendPayload,
} from "./earnedCoins";

describe("earned-only coins contract normalization", () => {
  test("coins/me with nested config packages + reward", () => {
    const coins = normalizeCoinsMe({
      balance: "120",
      config: {
        referral_coins: 20,
        referral_invitee_coins: 10,
        boost_products: [
          { id: "feature_24h", cost: 100, duration_hours: 24 },
          { id: "feature_1h", cost: 15, duration_hours: 1 },
          { id: "bad", cost: 0, duration_hours: 1 },
          { id: "feature_1h", cost: 99, duration_hours: 1 },
        ],
      },
    });
    expect(coins.balance).toBe(120);
    expect(coins.rewardCoins).toBe(20);
    expect(coins.inviteeRewardCoins).toBe(10);
    expect(coins.packages.map((p) => p.id)).toEqual(["feature_1h", "feature_24h"]);
  });

  test("packages at top level; invalid balance is unknown, not zero", () => {
    expect(normalizeCoinsMe({ packages: [{ id: "p1", cost: 5, duration_days: 2 }] }))
      .toMatchObject({ balance: null, packages: [{ id: "p1", cost: 5, duration_hours: 48 }] });
    expect(normalizeCoinsMe({ balance: "abc" })).toBeNull();
    expect(normalizeCoinsMe(null)).toBeNull();
    expect(normalizeEconomyConfig({ boost_products: [], referral_coins: 7 }).rewardCoins).toBe(7);
  });

  test("ledger array and wrapped shapes, purpose labels", () => {
    const rows = normalizeLedger({ items: [
      { id: 1, amount: 20, purpose: "qualified_referral", created_at: "2026-12-30T00:00:00Z" },
      { id: 2, amount: -15, type: "listing_boost", created_at: "2026-12-30T01:00:00Z" },
      { id: 2, amount: -15, purpose: "listing_feature" },
      { id: "x", amount: "nope" },
    ] });
    expect(rows).toHaveLength(2);
    expect(purposeLabelKey(rows[0])).toBe("مكافأة دعوة مؤهلة"); // i18n-data: key under test
    expect(purposeLabelKey(rows[1])).toBe("تمييز إعلان بالعملات المكتسبة"); // i18n-data: key under test
    expect(normalizeLedger([{ id: "a", amount: 5 }])).toHaveLength(1);
  });

  test("referral shapes + invite link building", () => {
    const ref = normalizeReferral({
      referral_code: "ABC123", invited_count: 3, qualified_count: 2, reward_coins: 20,
    });
    expect(ref).toMatchObject({ code: "ABC123", invitedCount: 3, qualifiedCount: 2, rewardCoins: 20 });
    expect(inviteLink(ref, "https://www.shaary.net"))
      .toBe("https://www.shaary.net/register?ref=ABC123");
    expect(inviteLink({ code: "X", link: "https://www.shaary.net/register?ref=X" }, ""))
      .toBe("https://www.shaary.net/register?ref=X");
    expect(normalizeReferral({})).toBeNull();
    expect(referralOpenPayload("ABC123"))
      .toEqual({ code: "ABC123", referral_code: "ABC123" });
    expect(referralOpenPayload("ABC123", "visitor_123"))
      .toEqual({ code: "ABC123", referral_code: "ABC123", visitor_id: "visitor_123" });
    expect(referralOpenPayload("bad code!")).toBeNull();
  });

  test("spend payload + result (new and old field names)", () => {
    expect(spendPayload("l1", { id: "feature_1h", kind: "feature" }, "key-1")).toEqual({
      listing_id: "l1", product_id: "feature_1h",
      purpose: "feature", idempotency_key: "key-1",
    });
    expect(spendPayload("l1", "feature_1h", "key-1")).toEqual({
      listing_id: "l1", product_id: "feature_1h", idempotency_key: "key-1",
    });
    expect(spendPayload("", "feature_1h", "key-1")).toBeNull();
    expect(normalizeSpendResult(
      { balance_after: 105, cost: 15, featured_until: "2026-12-31T00:00:00Z" },
      { cost: 15, productId: "feature_1h" },
    )).toMatchObject({ balanceAfter: 105, cost: 15, isFeatured: true });
    expect(normalizeSpendResult(
      { balance: 90, is_boosted: true, boost_until: "2026-12-31T00:00:00Z" }, {},
    )).toMatchObject({ balanceAfter: 90, isFeatured: true });
  });

  test("featured badge state: expired never shows as featured", () => {
    const now = Date.parse("2026-12-30T00:00:00Z");
    expect(featuredState({ is_featured: true, featured_until: "2026-12-31T00:00:00Z" }, now).featured).toBe(true);
    expect(featuredState({ is_boosted: true, boost_until: "2026-12-29T00:00:00Z" }, now).featured).toBe(false);
    expect(featuredState({ is_featured: true }, now).featured).toBe(true);
    expect(featuredState({}, now).featured).toBe(false);
  });

  test("admin referral rows are read-only normalized", () => {
    const rows = normalizeAdminReferrals([
      { id: "r1", inviter_code: "ABC", invitee_id: "u1", status: "qualified", reward_points: 20, created_at: "2026-12-30T00:00:00Z" },
      { id: "r2", status: "weird" },
    ]);
    expect(rows[0]).toMatchObject({ inviterCode: "ABC", status: "qualified", rewardCoins: 20 });
    expect(rows[1].status).toBe("");
  });
});
