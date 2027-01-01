// Post-746 audit mobile contract: /answer, /download, /flights deep
// links (bare + country-prefixed, conflict rejection unchanged) and
// the category-icon parent fallback parity pin.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

(async () => {
  const root = path.join(__dirname, "..");
  const { parseDeepLink, stripCountryPrefix, isPublicLinkSection } =
    await import(pathToFileURL(path.join(root, "src", "deepLink.js")).href);
  const hosts = ["www.shaary.net", "shaary.net"];

  const cheapest = parseDeepLink(
    "https://www.shaary.net/eg/answer/cheapest/cairo/cars", hosts);
  assert.equal(cheapest.ok, true);
  assert.equal(cheapest.screen, "CategoryListings");
  assert.equal(cheapest.country, "EG");
  assert.equal(cheapest.params.slug, "cairo");
  assert.equal(cheapest.params.categoryKey, "cars");
  assert.equal(cheapest.params.sort, "price_asc");

  const best = parseDeepLink(
    "shaary://answer/best/riyadh/phones", hosts);
  assert.equal(best.ok, true);
  assert.equal(best.params.sort, "popular");

  // Unknown answer kind is rejected, never guessed.
  assert.equal(parseDeepLink(
    "https://www.shaary.net/answer/newest/cairo/cars", hosts).ok, false);
  // Country conflict still rejected on the new sections.
  assert.equal(parseDeepLink(
    "https://www.shaary.net/eg/answer/cheapest/cairo/cars?country=SA",
    hosts).ok, false);
  assert.equal(parseDeepLink(
    "https://www.shaary.net/xx/download", hosts).ok, false);

  for (const p of ["/download", "/eg/download", "/flights", "/sa/flights"]) {
    const r = parseDeepLink(`https://www.shaary.net${p}`, hosts);
    assert.equal(r.ok, true, p);
    assert.equal(r.screen, "Main", p);
  }
  assert.equal(
    parseDeepLink("https://www.shaary.net/eg/download", hosts).country,
    "EG");
  assert.deepEqual(stripCountryPrefix("eg/answer/cheapest/cairo/cars"),
    { path: "answer/cheapest/cairo/cars", country: "EG" });
  assert.equal(isPublicLinkSection("answer"), true);
  assert.equal(isPublicLinkSection("download"), true);

  // CategoryListings forwards only whitelisted sort values.
  const more = fs.readFileSync(
    path.join(root, "src", "screens", "MoreScreens.js"), "utf8");
  assert.ok(more.includes('"price_asc", "price_desc", "popular"'));
  assert.ok(more.includes("...(sort ? { sort } : {})"));

  // Unknown subcategory falls back to the parent category icon.
  const icons = fs.readFileSync(
    path.join(root, "src", "categoryIcons.js"), "utf8");
  assert.ok(icons.includes("SUBCATEGORY_ICON_NAMES[subcategoryKey]"));
  assert.ok(icons.includes("resolveCategoryIcon(categoryKey, false)"));

  console.log("post746 mobile audit contract ok");
})().catch((e) => { console.error(e); process.exit(1); });
