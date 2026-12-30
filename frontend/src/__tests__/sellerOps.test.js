// Batch 3 slice B: seller-ops label maps + pure helpers.
const {
    REJECTION_REASON_CODES, APPEAL_DENY_CODES, REPORT_OUTCOMES_FOR,
    allSellerOpsLabelKeys, gradeForScore, isAppealable, isRejectedListing,
    labelKey, REJECTION_REASON_LABELS, reportSlaState, confirmedAvailableAt,
} = require("../lib/sellerOps");
const translations = require("../auto_translations.json");

describe("seller ops (batch 3 slice B)", () => {
    test("rejection enum is the closed backend 12, appeal deny 4", () => {
        expect(REJECTION_REASON_CODES).toEqual([
            "prohibited_content", "stolen_or_counterfeit", "fraud_suspected",
            "misleading_info", "duplicate_listing", "wrong_category",
            "missing_required_info", "contact_info_in_listing",
            "price_manipulation", "license_missing", "spam", "other",
        ]);
        expect(APPEAL_DENY_CODES).toHaveLength(4);
    });

    test("report outcomes stay compatible with terminal status", () => {
        expect(REPORT_OUTCOMES_FOR.no_violation).not.toContain("listing_removed");
        expect(REPORT_OUTCOMES_FOR.action_taken).not.toContain("no_violation_found");
        expect(REPORT_OUTCOMES_FOR.action_taken).not.toContain("insufficient_evidence");
        expect(REPORT_OUTCOMES_FOR.under_review).toEqual([]);
    });

    test("grade floors mirror backend QUALITY_GRADES", () => {
        expect(gradeForScore(85)).toBe("excellent");
        expect(gradeForScore(84)).toBe("good");
        expect(gradeForScore(70)).toBe("good");
        expect(gradeForScore(50)).toBe("fair");
        expect(gradeForScore(49)).toBe("weak");
        expect(gradeForScore(null)).toBeNull();
        expect(gradeForScore("90")).toBe("excellent"); // bounded plain-decimal strings coerce by design
        expect(gradeForScore("0x5a")).toBeNull();
        expect(gradeForScore("90x")).toBeNull();
    });

    test("appeal offered once per rejection only", () => {
        expect(isRejectedListing({ moderation: "rejected" })).toBe(true);
        expect(isRejectedListing({ status: "rejected" })).toBe(true);
        expect(isRejectedListing({ status: "active" })).toBe(false);
        expect(isAppealable({ status: "rejected" })).toBe(true);
        expect(isAppealable({ status: "rejected", appeal_status: "pending" })).toBe(false);
        expect(isAppealable({ status: "rejected", appeal_status: "denied" })).toBe(false);
        expect(isAppealable({ status: "active" })).toBe(false);
        expect(isAppealable(null)).toBe(false);
    });

    test("unknown codes resolve to null, never invented labels", () => {
        expect(labelKey(REJECTION_REASON_LABELS, "bogus")).toBeNull();
        expect(labelKey(REJECTION_REASON_LABELS, null)).toBeNull();
        expect(labelKey(REJECTION_REASON_LABELS, "spam")).toBeTruthy();
    });

    test("SLA overdue only while non-terminal", () => {
        const base = { sla_target_hours: 24, sla_due_at: "2026-01-01T00:00:00Z", overdue: true };
        expect(reportSlaState({ ...base, status: "under_review" }).overdue).toBe(true);
        expect(reportSlaState({ ...base, status: "action_taken" }).overdue).toBe(false);
        expect(reportSlaState(null)).toBeNull();
    });

    test("confirmed-available freshness: server stamp wins, 14d fallback", () => {
        const now = Date.parse("2026-12-11T00:00:00Z");
        expect(confirmedAvailableAt(
            { confirmed_available_at: "2026-12-10T00:00:00Z" }, now))
            .toBe("2026-12-10T00:00:00Z");
        // Explicit null from the server means stale: no fallback revival.
        expect(confirmedAvailableAt(
            { confirmed_available_at: null, availability_confirmed_at: "2026-12-10T00:00:00Z" }, now))
            .toBeNull();
        expect(confirmedAvailableAt(
            { availability_confirmed_at: "2026-11-28T00:00:00Z" }, now))
            .toBe("2026-11-28T00:00:00Z");
        expect(confirmedAvailableAt(
            { availability_confirmed_at: "2026-11-20T00:00:00Z" }, now)).toBeNull();
        expect(confirmedAvailableAt(
            { availability_confirmed_at: "2027-01-01T00:00:00Z" }, now)).toBeNull();
        expect(confirmedAvailableAt({}, now)).toBeNull();
        // Malformed server stamps never badge availability.
        expect(confirmedAvailableAt(
            { confirmed_available_at: "garbage" }, now)).toBeNull();
        expect(confirmedAvailableAt(
            { confirmed_available_at: true }, now)).toBeNull();
        expect(confirmedAvailableAt(
            { confirmed_available_at: "2027-01-01T00:00:00Z" }, now))
            .toBeNull();
        expect(confirmedAvailableAt(
            { confirmed_available_at: "2025-12-11T00:00:00Z" }, now))
            .toBeNull();
        expect(gradeForScore(101)).toBeNull();
        expect(gradeForScore(-1)).toBeNull();
        expect(reportSlaState(
            { sla_target_hours: NaN, sla_due_at: {}, status: "pending" }))
            .toEqual({ targetHours: null, dueAt: null,
                overdue: false, terminal: false });
        expect(reportSlaState(
            { sla_target_hours: -5, status: "pending" }).targetHours)
            .toBeNull();
    });

    test("every label key exists in canonical table x5", () => {
        const keys = allSellerOpsLabelKeys();
        expect(keys.length).toBeGreaterThan(50);
        for (const key of keys) {
            expect(translations[key]).toBeTruthy();
            for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
                expect(typeof translations[key][lang]).toBe("string");
                expect(translations[key][lang].length).toBeGreaterThan(0);
            }
        }
    });
});

