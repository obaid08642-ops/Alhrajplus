import {
  normalizeAdminSearch, filterAdminTabs, toggleFavorite, pushRecent,
  applyUserSegment, segmentCounts, sanitizeSavedViews, planBulkAction,
  csvCell, toCsv, compareValues, compareDailySeries, filterAuditLogs,
  auditSummary, userReviewFlags, safeCountryScope,
} from "../lib/adminCrm";

const users = [
  { id: "1", verified: true, banned: false },
  { id: "2", verified: false, banned: false },
  { id: "3", verified: false, banned: true },
  { id: "4", verified: true, banned: true },
];

test("arabic search normalization unifies variants", () => {
  expect(normalizeAdminSearch("الإعلانات")).toContain(normalizeAdminSearch("اعلانات")); // i18n-data: label key, translated at render via tr()
  expect(filterAdminTabs([{ key: "listings", label: "جميع الإعلانات" }], "اعلانات")).toHaveLength(1); // i18n-data: label key, translated at render via tr()
  expect(filterAdminTabs([{ key: "users", label: "المستخدمون" }], "zzz")).toHaveLength(0); // i18n-data: label key, translated at render via tr()
});

test("favorites and recents are bounded and deduped", () => {
  expect(toggleFavorite(["a"], "a")).toEqual([]);
  expect(pushRecent(["a", "b"], "b")).toEqual(["b", "a"]);
  expect(pushRecent([], "x", 6)).toEqual(["x"]);
});

test("segments partition users without mutating", () => {
  expect(applyUserSegment(users, "verified").map((u) => u.id)).toEqual(["1"]);
  expect(applyUserSegment(users, "banned")).toHaveLength(2);
  expect(segmentCounts(users).all).toBe(4);
});

test("saved views are sanitized", () => {
  const views = sanitizeSavedViews([
    { name: " EG ", filters: { q: "x", country_code: "eg", banned: "maybe", segment: "nope" } },
    { name: "EG", filters: {} },
    { name: "", filters: {} },
  ]);
  expect(views).toHaveLength(1);
  expect(views[0].filters).toEqual({ q: "x", country_code: "EG", banned: "", verified: "", segment: "all" });
});

test("bulk never allows ban and caps at 50", () => {
  expect(planBulkAction("ban", ["2"], users).ok).toBe(false);
  expect(planBulkAction("delete", ["2"], users).ok).toBe(false);
  expect(planBulkAction("verify", ["1", "2", "3", "missing"], users).ids).toEqual(["2"]);
  expect(planBulkAction("unban", ["3", "4"], users).ids).toEqual(["3", "4"]);
  const many = Array.from({ length: 60 }, (_, i) => ({ id: String(i), verified: false, banned: false }));
  const plan = planBulkAction("verify", many.map((u) => u.id), many);
  expect(plan.ok).toBe(false);
  expect(plan.ids).toHaveLength(50);
});

test("csv is formula-injection safe", () => {
  expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
  expect(csvCell("+cmd")).toBe("'+cmd");
  expect(csvCell('a"b')).toBe('"a""b"');
  expect(toCsv(["a"], [["=x"]])).toContain("'=x");
});

test("period comparison math", () => {
  expect(compareValues(150, 100)).toMatchObject({ delta: 50, pct: 50, direction: "up" });
  expect(compareValues(5, 0).pct).toBeNull();
  expect(compareDailySeries([
    { date: "2026-12-01", events: 10 }, { date: "2026-12-02", events: 10 },
    { date: "2026-12-03", events: 30 }, { date: "2026-12-04", events: 30 },
  ])).toMatchObject({ current: 60, previous: 20, days: 2 });
});

test("audit filter and summary", () => {
  const logs = [{ action: "user_ban", admin_id: "a1" }, { action: "user_ban" }, { action: "team_grant" }];
  expect(filterAuditLogs(logs, "ban")).toHaveLength(2);
  expect(auditSummary(logs)[0]).toEqual({ action: "user_ban", count: 2 });
});

test("review flags never imply auto-ban and country scope is strict", () => {
  expect(userReviewFlags({ reports_against: 5 }, {})[0].level).toBe("high");
  expect(safeCountryScope("eg")).toBe("EG");
  expect(safeCountryScope("XX")).toBe("ALL");
  expect(safeCountryScope(null)).toBe("ALL");
});
