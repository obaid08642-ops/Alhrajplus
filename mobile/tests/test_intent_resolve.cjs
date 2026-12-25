// Node checks for IntentLanding slug->key resolution (no RN runtime).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const src = fs.readFileSync(path.join(__dirname, "..", "src/intentResolve.js"), "utf8")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", "require",
  src + "\nmodule.exports = { catalogSlug, entryBySlug, resolveIntentKeys, intentHeading };")(mod, mod.exports, require);
const { catalogSlug, entryBySlug, resolveIntentKeys, intentHeading } = mod.exports;

// catalogSlug mirrors web derivation.
assert.strictEqual(catalogSlug("Land Cruiser"), "land-cruiser");
assert.strictEqual(catalogSlug("  Toyota!! "), "toyota");
assert.strictEqual(catalogSlug(""), "");
assert.strictEqual(catalogSlug(null), "");

// entryBySlug: key, slug, and label-slug matches; junk rejected.
const brands = [{ key: "toyota_motor", slug: "toyota", label: "Toyota" },
  { key: "land-rover", label: "Land Rover" }, null, "junk", { key: "__proto__" }];
assert.strictEqual(entryBySlug(brands, "toyota").key, "toyota_motor");
assert.strictEqual(entryBySlug(brands, "land-rover").key, "land-rover");
assert.strictEqual(entryBySlug(brands, "unknown"), null);
assert.strictEqual(entryBySlug(null, "toyota"), null);
assert.strictEqual(entryBySlug(brands, "../etc"), null);

// Precedence: landing labels > catalog entry key > raw slug (web parity).
assert.deepStrictEqual(
  resolveIntentKeys({ landing: { labels: { brand: "LBL_BRAND", model: "LBL_MODEL", sector_key: "eng_key" } },
    brands, models: [{ key: "camry_key", slug: "camry" }],
    brand: "toyota", model: "camry", sector: "Engineering" }),
  { brandKey: "LBL_BRAND", modelKey: "LBL_MODEL", sectorKey: "eng_key" });
assert.deepStrictEqual(
  resolveIntentKeys({ landing: null, brands,
    models: [{ key: "camry_key", label: "Camry" }],
    brand: "toyota", model: "camry", sector: "Engineering" }),
  { brandKey: "toyota_motor", modelKey: "camry_key", sectorKey: "engineering" });
// No source at all: raw slugs pass through, nothing fabricated.
assert.deepStrictEqual(
  resolveIntentKeys({ brand: "toyota", model: "camry", sector: "engineering" }),
  { brandKey: "toyota", modelKey: "camry", sectorKey: "engineering" });
assert.deepStrictEqual(resolveIntentKeys({}),
  { brandKey: "", modelKey: "", sectorKey: "" });
// intentHeading: fetched names only, generic-title fallback ("").
const models = [{ key: "camry_key", slug: "camry", label: "Camry" }];
// Arabic: endpoint heading wins exactly (web parity).
assert.strictEqual(intentHeading({ landing: { labels: { heading: " endpoint heading " } },
  brands, models, brand: "toyota", model: "camry", lang: "ar" }), "endpoint heading");
// Non-Arabic: catalog display labels win over key-form landing labels.
assert.strictEqual(intentHeading({ landing: { labels: { brand: "toyota_motor", model: "camry_key" } },
  brands, models, brand: "toyota", model: "camry", lang: "en" }), "Toyota Camry");
// No catalog: landing labels are the fetched fallback; city appended.
assert.strictEqual(intentHeading({ landing: { labels: { brand: "Toyota", model: "Camry", city: "Riyadh" } },
  brand: "toyota", model: "camry", lang: "en" }), "Toyota Camry \u00b7 Riyadh");
// Jobs sector + city from labels only.
assert.strictEqual(intentHeading({ landing: { labels: { sector: "Engineering", city: "Riyadh" } },
  sector: "engineering", lang: "en" }), "Engineering \u00b7 Riyadh");
// City-only intent: fetched city name alone.
assert.strictEqual(intentHeading({ landing: { labels: { city: "Riyadh" } }, lang: "en" }), "Riyadh");
// No fetched name for a param: "" (never a humanized slug).
assert.strictEqual(intentHeading({ brand: "toyota", model: "camry", lang: "en" }), "");
assert.strictEqual(intentHeading({ landing: { labels: { brand: "Toyota" } },
  brand: "toyota", model: "camry", lang: "en" }), "");
assert.strictEqual(intentHeading({ sector: "engineering", lang: "en" }), "");
assert.strictEqual(intentHeading({}), "");
assert.strictEqual(intentHeading({ landing: { labels: { heading: 42, brand: null } },
  brand: "toyota", lang: "ar" }), "");
console.log("ALL PASS intent resolve");
