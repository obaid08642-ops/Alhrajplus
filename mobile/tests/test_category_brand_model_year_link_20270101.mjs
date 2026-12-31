// Category-brand-model-year link contract (2027-01-01): posting and
// search/filter must offer the same classified choices with the
// same stored keys, for EVERY category. Behavioural checks run the
// real pickerFields/filterFields logic over the real taxonomy
// (backend/taxonomy.py, the seed source for /meta/categories);
// source checks pin the screen wiring. Denominators are printed.
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const loadLogic = (rel, names) => {
  const src = read(rel)
    .replace(/^import[\s\S]*?from\s+"[^"]+";/gm, "")
    .replace(/^export /gm, "");
  return new Function(`${src}\nreturn { ${names.join(", ")} };`)();
};
// filterFields imports pickerFields: concatenate both, imports cut.
const pickerSrc = read("mobile/src/pickerFields.js").replace(/^export /gm, "");
const filterSrc = read("mobile/src/filterFields.js")
  .replace(/^import[\s\S]*?from\s+"[^"]+";/gm, "")
  .replace(/^export /gm, "")
  .replace(/\bisRecord\b/g, "isRecordF")
  .replace(/\bconst text\b/g, "const textF")
  .replace(/\btext\(/g, "textF(");
const L = new Function(`${pickerSrc}\n${filterSrc}
  return { pickerKind, cascadeParent, catalogNameFor, withOtherOption,
    allowsOther, isFilterField, sortFilterFields, dependentFilterKeys,
    expandFilterValue, categoriesFromPayload, cfParams,
    activeFilterCount, IDENTITY_FILTER_ORDER };`)();

// --- Real taxonomy, all categories ---
const taxJson = execFileSync("python3", ["-c", `
import sys, json
sys.path.insert(0, "backend")
import taxonomy as tx
print(json.dumps([{
  "key": c["key"],
  "fields": [{k: f.get(k) for k in
    ("key", "type", "filterable", "catalog", "required",
     "prominence", "order", "min", "max", "derive_from")}
    for f in c["fields"]],
} for c in tx.TAXONOMY if c["key"] != "all"]))
`], { cwd: root, encoding: "utf8" });
const cats = JSON.parse(taxJson)
  .map((c) => ({ ...c, fields: c.fields.map((f) => ({
    ...f, field_type: f.type })) }));
assert.equal(cats.length, 20, "20 main categories in taxonomy");

let fieldTotal = 0, pickerTotal = 0, pickerFiltered = 0;
let filterableTotal = 0, filterableKept = 0, identityTotal = 0;
const perCategory = [];
for (const cat of cats) {
  const fields = cat.fields;
  fieldTotal += fields.length;
  const pickers = fields.filter((f) => L.pickerKind(f, cat.key));
  const filterable = fields.filter((f) => f.filterable);
  pickerTotal += pickers.length;
  filterableTotal += filterable.length;
  pickerFiltered += pickers.filter((f) => L.isFilterField(f, cat.key)).length;
  filterableKept += filterable
    .filter((f) => L.isFilterField(f, cat.key)).length;
  // Every category has dropdown spec filters (none left empty).
  const dropdowns = fields.filter((f) =>
    L.isFilterField(f, cat.key) && L.pickerKind(f, cat.key));
  assert.ok(dropdowns.length > 0,
    `${cat.key} has dropdown spec filters (${dropdowns.length})`);
  // Brand/model/year/compatible identity fields are pickers in
  // posting AND filters, in every category that has them.
  for (const f of fields) {
    if (["brand", "model", "trim", "year", "compatible_brand",
      "compatible_model", "compatible_year_from",
      "compatible_year_to"].includes(f.key)) {
      identityTotal += 1;
      assert.equal(L.pickerKind(f, cat.key), "picker",
        `${cat.key}.${f.key} (${f.field_type}) is a posting picker`);
      assert.equal(L.isFilterField(f, cat.key), true,
        `${cat.key}.${f.key} is a search filter`);
    }
  }
  // Identity order: brand before model before trim before year.
  const sorted = L.sortFilterFields(
    fields.filter((f) => L.isFilterField(f, cat.key)));
  const idx = (k) => sorted.findIndex((f) => f.key === k);
  if (idx("brand") !== -1 && idx("model") !== -1) {
    assert.ok(idx("brand") < idx("model"), `${cat.key} brand<model`);
  }
  if (idx("model") !== -1 && idx("year") !== -1) {
    assert.ok(idx("model") < idx("year"), `${cat.key} model<year`);
  }
  if (idx("compatible_brand") !== -1 && idx("compatible_model") !== -1) {
    assert.ok(idx("compatible_brand") < idx("compatible_model"),
      `${cat.key} compatible brand<model`);
  }
  perCategory.push(`${cat.key}:${dropdowns.length}`);
}
assert.equal(pickerFiltered, pickerTotal,
  `every posting picker is a filter (${pickerFiltered}/${pickerTotal})`);
assert.equal(filterableKept, filterableTotal,
  `every filterable field kept (${filterableKept}/${filterableTotal})`);
console.log(`taxonomy: ${cats.length} categories, ${fieldTotal} fields, `
  + `${pickerTotal} posting pickers all filterable, `
  + `${identityTotal} identity fields picker+filter`);
console.log(`dropdown spec filters per category: ${perCategory.join(" ")}`);

// Services was the worst gap (7 filterable of 36 fields).
const services = cats.find((c) => c.key === "services");
const svcDropdowns = services.fields.filter((f) =>
  L.isFilterField(f, "services") && L.pickerKind(f, "services")).length;
assert.ok(svcDropdowns >= 20, `services dropdowns completed (${svcDropdowns})`);

// --- Cascade + dependents ---
assert.deepEqual(
  L.dependentFilterKeys("brand",
    [{ key: "model" }, { key: "trim" }, { key: "year" }], "cars").sort(),
  ["model", "storage", "trim"]);
assert.deepEqual(
  L.dependentFilterKeys("compatible_brand",
    [{ key: "compatible_model" }], "cars"), ["compatible_model"]);
assert.equal(L.cascadeParent({ key: "model" }, "auctions").catalog, "cars",
  "auctions model cascades from car brands");
assert.equal(L.catalogNameFor({ key: "brand", field_type: "text" }, "phones"),
  "phones", "accessories brand uses phones catalog");

// --- Stored-value matching (cf params) ---
assert.deepEqual(L.expandFilterValue("true"), ["1", "true"]);
assert.deepEqual(L.expandFilterValue("false"), ["0", "false"]);
assert.deepEqual(L.expandFilterValue("Other"), ["other", "Other"]);
assert.deepEqual(L.cfParams({
  brand: "Toyota", model: "Camry",
  year: { min: "2021", max: "2019" },
  finance_available: "true", features: ["sunroof", "other"],
}), {
  "cf[brand]": "Toyota", "cf[model]": "Camry",
  "cf[year][min]": "2019", "cf[year][max]": "2021",
  "cf[finance_available]": "1,true",
  "cf[features]": "sunroof,other,Other",
});
assert.equal(L.activeFilterCount(
  { brand: "Toyota", year: { min: "2020" }, model: "" }), 2);

// --- Categories envelope (the search bug) ---
assert.deepEqual(L.categoriesFromPayload({ items: [{ key: "cars" }] }),
  [{ key: "cars" }]);
assert.deepEqual(L.categoriesFromPayload([{ key: "cars" }]), [{ key: "cars" }]);
assert.deepEqual(L.categoriesFromPayload({}), []);
assert.deepEqual(L.categoriesFromPayload(null), []);

// Other is last, folded from catalog "Other".
assert.deepEqual(
  L.withOtherOption([{ key: "Other" }, { key: "Toyota" }], "أخرى", true)
    .map((o) => o.key), ["Toyota", "other"]);

// --- Screen wiring ---
const filters = read("mobile/src/components/TaxonomyFiltersMobile.js");
const taxFields = read("mobile/src/components/TaxonomyFieldsMobile.js");
const search = read("mobile/src/screens/SearchScreen.js");
const post = read("mobile/src/screens/PostScreen.js");
const journey = read("mobile/src/postingJourney.js");
const primitives = read("mobile/src/components/ui/primitives.js");

assert(search.includes("categoriesFromPayload(recOf(res).data)"),
  "search reads the {items} envelope");
assert(search.includes('testID="filter-categories-loading"')
  && search.includes('testID="filter-categories-error"')
  && search.includes('testID="filter-categories-retry"'),
  "search categories loading/error/retry states");
assert(search.includes("cf: {}\n            })}"),
  "subcategory change clears stale cf filters");
assert(filters.includes("resolveFieldVariant(f, subcategory)"),
  "filters resolve subcategory field variants like posting");
assert(filters.includes("isFilterField(f, categoryKey)"),
  "filters complete non-filterable picker specs");
assert(filters.includes("sortFilterFields(kept)"),
  "filters identity-first order");
for (const route of ["/meta/car-models", "/meta/phone-models",
  "/meta/car-trims", "/meta/phone-variants"]) {
  assert(filters.includes(route) && taxFields.includes(route),
    `posting+filters share cascade route ${route}`);
}
assert(filters.includes("renderYearRange")
  && filters.includes("filter-${fieldKey}-${bound}-picker"),
  "year filter is from/to year pickers, not typed digits");
assert(filters.includes('withOtherOption(baseOptions, t("أخرى")'),
  "filter other row last with posting key");
assert(filters.includes('testID={`taxonomy-filters-${categoryKey}`}'),
  "filters empty state rendered");
assert(!filters.includes('ftype === "text"'),
  "no free-text branch for classified filter fields");
assert(taxFields.includes('setAutoOpenKey("year")'),
  "posting cascade reaches year after model/trim");
assert(taxFields.includes('stepPart === "identity"'),
  "identity step never folds brand/model/year into more-details");
assert(taxFields.includes("options.length > 12"),
  "long multi lists are searchable picker sheets in posting");
assert(!journey.includes("picker_fallback"),
  "classified picker never demoted to free text");
assert(journey.includes("parent_value: capStr"),
  "cascade parent_value preserved through preparation");
assert(primitives.includes("filterOptions("),
  "picker sheet search folds Arabic like posting");
assert(primitives.includes("selectedKeys") && primitives.includes("multi"),
  "picker sheet supports multi-select");
assert(primitives.includes("!loading && !loadError"),
  "cascade auto-open waits for real options");
assert(post.includes('testID="post-categories-error"')
  && post.includes('testID="post-categories-loading"'),
  "posting categories loading/error states");
assert(search.includes("hexWithAlpha(palette.surface")
  && post.includes("hexWithAlpha(palette.surface"),
  "glass bottom bars on search filters + posting");
assert(filters.includes("fontSize: 16") && filters.includes("minHeight: 48"),
  "filter type/touch floors");

console.log("category-brand-model-year link mobile: all assertions passed");
