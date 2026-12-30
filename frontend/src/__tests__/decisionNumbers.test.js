jest.mock("@/contexts/I18nContext", () => ({
    useI18n: () => ({ lang: "ar" }),
    tr: (s) => s,
}), { virtual: true });
jest.mock("@/lib/api", () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }), { virtual: true });

const {
    conditionCardChips, conditionBadgeLabelKey, resolveConditionRows,
    allConditionLabelKeys,
} = require("../components/listings/ConditionBlock");
const {
    resolveDecisionRows, decisionFlagLabelKeys, decisionLabelKey,
    allDecisionLabelKeys, currencySymbol,
} = require("../components/listings/DecisionNumbers");
const { allValuationLabelKeys } = require("../components/listings/ValuationPanel");
const { allResponseTimeLabelKeys } = require("../components/listings/SellerResponseTime");
const translations = require("../auto_translations.json");

describe("condition block (batch 2 slice B)", () => {
    test("card chips: grade first, badges capped, unknown dropped", () => {
        const chips = conditionCardChips({
            grade: "excellent",
            badges: ["fabrika", "no_accidents", "inspected", "bogus"],
        });
        expect(chips).toEqual([
            { kind: "grade", key: "excellent" },
            { kind: "badge", key: "fabrika" },
            { kind: "badge", key: "no_accidents" },
        ]);
        expect(conditionCardChips(null)).toEqual([]);
        expect(conditionCardChips({ grade: null, badges: [] })).toEqual([]);
    });

    test("EG dialect badge wording, Gulf wording elsewhere", () => {
        expect(conditionBadgeLabelKey("fabrika", "EG")).toBe("فابريكا"); // i18n-data: test fixture
        expect(conditionBadgeLabelKey("fabrika", "SA")).toBe("بدي وكالة"); // i18n-data: test fixture
    });

    test("rows resolve labels from taxonomy spec rows, fallback raw", () => {
        const block = { items: [
            { key: "paint_status", value: "factory_paint", tone: "good" },
            { key: "battery_health", value: 92, tone: "good" },
            { key: "accident_history", value: "major", tone: "bad" },
        ] };
        const rows = resolveConditionRows(block, [
            { key: "paint_status", label: "Paint", value: "Factory Paint" },
            { key: "battery_health", label: "Battery", value: "92" },
        ]);
        expect(rows[0]).toMatchObject({ label: "Paint", value: "Factory Paint" });
        expect(rows[1].value).toBe("92%");
        // No spec row: fallback Arabic label key + raw declared value.
        expect(rows[2].label).toBeNull();
        expect(rows[2].labelKey).toBeTruthy();
        expect(rows[2].value).toBe("major");
        expect(resolveConditionRows(null, [])).toEqual([]);
    });

    test("battery value strips every % sign, not just the first", () => {
        const rows = resolveConditionRows({ items: [
            { key: "battery_health", value: "%92%", tone: "good" },
        ] }, []);
        expect(rows[0].value).toBe("92%");
    });
});

describe("decision numbers (batch 2 slice B)", () => {
    test("rows keep order, absent stays absent, totals emphasised", () => {
        const rows = resolveDecisionRows({
            down_payment: 50000, monthly_installment: 3000,
            installment_months: 24, total_installments: 72000,
            total_cost: 122000, declared_not_verified: true,
        });
        expect(rows.map((r) => r.field)).toEqual([
            "down_payment", "monthly_installment", "installment_months",
            "total_installments", "total_cost",
        ]);
        expect(rows.find((r) => r.field === "total_cost").emphasis).toBe(true);
        expect(rows.find((r) => r.field === "installment_months").months).toBe(true);
        expect(resolveDecisionRows(null)).toEqual([]);
        expect(resolveDecisionRows({ price: 100 })).toEqual([]);
    });

    test("takeover rows + EG labels", () => {
        const rows = resolveDecisionRows({
            over_amount: 20000, paid_amount: 80000, takeover_total: 100000,
        });
        expect(rows.map((r) => r.field)).toEqual(
            ["over_amount", "paid_amount", "takeover_total"]);
        expect(decisionLabelKey("down_payment", "EG")).toBe("المقدم"); // i18n-data: test fixture
        expect(decisionLabelKey("down_payment", "SA")).toBe("الدفعة المقدمة"); // i18n-data: test fixture
        expect(decisionLabelKey("over_amount", "EG")).toBe("الأوفر"); // i18n-data: test fixture
    });

    test("flags are never hidden; machine codes collapse to one warning", () => {
        const keys = decisionFlagLabelKeys({
            inconsistencies: ["down_payment_exceeds_price", "invalid_over_amount"],
        });
        expect(keys).toHaveLength(2);
        expect(keys[0]).toContain("أكبر من سعر الإعلان"); // i18n-data: test fixture
        expect(decisionFlagLabelKeys({ flags: ["installment_term_missing"] }))
            .toHaveLength(1);
        expect(decisionFlagLabelKeys({})).toEqual([]);
        expect(decisionFlagLabelKeys(null)).toEqual([]);
    });
});

describe("batch 2 re-review regressions", () => {
    test("bool/string figures never mint decision rows", () => {
        expect(resolveDecisionRows({
            down_payment: true, monthly_installment: "3000",
            installment_months: 24,
        }).map((r) => r.field)).toEqual(["installment_months"]);
    });

    test("currency symbol follows the payload code, not a fallback", () => {
        expect(currencySymbol("EGP", "ر.س")).toBe("ج.م"); // i18n-data: test fixture
        expect(currencySymbol("SAR", "ج.م")).toBe("ر.س"); // i18n-data: test fixture
        expect(currencySymbol(null, "ر.س")).toBe("ر.س"); // i18n-data: test fixture
        expect(currencySymbol("XXX", null)).toBe("XXX");
    });

    test("card qualifier key exists x5", () => {
        ["en", "ur", "hi", "bn", "fr"].forEach((lang) => {
            expect(translations["حسب إعلان البائع"]?.[lang]).toBeTruthy(); // i18n-data: test fixture
        });
    });
});

describe("batch 2 i18n coverage", () => {
    test("every label key exists in the table x5 languages", () => {
        const keys = [
            ...allConditionLabelKeys(),
            ...allDecisionLabelKeys(),
            ...allValuationLabelKeys(),
            ...allResponseTimeLabelKeys(),
        ];
        expect(keys.length).toBeGreaterThan(40);
        keys.forEach((key) => {
            ["en", "ur", "hi", "bn", "fr"].forEach((lang) => {
                expect(translations[key]?.[lang]).toBeTruthy();
            });
        });
    });
});
