import { factCapsule, landingGate, honestPrice, fillTemplate, catalogSlug, entryBySlug } from "./intentFacts";

const listing = (over = {}) => ({
    id: Math.random().toString(36).slice(2),
    category: "cars",
    price: 50000,
    currency: "SAR",
    seller_id: "s1",
    created_at: "2026-12-01T00:00:00Z",
    custom_fields: {},
    ...over,
});

test("capsule: median/range only at >=5 honest prices", () => {
    const few = factCapsule([listing({ price: 10 }), listing({ price: 20 })], 2);
    expect(few.priceMedian).toBeNull();
    const many = factCapsule(
        [10, 20, 30, 40, 100].map((price, i) => listing({ price, seller_id: `s${i}` })), 42);
    expect(many.count).toBe(42);
    expect(many.sampleSize).toBe(5);
    expect(many.priceMedian).toBe(30);
    expect(many.priceMin).toBe(10);
    expect(many.priceMax).toBe(100);
    expect(many.distinctSellers).toBe(5);
});

test("honestPrice excludes jobs, auctions and on-request", () => {
    expect(honestPrice(listing({ category: "jobs" }))).toBeNull();
    expect(honestPrice(listing({ listing_format: "auction" }))).toBeNull();
    expect(honestPrice(listing({ custom_fields: { price_mode: "on_request" } }))).toBeNull();
    expect(honestPrice(listing({ price: 0 }))).toBeNull();
    expect(honestPrice(listing())).toBe(50000);
});

test("gate mirrors backend thresholds per type", () => {
    const cap = (count, distinctSellers) => ({ count, distinctSellers });
    expect(landingGate("city-category", cap(0, 0)).state).toBe("empty");
    expect(landingGate("city-category", cap(7, 5)).indexable).toBe(false);
    expect(landingGate("city-category", cap(8, 2)).indexable).toBe(false); // sellers
    expect(landingGate("city-category", cap(8, 3)).indexable).toBe(true);
    expect(landingGate("city-make-model", cap(5, 2)).indexable).toBe(true);
    expect(landingGate("jobs-city", cap(5, 2)).indexable).toBe(true);
    expect(landingGate("jobs-segment", cap(8, 2)).indexable).toBe(true);
    expect(landingGate("make-model", cap(100, 0)).indexable).toBe(false); // unknown sellers
});

test("catalogSlug mirrors backend (+ -> -plus, no collisions)", () => {
    expect(catalogSlug("Galaxy S24+")).toBe("galaxy-s24-plus");
    expect(catalogSlug("Galaxy S24")).toBe("galaxy-s24");
    expect(catalogSlug("Land Cruiser")).toBe("land-cruiser");
    const entries = [{ key: "toyota", label: "Toyota" }, { key: "s24p", label: "Galaxy S24+" }];
    expect(entryBySlug(entries, "toyota").key).toBe("toyota");
    expect(entryBySlug(entries, "galaxy-s24-plus").key).toBe("s24p");
    expect(entryBySlug(entries, "nope")).toBeNull();
});

test("fillTemplate keeps unknown placeholders visible", () => {
    expect(fillTemplate("{a} in {b}", { a: "Cars" })).toBe("Cars in {b}");
});

import { landingFromEndpoint, pathFromUrl } from "./intentFacts";

