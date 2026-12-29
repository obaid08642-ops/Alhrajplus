import {
  safeCountryScope, normalizeAdminSearch, filterAdminTabs, toggleFavorite,
  pushRecent, readKeyList, writeKeyList, applyUserSegment, segmentCounts,
  sanitizeSavedViews, planBulkAction, csvCell, toCsv, compareValues,
  compareDailySeries, filterAuditLogs, auditSummary, userReviewFlags,
  BULK_ACTIONS, USER_SEGMENTS, PERMISSION_MATRIX,
} from "./adminCrm";

describe("adminCrm healthy behaviour preserved", () => {
  test("country scope, Arabic search, tabs", () => {
    expect(safeCountryScope("eg")).toBe("EG");
    expect(safeCountryScope("XX")).toBe("ALL");
    expect(normalizeAdminSearch("الإعلانات")).toBe(normalizeAdminSearch("اعلانات")); // i18n-data: Arabic search/tab fixtures, not UI copy
    const tabs = [{ key: "users", label: "المستخدمون" }, { key: "listings", label: "الإعلانات" }]; // i18n-data: Arabic search/tab fixtures, not UI copy
    expect(filterAdminTabs(tabs, "اعلانات").map((x) => x.key)).toEqual(["listings"]); // i18n-data: Arabic search/tab fixtures, not UI copy
    expect(filterAdminTabs(tabs, "")).toHaveLength(2);
  });
  test("favorites/recents/segments/bulk/csv/compare", () => {
    expect(toggleFavorite(["users"], "listings")).toEqual(["listings", "users"]);
    expect(toggleFavorite(["listings", "users"], "listings")).toEqual(["users"]);
    expect(pushRecent(["users"], "listings")).toEqual(["listings", "users"]);
    const users = [
      { id: "1", verified: true }, { id: "2", verified: false },
      { id: "3", banned: true },
    ];
    expect(applyUserSegment(users, "verified").map((u) => u.id)).toEqual(["1"]);
    expect(segmentCounts(users).banned).toBe(1);
    expect(planBulkAction("verify", ["2"], users)).toEqual({ ok: true, reason: "", ids: ["2"] });
    expect(planBulkAction("ban", ["2"], users).ok).toBe(false);
    expect(csvCell("=cmd")).toBe("'=cmd");
    expect(toCsv(["a"], [["1"]])).toContain("a\r\n1");
    expect(compareValues(150, 100)).toMatchObject({ delta: 50, pct: 50, direction: "up" });
    expect(compareDailySeries([
      { date: "1", events: 10 }, { date: "2", events: 20 },
    ])).toMatchObject({ current: 20, previous: 10 });
  });
});

describe("adminCrm malformed inputs fail closed, never throw", () => {
  const evil = { toString() { throw new Error("boom"); } };
  test("throwing/huge values", () => {
    expect(normalizeAdminSearch(evil)).toBe("");
    expect(normalizeAdminSearch("x".repeat(100000))).toHaveLength(120);
    expect(safeCountryScope("E".repeat(100000))).toBe("ALL");
    expect(csvCell(evil)).toBe("");
    expect(csvCell("  =cmd")).toBe("'  =cmd");
    expect(csvCell("|cmd")).toBe("'|cmd");
    expect(compareValues(evil, "5")).toMatchObject({ current: 0, previous: 5 });
    expect(filterAdminTabs([{ key: "x", get label() { throw new Error("x"); } }], "x")).toEqual([]);
  });
  test("bounded lists and storage", () => {
    expect(toggleFavorite([], "listings", -1)).toEqual(["listings"]);
    expect(toggleFavorite([], "BAD KEY!")).toEqual([]);
    expect(pushRecent([], "x".repeat(5000))).toEqual([]);
    const store = { v: "x".repeat(100000), getItem() { return this.v; }, setItem(k, v) { this.v = v; } };
    expect(readKeyList(store, "k")).toEqual([]);
    writeKeyList(store, "k", ["users", "BAD!", "x".repeat(500)]);
    expect(JSON.parse(store.v)).toEqual(["users"]);
    expect(sanitizeSavedViews([{ name: "v\u202e", filters: { q: "a\u0000b", country_code: "eg" } }], 1e9))
      .toEqual([{ name: "v", filters: { q: "ab", country_code: "EG", banned: "", verified: "", segment: "all" } }]);
  });
  test("bulk/audit/flags bounds and frozen constants", () => {
    const users = Array.from({ length: 60 }, (_, i) => ({ id: String(i), verified: false }));
    const plan = planBulkAction("verify", users.map((u) => u.id), users);
    expect(plan.ok).toBe(false);
    expect(plan.reason).toBe("over_cap");
    expect(filterAuditLogs([{ action: "ban", admin_id: "a" }], "ban")).toHaveLength(1);
    expect(auditSummary([{ action: "ban\u202e" }, { action: "ban" }]))
      .toEqual([{ action: "ban", count: 2 }]);
    expect(userReviewFlags({ reports_against: -5, listings_total: evil }, {}).map((f) => f.key))
      .toEqual(["dormant"]);
    expect(Object.isFrozen(BULK_ACTIONS)).toBe(true);
    expect(Object.isFrozen(USER_SEGMENTS)).toBe(true);
    expect(Object.isFrozen(PERMISSION_MATRIX)).toBe(true);
  });
});
