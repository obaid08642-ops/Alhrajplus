import React from "react";
import { renderToString } from "react-dom/server";
import TaxonomyFields, {
    groupFieldsByProminence,
    missingRequiredFields,
    resolveCatalogOptions,
} from "./TaxonomyFields";

// One-page posting journey: basics = server-required + identity naming
// fields + salary/pricing composites. Optional fields collapse behind
// "more details" but are never dropped from the field list.
describe("groupFieldsByProminence (one-page basics)", () => {
    const fields = [
        { key: "brand", prominence: "primary", group: "identity" },
        { key: "model", prominence: "primary", group: "identity" },
        { key: "year", prominence: "primary", group: "specs", required: true },
        { key: "kilometers", prominence: "primary", group: "specs" },
        { key: "color", prominence: "primary", group: "specs" },
        { key: "plate_number", prominence: "primary", group: "identity" },
        { key: "seller_type", prominence: "secondary", group: "commerce",
            required: true, suggest_from: "profile:account_type" },
        { key: "sunroof", prominence: "secondary", group: "specs" },
        { key: "experience_level", prominence: "advanced",
            derive_from: "experience" },
    ];

    test("required and identity fields stay in basics, optional collapse", () => {
        const { primary, more } = groupFieldsByProminence(fields);
        expect(primary.map((f) => f.key)).toEqual(["brand", "model", "year"]);
        expect(more.map((f) => f.key)).toEqual([
            "kilometers", "color", "plate_number", "seller_type", "sunroof",
        ]);
    });

    test("no field is lost: basics + more = all non-derived fields", () => {
        const { primary, more } = groupFieldsByProminence(fields);
        expect(primary.length + more.length).toBe(fields.length - 1);
    });

    test("salary/pricing composites stay in basics even when optional", () => {
        const { primary, more } = groupFieldsByProminence([
            { key: "salary_min", prominence: "primary", group: "commerce" },
            { key: "pricing_type", prominence: "primary", group: "commerce" },
            { key: "benefits", prominence: "secondary", group: "commerce" },
        ]);
        expect(primary.map((f) => f.key)).toEqual(["salary_min", "pricing_type"]);
        expect(more.map((f) => f.key)).toEqual(["benefits"]);
    });

    test("malformed input never throws", () => {
        expect(groupFieldsByProminence(null)).toEqual({ primary: [], more: [] });
        expect(groupFieldsByProminence("x")).toEqual({ primary: [], more: [] });
        expect(groupFieldsByProminence([null, 42, {}]))
            .toEqual({ primary: [], more: [] });
    });

    test("required-field detection is unchanged by the grouping", () => {
        const cat = { key: "cars", fields };
        expect(missingRequiredFields(cat, "", {}).map((f) => f.key))
            .toEqual(["year", "seller_type"]);
        expect(missingRequiredFields(cat, "",
            { year: 2020, seller_type: "individual" })).toEqual([]);
    });
});

describe("catalog options fallback (no dead dropdowns)", () => {
    const brand = { key: "brand", field_type: "catalog", catalog: "cars",
        options_detail: [{ key: "Toyota", label: "Toyota" }] };

    test("empty/missing catalog payload falls back to embedded options", () => {
        expect(resolveCatalogOptions(brand, null, "")).toHaveLength(1);
        expect(resolveCatalogOptions(brand, { entries: [] }, ""))
            .toEqual([{ key: "Toyota", label: "Toyota", label_ar: "",
                parent_value: "" }]);
        expect(resolveCatalogOptions(brand, { groups: {} }, "x")).toHaveLength(1);
        expect(resolveCatalogOptions(brand,
            { entries: [{ key: "Kia", label: "Kia" }] }, ""))
            .toEqual([{ key: "Kia", label: "Kia", label_ar: "", parent_value: "" }]);
    });

    test("optional field without prominence collapses, required stays", () => {
        const { primary, more } = groupFieldsByProminence([
            { key: "a" },
            { key: "b", required: true },
        ]);
        expect(primary.map((f) => f.key)).toEqual(["b"]);
        expect(more.map((f) => f.key)).toEqual(["a"]);
    });
});

