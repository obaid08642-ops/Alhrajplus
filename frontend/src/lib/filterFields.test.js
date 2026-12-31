import {
    filterDescendants, filterFieldsFor, isFilterableField,
    pruneCfValue, splitFilterFields,
} from "./filterFields";

const phones = {
    key: "phones",
    fields: [
        { key: "brand", field_type: "catalog", catalog: "phones", required: true, filterable: true, subcategories: ["smartphones", "tablets", "smart_watches"] },
        { key: "brand", field_type: "text", filterable: true, subcategories: ["phone_accessories"] },
        { key: "model", field_type: "catalog", catalog: "phones", required: true, filterable: true, subcategories: ["smartphones", "tablets"] },
        { key: "model", field_type: "text", filterable: true, subcategories: ["smart_watches", "phone_accessories"] },
        { key: "storage", field_type: "select", filterable: true, subcategories: ["smartphones", "tablets"], options_detail: [{ key: "256gb", label: "256" }] },
        { key: "negotiable", field_type: "boolean", filterable: true },
        { key: "number_pattern", field_type: "text", required: true, subcategories: ["phone_numbers"] },
    ],
};

describe("filterFieldsFor: category alone unions subcategories", () => {
    test("phones without subcategory has brand/model/storage, not only negotiable", () => {
        const keys = filterFieldsFor(phones, "").map((f) => f.key);
        expect(keys).toEqual(expect.arrayContaining(
            ["brand", "model", "storage", "negotiable"]));
        expect(keys[0]).toBe("brand");
        expect(keys[1]).toBe("model");
        expect(keys).not.toContain("number_pattern");
    });

    test("merged brand/model prefer the catalog variant posting stores", () => {
        const fields = filterFieldsFor(phones, "");
        expect(fields.find((f) => f.key === "brand").field_type).toBe("catalog");
        expect(fields.find((f) => f.key === "model").catalog).toBe("phones");
    });

    test("subcategory narrows to its scoped fields", () => {
        const keys = filterFieldsFor(phones, "smartphones").map((f) => f.key);
        expect(keys).toContain("brand");
        expect(keys).toContain("model");
        const acc = filterFieldsFor(phones, "phone_accessories")
            .map((f) => f.key);
        expect(acc).toContain("brand");
        expect(acc).not.toContain("storage");
    });
});

describe("isFilterableField: classified specs filter even if seed flag is off", () => {
    test("services-style select specs become filters", () => {
        for (const field of [
            { key: "subject", field_type: "select" },
            { key: "vehicle_type", field_type: "select" },
            { key: "compatible_model", field_type: "text" },
            { key: "part_type", field_type: "text" },
            { key: "year", field_type: "number" },
            { key: "event_date", field_type: "date" },
            { key: "skills", field_type: "multi" },
        ]) expect(isFilterableField(field, "services")).toBe(true);
    });

    test("prose, identifiers, urls and auction internals never filter", () => {
        for (const field of [
            { key: "plate_number", field_type: "text", filterable: true },
            { key: "company_name", field_type: "text", filterable: true },
            { key: "virtual_tour_url", field_type: "url", filterable: true },
            { key: "end_date", field_type: "datetime", filterable: true },
            { key: "starting_bid", field_type: "number", filterable: true },
            { key: "job_title", field_type: "text", filterable: true },
        ]) expect(isFilterableField(field, "cars")).toBe(false);
    });
});

describe("split / prune / descendants", () => {
    test("primary cap keeps identity visible, rest collapses", () => {
        const fields = Array.from({ length: 20 }, (_, i) => ({
            key: i === 0 ? "brand" : i === 1 ? "model" : `spec_${i}`,
            field_type: "select", prominence: i < 10 ? "primary" : "secondary",
        }));
        const { primary, more } = splitFilterFields(fields);
        expect(primary.length).toBe(8);
        expect(primary.map((f) => f.key)).toContain("model");
        expect(more.length).toBe(12);
    });

    test("prune keeps applicable brand, drops inapplicable, keeps _other", () => {
        const fields = filterFieldsFor(phones, "smartphones");
        expect(pruneCfValue(fields, {
            brand: "Apple", storage: "256gb", subject: "math",
            brand_other: "X", year: { min: "2020" },
        })).toEqual({ brand: "Apple", storage: "256gb", brand_other: "X" });
    });

    test("cascade descendants mirror posting resets", () => {
        expect(filterDescendants("brand")).toEqual(["model", "trim", "color"]);
        expect(filterDescendants("model")).toEqual(["trim", "color"]);
        expect(filterDescendants("compatible_brand")).toEqual(["compatible_model"]);
        expect(filterDescendants("year")).toEqual([]);
    });
});