describe("seller dashboard awaiting-reply slice i18n", () => {
    const KEYS = [
        "ردود منتظرة", "أسئلة بلا رد", "تعليقات بلا رد", "تقييمي", // i18n-data: dictionary keys under test
        "لا تقييمات بعد", "افتح الإعلان للرد", "المتابعون", "تقييم", // i18n-data: dictionary keys under test
    ];
    test("every dashboard key is translated in all 5 non-Arabic languages", () => {
        for (const key of KEYS) {
            const entry = translations[key];
            expect(entry).toBeTruthy();
            for (const lang of ["en", "fr", "hi", "ur", "bn"]) {
                expect(typeof entry[lang]).toBe("string");
                expect(entry[lang].length).toBeGreaterThan(0);
                const split = require(`../i18n/auto_${lang}.json`);
                expect(split[key]).toBe(entry[lang]);
            }
        }
    });
});

describe("duplicate/profile/attention labels (imp-trust)", () => {
    const {
        DUPLICATE_REASON_LABELS, PROFILE_ITEM_LABELS,
        ATTENTION_REASON_LABELS,
    } = require("../lib/sellerOps");
    test("closed code sets mirror backend seller_ops", () => {
        expect(Object.keys(DUPLICATE_REASON_LABELS)).toEqual([
            "same_title", "similar_title", "same_category",
            "close_price", "same_city"]);
        expect(Object.keys(PROFILE_ITEM_LABELS)).toEqual([
            "avatar", "display_name", "city", "phone_verified",
            "bio", "email_verified"]);
        expect(Object.keys(ATTENTION_REASON_LABELS)).toEqual([
            "stale_low_views", "low_quality", "few_photos"]);
    });
    test("every label exists in canonical i18n table x5", () => {
        const labels = [...Object.values(DUPLICATE_REASON_LABELS),
            ...Object.values(PROFILE_ITEM_LABELS),
            ...Object.values(ATTENTION_REASON_LABELS)];
        for (const label of labels) {
            for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
                expect(translations[label]?.[lang]).toBeTruthy();
            }
        }
        expect(labelKey(DUPLICATE_REASON_LABELS, "bogus")).toBeNull();
    });
});
