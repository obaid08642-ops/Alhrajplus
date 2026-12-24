/**
 * Per-type listing detail templates: quick-facts selection + grouped
 * spec sections. Mirrors the canonical constants in
 * backend/taxonomy.py (DETAIL_QUICK_FACT_KEYS / DETAIL_SPEC_GROUP_ORDER
 * / detail_group_title) and mobile/src/listingDetailFacts.js — keep the
 * three in sync; backend/tests/test_listing_detail_sections.py and
 * the web listingDetailFacts.test.js pins the contract.
 *
 * Honest-empty: rows exist only for stored values (buildSpecRows drops
 * empty/False); missing facts and empty groups are hidden, never
 * placeholder-filled.
 */

export const DETAIL_QUICK_FACT_LIMIT = 8;

// Legacy category keys still stored on old listings (backend
// CATEGORY_MIGRATION): detail templates resolve them so a pets /
// books_courses listing gets its real template, not humanized rows.
const DETAIL_CATEGORY_ALIASES = Object.freeze({ pets: "livestock", books_courses: "books" });
const hasOwn = (obj, key) => {
    try { return Object.prototype.hasOwnProperty.call(obj, key); } catch (_) { return false; }
};
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const fieldOf = (obj, key) => {
    try { return obj == null ? undefined : obj[key]; } catch (_) { return undefined; }
};
const MAX_ROWS_SCAN = 10000;
// Bounded, getter-safe, first-wins deduped rows: a malformed payload
// cannot flood the strip/sections or repeat a fact key twice.
const cleanRows = (rows) => {
    const seen = new Set();
    const out = [];
    for (const r of (Array.isArray(rows) ? rows.slice(0, MAX_ROWS_SCAN) : [])) {
        if (!isRecord(r)) continue;
        const key = fieldOf(r, "key");
        if (typeof key !== "string" || key === "" || key.length > 128 || seen.has(key)) continue;
        seen.add(key);
        out.push(r);
    }
    return out;
};
const cleanOrder = (v) => {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.length <= 32 && /^-?\d+(\.\d+)?$/.test(v.trim())) {
        return Number(v.trim());
    }
    return 999;
};
export function resolveDetailCategoryKey(key) {
    if (typeof key !== "string" || key.length > 128) return "";
    const k = key.trim().toLowerCase();
    return hasOwn(DETAIL_CATEGORY_ALIASES, k) ? DETAIL_CATEGORY_ALIASES[k] : k;
}

export const DETAIL_QUICK_FACT_KEYS = {
    cars: ["year", "kilometers", "transmission", "fuel_type",
        "body_type", "condition", "color", "drive_type"],
    realestate: ["deal_type", "rooms", "bathrooms", "area_m2",
        "floor", "furnished", "parking", "age_years"],
    jobs: ["employment_type", "workplace_type", "experience",
        "education", "vacancies", "application_deadline",
        "work_schedule", "urgent_hiring"],
    phones: ["storage", "ram", "condition", "battery_health",
        "warranty", "network", "sim_type", "color"],
    electronics: ["storage", "condition", "warranty", "screen_size",
        "cpu", "ram", "brand", "model"],
};

// Title/badge/price-area duplicates never enter via primary fill.
export const DETAIL_QUICK_FACT_SKIP = new Set([
    "post_type", "price_mode", "salary_min", "salary_max",
    "salary_period", "salary_currency", "salary_mode",
    "expected_salary_min", "expected_salary_max",
    "brand", "model", "trim", "job_title", "company_name",
    "title", "event_name", "game_title",
]);

export const DETAIL_SPEC_GROUP_ORDER = [
    "identity", "specs", "condition", "commerce",
    "logistics", "compliance", "other",
];

const PROMINENCE_RANK = Object.freeze({ primary: 0, secondary: 1, advanced: 2 });
Object.values(DETAIL_QUICK_FACT_KEYS).forEach((rows) => Object.freeze(rows));
Object.freeze(DETAIL_QUICK_FACT_KEYS);
Object.freeze(DETAIL_SPEC_GROUP_ORDER);
// Private copy: mutating the exported Set cannot un-skip title/price keys.
const QUICK_FACT_SKIP = new Set(DETAIL_QUICK_FACT_SKIP);

/**
 * Quick-facts strip rows: curated per-type keys first (in curated
 * order), then taxonomy-primary rows in taxonomy order — the fill is
 * how subcategory variants (motorcycle engine_cc, land_use,
 * number_pattern, ...) reach the strip. Capped, deduped.
 */
