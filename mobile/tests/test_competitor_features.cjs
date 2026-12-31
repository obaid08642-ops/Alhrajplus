// Competitor free features (mobile): facet counts beside search
// filters, interests onboarding feeding recommendations, stale
// listing alert opt-out. Contract checks on the wiring.
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const read = (rel) =>
  fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

(async () => {
  const facets = await import("../src/searchFacets.js");
  const cleaned = facets.cleanFacets({
    facets: {
      categories: [{ id: "k1", slug: "cars", name_ar: "سيارات", count: 3 },
        { slug: "bad", count: "x" }],
      cities: [{ id: "c1", slug: "riyadh", name_ar: "الرياض", count: 2 }],
      conditions: [{ value: "used", count: 5 },
        { value: "nope", count: 1 }],
      price: { total: 5, priced: 4, min_minor: 100, max_minor: 900 },
    },
  });
  assert.strictEqual(cleaned.categories.length, 1);
  assert.strictEqual(cleaned.conditions.length, 1);
  assert.strictEqual(facets.cleanFacets({}), null);
  assert.deepStrictEqual(
    facets.facetCategoryTarget({ slug: "sedan", parent_id: "p1" },
      [{ key: "cars", id: "p1", subcategories: [{ key: "sedan" }] }]),
    { category: "cars", subcategory: "sedan" });

  const interests = await import("../src/interests.js");
  assert.deepStrictEqual(
    interests.cleanInterestSlugs(["cars", "cars", "BAD SLUG", "jobs"]),
    ["cars", "jobs"]);
  assert.strictEqual(interests.interestsStorageKey("eg"),
    "shaary_interests_EG");

  const search = read("src/screens/SearchScreen.js");
  assert.ok(search.includes("facets: 1"), "search requests facets");
  assert.ok(search.includes("p.condition = filters.condition"));
  assert.ok(search.includes('testID="search-facets"'));
  assert.ok(search.includes("facet-condition-"));
  assert.ok(search.includes("filter-condition-"));

  const picker = read("src/components/InterestsOnboarding.js");
  assert.ok(picker.includes("/users/me/interests"));
  assert.ok(picker.includes("interests-skip"));
  assert.ok(!picker.includes("/follow"),
    "interests must not create follows/alerts");

  const home = read("src/screens/HomeScreen.js");
  assert.ok(home.includes("<InterestsOnboarding />"));
  const discovery = read("src/components/HomeDiscovery.js");
  assert.ok(discovery.includes("interestsStorageKey"));
  assert.ok(discovery.includes("interests: guestInterests.join"));

  const more = read("src/screens/MoreScreens.js");
  assert.ok(more.includes("stale_listing_alerts"),
    "stale listing opt-out row present");

  console.log("competitor features mobile contract: OK");
})().catch((err) => { console.error(err); process.exit(1); });
