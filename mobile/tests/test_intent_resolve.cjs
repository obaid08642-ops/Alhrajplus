// Node checks for IntentLanding slug->key resolution (no RN runtime).
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const src = fs.readFileSync(path.join(__dirname, "..", "src/intentResolve.js"), "utf8")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", "require",
  src + "\nmodule.exports = { catalogSlug, entryBySlug, resolveIntentKeys };")(mod, mod.exports, require);
const { catalogSlug, entryBySlug, resolveIntentKeys } = mod.exports;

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
console.log("ALL PASS intent resolve");
