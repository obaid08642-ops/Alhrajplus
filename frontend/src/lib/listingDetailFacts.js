/**
 * Per-type listing detail templates: quick-facts selection + grouped
 * spec sections. Mirrors the canonical constants in
 * backend/taxonomy.py (DETAIL_QUICK_FACT_KEYS / DETAIL_SPEC_GROUP_ORDER
 * / detail_group_title) and mobile/src/listingDetailFacts.js — keep the
 * three in sync; backend/tests/test_listing_detail_sections.py and
 * listingDetailFacts.test.js pin the contract.
 *
 * Honest-empty: rows exist only for stored values (buildSpecRows drops
 * empty/False); missing facts and empty groups are hidden, never
 * placeholder-filled.
 */

export const DETAIL_QUICK_FACT_LIMIT = 8;

// Legacy category keys still stored on old listings (backend
// CATEGORY_MIGRATION): detail templates resolve them so a pets /
// books_courses listing gets its real template, not humanized rows.
const DETAIL_CATEGORY_ALIASES = { pets: "livestock", books_courses: "books" };
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
// Guarded field read: payload objects with throwing getters degrade
// to undefined instead of crashing the detail render.
const field = (obj, key) => {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
};
// Short normalized code (" Specs " / "PRIMARY" are still specs/primary;
// a huge or non-string value is no code at all, never scanned whole).
const codeOf = (v) => (typeof v === "string" && v.length <= 128
    ? v.trim().toLowerCase() : "");
const cleanRows = (rows) => (Array.isArray(rows) ? rows : []).slice(0, 2000)
    .filter((r) => isRecord(r) && typeof field(r, "key") === "string"
        && field(r, "key").trim() !== "" && field(r, "key").length <= 256)
    .map((r) => (field(r, "key") === field(r, "key").trim()
        ? r : { ...r, key: field(r, "key").trim() }));
const cleanOrder = (v) => {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.length <= 32 && /^-?\d+(\.\d+)?$/.test(v.trim())) {
        return Number(v.trim());
    }
    return 999;
};
export function resolveDetailCategoryKey(key) {
    if (typeof key !== "string" || key.length > 256) return "";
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

const PROMINENCE_RANK = { primary: 0, secondary: 1, advanced: 2 };

/**
 * Quick-facts strip rows: curated per-type keys first (in curated
 * order), then taxonomy-primary rows in taxonomy order — the fill is
 * how subcategory variants (motorcycle engine_cc, land_use,
 * number_pattern, ...) reach the strip. Capped, deduped.
 */
export function buildQuickFacts(categoryKey, rows, limit = DETAIL_QUICK_FACT_LIMIT) {
    const cap = (typeof limit === "number" && Number.isFinite(limit))
        ? Math.min(64, Math.max(0, Math.trunc(limit))) : DETAIL_QUICK_FACT_LIMIT;
    if (cap === 0) return [];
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
        if (facts.length >= cap) return facts;
    }
    const primary = clean
        .filter((r) => codeOf(field(r, "prominence")) === "primary" && !seen.has(r.key)
            && !DETAIL_QUICK_FACT_SKIP.has(codeOf(r.key)))
        .sort((a, b) => cleanOrder(field(a, "order")) - cleanOrder(field(b, "order")));
    for (const row of primary) {
        if (facts.length >= cap) break;
        facts.push(row);
        seen.add(row.key);
    }
    return facts;
}

/**
 * Grouped spec sections: [{key, rows}] in DETAIL_SPEC_GROUP_ORDER,
 * rows primary-first then taxonomy order, empty groups omitted.
 * Unknown legacy keys (no taxonomy group) land in "other", last.
 */
