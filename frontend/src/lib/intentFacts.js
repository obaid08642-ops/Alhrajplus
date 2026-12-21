// S3 intent-landing facts + quality gate (plan §5.9).
//
// These constants MIRROR backend/seo_surfaces.py LANDING_MIN_LISTINGS /
// LANDING_MIN_SELLERS / CAPSULE_MIN_PRICED so the human page and the bot
// page make the same index/noindex decision from the same live facts
// (no cloaking). If the backend thresholds are retuned via
// SEO_LANDING_MIN_<TYPE> env vars, this table must be retuned with them
// The verdict normally comes from GET /api/seo/landing (same gate
// as the bot HTML, env retunes included); this table is only the
// fail-closed fallback when that endpoint is unreachable.
export const LANDING_MIN_LISTINGS = {
    "country-category": 10,
    "city": 10,
    "city-category": 8,
    "make-model": 8,
    "city-make-model": 5,
    "jobs-segment": 8,
    "jobs-city": 5,
};
export const LANDING_MIN_SELLERS = {
    "country-category": 3,
    "city": 3,
    "city-category": 3,
    "make-model": 3,
    "city-make-model": 2,
    "jobs-segment": 2,
    "jobs-city": 2,
};
// A price median/range needs at least this many honestly-priced listings;
// below it the capsule reports counts only.
export const CAPSULE_MIN_PRICED = 5;

// Counts/prices arrive from API JSON: only real numbers (or plain
// decimal strings) count. Booleans/arrays/objects/hex strings must
// never coerce (true -> 1, [500] -> 500, "0x10" -> 16) into a
// price, a listing count, or an indexable gate verdict.
const cleanDecimal = (value) => {
    if (typeof value === "number") {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === "string"
        && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value.trim())) {
        const num = Number(value.trim());
        return Number.isFinite(num) ? num : null;
    }
    return null;
};
const cleanCount = (value) => {
    const num = cleanDecimal(value);
    return num != null && num >= 0 ? Math.trunc(num) : null;
};
const cleanString = (value) => (typeof value === "string" ? value : "");
const isRecord = (value) => Boolean(value) && typeof value === "object"
    && !Array.isArray(value);

const sellerKey = (listing) => {
    const key = listing?.seller_id || listing?.seller?.id
        || listing?.company_id || null;
    return typeof key === "string" && key ? key
        : typeof key === "number" && Number.isFinite(key) ? key : null;
};

/** Honest sale price only: jobs/services (salary/rate), auctions
 *  (starting bid) and on-request listings never feed a price capsule. */
export function honestPrice(listing) {
    const category = String(listing?.category || "").toLowerCase();
    if (["jobs", "services", "auctions"].includes(category)) return null;
    if (listing?.listing_format === "auction") return null;
    if (listing?.custom_fields?.is_auction === true
        || listing?.custom_fields?.is_auction === "yes") return null;
    const mode = listing?.custom_fields?.price_mode;
    if (mode === "on_request" || mode === "free") return null;
    const price = cleanDecimal(listing?.price);
    return price != null && price > 0 ? price : null;
}

/**
 * Fact capsule from the fetched listing sample. `total` is the API's
 * full match count; price stats cover only the sample and are labelled
 * as such by the UI when total > sample size. Distinct sellers in the
 * sample are a lower bound on the true count.
 */