test("landingFromEndpoint normalizes gate/capsule/alternates/siblings", () => {
    const landing = landingFromEndpoint({
        type: "make-model", country_code: "SA", city_id: null,
        category: "cars",
        canonical_path: "/model/cars/toyota/camry?country_code=SA",
        count: 12, distinct_sellers: 4, priced_count: 10,
        sample_n: 12, sample_truncated: false,
        price_min: 50000, price_median: 55000, price_max: 60000,
        stats_kind: "price", stats_period: null, currency: "ر.س", // i18n-data: endpoint fixture payload
        updated_at: "2026-12-09", capsule_text_ar: "يوجد حاليًا 12 إعلانًا", // i18n-data: endpoint fixture payload
        gate: { state: "indexable", indexable: true, threshold: 8, min_sellers: 3 },
        labels: { heading: "سيارات Toyota Camry للبيع في السعودية" }, // i18n-data: endpoint fixture payload
        available_languages: ["ar-SA", "ar-EG"],
        alternates: [
            { hreflang: "ar-SA", url: "https://www.alhraj.online/model/cars/toyota/camry?country_code=SA" },
            { hreflang: "ar-EG", url: "https://www.alhraj.online/model/cars/toyota/camry?country_code=EG" },
        ],
        siblings: {
            cities: [{ label: "الرياض", path: "/city/sa-ruh/model/cars/toyota/camry" }], // i18n-data: endpoint fixture payload
            models: [], categories: [], sectors: [],
        },
    });
    expect(landing.gate.indexable).toBe(true);
    expect(landing.priceMedian).toBe(55000);
    expect(landing.alternates).toEqual([
        { lang: "ar-SA", path: "/model/cars/toyota/camry?country_code=SA" },
        { lang: "ar-EG", path: "/model/cars/toyota/camry?country_code=EG" },
    ]);
    expect(landing.siblings.cities[0].href).toBe("/city/sa-ruh/model/cars/toyota/camry");
    expect(landingFromEndpoint(null)).toBeNull();
    expect(landingFromEndpoint({ count: 3 })).toBeNull();
    expect(pathFromUrl("https://x.test/a?b=1")).toBe("/a?b=1");
    expect(pathFromUrl("/a?b=1")).toBe("/a?b=1");
    expect(pathFromUrl("")).toBe("");
});

test("gate fallback covers city and country-category", () => {
    const cap = (count, distinctSellers) => ({ count, distinctSellers });
    expect(landingGate("city", cap(9, 5)).indexable).toBe(false);
    expect(landingGate("city", cap(10, 3)).indexable).toBe(true);
    expect(landingGate("country-category", cap(10, 3)).indexable).toBe(true);
});

test("malformed prices/counts never coerce into facts or gate verdicts", () => {
    expect(honestPrice(listing({ price: true }))).toBeNull();
    expect(honestPrice(listing({ price: [500] }))).toBeNull();
    expect(honestPrice(listing({ price: "0x10" }))).toBeNull();
    expect(honestPrice(listing({ price: " 50000 " }))).toBe(50000);
    expect(factCapsule([listing()], true).count).toBe(1);
    expect(factCapsule([listing()], -5).count).toBe(1);
    expect(factCapsule([listing()], [42]).count).toBe(1);
    expect(landingGate("constructor", { count: 100, distinctSellers: 99 }))
        .toEqual({ state: "indexable", indexable: true, threshold: 8, minSellers: 3 });
    expect(landingGate("city", { count: true, distinctSellers: true }).indexable)
        .toBe(false);
    expect(landingGate("city", { count: "10", distinctSellers: "3" }).indexable)
        .toBe(true);
});

test("entryBySlug/pathFromUrl reject malformed and off-site values", () => {
    expect(entryBySlug("toyota", "toyota")).toBeNull();
    expect(entryBySlug({ key: "toyota" }, "toyota")).toBeNull();
    expect(entryBySlug([{ key: "", label: "" }], "")).toBeNull();
    expect(pathFromUrl("//evil.example/phish")).toBe("");
    expect(pathFromUrl("/\\evil.example")).toBe("");
    expect(pathFromUrl("javascript:alert(1)")).toBe("");
    expect(pathFromUrl({})).toBe("");
});

test("landingFromEndpoint rejects malformed canonical/count, drops bad hrefs", () => {
    const base = { gate: { indexable: true } };
    expect(landingFromEndpoint({ ...base, canonical_path: {}, count: 3 })).toBeNull();
    expect(landingFromEndpoint({ ...base, canonical_path: "/x", count: true })).toBeNull();
    const landing = landingFromEndpoint({
        ...base, canonical_path: "/x", count: 12,
        price_min: { bad: 1 }, distinct_sellers: "many", labels: ["x"],
        siblings: { cities: [
            { label: "a", path: "javascript:alert(1)" },
            { label: "b", path: "//evil.example/p" },
            { label: "c", path: "/city/x" },
        ], models: [], categories: [], sectors: [] },
    });
    expect(landing.priceMin).toBeNull();
    expect(landing.distinctSellers).toBeNull();
    expect(landing.labels).toEqual({});
    expect(landing.siblings.cities).toEqual([{ label: "c", href: "/city/x" }]);
});