export function buildSpecSections(rows) {
    const grouped = new Map();
    for (const row of cleanRows(rows)) {
        const groupCode = codeOf(field(row, "group"));
        const group = DETAIL_SPEC_GROUP_ORDER.includes(groupCode)
            ? groupCode : "other";
        if (!grouped.has(group)) grouped.set(group, []);
        grouped.get(group).push(row);
    }
    return DETAIL_SPEC_GROUP_ORDER
        .filter((group) => grouped.has(group))
        .map((group) => ({
            key: group,
            rows: [...grouped.get(group)].sort((a, b) =>
                (hasOwn(PROMINENCE_RANK, codeOf(field(a, "prominence")))
                    ? PROMINENCE_RANK[codeOf(field(a, "prominence"))] : 1)
                    - (hasOwn(PROMINENCE_RANK, codeOf(field(b, "prominence")))
                        ? PROMINENCE_RANK[codeOf(field(b, "prominence"))] : 1)
                || cleanOrder(field(a, "order")) - cleanOrder(field(b, "order"))),
        }));
}

// Section titles: Arabic i18n keys (translated via tr()/t() at render,
// entries in auto_translations.json x5 + mobile tables). Per-type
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

export function groupTitleKey(categoryKey, group, countryCode) {
    categoryKey = resolveDetailCategoryKey(categoryKey);
    const g = codeOf(group);
    const dialectKey = `${categoryKey}:${g}`;
    const dialect = hasOwn(GROUP_TITLE_DIALECT_KEYS, dialectKey)
        ? GROUP_TITLE_DIALECT_KEYS[dialectKey] : null;
    if (dialect && typeof countryCode === "string" && countryCode.length <= 16) {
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
    return [...keys];
}

/**
 * Display value for a quick fact: unit-format bare numbers the seller
 * stored (km, m², battery %) and localize dates; everything else is
 * the already-resolved spec value. Never invents a value.
 */
export function formatQuickFactValue(row, lang) {
    const rawValue = isRecord(row) ? field(row, "value") : "";
    const rowKey = isRecord(row) ? codeOf(field(row, "key")) : "";
    const value = (typeof rawValue === "string"
        || (typeof rawValue === "number" && Number.isFinite(rawValue)))
        ? String(rawValue) : "";
    // A huge stored value is display-capped, never scanned/formatted whole.
    if (value.length > 512) return value.slice(0, 512);
    // Arabic-Indic / Persian digits stored by sellers still format.
    const ascii = value.replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)) // i18n-data: digit alphabet
        .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)); // i18n-data: digit alphabet
    const plain = ascii.trim().replace(/,/g, "");
    const num = /^-?(\d+(\.\d+)?|\.\d+)$/.test(plain) ? Number(plain) : NaN;
    const ar = codeOf(lang).split(/[-_]/)[0] === "ar";
    // Out-of-range stored values stay raw rather than gaining a unit
    // that makes them look measured (battery 850%, negative km).
    const inRange = rowKey === "battery_health" ? (num > 0 && num <= 100)
        : ["kilometers", "area_m2", "age_years"].includes(rowKey)
            ? num >= 0 : true;
    if (Number.isFinite(num) && value.trim() !== "" && inRange) {
        const grouped = num.toLocaleString("en-US");
        if (rowKey === "kilometers") return ar ? `${grouped} كم` : `${grouped} km`; // i18n-data: unit suffix
        if (rowKey === "area_m2") return ar ? `${grouped} م²` : `${grouped} m²`; // i18n-data: unit suffix
        if (rowKey === "battery_health") return `${grouped}%`;
        if (rowKey === "age_years") return ar ? `${grouped} سنة` : `${grouped} yr`; // i18n-data: unit suffix
    }
    if (rowKey === "application_deadline" || rowKey === "available_from") {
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

/**
 * Spec rows from the taxonomy definition served by /meta/categories
 * (localized + dialect-scoped to the listing's country). Stable keys
 * and legacy Arabic stored values both resolve; unknown legacy keys
 * are shown humanely, never dropped; system keys are not specs.
 * Mirrors backend listing_spec_rows (SEO bot HTML / JSON-LD).
 */

// Mirrors TaxonomyFields.resolveFieldVariant (kept local so this pure
// module pulls no component/API code into the detail page's first paint).
function resolveVariant(fieldDef, subcategory) {
    const rawVariants = isRecord(fieldDef) ? field(fieldDef, "variants") : null;
    if (!isRecord(fieldDef) || !Array.isArray(rawVariants)) return fieldDef;
    const variants = rawVariants.slice(0, 256).filter(isRecord);
    if (!variants.length) return fieldDef;
    const sub = codeOf(subcategory);
    if (sub) {
        const match = variants.find((v) => {
            const subs = field(v, "subcategories");
            return !Array.isArray(subs) || !subs.length
                || subs.slice(0, 256).some((k) => codeOf(k) === sub);
        });
        if (match && typeof field(match, "key") === "string" && field(match, "key")) {
            return match;
        }
    }
    return fieldDef;
}

const SKIP_KEYS = new Set([
    "model_3d_url", "end_time", "auction_end_at", "bid_increment",
    "current_bid", "is_auction", "is_story", "buy_now_price",
    "reserve_price", "price_mode",
]);

const LEGACY_KEY_FALLBACKS = {
    brand: ["car_brand", "phone_brand", "make"],
    model: ["car_model", "phone_model"],
    trim: ["car_trim"],
    year: ["car_year"],
    storage: ["phone_storage"],
    color: ["phone_color"],
    employment_type: ["job_type"],
    education: ["education_level"],
    industry: ["field"],
    area_m2: ["area"],
    deal_type: ["listing_type", "rental_or_sale"],
    furnished: ["furnishing"],
};

const isEmpty = (v) => v === undefined || v === null || v === "" || v === false
    || (Array.isArray(v) && !v.length);

export function buildSpecRows(category, subcategory, customFields, lang) {
    const cf = isRecord(customFields) ? customFields : {};
    const rows = [];
    const seen = new Set();
    const ar = codeOf(lang).split(/[-_]/)[0] === "ar";
    const emit = (key, label, raw, fieldDef) => {
        if (isEmpty(raw)) return;
        const rawDetail = isRecord(fieldDef) ? field(fieldDef, "options_detail") : null;
        const detail = Array.isArray(rawDetail)
            ? rawDetail.slice(0, 1024).filter(isRecord) : [];
        const nameOf = (v) => {
            // Nested objects are not displayable spec values
            // ("[object Object]" must never render).
            if (v === null || typeof v === "object") return "";
            const hit = detail.find((d) => ((typeof field(d, "key") === "string"
                    || typeof field(d, "key") === "number")
                    && String(field(d, "key")) === String(v))
                || field(d, "label_ar") === v || field(d, "label") === v);
            if (hit) {
                const hitLabel = [field(hit, "label"), field(hit, "label_ar")]
                    .find((x) => typeof x === "string" && x);
                return (hitLabel || String(v)).slice(0, 512);
            }
            if (typeof v === "boolean") return ar ? "نعم" : "Yes"; // i18n-data: boolean spec value
            return String(v).slice(0, 512);
        };
        let parts = (Array.isArray(raw) ? raw.slice(0, 256) : [raw])
            .map(nameOf).filter(Boolean);
        const otherRaw = field(cf, `${key}_other`);
        const other = (typeof otherRaw === "string"
            || typeof otherRaw === "number") ? otherRaw : null;
        if (other && String(other).trim()) {
            const otherText = String(other).trim().slice(0, 512);
            parts = parts.filter((p) => p !== "آخر" && p !== "Other"); // i18n-data: stored option label match
            if (!parts.includes(otherText)) parts.push(otherText);
        }
        if (parts.length) {
            // group/prominence/order from the taxonomy field ride along
            // so detail templates can section rows (primary first);
            // unknown legacy keys land in "other", last.
            const groupCode = isRecord(fieldDef) ? codeOf(field(fieldDef, "group")) : "";
            const prominenceCode = isRecord(fieldDef)
                ? codeOf(field(fieldDef, "prominence")) : "";
            rows.push({
                key, label: typeof label === "string" ? label.slice(0, 256) : label,
                value: parts.join(ar ? "، " : ", "), // i18n-data: list separator
                group: DETAIL_SPEC_GROUP_ORDER.includes(groupCode)
                    ? groupCode : "other",
                prominence: hasOwn(PROMINENCE_RANK, prominenceCode)
                    ? prominenceCode : "secondary",
                order: cleanOrder(isRecord(fieldDef) ? field(fieldDef, "order") : undefined),
            });
        }
    };

    // Stale cross-variant values (engine_cc on a sedan, vacancies on
    // a seeker post) are not facts about this listing. Unknown/legacy
    // subcategory keeps the union; a missing controlling value never
    // hides a field. Mirrors backend listing_spec_rows.
    const sub = codeOf(subcategory);
    const rawSubs = isRecord(category) ? field(category, "subcategories") : null;
    const knownSubs = new Set((Array.isArray(rawSubs) ? rawSubs.slice(0, 512) : [])
        .filter((x) => isRecord(x) && typeof field(x, "key") === "string")
        .map((x) => codeOf(field(x, "key"))));
    const applicable = (f) => {
        const subs = field(f, "subcategories");
        if (Array.isArray(subs) && subs.length
            && knownSubs.has(sub)
            && !subs.slice(0, 256).some((k) => codeOf(k) === sub)) return false;
        const rawVw = field(f, "visible_when");
        const vw = isRecord(rawVw) ? rawVw : {};
        const subIn = field(vw, "subcategory_in");
        if (Array.isArray(subIn) && knownSubs.has(sub)
            && !subIn.slice(0, 256).some((k) => codeOf(k) === sub)) return false;
        const subNotIn = field(vw, "subcategory_not_in");
        if (Array.isArray(subNotIn) && knownSubs.has(sub)
            && subNotIn.slice(0, 256).some((k) => codeOf(k) === sub)) return false;
        const vwField = field(vw, "field");
        const vwIn = field(vw, "in");
        if (typeof vwField === "string" && vwField && Array.isArray(vwIn)) {
            const controlling = field(cf, vwField);
            if (!isEmpty(controlling)
                && !vwIn.slice(0, 256).map(String).includes(String(controlling))) return false;
        }
        return true;
    };
    const rawFields = isRecord(category) ? field(category, "fields") : null;
    const fields = (Array.isArray(rawFields) ? rawFields.slice(0, 1024) : [])
        .filter((f) => isRecord(f) && typeof field(f, "key") === "string" && field(f, "key"))
        .map((f) => resolveVariant(f, subcategory))
        .filter((f) => isRecord(f) && typeof field(f, "key") === "string" && field(f, "key"))
        .sort((a, b) => (applicable(a) ? 0 : 1) - (applicable(b) ? 0 : 1));
    const applicableKeys = new Set(fields.filter(applicable).map((f) => field(f, "key")));
    for (const fieldDef of fields) {
        const fieldKey = field(fieldDef, "key");
        if (seen.has(fieldKey)) continue;
        // hasOwn guard: a field literally keyed "constructor" /
        // "__proto__" must not read inherited Object members as its
        // legacy-fallback list (that crashed the detail render).
        const legacyKeys = hasOwn(LEGACY_KEY_FALLBACKS, fieldKey)
            ? LEGACY_KEY_FALLBACKS[fieldKey] : [];
        if (!applicable(fieldDef)) {
            if (!applicableKeys.has(fieldKey)) {
                seen.add(fieldKey);
                legacyKeys.forEach((k) => seen.add(k));
            }
            continue;
        }
        seen.add(fieldKey);
        // Legacy keys are consumed by the canonical field even when
        // the canonical value exists — no duplicate humanized row.
        legacyKeys.forEach((k) => seen.add(k));
        // Own-property reads only: cf["constructor"] would otherwise
        // surface the inherited Object constructor as a stored value.
        let raw = hasOwn(cf, fieldKey) ? field(cf, fieldKey) : undefined;
        if (isEmpty(raw)) {
            for (const legacy of legacyKeys) {
                const legacyValue = hasOwn(cf, legacy) ? field(cf, legacy) : undefined;
                if (!isEmpty(legacyValue)) { raw = legacyValue; break; }
            }
        }
        const fieldLabel = [field(fieldDef, "label"), field(fieldDef, "label_ar")]
            .find((x) => typeof x === "string" && x) || fieldKey;
        emit(fieldKey, fieldLabel, raw, fieldDef);
    }
    Object.keys(cf).sort().slice(0, 1024).forEach((key) => {
        if (seen.has(key) || SKIP_KEYS.has(key) || key.endsWith("_other")
            || ["__proto__", "constructor", "prototype"].includes(key)
            || key.length > 256) return;
        seen.add(key);
        emit(key, key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
            field(cf, key));
    });
    return rows;
}
