// Pure helpers for search facet counts (GET /listings?facets=1).
// No imports: unit-testable in plain Node, mirrored from web lib.
// Facet semantics (server): each dimension's counts exclude only
// that dimension's own filter, so chips always show what switching
// would yield. Malformed payloads degrade to empty facets, never
// fabricated counts.

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function cleanNamed(rows) {
    if (!Array.isArray(rows)) return [];
    const out = [];
    const seen = new Set();
    for (const row of rows.slice(0, 24)) {
        if (!isRecord(row)) continue;
        const slug = typeof row.slug === "string" && SLUG_RE.test(row.slug)
            ? row.slug : "";
        const id = typeof row.id === "string" && ID_RE.test(row.id)
            ? row.id : "";
        const count = Number.isSafeInteger(row.count) && row.count > 0
            ? row.count : 0;
        if (!slug || !id || !count || seen.has(slug)) continue;
        seen.add(slug);
        out.push({
            id,
            slug,
            name_ar: typeof row.name_ar === "string"
                ? row.name_ar.slice(0, 120) : "",
            name_en: typeof row.name_en === "string"
                ? row.name_en.slice(0, 120) : "",
            parent_id: typeof row.parent_id === "string" &&
                ID_RE.test(row.parent_id) ? row.parent_id : null,
            count,
        });
    }
    return out;
}

export const CONDITION_VALUES = ["new", "used", "refurbished"];

// Arabic source keys; callers render through tr()/t().
export function conditionLabelAr(value) {
    if (value === "new") return "جديد"; // i18n-data
    if (value === "used") return "مستعمل"; // i18n-data
    if (value === "refurbished") return "مجدّد"; // i18n-data
    return "";
}

export function cleanFacets(data) {
    const facets = isRecord(data) && isRecord(data.facets)
        ? data.facets : null;
    if (!facets) return null;
    const conditions = Array.isArray(facets.conditions)
        ? facets.conditions
            .filter((row) => isRecord(row) &&
                CONDITION_VALUES.includes(row.value) &&
                Number.isSafeInteger(row.count) && row.count > 0)
            .slice(0, 3)
            .map((row) => ({ value: row.value, count: row.count }))
        : [];
    const price = isRecord(facets.price) ? facets.price : {};
    const minor = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);
    const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
    return {
        categories: cleanNamed(facets.categories),
        cities: cleanNamed(facets.cities),
        conditions,
        price: {
            total: count(price.total),
            priced: count(price.priced),
            min_minor: minor(price.min_minor),
            max_minor: minor(price.max_minor),
        },
    };
}

/** Resolve a category facet chip to the search page's category /
 *  subcategory keys: a top-level slug selects itself, a subcategory
 *  slug selects its parent + itself, anything unknown selects the
 *  slug as a top-level category (server resolves or empties). */
export function facetCategoryTarget(facet, categories) {
    const slug = isRecord(facet) && typeof facet.slug === "string"
        ? facet.slug : "";
    if (!slug) return null;
    const cats = Array.isArray(categories) ? categories : [];
    for (const cat of cats) {
        if (!isRecord(cat)) continue;
        if (cat.key === slug) return { category: slug, subcategory: "" };
        const subs = Array.isArray(cat.subcategories)
            ? cat.subcategories : [];
        if (subs.some((sub) => isRecord(sub) && sub.key === slug)) {
            return {
                category: typeof cat.key === "string" ? cat.key : "",
                subcategory: slug,
            };
        }
    }
    return { category: slug, subcategory: "" };
}
