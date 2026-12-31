// Post restructure contract (2026-12-31, docs/POSTING-FLOW-DESIGN-AR.md):
// photos first, category folds + scrolls, identity-only specs with
// working dropdowns or free-text fallback, one suggested title,
// price, location once as summary, description/disclosure, account
// contact; red errors only after a publish attempt or leaving a
// touched field. Helpers are exercised for real, not just grepped.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const post = read("src/screens/PostScreen.js");

// postingJourney logic, exercised for real (ESM imports stubbed).
const journeySrc = read("src/postingJourney.js")
  .replace(/^import .*$/gm, "")
  .replace(/export const /g, "const ")
  .replace(/export function /g, "function ");
const mod = { exports: {} };
new Function("module", "exports", "require",
  "const declarationError = () => null;\n"
  + "const disclosureRequired = () => false;\n"
  + "const sanitizeCaptionUrl = (v) => v || null;\n"
  + journeySrc
  + "\nmodule.exports = { preparePostingCategories, normalizePickerOptions,"
  + " coerceTaxonomyPatch, valueValidForField, visibleFieldErrors,"
  + " nextPostingSection, IDENTITY_FIELD_KEYS, suggestedTitle };")(
  mod, mod.exports, require);
const {
  preparePostingCategories, normalizePickerOptions, coerceTaxonomyPatch,
  valueValidForField, visibleFieldErrors, nextPostingSection, suggestedTitle,
} = mod.exports;

// 1) Boolean specs: server keys are real booleans; the picker gets
// "true"/"false" options with localized labels, storage gets booleans.
const boolField = {
  key: "finance_available", field_type: "boolean", prominence: "secondary",
  options_detail: [
    { key: true, label: "نعم", label_ar: "نعم" },
    { key: false, label: "لا", label_ar: "لا" },
  ],
};
assert.deepStrictEqual(
  normalizePickerOptions(boolField).map(o => [o.key, o.label]),
  [["true", "نعم"], ["false", "لا"]], "boolean options normalized");
assert.strictEqual(valueValidForField(boolField, true), true);
assert.strictEqual(valueValidForField(boolField, "true"), true);
assert.strictEqual(valueValidForField(boolField, "maybe"), false);

// 2) Legacy `options` arrays become real options_detail; a picker
// with no options yet STAYS a picker (loading/empty/manual row in
// the sheet — free text stored values no filter could match,
// category-link fix 2027-01-01); a catalog field keeps its catalog.
const [cars] = preparePostingCategories([{
  key: "cars", name_ar: "السيارات",
  fields: [
    { key: "brand", field_type: "catalog", catalog: "cars", required: true, prominence: "primary", options_detail: [{ key: "Toyota", label: "Toyota" }] },
    { key: "model", field_type: "catalog", catalog: "cars", required: true, prominence: "primary", options_detail: [] },
    { key: "condition", field_type: "select", required: true, prominence: "primary", options: ["new", "used"] },
    { key: "color", field_type: "select", prominence: "primary", options_detail: [{ key: "white", label: "أبيض" }] },
    { key: "kilometers", field_type: "number", prominence: "primary" },
    { key: "mystery", field_type: "select", prominence: "secondary", options_detail: [] },
    boolField,
  ],
}], { yesLabel: "نعم", noLabel: "لا" });
const byKey = Object.fromEntries(cars.fields.map(f => [f.key, f]));
assert.deepStrictEqual(byKey.condition.options_detail.map(o => o.key),
  ["new", "used"], "legacy options become picker options");
assert.strictEqual(byKey.model.field_type, "catalog", "catalog cascade kept");
assert.strictEqual(byKey.mystery.field_type, "select", "empty picker stays a picker");
assert.strictEqual(byKey.mystery.picker_fallback, undefined);
assert.deepStrictEqual(byKey.finance_available.options_detail.map(o => o.key),
  ["true", "false"], "boolean picker options survive preparation");
assert.deepStrictEqual(
  coerceTaxonomyPatch(cars, { finance_available: "true", brand: "Toyota" }),
  { finance_available: true, brand: "Toyota" }, "boolean stored as boolean");

// 3) Identity only visible: brand/model/condition + required stay
// primary; optional primary specs fold into more-details.
assert.strictEqual(byKey.brand.prominence, "primary");
assert.strictEqual(byKey.model.prominence, "primary");
assert.strictEqual(byKey.condition.prominence, "primary");
assert.strictEqual(byKey.color.prominence, "secondary", "optional spec folded");
assert.strictEqual(byKey.kilometers.prominence, "secondary", "optional spec folded");

