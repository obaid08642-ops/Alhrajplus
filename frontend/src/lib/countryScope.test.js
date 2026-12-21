import {
  filterScopedEntries,
  isKeyForCountry,
  isSupportedCountry,
  normalizeCountryCode,
  parseScopedCacheKey,
  planCountrySwitch,
  sameCountryScope,
  scopedCacheKey,
} from "./countryScope";

describe("countryScope country validation", () => {
  test("supported countries normalise case and whitespace", () => {
    expect(normalizeCountryCode("sa")).toBe("SA");
    expect(normalizeCountryCode(" EG ")).toBe("EG");
    expect(isSupportedCountry("AE")).toBe(true);
  });

  test("unsupported countries are rejected, never substituted", () => {
    for (const bad of ["US", "GB", "FR", "XX"]) {
      expect(normalizeCountryCode(bad)).toBeNull();
      expect(isSupportedCountry(bad)).toBe(false);
    }
  });

  test("malformed countries are rejected", () => {
    for (const bad of [null, undefined, 42, {}, [], "", "S", "SAU", "S1", "s a"]) {
      expect(normalizeCountryCode(bad)).toBeNull();
    }
  });

  test("custom supported list is honoured", () => {
    expect(normalizeCountryCode("US", ["US"])).toBe("US");
    expect(normalizeCountryCode("SA", ["US"])).toBeNull();
  });
});

describe("countryScope cache key namespacing", () => {
  test("keys are namespaced per country and round-trip", () => {
    const key = scopedCacheKey("SA", "home_feed");
    expect(key).toBe("hp:SA:home_feed");
    expect(parseScopedCacheKey(key)).toEqual({ country: "SA", key: "home_feed" });
    expect(scopedCacheKey("eg", "home_feed")).toBe("hp:EG:home_feed");
  });

  test("same logical key differs across countries (no shared slot)", () => {
    expect(scopedCacheKey("SA", "feed")).not.toBe(scopedCacheKey("EG", "feed"));
  });

  test("unsupported country or malformed key yields no cache key", () => {
    expect(scopedCacheKey("US", "feed")).toBeNull();
    expect(scopedCacheKey("SA", "")).toBeNull();
    expect(scopedCacheKey("SA", "has space")).toBeNull();
    expect(scopedCacheKey("SA", null)).toBeNull();
    expect(scopedCacheKey(null, "feed")).toBeNull();
  });

  test("unscoped and foreign keys do not parse as scoped", () => {
    for (const bad of ["home_feed", "hp:US:feed", "hp:SA", "hp::feed", "", null, 42]) {
      expect(parseScopedCacheKey(bad)).toBeNull();
    }
  });

  test("isKeyForCountry guards cross-country reads", () => {
    expect(isKeyForCountry("hp:SA:feed", "SA")).toBe(true);
    expect(isKeyForCountry("hp:SA:feed", "EG")).toBe(false);
    expect(isKeyForCountry("hp:SA:feed", "US")).toBe(false);
    expect(isKeyForCountry("feed", "SA")).toBe(false);
  });
});

describe("countryScope switch hygiene", () => {
  const keys = [
    "hp:SA:home_feed",
    "hp:SA:categories",
    "hp:EG:home_feed",
    "hp:US:legacy_feed",
    "hp_theme",
    "auth_token",
  ];

  test("switch clears previous-country residue, keeps target + unscoped", () => {
    const plan = planCountrySwitch({ from: "SA", to: "EG", keys });
    expect(plan.ok).toBe(true);
    expect(plan.to).toBe("EG");
    expect(plan.clear).toEqual(["hp:SA:home_feed", "hp:SA:categories", "hp:US:legacy_feed"]);
    expect(plan.keep).toEqual(["hp:EG:home_feed", "hp_theme", "auth_token"]);
    expect(plan.unscoped).toEqual(["hp_theme", "auth_token"]);
  });

  test("switch to unsupported country is rejected and clears nothing", () => {
    const plan = planCountrySwitch({ from: "SA", to: "US", keys });
    expect(plan.ok).toBe(false);
    expect(plan.reason).toBe("unsupported_country");
    expect(plan.to).toBeNull();
    expect(plan.clear).toEqual([]);
    expect(plan.keep).toEqual(keys);
  });

  test("malformed switch input never throws", () => {
    expect(planCountrySwitch().ok).toBe(false);
    expect(planCountrySwitch({ to: "SA", keys: "junk" }).clear).toEqual([]);
    expect(planCountrySwitch({ to: null, keys: [1, null] }).keep).toEqual([]);
  });

  test("filterScopedEntries drops other countries' entries (leak guard)", () => {
    const snapshot = {
      "hp:SA:home_feed": ["sa-listing"],
      "hp:EG:home_feed": ["eg-listing"],
      "hp:EG:categories": ["eg-cat"],
      home_feed: ["unscoped"],
      "hp:US:home_feed": ["us-listing"],
    };
    expect(filterScopedEntries(snapshot, "EG")).toEqual({
      home_feed: ["eg-listing"],
      categories: ["eg-cat"],
    });
    expect(filterScopedEntries(snapshot, "US")).toEqual({});
    expect(filterScopedEntries(null, "EG")).toEqual({});
    expect(filterScopedEntries([], "EG")).toEqual({});
  });

  test("sameCountryScope requires both sides supported and equal", () => {
    expect(sameCountryScope("sa", "SA")).toBe(true);
    expect(sameCountryScope("SA", "EG")).toBe(false);
    expect(sameCountryScope("US", "US")).toBe(false);
    expect(sameCountryScope(null, null)).toBe(false);
  });
});