describe("TaxonomyFields render (owner screenshot regressions)", () => {
    const category = { key: "cars", fields: [
        { key: "brand", label: "الماركة", field_type: "catalog",
            catalog: "cars", required: true, prominence: "primary",
            group: "identity",
            options_detail: [{ key: "Toyota", label: "Toyota" }] },
        { key: "model", label: "الموديل", field_type: "catalog",
            catalog: "cars", required: true, prominence: "primary",
            group: "identity", options_detail: [] },
        { key: "condition", label: "الحالة", field_type: "select",
            required: true, prominence: "primary", group: "condition",
            options_detail: [{ key: "used", label: "مستعمل" }] },
        { key: "seller_type", label: "نوع البائع", field_type: "select",
            required: true, prominence: "secondary", group: "commerce",
            suggest_from: "profile:account_type",
            options_detail: [{ key: "individual", label: "فرد" }] },
        { key: "sunroof", label: "فتحة سقف", field_type: "boolean",
            prominence: "secondary", group: "specs",
            options_detail: [{ key: "true", label: "نعم" }] },
    ] };
    const render = (value) => renderToString(React.createElement(
        TaxonomyFields, { category, subcategory: "cars_used", value,
            onChange: () => {}, tr: (v) => v, lang: "ar" }));

    test("brand/model/condition are pickers, never free text", () => {
        const html = render({ brand: "Toyota" });
        expect(html).toContain("Toyota");
        // Classified fields render as picker buttons (scroll list on
        // open), even before catalog options arrive: no text input
        // and no dead disabled select for brand/model/condition.
        for (const key of ["brand", "model", "condition"]) {
            expect(html).toMatch(new RegExp(
                `<button[^>]*data-testid="field-${key}"`));
            expect(html).not.toMatch(new RegExp(
                `<input[^>]*data-testid="field-${key}"`));
            expect(html).not.toMatch(new RegExp(
                `<select[^>]*data-testid="field-${key}"`));
        }
    });

    test("filled suggested optional does not expand optional fields", () => {
        const html = render({ brand: "Toyota", seller_type: "individual" });
        expect(html).toContain('data-testid="taxonomy-more-details"');
        expect(html).not.toContain('data-testid="field-sunroof"');
        expect(html).not.toContain('data-testid="field-seller_type"');
    });
});

describe("normalizeTaxonomyOptions (broken-dropdown root cause)", () => {
    const { normalizeTaxonomyOptions } = require("./TaxonomyFields");
    test("boolean yes/no keys are kept, not dropped to an empty select", () => {
        const out = normalizeTaxonomyOptions([
            { key: true, label_ar: "نعم", label_en: "Yes",
                labels: { ar: "نعم", en: "Yes" } },
            { key: false, label_ar: "لا", label_en: "No",
                labels: { ar: "لا", en: "No" } },
        ], 2000, "ar");
        expect(out.map((o) => o.key)).toEqual(["true", "false"]);
        expect(out.map((o) => o.label)).toEqual(["نعم", "لا"]);
    });
    test("labels follow the UI language", () => {
        const out = normalizeTaxonomyOptions([
            { key: true, label_ar: "نعم", label_en: "Yes",
                labels: { ar: "نعم", en: "Yes" } },
        ], 2000, "en");
        expect(out[0].label).toBe("Yes");
    });
    test("duplicates and malformed rows are dropped, numeric keys kept", () => {
        const out = normalizeTaxonomyOptions([
            { key: 2024, label_ar: "2024" }, { key: "2024" },
            null, {}, { key: {} },
        ]);
        expect(out.map((o) => o.key)).toEqual(["2024"]);
    });
});
