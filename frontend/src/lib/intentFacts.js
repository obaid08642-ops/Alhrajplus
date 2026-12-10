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

const sellerKey = (listing) =>
    listing?.seller_id || listing?.seller?.id || listing?.company_id || null;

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
    const price = Number(listing?.price);
    return Number.isFinite(price) && price > 0 ? price : null;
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
        const cur = item?.currency_code || item?.currency || "";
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
        count: Number.isFinite(Number(total)) ? Number(total) : items.length,
        sampleSize: items.length,
        distinctSellers: sellers.size,
        pricedCount: prices.length,
        priceMin: median != null ? prices[0] : null,
        priceMax: median != null ? prices[prices.length - 1] : null,
        priceMedian: median,
        currency: items.find((l) => honestPrice(l) != null
            && (l?.currency_code || l?.currency || "") === currencyKey)?.currency
            || currencyKey || null,
        updatedAt: stamps.length ? new Date(Math.max(...stamps)).toISOString() : null,
    };
}

/** empty | thin | indexable — same verdict shape as backend landing_gate. */
export function landingGate(kind, capsule) {
    const threshold = LANDING_MIN_LISTINGS[kind] ?? 8;
    const minSellers = LANDING_MIN_SELLERS[kind] ?? 3;
    const count = capsule?.count ?? 0;
    if (count <= 0) return { state: "empty", indexable: false, threshold, minSellers };
    // Sellers unknown (sample carried no seller ids) must not mint an
    // indexable page the bot side would reject: stay thin.
    const sellersOk = capsule.distinctSellers >= minSellers;
    const indexable = count >= threshold && sellersOk;
    return { state: indexable ? "indexable" : "thin", indexable, threshold, minSellers };
}

/** Mirror of backend catalog_slug(): make/model URL segments are slugs
 *  of catalog names ('+' -> '-plus' so S24 and S24+ never collide). */
export function catalogSlug(name) {
    return String(name || "").toLowerCase().replace(/\+/g, " plus ")
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** Resolve a URL slug back to its catalog entry (key/label/name). */
export function entryBySlug(entries, slug) {
    const wanted = catalogSlug(slug);
    return (entries || []).find((e) =>
        [e?.key, e?.label, e?.label_ar, e?.name].some(
            (v) => v != null && catalogSlug(v) === wanted)) || null;
}

export function fillTemplate(template, values) {
    return String(template || "").replace(/\{(\w+)\}/g, (m, key) =>
        values && values[key] != null && values[key] !== "" ? String(values[key]) : m);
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
    if (!data || typeof data !== "object") return null;
    if (!data.gate || typeof data.gate.indexable !== "boolean") return null;
    if (!data.canonical_path || !Number.isFinite(Number(data.count))) return null;
    const alternates = (Array.isArray(data.alternates) ? data.alternates : [])
        .map((alt) => ({
            lang: alt?.hreflang || alt?.lang || "",
            path: pathFromUrl(alt?.url || alt?.path || ""),
        }))
        .filter((alt) => alt.lang && alt.path);
    return {
        type: data.type || "",
        countryCode: data.country_code || "",
        cityId: data.city_id || null,
        category: data.category || null,
        canonicalPath: data.canonical_path,
        count: Number(data.count),
        distinctSellers: data.distinct_sellers ?? null,
        pricedCount: Number(data.priced_count) || 0,
        sampleSize: Number(data.sample_n) || 0,
        sampleTruncated: Boolean(data.sample_truncated),
        priceMin: data.price_min ?? null,
        priceMedian: data.price_median ?? null,
        priceMax: data.price_max ?? null,
        statsKind: data.stats_kind || null,
        statsPeriod: data.stats_period || null,
        currency: data.currency || null,
        updatedAt: data.updated_at || null,
        capsuleTextAr: data.capsule_text_ar || "",
        facets: Array.isArray(data.facets) ? data.facets : [],
        gate: {
            state: data.gate.state || (data.gate.indexable ? "indexable" : "thin"),
            indexable: Boolean(data.gate.indexable),
            threshold: data.gate.threshold ?? null,
            minSellers: data.gate.min_sellers ?? null,
            reasons: data.gate.reasons || [],
        },
        labels: data.labels || {},
        availableLanguages: Array.isArray(data.available_languages)
            ? data.available_languages : alternates.map((a) => a.lang),
        alternates,
        siblings: {
            cities: siblingLinks(data.siblings?.cities),
            models: siblingLinks(data.siblings?.models),
            categories: siblingLinks(data.siblings?.categories),
            sectors: siblingLinks(data.siblings?.sectors),
        },
    };
}

function siblingLinks(rows) {
    return (Array.isArray(rows) ? rows : [])
        .map((row) => ({
            label: row?.label || "",
            href: row?.path || pathFromUrl(row?.url || ""),
        }))
        .filter((row) => row.label && row.href);
}

/** Site-relative path (+query) from an absolute or relative URL. */
export function pathFromUrl(url) {
    const raw = String(url || "");
    if (!raw) return "";
    if (raw.startsWith("/")) return raw;
    try {
        const parsed = new URL(raw);
        return `${parsed.pathname}${parsed.search}`;
    } catch {
        return "";
    }
}
