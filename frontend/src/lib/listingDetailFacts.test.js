import {
    buildQuickFacts, buildSpecRows, buildSpecSections,
    groupTitleKey, allGroupTitleKeys, formatQuickFactValue,
    DETAIL_QUICK_FACT_KEYS, resolveDetailCategoryKey,
} from "./listingDetailFacts";
import translations from "../auto_translations.json";

const row = (key, group, prominence, order, value = key) =>
    ({ key, label: key, value, group, prominence, order });

const carRows = [
    row("brand", "identity", "primary", 0),
    row("model", "identity", "primary", 1),
    row("year", "specs", "primary", 5, "2020"),
    row("kilometers", "specs", "primary", 7, "120000"),
    row("transmission", "specs", "primary", 8),
    row("fuel_type", "specs", "primary", 9),
    row("drive_type", "specs", "secondary", 10),
    row("body_type", "specs", "primary", 11),
    row("condition", "condition", "primary", 12),
    row("color", "specs", "primary", 13),
    row("inspection_status", "condition", "secondary", 23),
    row("vin", "compliance", "advanced", 30),
];

test("car quick facts: curated order, cap 8, no title dupes", () => {
    const facts = buildQuickFacts("cars", carRows);
    expect(facts.map((f) => f.key)).toEqual([
        "year", "kilometers", "transmission", "fuel_type",
        "body_type", "condition", "color", "drive_type",
    ]);
});

test("realestate/jobs/phones curated keys", () => {
    const mk = (keys) => keys.map((k, i) => row(k, "specs", "primary", i));
    expect(buildQuickFacts("realestate", mk([
        "rooms", "deal_type", "area_m2", "bathrooms", "age_years",
        "parking", "furnished", "floor", "elevator",
    ])).map((f) => f.key)).toEqual(DETAIL_QUICK_FACT_KEYS.realestate);
    expect(buildQuickFacts("jobs", mk([
        "salary_min", "job_title", "experience", "employment_type",
        "workplace_type", "education", "vacancies", "urgent_hiring",
    ])).map((f) => f.key)).toEqual([
        "employment_type", "workplace_type", "experience",
        "education", "vacancies", "urgent_hiring",
    ]);
    expect(buildQuickFacts("phones", mk([
        "brand", "model", "color", "storage", "ram", "condition",
        "battery_health", "warranty", "network", "sim_type",
    ])).map((f) => f.key)).toEqual(DETAIL_QUICK_FACT_KEYS.phones);
});

test("primary fill brings subcategory variants, skips dupes", () => {
    const moto = [
        row("brand", "identity", "primary", 0),
        row("year", "specs", "primary", 5),
        row("kilometers", "specs", "primary", 7),
        row("condition", "condition", "primary", 12),
        row("engine_cc", "specs", "primary", 32),
        row("motorcycle_type", "identity", "primary", 45),
        row("negotiable", "commerce", "secondary", 53),
    ];
    expect(buildQuickFacts("cars", moto).map((f) => f.key)).toEqual([
        "year", "kilometers", "condition", "engine_cc", "motorcycle_type",
    ]);
    expect(buildQuickFacts("cars", [])).toEqual([]);
    expect(buildQuickFacts("unknown_cat", moto).map((f) => f.key))
        .not.toContain("brand");
});

test("spec sections: group order, primary first, empty hidden", () => {
    const sections = buildSpecSections([
        ...carRows, row("legacy_mystery", "other", "secondary", 999),
    ]);
    expect(sections.map((s) => s.key)).toEqual([
        "identity", "specs", "condition", "compliance", "other",
    ]);
    const specs = sections.find((s) => s.key === "specs");
    expect(specs.rows.map((r) => r.key)).toEqual([
        "year", "kilometers", "transmission", "fuel_type",
        "body_type", "color", "drive_type", // secondary last
    ]);
    expect(buildSpecSections([])).toEqual([]);
});

test("buildSpecRows carries group/prominence/order, hides empty", () => {
    const category = {
        key: "phones",
        fields: [
            { key: "storage", label: "Storage", group: "specs",
              prominence: "primary", order: 4 },
            { key: "battery_health", label: "Battery", group: "condition",
              prominence: "primary", order: 8 },
            { key: "warranty", label: "Warranty", group: "condition",
              prominence: "primary", order: 11 },
        ],
    };
    const rows = buildSpecRows(category, "smartphones",
        { storage: "256GB", battery_health: 91, warranty: false,
          mystery: "x", price_mode: "fixed" }, "en");
    expect(rows.map((r) => [r.key, r.group, r.prominence])).toEqual([
        ["storage", "specs", "primary"],
        ["battery_health", "condition", "primary"],
        ["mystery", "other", "secondary"],
    ]);
});

test("group titles: per-type + dialect keys, all translated x5", () => {
    expect(groupTitleKey("cars", "identity", "EG")).toBe("بيانات العربية"); // i18n-data: expected key
    expect(groupTitleKey("cars", "identity", "SA")).toBe("بيانات المركبة"); // i18n-data: expected key
    expect(groupTitleKey("phones", "identity", "SA")).toBe("بيانات الجوال"); // i18n-data: expected key
    expect(groupTitleKey("phones", "identity", "EG")).toBe("بيانات الموبايل"); // i18n-data: expected key
    expect(groupTitleKey("jobs", "commerce", "EG")).toBe("المرتب والمزايا"); // i18n-data: expected key
    expect(groupTitleKey("jobs", "specs", null)).toBe("المتطلبات"); // i18n-data: expected key
    expect(groupTitleKey("furniture", "condition", null)).toBe("الحالة والضمان"); // i18n-data: expected key
    for (const key of allGroupTitleKeys()) {
        const entry = translations[key];
        expect(entry).toBeTruthy();
        for (const lang of ["en", "ur", "hi", "bn", "fr"]) {
            expect(entry[lang]).toBeTruthy();
        }
    }
});

