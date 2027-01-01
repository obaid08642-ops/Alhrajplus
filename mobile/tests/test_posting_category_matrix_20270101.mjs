// Exhaustive posting-field matrix, mobile (owner report
// 2027-01-01: car asked boat/truck/rental/service fields).
// Denominator: every main category (21) and subcategory (205)
// in the taxonomy contract. Behavioural checks run the real
// mobile postingJourney logic; source checks pin the strict
// TaxonomyFieldsMobile visibility + classification gate.
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) =>
  fs.readFileSync(path.join(here, "..", "..", rel), "utf8");

const scopeSrc = read("workers/src/taxonomy-scope.mjs");
const SCOPE = JSON.parse(scopeSrc.slice(
  scopeSrc.indexOf("= ") + 2, scopeSrc.indexOf(";\n")));
const categories = Object.entries(SCOPE).map(([key, cat]) => ({
  key,
  subcategories: cat.subcategories.map((s) => ({ key: s })),
  fields: cat.fields.map((f) => ({
    ...f, field_type: f.type, options_detail: [],
  })),
}));
assert.equal(categories.length, 21);
assert.equal(categories.reduce(
  (n, c) => n + c.subcategories.length, 0), 205);

const journeySrc = read("mobile/src/postingJourney.js")
  .replace(/^import .*$/gm, "")
  .replace(/^export /gm, "");
const journey = new Function(
  "declarationError", "disclosureRequired", "sanitizeCaptionUrl",
  `${journeySrc}\nreturn { fieldApplicable, preserveCompatibleFields,
    SYSTEM_CF_KEYS, buildDraftPayload };`,
)(() => "", () => false, () => "");

let cells = 0;
for (const cat of categories) {
  for (const sub of cat.subcategories) {
    cells += 1;
    const applicable = cat.fields.filter(
      (f) => journey.fieldApplicable(f, sub.key));
    for (const f of applicable) {
      const scopes = f.subcategories || [];
      assert.ok(!scopes.length || scopes.includes(sub.key),
        `${cat.key}/${sub.key} asks ${f.key}`);
    }
    // No subcategory: scoped fields never apply (no union).
    for (const f of cat.fields) {
      if ((f.subcategories || []).length) {
        assert.equal(journey.fieldApplicable(f, ""), false,
          `${cat.key} no-sub union leak ${f.key}`);
      }
    }
    const all = {};
    for (const f of cat.fields) all[f.key] = "x";
    const kept = journey.preserveCompatibleFields({
      categories: [cat], categoryKey: cat.key,
      subcategoryKey: sub.key, customFields: all,
    }).fields;
    const allowed = new Set(applicable.map((f) => f.key)
      .concat(journey.SYSTEM_CF_KEYS));
    for (const key of Object.keys(kept)) {
      assert.ok(allowed.has(key),
        `${cat.key}/${sub.key} kept foreign ${key}`);
    }
  }
}
assert.equal(cells, 205);

const keysFor = (catKey, sub) => categories
  .find((c) => c.key === catKey).fields
  .filter((f) => journey.fieldApplicable(f, sub))
  .map((f) => f.key);
const car = keysFor("cars", "cars_used");
for (const bad of ["boat_type", "truck_type", "rental_period",
  "service_kind"]) assert.ok(!car.includes(bad), `car ${bad}`);
assert.ok(keysFor("cars", "boats").includes("boat_type"));
assert.ok(keysFor("phones", "smartphones").includes("storage"));
assert.ok(!keysFor("phones", "phone_numbers").includes("storage"));
assert.ok(keysFor("realestate", "apartment").includes("rooms"));
assert.ok(!keysFor("realestate", "land").includes("rooms"));

// Draft payload: 6-step marker + hidden min-offer visibility.
const draft = journey.buildDraftPayload(
  { category: "cars", subcategory: "cars_used",
    min_offer_visibility: "private" }, 2, "SA");
assert.equal(draft.ai_state.mobile.wizard_steps, 6);
assert.equal(draft.min_offer_visibility, "hidden");

// Source pins: strict posting visibility, union only for
// filters, classification gate, 6 steps, open location/contact.
const fields = read("mobile/src/components/TaxonomyFieldsMobile.js");
assert.ok(fields.includes("unionWhenNoSubcategory"));
assert.ok(fields.includes("visibleTaxonomyFields"));
const filters = read("mobile/src/components/TaxonomyFiltersMobile.js");
assert.ok(filters.includes("unionWhenNoSubcategory: true"));
const post = read("mobile/src/screens/PostScreen.js");
assert.ok(post.includes("classificationComplete"));
assert.ok(post.includes("numberOfLines={2}"));
assert.ok(!post.includes("wizardStep === 7"));
console.log("posting category matrix mobile: 21/21 categories, "
  + "205/205 subcategories OK");