export function buildQuickFacts(categoryKey, rows, limit = DETAIL_QUICK_FACT_LIMIT) {
    const cap = (typeof limit === "number" && Number.isFinite(limit))
        ? Math.min(100, Math.max(0, Math.trunc(limit))) : DETAIL_QUICK_FACT_LIMIT;
    if (cap === 0) return Object.freeze([]);
    const clean = cleanRows(rows);
    const byKey = new Map();
    for (const row of clean) {
        if (!byKey.has(row.key)) byKey.set(row.key, row);
    }
    const facts = [];
    const seen = new Set();
    const curatedKey = resolveDetailCategoryKey(categoryKey);
    const curated = hasOwn(DETAIL_QUICK_FACT_KEYS, curatedKey)
        ? DETAIL_QUICK_FACT_KEYS[curatedKey] : [];
    for (const key of curated) {
        const row = byKey.get(key);
        if (row && !seen.has(key)) {
            facts.push(row);
            seen.add(key);
        }
        if (facts.length >= cap) return Object.freeze(facts);
    }
    const primary = clean
        .filter((r) => fieldOf(r, "prominence") === "primary" && !seen.has(fieldOf(r, "key"))
            && !QUICK_FACT_SKIP.has(fieldOf(r, "key")))
        .sort((a, b) => cleanOrder(fieldOf(a, "order")) - cleanOrder(fieldOf(b, "order")));
    for (const row of primary) {
        if (facts.length >= cap) break;
        const key = fieldOf(row, "key");
        if (seen.has(key)) continue;
        facts.push(row);
        seen.add(key);
    }
    return Object.freeze(facts);
}

/**
 * Grouped spec sections: [{key, rows}] in DETAIL_SPEC_GROUP_ORDER,
 * rows primary-first then taxonomy order, empty groups omitted.
 * Unknown legacy keys (no taxonomy group) land in "other", last.
 */
export function buildSpecSections(rows) {
    const grouped = new Map();
    for (const row of cleanRows(rows)) {
        const rawGroup = fieldOf(row, "group");
        const group = DETAIL_SPEC_GROUP_ORDER.includes(rawGroup)
            ? rawGroup : "other";
        if (!grouped.has(group)) grouped.set(group, []);
        grouped.get(group).push(row);
    }
    return Object.freeze(DETAIL_SPEC_GROUP_ORDER
        .filter((group) => grouped.has(group))
        .map((group) => Object.freeze({
            key: group,
            rows: Object.freeze([...grouped.get(group)].sort((a, b) =>
                (hasOwn(PROMINENCE_RANK, fieldOf(a, "prominence"))
                    ? PROMINENCE_RANK[fieldOf(a, "prominence")] : 1)
                - (hasOwn(PROMINENCE_RANK, fieldOf(b, "prominence"))
                    ? PROMINENCE_RANK[fieldOf(b, "prominence")] : 1)
                || cleanOrder(fieldOf(a, "order")) - cleanOrder(fieldOf(b, "order")))),
        })));
}

// Section titles: Arabic i18n keys (translated via tr()/t() at render,
// entries in the mobile I18nContext tables + web auto_translations.json x5). Per-type
// overrides for the four deep templates, dialect variants by the
// listing's country — mirrors backend detail_group_title.
const GROUP_TITLE_KEYS = {
    identity: "بيانات أساسية", // i18n-data: tr() key, see auto_translations
    specs: "المواصفات", // i18n-data: tr() key, see auto_translations
    condition: "الحالة والضمان", // i18n-data: tr() key, see auto_translations
    commerce: "البيع والدفع", // i18n-data: tr() key, see auto_translations
    logistics: "التسليم والتوفر", // i18n-data: tr() key, see auto_translations
    compliance: "المستندات والتراخيص", // i18n-data: tr() key, see auto_translations
    other: "معلومات إضافية", // i18n-data: tr() key, see auto_translations
};

const GROUP_TITLE_KEYS_BY_CATEGORY = {
    cars: {
        identity: "بيانات المركبة", // i18n-data: tr() key
        specs: "المواصفات الفنية", // i18n-data: tr() key
        condition: "الحالة والفحص", // i18n-data: tr() key
    },
    realestate: {
        identity: "بيانات العقار", // i18n-data: tr() key
        specs: "مواصفات العقار", // i18n-data: tr() key
        condition: "حالة العقار والتشطيب", // i18n-data: tr() key
        logistics: "المبنى والمرافق", // i18n-data: tr() key
    },
    jobs: {
        identity: "بيانات الوظيفة", // i18n-data: tr() key
        specs: "المتطلبات", // i18n-data: tr() key
        commerce: "الراتب والمزايا", // i18n-data: tr() key
        logistics: "مكان ومواعيد العمل", // i18n-data: tr() key
    },
    phones: {
        identity: "بيانات الجهاز", // i18n-data: tr() key
        specs: "المواصفات الفنية", // i18n-data: tr() key
    },
};

const GROUP_TITLE_DIALECT_KEYS = {
    "cars:identity": { EG: "بيانات العربية" }, // i18n-data: tr() key
    "cars:condition": { EG: "الحالة والكشف" }, // i18n-data: tr() key
    "phones:identity": { EG: "بيانات الموبايل", SA: "بيانات الجوال" }, // i18n-data: tr() keys
    "realestate:logistics": { EG: "العمارة والمرافق" }, // i18n-data: tr() key
    "jobs:commerce": { EG: "المرتب والمزايا" }, // i18n-data: tr() key
};

