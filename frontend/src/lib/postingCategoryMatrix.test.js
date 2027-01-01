// Exhaustive posting-field matrix, web (owner report
// 2027-01-01: car asked boat/truck/rental/service fields).
// Denominator: every main category (21) and subcategory (205)
// in the taxonomy contract generated from backend/taxonomy.py.
import fs from "fs";
import path from "path";
import { visibleFields, applicableFields, missingRequiredFields } from
    "../components/TaxonomyFields";
import { filterFieldsFor } from "./filterFields";
import { preserveCompatibleFields, SYSTEM_CF_KEYS } from "./postingJourney";

const scopeSrc = fs.readFileSync(path.join(
    __dirname, "../../../workers/src/taxonomy-scope.mjs"), "utf8");
const SCOPE = JSON.parse(scopeSrc.slice(
    scopeSrc.indexOf("= ") + 2, scopeSrc.indexOf(";\n")));
const categories = Object.entries(SCOPE).map(([key, cat]) => ({
    key,
    subcategories: cat.subcategories.map((s) => ({ key: s })),
    fields: cat.fields.map((f) => ({
        ...f, field_type: f.type, options_detail: [],
    })),
}));

test("matrix denominator 21 main / 205 sub", () => {
    expect(categories).toHaveLength(21);
    expect(categories.reduce(
        (n, c) => n + c.subcategories.length, 0)).toBe(205);
});

test("every subcategory asks only its own fields", () => {
    let cells = 0;
    for (const cat of categories) {
        // No subcategory: never the union.
        for (const f of visibleFields(cat, "", {})) {
            expect(f.subcategories || []).toHaveLength(0);
        }
        for (const sub of cat.subcategories) {
            cells += 1;
            const visible = visibleFields(cat, sub.key, {});
            const keys = visible.map((f) => f.key);
            expect(new Set(keys).size).toBe(keys.length);
            for (const f of visible) {
                const scopes = f.subcategories || [];
                expect(!scopes.length || scopes.includes(sub.key))
                    .toBe(true);
            }
            // Filters for the subcategory are a subset of the
            // applicable posting fields (same source/keys; a
            // conditional field like ev_range_km filters even
            // before its visible_when trigger is chosen).
            const applicable = applicableFields(cat, sub.key)
                .map((f) => f.key);
            for (const f of filterFieldsFor(cat, sub.key)) {
                expect(applicable).toContain(f.key);
            }
            // Switching into this subcategory drops foreign attrs.
            const all = {};
            for (const f of cat.fields) all[f.key] = "x";
            const kept = preserveCompatibleFields({
                categories: [cat], categoryKey: cat.key,
                subcategoryKey: sub.key, customFields: all,
            }).fields;
            for (const key of Object.keys(kept)) {
                if (key.endsWith("_other")) continue;
                expect(applicable.concat(SYSTEM_CF_KEYS)).toContain(key);
            }
        }
    }
    expect(cells).toBe(205);
});

test("examples car/phone/job/real estate + required", () => {
    const cat = (k) => categories.find((c) => c.key === k);
    const keys = (k, sub, cf = {}) =>
        visibleFields(cat(k), sub, cf).map((f) => f.key);
    const car = keys("cars", "cars_used");
    for (const bad of ["boat_type", "truck_type", "rental_period",
        "service_kind"]) expect(car).not.toContain(bad);
    for (const good of ["brand", "model", "year", "transmission",
        "fuel_type", "condition"]) expect(car).toContain(good);
    expect(missingRequiredFields(cat("cars"), "cars_used", {})
        .map((f) => f.key)).toEqual(expect.arrayContaining(
            ["brand", "model", "year", "transmission", "fuel_type",
                "condition", "seller_type"]));
    expect(keys("cars", "boats")).toContain("boat_type");
    expect(keys("phones", "smartphones")).toContain("storage");
    expect(keys("phones", "phone_numbers"))
        .not.toContain("storage");
    expect(keys("jobs", "it_software", { post_type: "offer" }))
        .toContain("salary_min");
    expect(keys("jobs", "it_software", { post_type: "seeker" }))
        .not.toContain("salary_min");
    const land = keys("realestate", "land");
    for (const bad of ["rooms", "bathrooms", "furnished", "floor"]) {
        expect(land).not.toContain(bad);
    }
    expect(keys("realestate", "apartment")).toContain("rooms");
    // Category-wide search still gets brand/model/year (union is
    // for filters only, never for posting).
    const carFilters = filterFieldsFor(cat("cars"), "")
        .map((f) => f.key);
    for (const k of ["brand", "model", "year"]) {
        expect(carFilters).toContain(k);
    }
});
