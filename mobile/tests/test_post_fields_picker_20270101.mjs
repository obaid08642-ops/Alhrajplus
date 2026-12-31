// Post-fields picker contract (owner report 2027-01-01): brand /
// model / year were free text (mobile brand list was literally
// empty: cars/phones catalogs were excluded from fetching) and
// typing one letter advanced to the next field. Behavioural checks
// run the real pickerFields logic; source checks pin the wiring.
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, "..", "..", rel), "utf8");

// --- 1. Real picker logic (same file web uses) ---
const logicSrc = read("mobile/src/pickerFields.js")
  .replace(/^export /gm, "");
const logic = new Function(`${logicSrc}
  return { pickerKind, cascadeParent, catalogNameFor, yearOptions, POST_STEP_KEYS, stepPartForField,
    allowsOther, withOtherOption, filterOptions,
    shouldAdvanceOnChange, isMissingPickerValue };`)();

// Phones/cars identity fields are pickers, incl. text variants.
for (const [field, cat] of [
  [{ key: "brand", field_type: "catalog", catalog: "phones" }, "phones"],
  [{ key: "model", field_type: "catalog", catalog: "phones" }, "phones"],
  [{ key: "brand", field_type: "text" }, "phones"], // accessories
  [{ key: "model", field_type: "text" }, "cars"], // motorcycles
  [{ key: "model", field_type: "text" }, "electronics"],
  [{ key: "brand", field_type: "text" }, "kids"],
  [{ key: "compatible_model", field_type: "text" }, "cars"],
  [{ key: "color", field_type: "text" }, "phones"],
  [{ key: "year", field_type: "number" }, "cars"],
  [{ key: "year", field_type: "number" }, "auctions"],
  [{ key: "year", field_type: "number" }, "equipment"],
]) {
  assert.equal(logic.pickerKind(field, cat), "picker",
    `${cat}.${field.key} is a picker`);
}
assert.equal(logic.pickerKind({ key: "plate_number", field_type: "text" },
  "cars"), null, "prose stays text");

// Cascade: brand -> model -> trim/color; compatible brand -> model.
assert.deepEqual(logic.cascadeParent({ key: "model" }, "phones"),
  { parentKey: "brand", catalog: "phones", level: "models" });
assert.equal(logic.cascadeParent({ key: "trim" }, "cars").parentKey,
  "model");
assert.equal(logic.cascadeParent({ key: "compatible_model" }, "cars")
  .parentKey, "compatible_brand");
assert.equal(logic.catalogNameFor({ key: "brand", field_type: "text" },
  "phones"), "phones");

// Year is a descending list bounded by the field range.
const years = logic.yearOptions({ key: "year", min: 1920, max: 2027 }, 2026);
assert.equal(years[0].key, "2027");
assert.equal(years[years.length - 1].key, "1920");

// Other/manual: explicit last row for open fields, never invented
// for closed select lists (server rejects unlisted values).
assert.deepEqual(
  logic.withOtherOption([{ key: "Samsung" }, { key: "Other" }],
    "أخرى", true).map((o) => o.key),
  ["Samsung", "other"]);
assert.equal(logic.allowsOther(
  { key: "transmission", field_type: "select" }, "cars",
  [{ key: "automatic" }]), false);
assert.equal(logic.isMissingPickerValue({ key: "brand" },
  { brand: "other" }), true, "other without writing is missing");
assert.equal(logic.isMissingPickerValue({ key: "brand" },
  { brand: "other", brand_other: "Tecno" }), false);

// Typing never advances; only a picker selection does.
assert.equal(logic.shouldAdvanceOnChange("picker"), true);
for (const source of ["typing", "search", "manual", "", undefined]) {
  assert.equal(logic.shouldAdvanceOnChange(source), false,
    `source ${source} must not advance`);
}
assert.deepEqual(
  logic.filterOptions([{ key: "Samsung", label: "Samsung" },
    { key: "Huawei", label: "Huawei" }], "sam").map((o) => o.key),
  ["Samsung"]);

// --- 2. Mobile wiring ---
const tax = read("mobile/src/components/TaxonomyFieldsMobile.js");
const filters = read("mobile/src/components/TaxonomyFiltersMobile.js");
const post = read("mobile/src/screens/PostScreen.js");

// Root cause: cars/phones catalogs must be fetched (brand list).
assert(!tax.includes('name !== "cars" && name !== "phones"'),
  "posting: cars/phones catalogs are fetched");
assert(!filters.includes('name !== "cars" && name !== "phones"'),
  "filters: cars/phones catalogs are fetched");
assert(tax.includes("catalogNameFor(f, categoryKey)"),
  "inferred catalogs (accessories/motorcycles/auctions) fetched");

// Advance only on picker source, everywhere it can fire.
assert(tax.includes('shouldAdvanceOnChange(source)'),
  "cascade advance gated on picker source");
assert(tax.includes('setField(field, recOf(o).key, "picker")'),
  "picker rows emit picker source");
assert(tax.includes('"typing")'), "text inputs emit typing source");
assert(post.includes("wizardStep") && post.includes("POST_STEP_KEYS"),
  "8-step wizard present");
assert(post.includes('testID="post-next-btn"')
  && post.includes('testID="post-back-btn"')
  && post.includes('testID="post-progress"'),
  "wizard back/continue/progress rendered");
assert(post.includes('stepPart={wizardStep === 2 ? "identity"'),
  "taxonomy partitioned identity/specs/price, no duplication");
assert(!post.includes('onAdvance(nextPostingSection("spec"'),
  "picker choice never jumps wizard steps");

// Explicit manual row + input, year list in every category.
assert(tax.includes('withOtherOption(baseOptions, t("أخرى")'),
  "other row appended to picker lists");
assert(tax.includes("-other`}"), "manual other input rendered");
assert(tax.includes("isYearField(field))")
  && tax.includes("dbYears.length ? dbYears : yearOptions(field)"),
  "DB years first, local year list explicit fallback");
assert(tax.includes('pickerKind(field, categoryKey) === "picker"'),
  "picker decision from shared logic");
assert(tax.includes("/meta/car-models") && tax.includes("compatModels"),
  "compatible brand -> model cascade fetched");

// Picker sheet itself: scroll + search (shared primitive).
const primitives = read("mobile/src/components/ui/primitives.js");
assert(primitives.includes("FlatList"), "picker list scrolls");
assert(primitives.includes("options.length > 8"),
  "search appears on long lists");

console.log("post-fields picker mobile: all assertions passed");

assert.deepEqual(logic.POST_STEP_KEYS,
  ["photos", "category", "identity", "specs", "price", "location",
   "description", "review"]);
assert.equal(logic.stepPartForField({ key: "brand" }), "identity");
assert.equal(logic.stepPartForField({ key: "year" }), "identity");
assert.equal(logic.stepPartForField({ key: "condition" }), "specs");
assert.equal(logic.stepPartForField({ key: "salary_min" }), "price");
assert.equal(logic.stepPartForField({ key: "pricing_type" }), "price");
console.log("wizard step partition: ok");
