import { broadenQuery, zeroResultRecovery, normalizeRecentSearches, pushRecentSearch, demandPrefillQuery } from "./searchRecovery";

test("broadens by dropping the most specific token, then by prefix", () => {
    expect(broadenQuery("كامري 2020 فل كامل")).toBe("كامري 2020 فل"); // i18n-data: test fixture
    expect(broadenQuery("iphone15")).toBe("iphone");
    expect(broadenQuery("ab")).toBe("");
    expect(broadenQuery(null)).toBe("");
    expect(broadenQuery({})).toBe("");
});

test("zero-result recovery orders clear-filters, broaden, alert, wanted, browse", () => {
    const actions = zeroResultRecovery({ query: "كامري 2020", filters: { category: "cars", minPrice: "", photoOnly: true, location: {} } }); // i18n-data: test fixture
    expect(actions.map((a) => a.id)).toEqual(["clear_filters", "broaden", "save_alert", "buy_request", "browse_all"]);
    expect(actions[0].filterKeys).toEqual(["category", "photoOnly"]);
    expect(actions[2].href).toContain("/saved-searches?q=");
});

test("malformed input never crashes and never invents actions", () => {
    expect(zeroResultRecovery()).toEqual([{ id: "browse_all", href: "/search" }]);
    expect(zeroResultRecovery({ query: 42, filters: "x" }).map((a) => a.id)).toEqual(["browse_all"]);
    expect(zeroResultRecovery({ query: "a/b?c" })[0].href).toContain(encodeURIComponent("a/b?c"));
});

test("recent searches dedupe case-insensitively, cap, and survive poisoned storage", () => {
    expect(normalizeRecentSearches('["Camry","camry","  ","سوناتا"]')).toEqual(["Camry", "سوناتا"]); // i18n-data: test fixture
    expect(normalizeRecentSearches("{broken")).toEqual([]);
    expect(normalizeRecentSearches([1, null, {}])).toEqual([]);
    const many = Array.from({ length: 20 }, (_, i) => `q${i}`);
    expect(pushRecentSearch(many, "جديد")).toHaveLength(8); // i18n-data: test fixture
    expect(pushRecentSearch(["a"], "x")).toEqual(["a"]);
});

test("demand prefill round-trips the zero-result query and rejects junk", () => {
    const href = zeroResultRecovery({ query: "كامري 2020" }) // i18n-data: test fixture
        .find((a) => a.id === "buy_request").href;
    expect(demandPrefillQuery(href.slice(href.indexOf("?")))).toBe("كامري 2020"); // i18n-data: test fixture
    expect(demandPrefillQuery("?q=%E0%A4%A")).toBe("");
    expect(demandPrefillQuery("")).toBe("");
    expect(demandPrefillQuery(null)).toBe("");
    expect(demandPrefillQuery("?q=" + "x".repeat(5000))).toBe("");
});
