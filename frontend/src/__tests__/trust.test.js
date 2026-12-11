// Batch 4 slice B: trust label maps + pure helpers mirror
// backend/trust_core.py (docs/GAP-BATCH4-CONTRACT.md).
const {
    DEFECT_CODES, DEFECT_LABELS, RISK_REASON_LABELS,
    SAFETY_TIP_LABELS, VIEWING_STATUS_LABELS, declarationError,
    disclosureRequired, identifierKindFor, labelOf,
} = require("../lib/trust");
const translations = require("../auto_translations.json");

describe("trust core (batch 4 slice B)", () => {
    test("disclosure requirement mirrors trust_core", () => {
        expect(disclosureRequired("cars", "cars_used")).toBe(true);
        expect(disclosureRequired("cars", "motorcycles")).toBe(true);
        expect(disclosureRequired("cars", "tuk_tuk")).toBe(true);
        expect(disclosureRequired("cars", "spare_parts")).toBe(false);
        // Missing/unknown subcategory fails closed (re-review D1):
        // omitting it must not skip the mandatory question.
        expect(disclosureRequired("cars", "")).toBe(true);
        expect(disclosureRequired("cars", "car_parts")).toBe(true);
        expect(disclosureRequired("phones", "")).toBe(true);
        expect(disclosureRequired("phones", "phone_numbers"))
            .toBe(false);
        expect(disclosureRequired("phones", "smartphones")).toBe(true);
        expect(disclosureRequired("phones", "phone_accessories"))
            .toBe(false);
        expect(disclosureRequired("electronics", "laptops")).toBe(true);
        expect(disclosureRequired("electronics", "anything")).toBe(true);
        expect(disclosureRequired("cars", "cars_used", "request"))
            .toBe(false);
        expect(disclosureRequired("realestate", "floor")).toBe(false);
        expect(disclosureRequired("", "")).toBe(false);
    });

    test("identifier kind by category", () => {
        expect(identifierKindFor("phones")).toBe("imei");
        expect(identifierKindFor("cars")).toBe("vin");
        expect(identifierKindFor("electronics")).toBeNull();
    });

    test("declaration validation mirror", () => {
        expect(declarationError(null, true)).toBeTruthy();
        expect(declarationError(null, false)).toBeNull();
        expect(declarationError(
            { status: "none_declared", items: [] }, true)).toBeNull();
        expect(declarationError(
            { status: "has_defects", items: [] }, true)).toBeTruthy();
        expect(declarationError({ status: "has_defects",
            items: [{ code: "other", note: "" }] }, true)).toBeTruthy();
        expect(declarationError({ status: "has_defects",
            items: [{ code: "other", note: "خدش" }] }, true)).toBeNull();
        expect(declarationError({ status: "has_defects",
            items: [{ code: "body_damage", note: "" }] }, true))
            .toBeNull();
    });

    test("closed enums match the contract", () => {
        expect(DEFECT_CODES).toHaveLength(13);
        expect(Object.keys(RISK_REASON_LABELS)).toHaveLength(9);
        expect(Object.keys(SAFETY_TIP_LABELS)).toHaveLength(8);
        expect(Object.keys(VIEWING_STATUS_LABELS)).toEqual([
            "proposed", "accepted", "declined", "cancelled",
            "expired", "completed", "no_show_reported",
        ]);
        expect(labelOf(DEFECT_LABELS, "nope")).toBeNull();
    });

    test("every label key carries x5 translations", () => {
        const keys = [
            ...Object.values(DEFECT_LABELS),
            ...Object.values(RISK_REASON_LABELS),
            ...Object.values(SAFETY_TIP_LABELS),
            ...Object.values(VIEWING_STATUS_LABELS),
        ];
        for (const key of keys) {
            expect(translations[key]).toBeDefined();
            for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
                expect(translations[key][lang]).toBeTruthy();
            }
        }
    });
});
