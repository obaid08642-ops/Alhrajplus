jest.mock("@/contexts/I18nContext", () => ({
    useI18n: () => ({ lang: "ar" }),
    tr: (s) => s,
}), { virtual: true });

const { resolvePriceDisplay, priceActionsAllowed } = require("../components/listings/PriceDisplay");

describe("resolvePriceDisplay (4D-1 honest price)", () => {
    test("job with salary range + period", () => {
        const r = resolvePriceDisplay({
            category: "jobs", currency: "ر.س", // i18n-data: source key rendered via tr()/t() or test fixture
            custom_fields: { post_type: "offer", salary_min: 4000, salary_max: 6000, salary_period: "monthly" },
        });
        expect(r.kind).toBe("salary");
        expect(r.amount).toBe(4000);
        expect(r.amountMax).toBe(6000);
        expect(r.period).toBe("شهرياً"); // i18n-data: source key rendered via tr()/t() or test fixture
    });

    test("job seeker expected salary", () => {
        const r = resolvePriceDisplay({
            category: "jobs",
            custom_fields: { post_type: "seeker", expected_salary: 5000, salary_period: "monthly" },
        });
        expect(r.kind).toBe("salary");
        expect(r.amount).toBe(5000);
    });

    test("job without salary is never على السوم", () => { // i18n-data: source key rendered via tr()/t() or test fixture
        expect(resolvePriceDisplay({ category: "jobs", custom_fields: {} }).kind).toBe("salary_unknown");
        // slim card projection: no custom_fields at all
        expect(resolvePriceDisplay({ category: "jobs" }).kind).toBe("salary_unknown");
        expect(resolvePriceDisplay({ category: "cars", subcategory: "job_offer" }).kind).toBe("salary_unknown");
    });

    test("service with rate starts-from, without is on-request", () => {
        expect(resolvePriceDisplay({ category: "services", custom_fields: { rate: 150, pricing_type: "hourly" } }))
            .toMatchObject({ kind: "service_from", amount: 150, period: "بالساعة" }); // i18n-data: source key rendered via tr()/t() or test fixture
        expect(resolvePriceDisplay({ category: "services", price: 200, custom_fields: {} }).kind).toBe("service_from");
        expect(resolvePriceDisplay({ category: "services", custom_fields: {} }).kind).toBe("service_on_request");
        expect(resolvePriceDisplay({ category: "services" }).kind).toBe("service_on_request");
    });

    test("price modes", () => {
        expect(resolvePriceDisplay({ category: "furniture", price: 0, custom_fields: { price_mode: "free" } }).kind).toBe("free");
        expect(resolvePriceDisplay({ category: "cars", custom_fields: { price_mode: "on_request" } }).kind).toBe("on_request");
        expect(resolvePriceDisplay({ category: "cars", price: 50000, custom_fields: { price_mode: "negotiable" } }))
            .toMatchObject({ kind: "negotiable", amount: 50000 });
        expect(resolvePriceDisplay({ category: "cars", price: 50000, custom_fields: { price_mode: "fixed" } }).kind).toBe("fixed");
        // legacy negotiable flag
        expect(resolvePriceDisplay({ category: "cars", price: 50000, custom_fields: { negotiable: true } }).kind).toBe("negotiable");
    });

    test("legacy empty price is على السوم only for standard sale", () => { // i18n-data: source key rendered via tr()/t() or test fixture
        expect(resolvePriceDisplay({ category: "cars", custom_fields: {} }).kind).toBe("legacy_som");
        expect(resolvePriceDisplay({ category: "furniture" }).kind).toBe("legacy_som");
        expect(resolvePriceDisplay({ category: "jobs", custom_fields: { price_mode: "free" } }).kind).not.toBe("legacy_som");
    });

    test("price actions hidden for jobs/free/on_request/no-price", () => {
        expect(priceActionsAllowed({ category: "jobs", custom_fields: { salary_min: 1 } })).toBe(false);
        expect(priceActionsAllowed({ category: "furniture", custom_fields: { price_mode: "free" } })).toBe(false);
        expect(priceActionsAllowed({ category: "cars", custom_fields: { price_mode: "on_request" } })).toBe(false);
        expect(priceActionsAllowed({ category: "cars", custom_fields: {} })).toBe(false);
        expect(priceActionsAllowed({ category: "cars", price: 10, custom_fields: {} })).toBe(true);
    });
});