test("quick fact values: units + dates, never invented", () => {
    expect(formatQuickFactValue({ key: "kilometers", value: "120000" }, "ar"))
        .toBe("120,000 كم"); // i18n-data: expected unit
    expect(formatQuickFactValue({ key: "kilometers", value: "120000" }, "en"))
        .toBe("120,000 km");
    expect(formatQuickFactValue({ key: "area_m2", value: "120" }, "en"))
        .toBe("120 m²");
    expect(formatQuickFactValue({ key: "battery_health", value: "91" }, "ar"))
        .toBe("91%");
    expect(formatQuickFactValue({ key: "rooms", value: "3" }, "ar")).toBe("3");
    expect(formatQuickFactValue({ key: "condition", value: "Excellent" }, "en"))
        .toBe("Excellent");
    const deadline = formatQuickFactValue(
        { key: "application_deadline", value: "2027-01-15" }, "en");
    expect(deadline).not.toBe("2027-01-15");
    expect(deadline).toContain("2027");
});


test("closure: legacy category alias, stale variants, dedupe, ranges", () => {
    expect(resolveDetailCategoryKey("pets")).toBe("livestock");
    expect(resolveDetailCategoryKey("books_courses")).toBe("books");
    expect(resolveDetailCategoryKey("cars")).toBe("cars");
    const category = {
        key: "cars",
        subcategories: [{ key: "cars_used" }, { key: "motorcycles" }],
        fields: [
            { key: "year", label: "Year", group: "specs",
              prominence: "primary", order: 5 },
            { key: "engine_cc", label: "Engine", group: "specs",
              prominence: "primary", order: 32,
              subcategories: ["motorcycles"] },
            { key: "vacancies", label: "Vacancies", group: "logistics",
              prominence: "secondary", order: 8,
              visible_when: { field: "post_type", in: ["offer"] } },
        ],
    };
    const rows = buildSpecRows(category, "cars_used",
        { year: 2020, car_year: 2019, engine_cc: 500,
          post_type: "seeker", vacancies: 3, mystery: { a: 1 } }, "en");
    expect(rows.map((r) => r.key)).toEqual(["year", "post_type"]);
    expect(rows[0].value).toBe("2020");
    // Out-of-range / Arabic-digit quick-fact values.
    expect(formatQuickFactValue(
        { key: "battery_health", value: "850" }, "en")).toBe("850");
    expect(formatQuickFactValue(
        { key: "kilometers", value: "-5" }, "en")).toBe("-5");
    expect(formatQuickFactValue(
        { key: "kilometers", value: "١٢٠٠٠٠" }, "en")).toBe("120,000 km"); // i18n-data: digit fixture
});

test("malformed inputs never crash or invent facts", () => {
    expect(resolveDetailCategoryKey("constructor")).toBe("constructor");
    expect(resolveDetailCategoryKey("__proto__")).toBe("__proto__");
    expect(resolveDetailCategoryKey({})).toBe("");
    expect(buildQuickFacts("cars", [null, "year", { key: "year", prominence: "primary", order: 1 }])
        .map((f) => f.key)).toEqual(["year"]);
    expect(buildQuickFacts("cars", "year")).toEqual([]);
    expect(buildQuickFacts("cars", carRows, 0)).toEqual([]);
    expect(buildQuickFacts("cars", carRows, NaN)).toHaveLength(8);
    expect(buildSpecSections([null, { key: "a", group: "specs", prominence: "constructor", order: "z" }]))
        .toEqual([{ key: "specs", rows: [{ key: "a", group: "specs", prominence: "constructor", order: "z" }] }]);
    expect(typeof groupTitleKey("cars", "constructor", "EG")).toBe("string");
    expect(formatQuickFactValue({ key: "kilometers", value: true }, "en")).toBe("");
    expect(formatQuickFactValue({ key: "kilometers", value: [500] }, "en")).toBe("");
    expect(formatQuickFactValue({ key: "kilometers", value: "0x10" }, "en")).toBe("0x10");
    expect(formatQuickFactValue({ key: "kilometers", value: "1e3" }, "en")).toBe("1e3");
    expect(formatQuickFactValue({ key: "condition", value: {} }, "en")).toBe("");
    expect(formatQuickFactValue({ key: "application_deadline", value: "2027-02-30" }, "en"))
        .toBe("2027-02-30");
    expect(buildSpecRows({ fields: {} }, "x", { a: 1 }, "en").map((r) => r.key)).toEqual(["a"]);
    expect(buildSpecRows({ fields: [null, { key: "constructor", label: "C" }] },
        "x", { constructor: "v" }, "en").map((r) => r.key)).toEqual(["constructor"]);
    expect(buildSpecRows({ subcategories: "cars", fields: [{ key: "a", variants: "x", options_detail: {} }] },
        "x", { a: "v" }, "en").map((r) => r.key)).toEqual(["a"]);
    expect(buildSpecRows({ fields: [{ key: "a", options_detail: [null] }] },
        "x", { a: "v" }, "en")[0].value).toBe("v");
    expect(buildSpecRows(null, null, "abc", "en")).toEqual([]);
});
