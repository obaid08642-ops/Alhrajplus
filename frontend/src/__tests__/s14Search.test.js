// S14 client contract: no image/voice promise without a free
// provider, explicit search error + retry, did-you-mean, save-search
// with every filter, shareable URL, minor-unit browse prices, and
// the mobile saved-search list reading {items}.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(
  path.join(__dirname, "..", "..", "..", rel), "utf8");
const webSearch = read("frontend/src/pages/SearchAndMap.js");
const topBar = read("frontend/src/components/layout/TopBar.js");
const priceAlert = read("frontend/src/components/listings/PriceAlertButton.js");
const mobileSearch = read("mobile/src/screens/SearchScreen.js");
const mobileHome = read("mobile/src/screens/HomeScreen.js");
const mobileMore = read("mobile/src/screens/MoreScreens.js");

describe("S14 no unbacked image/voice promise", () => {
  test.each([
    ["web search", webSearch], ["topbar", topBar],
    ["mobile search", mobileSearch], ["mobile home", mobileHome],
  ])("%s never calls image-search/transcribe endpoints", (_n, src) => {
    expect(src).not.toContain("/ai/image-search");
    expect(src).not.toContain("/ai/transcribe");
    expect(src).not.toContain("image-search-btn");
  });
  test("web voice only where SpeechRecognition exists", () => {
    expect(webSearch).toContain("window.SpeechRecognition");
    expect(topBar).toContain("window.SpeechRecognition");
  });
  test("mobile has no mic/camera search buttons", () => {
    expect(mobileSearch).not.toContain("بحث صوتي");
    expect(mobileHome).not.toContain("بحث بالصورة");
  });
});

describe("S14 web search page", () => {
  test("explicit error + retry, zero-result gated on no error", () => {
    expect(webSearch).toContain('data-testid="search-error"');
    expect(webSearch).toContain('data-testid="search-retry-btn"');
    expect(webSearch).toContain("safeResults.length === 0 && !searchError");
  });
  test("did-you-mean from server response is clickable", () => {
    expect(webSearch).toContain("did_you_mean");
    expect(webSearch).toContain('data-testid="did-you-mean-btn"');
  });
  test("save search sends every filter", () => {
    for (const field of [
      "category:", "subcategory:", "city_id:", "region_id:",
      "district_id:", "location_id:", "min_price:", "max_price:",
      "seller_type:", "verified_only:", "min_trust:",
      "has_real_price:", "photo_only:", "has_video:", "min_rating:",
      "days:", "sort:", "custom_fields:",
    ]) expect(webSearch).toContain(field);
    expect(webSearch).toContain('data-testid="save-search-btn"');
  });
  test("shareable URL writes all filters incl cf and location", () => {
    for (const key of [
      "seller_type:", "verified_only:", "min_trust:",
      "has_real_price:", "photo_only:", "has_video:", "min_rating:",
      "location_id:", "cfParams(safeCfFilters)",
    ]) expect(webSearch).toContain(key);
    expect(webSearch).toContain("{ replace: true }");
  });
  test("browse prices are minor units", () => {
    // Country-aware exponent: KWD/BHD/OMR minor is x1000, not x100.
    expect(webSearch).toContain("rawMajorToMinor(loMajor, safeCountry(country))");
    expect(webSearch).toContain("rawMajorToMinor(hiMajor, safeCountry(country))");
  });
  test("price alert never claims success when not stored", () => {
    expect(priceAlert).toContain("data.stored !== true");
  });
});

describe("S14 mobile search", () => {
  test("explicit error + retry + did-you-mean", () => {
    expect(mobileSearch).toContain('testID="search-error"');
    expect(mobileSearch).toContain('testID="search-retry-btn"');
    expect(mobileSearch).toContain('testID="did-you-mean-btn"');
    expect(mobileSearch).toContain("did_you_mean");
  });
  test("save search sends every filter incl subcategory", () => {
    for (const field of [
      "subcategory:", "seller_type:", "verified_only:", "min_trust:",
      "has_real_price:", "photo_only:", "has_video:", "min_rating:",
      "sort:", "custom_fields:",
    ]) expect(mobileSearch).toContain(field);
  });
  test("browse prices are minor units; clear re-searches empty set", () => {
    // Country-aware exponent (post-738): KWD/BHD/OMR minor is x1000,
    // not x100 -- the old *100 assertion was the documented s14Search
    // failure on ae7071b7; mobile code was already correct.
    expect(mobileSearch).toContain("majorToMinor(moneyOf(filters.priceMin), country?.code)");
    expect(mobileSearch).toContain("majorToMinor(moneyOf(filters.priceMax), country?.code)");
    expect(mobileSearch).toContain("runSearch(q, EMPTY_FILTERS)");
  });
  test("saved list reads {items} and shows filters", () => {
    expect(mobileMore).toContain("recOf(data).items");
    expect(mobileMore).toContain("item.subcategory");
    expect(mobileMore).toContain("item.filters");
  });
});