// 4) Errors: nothing before an attempt; touched field only after
// leaving it; everything after a publish attempt.
const errs = { title: "قصير", price: "أدخل السعر", location: "اختر المدينة" };
assert.deepStrictEqual(visibleFieldErrors(errs, false), {});
assert.deepStrictEqual(visibleFieldErrors(errs, false, ["title"]),
  { title: "قصير" });
assert.deepStrictEqual(visibleFieldErrors(errs, true), errs);

// 5) Selection advances to the next section (design order).
assert.strictEqual(nextPostingSection("photos_skip"), "category");
assert.strictEqual(nextPostingSection("category",
  { category: "cars", hasSubcategories: true }), "subcategory");
assert.strictEqual(nextPostingSection("category",
  { category: "jobs", hasSubcategories: true }), "intent");
assert.strictEqual(nextPostingSection("subcategory",
  { category: "cars", hasIntent: true }), "taxonomy");
assert.strictEqual(nextPostingSection("spec", { specsComplete: false }), "taxonomy");
assert.strictEqual(nextPostingSection("spec", { specsComplete: true }), "title");
assert.strictEqual(nextPostingSection("price_mode", { mode: "fixed" }), null);
assert.strictEqual(nextPostingSection("price_mode", { mode: "on_request" }), "location");
assert.strictEqual(nextPostingSection("location", { hasCity: true }), "contact");

// One suggested title from identity labels, never raw keys.
assert.strictEqual(suggestedTitle(
  { category: "cars", custom_fields: { brand: "Toyota", model: "Camry", year: 2020, condition: "excellent" } },
  { fields: [{ key: "condition", options_detail: [{ key: "excellent", label: "ممتازة" }] }] },
  null, {}),
  "Toyota Camry 2020 ممتازة");

// 6) Screen wiring: design order, no duplicate title/location/media.
const at = (marker) => {
  const i = post.indexOf(marker);
  assert.ok(i > 0, `${marker} present`);
  return i;
};
assert.ok(at("<MediaSection") < at("<Step1"), "photos before category");
assert.ok(at("<Step1") < at("? <Step2"), "category before details");
const order = [
  "<TaxonomyFieldsMobile", 'testID="post-title-input"', "<PriceSection",
  'testID="post-location-summary"', 'testID="post-description-input"',
  "<DisclosureFieldMobile", 'testID="post-contact-summary"',
  'testID="post-readiness-more-toggle"',
].map(at);
assert.deepStrictEqual(order, [...order].sort((a, b) => a - b),
  "identity -> title -> price -> location -> description -> disclosure -> contact -> extras");
for (const id of ["post-title-input", "post-location-summary",
  "post-stage1-camera", "post-stage1-gallery", "post-pick-video-btn",
  "post-ai-entry", "post-contact-summary", "post-publish-btn"]) {
  assert.strictEqual(post.split(`testID="${id}"`).length - 1, 1, `${id} exactly once`);
}
assert.ok(post.includes('testID="post-selected-category"'), "category folds to summary");
assert.ok(post.includes('testID="post-category-toggle"'), "category change reopens grid");
assert.ok(post.includes('testID="post-subcategory-picker"'), "many subcategories use a dropdown");
assert.ok(post.includes('testID="post-media-skip"'), "photos skippable");
assert.ok(post.includes("preparePostingCategories("), "categories normalized on load");
assert.ok(post.includes("coerceTaxonomyPatch(cat"), "boolean coercion on spec pick");
assert.ok(post.includes("errors={shownErrors}"), "gated errors reach the form");
assert.ok(post.includes("setPublishAttempted(true)"), "attempt opens the error gate");
assert.ok(post.includes('onFieldBlur("title")'), "title error after leaving it");
// Live revalidation only when an error is already shown (forms):
// first typing stays quiet, fixing a shown error updates it.
assert.ok(post.includes("er.title ? { ...er, title:"),
  "title revalidates only with a shown error");
assert.ok(post.includes("er.price ? { ...er, price:"),
  "price revalidates only with a shown error");
// One shared picker (forms) replaces the local SelectInput.
const primitives = fs.readFileSync(
  path.join(__dirname, "../src/components/ui/primitives.js"), "utf8");
assert.ok(primitives.includes("OptionSheet"), "shared option sheet picker");
assert.ok(primitives.includes("L.empty"), "picker empty state in shared sheet");
assert.ok(post.includes("scrollAdvance"), "selection scrolls to next section");
// Disclosure stays outside the optional fold (design §7).
assert.ok(at("<DisclosureFieldMobile") < at('testID="post-readiness-more-toggle"'));

console.log("PASS post restructure contract (design order, pickers, error gate, advance)");