export function factCapsule(listings, total) {
    const items = Array.isArray(listings) ? listings : [];
    // Never pool currencies into one median: keep the largest
    // single-currency group (the endpoint capsule is authoritative;
    // this is only the fail-closed fallback).
    const byCurrency = new Map();
    for (const item of items) {
        const price = honestPrice(item);
        if (price == null) continue;
        const cur = cleanString(item?.currency_code)
            || cleanString(item?.currency);
        if (!byCurrency.has(cur)) byCurrency.set(cur, []);
        byCurrency.get(cur).push(price);
    }
    const [currencyKey, prices] = [...byCurrency.entries()]
        .sort((a, b) => b[1].length - a[1].length)[0] || ["", []];
    prices.sort((a, b) => a - b);
    const sellers = new Set(items.map(sellerKey).filter(Boolean));
    const stamps = items
        .map((l) => Date.parse(l?.updated_at || l?.created_at || ""))
        .filter((t) => Number.isFinite(t));
    const median = prices.length >= CAPSULE_MIN_PRICED
        ? (prices.length % 2
            ? prices[(prices.length - 1) / 2]
            : Math.round((prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2))
        : null;
    return {
        count: cleanCount(total) ?? items.length,
        sampleSize: items.length,
        distinctSellers: sellers.size,
        pricedCount: prices.length,
        priceMin: median != null ? prices[0] : null,
        priceMax: median != null ? prices[prices.length - 1] : null,
        priceMedian: median,
        currency: cleanString(items.find((l) => honestPrice(l) != null
            && (cleanString(l?.currency_code)
                || cleanString(l?.currency)) === currencyKey)?.currency)
            || currencyKey || null,
        updatedAt: stamps.length ? new Date(Math.max(...stamps)).toISOString() : null,
    };
}

/** empty | thin | indexable — same verdict shape as backend landing_gate. */
export function landingGate(kind, capsule) {
    // Own keys only: "constructor"/"__proto__" kinds otherwise
    // resolved through Object.prototype to a function threshold.
    const known = typeof kind === "string"
        && Object.prototype.hasOwnProperty.call(LANDING_MIN_LISTINGS, kind);
    const threshold = known ? LANDING_MIN_LISTINGS[kind] : 8;
    const minSellers = known ? LANDING_MIN_SELLERS[kind] : 3;
    const count = cleanCount(capsule?.count) ?? 0;
    if (count <= 0) return { state: "empty", indexable: false, threshold, minSellers };
    // Sellers unknown (sample carried no seller ids) must not mint an
    // indexable page the bot side would reject: stay thin.
    const sellersOk = (cleanCount(capsule?.distinctSellers) ?? 0) >= minSellers;
    const indexable = count >= threshold && sellersOk;
    return { state: indexable ? "indexable" : "thin", indexable, threshold, minSellers };
}

/** Mirror of backend catalog_slug(): make/model URL segments are slugs
 *  of catalog names ('+' -> '-plus' so S24 and S24+ never collide). */
export function catalogSlug(name) {
    const text = typeof name === "string" ? name
        : typeof name === "number" && Number.isFinite(name) ? String(name) : "";
    return text.toLowerCase().replace(/\+/g, " plus ")
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** Resolve a URL slug back to its catalog entry (key/label/name). */
export function entryBySlug(entries, slug) {
    const wanted = catalogSlug(slug);
    if (!wanted || !Array.isArray(entries)) return null;
    return entries.find((e) => isRecord(e)
        && [e.key, e.label, e.label_ar, e.name].some(
            (v) => v != null && catalogSlug(v) === wanted)) || null;
}

export function fillTemplate(template, values) {
    if (typeof template !== "string") return "";
    return template.replace(/\{(\w+)\}/g, (m, key) => {
        const value = isRecord(values) ? values[key] : null;
        return typeof value === "string" && value !== "" ? value
            : typeof value === "number" && Number.isFinite(value)
                ? String(value) : m;
    });
}

/** Gate/capsule thresholds for every landing type (fallback mirror). */
export const LANDING_TYPES = Object.keys(LANDING_MIN_LISTINGS);

/**
 * Normalize a GET /api/seo/landing payload into the shape the human
 * page renders. The endpoint is the single source of truth for the
 * gate verdict, capsule facts, canonical and hreflang alternates —
 * the same query/capsule/gate as the bot HTML — so human and bot
 * can never disagree (no cloaking, no newest-N approximation).
 * Returns null for a malformed payload (caller falls back
 * fail-closed: local capsule, noindex).
 */
export function landingFromEndpoint(data) {
    if (!isRecord(data)) return null;
    if (!isRecord(data.gate) || typeof data.gate.indexable !== "boolean") return null;
    const canonicalPath = pathFromUrl(data.canonical_path);
    const count = cleanCount(data.count);
    if (!canonicalPath || count == null) return null;
    const alternates = (Array.isArray(data.alternates) ? data.alternates : [])
        .map((alt) => ({
            lang: cleanString(alt?.hreflang) || cleanString(alt?.lang),
            path: pathFromUrl(alt?.url || alt?.path || ""),
        }))
        .filter((alt) => alt.lang && alt.path);
    return {
        type: cleanString(data.type),
        countryCode: cleanString(data.country_code),
        cityId: typeof data.city_id === "string" && data.city_id
            ? data.city_id
            : typeof data.city_id === "number"
                && Number.isFinite(data.city_id) ? data.city_id : null,
        category: cleanString(data.category) || null,
        canonicalPath,
        count,
        distinctSellers: cleanCount(data.distinct_sellers),
        pricedCount: cleanCount(data.priced_count) ?? 0,
        sampleSize: cleanCount(data.sample_n) ?? 0,
        sampleTruncated: data.sample_truncated === true,
        priceMin: cleanPrice(data.price_min),
        priceMedian: cleanPrice(data.price_median),
        priceMax: cleanPrice(data.price_max),
        statsKind: cleanString(data.stats_kind) || null,
        statsPeriod: cleanString(data.stats_period) || null,
        currency: cleanString(data.currency) || null,
        updatedAt: cleanString(data.updated_at) || null,
        capsuleTextAr: cleanString(data.capsule_text_ar),
        facets: Array.isArray(data.facets)
            ? data.facets.filter(isRecord) : [],
        gate: {
            state: ["empty", "thin", "indexable"].includes(data.gate.state)
                ? data.gate.state
                : (data.gate.indexable ? "indexable" : "thin"),
            indexable: data.gate.indexable,
            threshold: cleanCount(data.gate.threshold),
            minSellers: cleanCount(data.gate.min_sellers),
            reasons: Array.isArray(data.gate.reasons)
                ? data.gate.reasons.filter((r) => typeof r === "string") : [],
        },
        labels: isRecord(data.labels) ? data.labels : {},
        availableLanguages: Array.isArray(data.available_languages)
            ? data.available_languages.filter(
                (lang) => typeof lang === "string" && lang)
            : alternates.map((a) => a.lang),
        alternates,
        siblings: {
            cities: siblingLinks(data.siblings?.cities),
            models: siblingLinks(data.siblings?.models),
            categories: siblingLinks(data.siblings?.categories),
            sectors: siblingLinks(data.siblings?.sectors),
        },
    };
}

const cleanPrice = (value) => {
    const num = cleanDecimal(value);
    return num != null && num >= 0 ? num : null;
};

function siblingLinks(rows) {
    return (Array.isArray(rows) ? rows : [])
        .map((row) => ({
            label: cleanString(row?.label),
            // path is untrusted too: javascript:/protocol-relative
            // values must never become a rendered href.
            href: pathFromUrl(row?.path) || pathFromUrl(row?.url),
        }))
        .filter((row) => row.label && row.href);
}

/** Site-relative path (+query) from an absolute or relative URL. */
export function pathFromUrl(url) {
    if (typeof url !== "string" || !url) return "";
    // Site-relative only: "//host" and "/\\host" are protocol-
    // relative open redirects, not local paths.
    if (url.startsWith("/")) {
        return url.startsWith("//") || url.startsWith("/\\") ? "" : url;
    }
    try {
        const parsed = new URL(url);
        if (!["http:", "https:"].includes(parsed.protocol)) return "";
        return `${parsed.pathname}${parsed.search}`;
    } catch {
        return "";
    }
}