Object.freeze(GROUP_TITLE_KEYS);
Object.values(GROUP_TITLE_KEYS_BY_CATEGORY).forEach((m) => Object.freeze(m));
Object.freeze(GROUP_TITLE_KEYS_BY_CATEGORY);
Object.values(GROUP_TITLE_DIALECT_KEYS).forEach((m) => Object.freeze(m));
Object.freeze(GROUP_TITLE_DIALECT_KEYS);

export function groupTitleKey(categoryKey, group, countryCode) {
    categoryKey = resolveDetailCategoryKey(categoryKey);
    const g = typeof group === "string" && group.length <= 64 ? group : "";
    const dialectKey = `${categoryKey}:${g}`;
    const dialect = hasOwn(GROUP_TITLE_DIALECT_KEYS, dialectKey)
        ? GROUP_TITLE_DIALECT_KEYS[dialectKey] : null;
    if (dialect && typeof countryCode === "string" && countryCode.length <= 8) {
        const cc = countryCode.trim().toUpperCase();
        if (hasOwn(dialect, cc)) return dialect[cc];
    }
    const perCategory = hasOwn(GROUP_TITLE_KEYS_BY_CATEGORY, categoryKey)
        ? GROUP_TITLE_KEYS_BY_CATEGORY[categoryKey] : null;
    if (perCategory && hasOwn(perCategory, g)) return perCategory[g];
    return hasOwn(GROUP_TITLE_KEYS, g) ? GROUP_TITLE_KEYS[g] : GROUP_TITLE_KEYS.other;
}

/** Every title key the resolver can return (i18n coverage test). */
export function allGroupTitleKeys() {
    const keys = new Set(Object.values(GROUP_TITLE_KEYS));
    for (const perCat of Object.values(GROUP_TITLE_KEYS_BY_CATEGORY)) {
        Object.values(perCat).forEach((k) => keys.add(k));
    }
    for (const perCountry of Object.values(GROUP_TITLE_DIALECT_KEYS)) {
        Object.values(perCountry).forEach((k) => keys.add(k));
    }
    return Object.freeze([...keys]);
}

/**
 * Display value for a quick fact: unit-format bare numbers the seller
 * stored (km, m², battery %) and localize dates; everything else is
 * the already-resolved spec value. Never invents a value.
 */
export function formatQuickFactValue(rowIn, lang) {
    const rawValue = isRecord(rowIn) ? fieldOf(rowIn, "value") : "";
    // Shadow with a plain record so the unit/date branches below read a
    // getter-safe key without touching their i18n-data lines.
    const row = { key: isRecord(rowIn) ? fieldOf(rowIn, "key") : undefined };
    const value = (typeof rawValue === "string"
        ? rawValue.slice(0, 512)
        : (typeof rawValue === "number" && Number.isFinite(rawValue))
            ? String(rawValue) : "");
    // Arabic-Indic / Persian digits stored by sellers still format.
    const ascii = value.replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)) // i18n-data: digit alphabet
        .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)); // i18n-data: digit alphabet
    const plain = ascii.trim().replace(/,/g, "");
    const num = plain.length <= 32 && /^-?(\d+(\.\d+)?|\.\d+)$/.test(plain) ? Number(plain) : NaN;
    const ar = lang === "ar";
    // Out-of-range stored values stay raw rather than gaining a unit
    // that makes them look measured (battery 850%, negative km).
    const inRange = row?.key === "battery_health" ? (num > 0 && num <= 100)
        : ["kilometers", "area_m2", "age_years"].includes(row?.key)
            ? num >= 0 : true;
    if (Number.isFinite(num) && value.trim() !== "" && inRange) {
        const grouped = num.toLocaleString("en-US");
        if (row.key === "kilometers") return ar ? `${grouped} كم` : `${grouped} km`; // i18n-data: unit suffix
        if (row.key === "area_m2") return ar ? `${grouped} م²` : `${grouped} m²`; // i18n-data: unit suffix
        if (row.key === "battery_health") return `${grouped}%`;
        if (row.key === "age_years") return ar ? `${grouped} سنة` : `${grouped} yr`; // i18n-data: unit suffix
    }
    if (row?.key === "application_deadline" || row?.key === "available_from") {
        const iso = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/);
        const date = iso ? new Date(value.trim()) : new Date(NaN);
        const validIso = iso && date.getUTCFullYear() === Number(iso[1])
            && date.getUTCMonth() + 1 === Number(iso[2])
            && date.getUTCDate() === Number(iso[3]);
        if (validIso) {
            return date.toLocaleDateString(ar ? "ar" : "en");
        }
    }
    return value;
}

