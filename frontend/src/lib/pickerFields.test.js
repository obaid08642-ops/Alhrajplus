import {
    allowsOther, cascadeParent, catalogNameFor, filterOptions,
    isMissingPickerValue, pickerKind, shouldAdvanceOnChange,
    POST_STEP_KEYS, stepPartForField, withOtherOption, yearOptions,
} from "./pickerFields";

describe("pickerKind: classified fields are lists, prose stays text", () => {
    test("catalog/select/boolean/multi keep their kind", () => {
        expect(pickerKind({ key: "brand", field_type: "catalog" }, "phones"))
            .toBe("picker");
        expect(pickerKind({ key: "condition", field_type: "select" }, "cars"))
            .toBe("picker");
        expect(pickerKind({ key: "features", field_type: "multi" }, "cars"))
            .toBe("multi");
    });

    test("year-like number fields are year lists in every category", () => {
        for (const key of ["year", "compatible_year_from",
            "compatible_year_to", "tire_production_year"]) {
            expect(pickerKind({ key, field_type: "number" }, "auctions"))
                .toBe("picker");
        }
    });

    test("text-typed identity variants are pickers, prose is not", () => {
        // motorcycle model, phone-accessory brand, compatible model,
        // electronics model, kids/sports brand, phone color
        for (const [key, cat] of [["model", "cars"], ["brand", "phones"],
            ["compatible_model", "cars"], ["model", "electronics"],
            ["brand", "kids"], ["brand", "sports"], ["color", "phones"],
            ["item_type", "personal"]]) {
            expect(pickerKind({ key, field_type: "text" }, cat))
                .toBe("picker");
        }
        for (const key of ["plate_number", "company_name", "author",
            "dimensions", "oem_part_number", "compound_name"]) {
            expect(pickerKind({ key, field_type: "text" }, "cars"))
                .toBeNull();
        }
        expect(pickerKind({ key: "kilometers", field_type: "number" },
            "cars")).toBeNull();
    });
});

describe("catalog inference + cascade", () => {
    test("untagged brand/model variants infer their catalog", () => {
        expect(catalogNameFor({ key: "brand", field_type: "text" },
            "phones")).toBe("phones");
        expect(catalogNameFor({ key: "model", field_type: "text" },
            "cars")).toBe("cars");
        expect(catalogNameFor({ key: "brand", field_type: "catalog",
            catalog: "cars" }, "auctions")).toBe("cars");
        expect(catalogNameFor({ key: "model", field_type: "text" },
            "electronics")).toBe("");
    });

    test("brand -> model -> trim/color, compatible brand -> model", () => {
        expect(cascadeParent({ key: "model" }, "phones"))
            .toEqual({ parentKey: "brand", catalog: "phones",
                level: "models" });
        expect(cascadeParent({ key: "model" }, "auctions"))
            .toEqual({ parentKey: "brand", catalog: "cars",
                level: "models" });
        expect(cascadeParent({ key: "trim" }, "cars").parentKey)
            .toBe("model");
        expect(cascadeParent({ key: "color" }, "phones").level)
            .toBe("colors");
        expect(cascadeParent({ key: "compatible_model" }, "cars"))
            .toEqual({ parentKey: "compatible_brand", catalog: "cars",
                level: "models" });
        expect(cascadeParent({ key: "model" }, "electronics").level)
            .toBe("manual");
        expect(cascadeParent({ key: "brand" }, "phones")).toBeNull();
    });
});

describe("yearOptions", () => {
    test("descending, bounded by the field min/max", () => {
        const rows = yearOptions({ key: "year", min: 1920, max: 2027 },
            2026);
        expect(rows[0].key).toBe("2027");
        expect(rows[rows.length - 1].key).toBe("1920");
        expect(rows).toHaveLength(108);
    });

    test("defaults cover the current and next model year", () => {
        const rows = yearOptions({ key: "year" }, 2026);
        expect(rows[0].key).toBe("2027");
        expect(rows.some((r) => r.key === "2026")).toBe(true);
    });
});

describe("other/manual row", () => {
    test("catalog and manual fields always offer it, pinned last", () => {
        const rows = withOtherOption(
            [{ key: "Toyota", label: "Toyota" },
                { key: "Other", label: "Other" },
                { key: "Kia", label: "Kia" }], "أخرى", true);
        expect(rows.map((r) => r.key)).toEqual(["Toyota", "Kia", "other"]);
        expect(rows[2].label).toBe("أخرى");
    });

    test("closed select lists do not invent other (server rejects it)", () => {
        const field = { key: "transmission", field_type: "select" };
        const opts = [{ key: "automatic" }, { key: "manual" }];
        expect(allowsOther(field, "cars", opts)).toBe(false);
        expect(allowsOther(field, "cars",
            [...opts, { key: "other" }])).toBe(true);
        expect(allowsOther({ key: "year", field_type: "number" },
            "cars", [])).toBe(false);
        expect(allowsOther({ key: "brand", field_type: "catalog" },
            "phones", [])).toBe(true);
    });

    test("choosing other without writing the value is still missing", () => {
        const field = { key: "brand", required: true };
        expect(isMissingPickerValue(field, {})).toBe(true);
        expect(isMissingPickerValue(field, { brand: "other" })).toBe(true);
        expect(isMissingPickerValue(field,
            { brand: "Other", brand_other: "  " })).toBe(true);
        expect(isMissingPickerValue(field,
            { brand: "other", brand_other: "Changan" })).toBe(false);
        expect(isMissingPickerValue(field, { brand: "Toyota" }))
            .toBe(false);
    });
});

describe("search + advance rules", () => {
    test("search folds Arabic and Latin", () => {
        const rows = [{ key: "Samsung", label: "Samsung" },
            { key: "Huawei", label: "Huawei" },
            { key: "used", label: "مستعمل" }];
        expect(filterOptions(rows, "sam").map((r) => r.key))
            .toEqual(["Samsung"]);
        expect(filterOptions(rows, "مستعمل").map((r) => r.key))
            .toEqual(["used"]);
        expect(filterOptions(rows, "")).toHaveLength(3);
    });

    test("only a picker selection advances; typing never does", () => {
        expect(shouldAdvanceOnChange("picker")).toBe(true);
        for (const source of ["typing", "search", "manual", "",
            undefined, null]) {
            expect(shouldAdvanceOnChange(source)).toBe(false);
        }
    });
});

describe("8-step journey partition", () => {
    test("steps in owner order, fields partitioned once", () => {
        expect(POST_STEP_KEYS).toEqual(["photos", "category",
            "identity", "specs", "price", "location",
            "description", "review"]);
        expect(stepPartForField({ key: "brand" })).toBe("identity");
        expect(stepPartForField({ key: "model" })).toBe("identity");
        expect(stepPartForField({ key: "year" })).toBe("identity");
        expect(stepPartForField({ key: "condition" })).toBe("specs");
        expect(stepPartForField({ key: "salary_min" })).toBe("price");
        expect(stepPartForField({ key: "pricing_type" })).toBe("price");
        const keys = ["brand", "model", "trim", "year", "condition",
            "color", "salary_min", "pricing_type", "notes"];
        const parts = keys.map((key) => stepPartForField({ key }));
        expect(new Set(parts).size).toBe(3);
    });
});
