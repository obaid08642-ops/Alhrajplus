import {
    groupFieldsByProminence,
    missingRequiredFields,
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
