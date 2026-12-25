// Batch 4 slice B: trust label maps + pure helpers mirror
// backend/trust_core.py (docs/GAP-BATCH4-CONTRACT.md).
const {
    DEFECT_CODES, DEFECT_LABELS, RISK_REASON_LABELS,
    SAFETY_TIP_LABELS, VIEWING_STATUS_LABELS, declarationError,
    disclosureRequired, identifierKindFor, labelOf,
    riskPreviewState,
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

    test("risk preview null score is unknown, never clean", () => {
        // Draft preview: photo unobserved -> nulls + reasons [].
        const draft = riskPreviewState({ score: null, level: null,
            reasons: [], routes_to_review: null });
        expect(draft.unknown).toBe(true);
        expect(draft.clean).toBe(false);
        expect(draft.levelKey).toBeNull();
        expect(draft.routesToReview).toBe(false);
        // Corrupt/inconsistent triples are unknown too.
        for (const bad of [
            { score: 0, level: null, reasons: [] },
            { score: null, level: "low", reasons: [] },
            { score: 90, level: "low", reasons: [] },
            { score: 10, level: "high", reasons: [] },
            { score: -1, level: "low", reasons: [] },
            { score: 101, level: "high", reasons: [] },
            { score: 12.5, level: "low", reasons: [] },
            { score: "0", level: "low", reasons: [] },
            { score: NaN, level: "low", reasons: [] },
        ]) {
            const s = riskPreviewState(bad);
            expect(s.unknown).toBe(true);
            expect(s.clean).toBe(false);
        }
        expect(riskPreviewState(null)).toBeNull();
        expect(riskPreviewState("x")).toBeNull();
    });

    test("risk preview scored states stay exact", () => {
        const clean = riskPreviewState({ score: 0, level: "low",
            reasons: [], routes_to_review: false });
        expect(clean.scored).toBe(true);
        expect(clean.clean).toBe(true);
        expect(clean.levelKey).toBeTruthy();
        const noted = riskPreviewState({ score: 55, level: "medium",
            reasons: [{ code: "duplicate_photo_other_seller" },
                { code: "nope" }, null],
            routes_to_review: false });
        expect(noted.scored).toBe(true);
        expect(noted.clean).toBe(false);
        expect(noted.reasons).toHaveLength(1);
        const high = riskPreviewState({ score: 60, level: "high",
            reasons: [], routes_to_review: true });
        expect(high.routesToReview).toBe(true);
        // routes_to_review without a scored triple never counts.
        expect(riskPreviewState({ score: null, level: null,
            reasons: [], routes_to_review: true }).routesToReview)
            .toBe(false);
        // Threshold edges: 34 low / 35 medium / 59 medium.
        expect(riskPreviewState({ score: 34, level: "low",
            reasons: [] }).scored).toBe(true);
        expect(riskPreviewState({ score: 35, level: "medium",
            reasons: [] }).scored).toBe(true);
        expect(riskPreviewState({ score: 59, level: "medium",
            reasons: [] }).scored).toBe(true);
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
