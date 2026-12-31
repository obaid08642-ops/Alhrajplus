// Node checks for IntentLanding mobile deep links (no RN runtime).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
(async () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src/deepLink.js"), "utf8")
    .replace(/export const /g, "const ")
    .replace(/export function /g, "function ");
  const mod = { exports: {} };
  new Function("module", "exports", "require",
    src + "\nmodule.exports = { parseDeepLink };")(mod, mod.exports, require);
  const { parseDeepLink } = mod.exports;
  const hosts = ["example.com"];
  const cases = [
    ["https://example.com/model/cars/toyota/camry?country_code=SA",
     { categoryKey: "cars", brand: "toyota", model: "camry", intentKind: "make-model", country: "SA" }],
    ["https://example.com/sa/city/sa-ruh/model/cars/toyota/camry",
     { slug: "sa-ruh", categoryKey: "cars", brand: "toyota", model: "camry", intentKind: "city-make-model", country: "SA" }],
    ["https://example.com/jobs/engineering?country_code=EG",
     { categoryKey: "jobs", subcategory: "engineering", sector: "engineering", intentKind: "jobs-segment", country: "EG" }],
    ["https://example.com/eg/city/eg-cai/jobs/engineering",
     { slug: "eg-cai", categoryKey: "jobs", subcategory: "engineering", sector: "engineering", intentKind: "jobs-city", country: "EG" }],
    ["shaary://model/cars/toyota/camry",
     { categoryKey: "cars", brand: "toyota", model: "camry", intentKind: "make-model", country: null }],
  ];
  for (const [url, params] of cases) {
    const got = parseDeepLink(url, hosts);
    assert.strictEqual(got.ok, true, url + " " + JSON.stringify(got));
    assert.strictEqual(got.screen, "CategoryListings", url);
    assert.deepStrictEqual(got.params, params, url);
  }
  // Country conflict / foreign host / malformed intent paths stay rejected.
  assert.strictEqual(parseDeepLink("https://example.com/sa/model/cars/toyota/camry?country_code=EG", hosts).ok, false);
  assert.strictEqual(parseDeepLink("https://evil.example/model/cars/toyota/camry", hosts).ok, false);
  assert.strictEqual(parseDeepLink("https://example.com/model/cars/toyota", hosts).ok, false);
  // city/{slug}/jobs (no sector) is the legitimate city+category route,
  // not a malformed jobs intent; sector form stays jobs-city above.
  assert.strictEqual(parseDeepLink("https://example.com/city/sa-ruh/jobs", hosts).screen, "CategoryListings");
  // Pre-existing routes unchanged.
  assert.strictEqual(parseDeepLink("https://example.com/sa/city/sa-ruh/cars", hosts).screen, "CategoryListings");
  assert.strictEqual(parseDeepLink("https://example.com/listing/abc-1", hosts).screen, "ListingDetail");
  console.log("ALL PASS intent deeplink");
})().catch((e) => { console.error(e); process.exit(1); });
