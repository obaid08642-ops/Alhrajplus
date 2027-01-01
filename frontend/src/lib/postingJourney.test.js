import {
    PRICE_MODES,
    allowedPriceModes,
    priceModeOf,
    fieldApplicable,
    valueValidForField,
    preserveCompatibleFields,
    droppedFieldLabels,
    validateAiFieldSuggestion,
    isMeaningfulDraft,
    sellerTypeDefault,
    suggestedTitle,
    generatedDescription,
    makeClientId,
    visibleFieldErrors,
    nextEmptyRequiredFieldKey,
} from "./postingJourney";

const CATS = [{
    key: "cars",
    fields: [
        { key: "brand", label: "Brand", options_detail: [{ key: "toyota" }] },
        { key: "year", field_type: "number" },
        { key: "sunroof", field_type: "boolean" },
    ],
}];

describe("postingJourney malformed inputs", () => {
    test("free stays hidden for cars/realestate however the key is cased or padded", () => {
        expect(allowedPriceModes("cars")).toEqual(["fixed", "negotiable", "on_request"]);
        expect(allowedPriceModes(" Cars ")).toEqual(["fixed", "negotiable", "on_request"]);
        expect(allowedPriceModes("REALESTATE")).toEqual(["fixed", "negotiable", "on_request"]);
        expect(allowedPriceModes("phones")).toEqual(PRICE_MODES);
        const modes = allowedPriceModes("phones");
        modes.push("junk");
        expect(PRICE_MODES).toEqual(["fixed", "negotiable", "on_request", "free"]);
        expect(allowedPriceModes("phones")).toEqual(["fixed", "negotiable", "on_request", "free"]);
    });

    test("price mode is normalized and non-record custom_fields cannot throw", () => {
        expect(priceModeOf({ custom_fields: { price_mode: " Free " } })).toBe("free");
        expect(priceModeOf({ custom_fields: { negotiable: " Yes " } })).toBe("negotiable");
        expect(priceModeOf({ custom_fields: { negotiable: true } })).toBe("negotiable");
        expect(priceModeOf(null)).toBe("fixed");
        expect(priceModeOf({ custom_fields: "free" })).toBe("fixed");
        expect(priceModeOf({ custom_fields: { price_mode: {} } })).toBe("fixed");
    });

    test("field applicability requires a real subcategory list", () => {
        expect(fieldApplicable({ subcategories: ["sedan"] }, " Sedan ")).toBe(true);
        expect(fieldApplicable({ subcategories: ["sedan"] }, "suv")).toBe(false);
        expect(fieldApplicable({ subcategories: "sedanx" }, "sedan")).toBe(false);
        expect(fieldApplicable({ subcategories: ["sedan"] }, {})).toBe(false);
        expect(fieldApplicable({}, "sedan")).toBe(true);
        // No subcategory: scoped fields do not apply (old union
        // asked cars for boat/truck/rental/service fields).
        expect(fieldApplicable({ subcategories: ["sedan"] }, "")).toBe(false);
    });

    test("value validation rejects coerced numbers and malformed option lists", () => {
        expect(valueValidForField({ field_type: "number" }, 2020)).toBe(true);
        expect(valueValidForField({ field_type: "number" }, " 2020 ")).toBe(true);
        expect(valueValidForField({ field_type: "number" }, true)).toBe(false);
        expect(valueValidForField({ field_type: "number" }, "  ")).toBe(false);
        expect(valueValidForField({ field_type: "number" }, {})).toBe(false);
        expect(valueValidForField({ field_type: "boolean" }, " True ")).toBe(true);
        expect(valueValidForField({ options_detail: "toyota" }, "toyota")).toBe(false);
        expect(valueValidForField({ options_detail: [null] }, "toyota")).toBe(false);
        expect(valueValidForField(CATS[0].fields[0], "toyota")).toBe(true);
        expect(valueValidForField(CATS[0].fields[0], {})).toBe(false);
        expect(valueValidForField(CATS[0].fields[0], ["toyota", {}])).toBe(false);
    });

    test("preserve/dropped/validate never throw on malformed shapes", () => {
        expect(preserveCompatibleFields(null)).toEqual({ fields: {}, dropped: [] });
        expect(preserveCompatibleFields({ categories: "x", customFields: { a: 1 } }))
            .toEqual({ fields: {}, dropped: ["a"] });
        expect(preserveCompatibleFields({
            categories: CATS, categoryKey: " Cars ",
            customFields: { brand: "toyota", year: "2020", junk: 1, price_mode: "fixed" },
        })).toEqual({
            fields: { brand: "toyota", year: "2020", price_mode: "fixed" },
            dropped: ["junk"],
        });
        const proto = preserveCompatibleFields({
            categories: [{ key: "x", fields: [{ key: "__proto__" }] }],
            categoryKey: "x",
            customFields: JSON.parse('{"__proto__":{"polluted":1}}'),
        });
        expect(proto).toEqual({ fields: {}, dropped: ["__proto__"] });
        expect({}.polluted).toBeUndefined();
        expect(droppedFieldLabels("brand", CATS)).toEqual([]);
        expect(droppedFieldLabels(["brand", 42], CATS)).toEqual(["Brand"]);
        expect(droppedFieldLabels(["brand"], CATS, () => ({}))).toEqual(["Brand"]);
        expect(validateAiFieldSuggestion(null)).toBe(false);
        expect(validateAiFieldSuggestion({
            categories: CATS, categoryKey: "cars", suggestion: { key: "brand", value: "toyota" },
        })).toBe(true);
        expect(validateAiFieldSuggestion({
            categories: CATS, categoryKey: "cars", suggestion: { key: "brand", value: {} },
        })).toBe(false);
    });

    test("draft/seller/title/description/client-id guards", () => {
        expect(isMeaningfulDraft({ title: " x " })).toBe(true);
        expect(isMeaningfulDraft({ title: 123 })).toBe(false);
        expect(isMeaningfulDraft({ images: "x" })).toBe(false);
        expect(isMeaningfulDraft({ images: ["a"] })).toBe(true);
        expect(isMeaningfulDraft(null)).toBe(false);
        expect(sellerTypeDefault({ account_type: " Dealer " })).toBe("dealer");
        expect(sellerTypeDefault({ account_type: {} })).toBe("individual");
        expect(suggestedTitle(
            { category: "cars", custom_fields: { brand: "Toyota", model: "Corolla", year: 2020 } },
            { name: "Cars" }, { name: "Sedan" },
        )).toBe("Toyota Corolla 2020");
        expect(suggestedTitle(
            { category: "cars", custom_fields: { brand: {}, model: "Corolla" } },
            { name: "Cars" }, { name: "Sedan" },
        )).toBe("Corolla");
        expect(suggestedTitle(
            { category: "realestate", custom_fields: { rooms: 3 } },
            { name: "RE" }, { name: "Villa" }, null, null,
        )).toBe("Villa 3");
        expect(generatedDescription(["a", "b"])).toBe("a\nb");
        expect(generatedDescription("hello")).toBe("");
        expect(generatedDescription([{ a: 1 }, "ok", 42])).toBe("ok");
        expect(makeClientId("draft")).toMatch(/^draft-/);
        expect(makeClientId({})).toMatch(/^id-/);
    });

    test("errors stay hidden until attempt or touch-and-leave", () => {
        const errors = { title: "t", cf_brand: "b", price: "p" };
        expect(visibleFieldErrors(errors, {})).toEqual({});
        expect(visibleFieldErrors(errors, { touched: ["title"] }))
            .toEqual({ title: "t" });
        expect(visibleFieldErrors(errors, { attempted: true })).toEqual(errors);
        expect(visibleFieldErrors(null, { attempted: true })).toEqual({});
        expect(visibleFieldErrors({ title: 42 }, { attempted: true })).toEqual({});
    });

    test("auto-advance finds next empty required field, wraps, then done", () => {
        const fields = [
            { key: "brand", required: true },
            { key: "model", required: true },
            { key: "trim" },
            { key: "year", required: true },
        ];
        expect(nextEmptyRequiredFieldKey(fields, { brand: "Toyota" }, "brand"))
            .toBe("model");
        expect(nextEmptyRequiredFieldKey(fields,
            { brand: "Toyota", model: "Camry" }, "model")).toBe("year");
        expect(nextEmptyRequiredFieldKey(fields,
            { model: "Camry", year: 2020 }, "year")).toBe("brand");
        expect(nextEmptyRequiredFieldKey(fields,
            { brand: "T", model: "C", year: 2020 }, "year")).toBe("");
        expect(nextEmptyRequiredFieldKey(null, null, "x")).toBe("");
    });
});
