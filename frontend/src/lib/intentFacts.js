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
    if (typeof value === "string" && value.length <= 64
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
const cleanString = (value, max = 512) => (typeof value === "string"
    ? value.slice(0, max) : "");
const isRecord = (value) => Boolean(value) && typeof value === "object"
    && !Array.isArray(value);
// Guarded field read: payload objects with throwing getters degrade
// to undefined instead of crashing the landing render.
const field = (obj, key) => {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
};
// Short normalized code (" Jobs " / "AUCTION" are still jobs/auction;
// a huge or non-string value is no code at all, never String()-coerced).
const codeOf = (value) => (typeof value === "string" && value.length <= 128
    ? value.trim().toLowerCase() : "");
const shortString = (value, max = 64) => (typeof value === "string"
    && value.length <= max ? value.trim() : "");

const sellerKey = (listing) => {
    const key = field(listing, "seller_id")
        || field(field(listing, "seller"), "id")
        || field(listing, "company_id") || null;
    const text = shortString(key, 128);
    return text ? text
        : typeof key === "number" && Number.isFinite(key) ? key : null;
};

/** Honest sale price only: jobs/services (salary/rate), auctions
 *  (starting bid) and on-request listings never feed a price capsule. */
export function honestPrice(listing) {
    const category = codeOf(field(listing, "category"));
    if (["jobs", "services", "auctions"].includes(category)) return null;
    if (codeOf(field(listing, "listing_format")) === "auction") return null;
    const custom = field(listing, "custom_fields");
    const isAuction = field(custom, "is_auction");
    if (isAuction === true || codeOf(isAuction) === "yes"
        || codeOf(isAuction) === "true") return null;
    const mode = codeOf(field(custom, "price_mode"));
    if (mode === "on_request" || mode === "free") return null;
    const price = cleanDecimal(field(listing, "price"));
    return price != null && price > 0 ? price : null;
}

/**
 * Fact capsule from the fetched listing sample. `total` is the API's
 * full match count; price stats cover only the sample and are labelled
 * as such by the UI when total > sample size. Distinct sellers in the
 * sample are a lower bound on the true count.
 */
export function factCapsule(listings, total) {
    // Bounded sample scan: a malformed huge array must not turn the
    // fallback capsule into an unbounded loop / spread.
    const items = (Array.isArray(listings) ? listings : []).slice(0, 2000);
    // Never pool currencies into one median: keep the largest
    // single-currency group (the endpoint capsule is authoritative;
    // this is only the fail-closed fallback).
    const byCurrency = new Map();
    for (const item of items) {
        const price = honestPrice(item);
        if (price == null) continue;
        const cur = shortString(field(item, "currency_code"), 16)
            || shortString(field(item, "currency"), 16);
        if (!byCurrency.has(cur)) byCurrency.set(cur, []);
        byCurrency.get(cur).push(price);
    }
    const [currencyKey, prices] = [...byCurrency.entries()]
        .sort((a, b) => b[1].length - a[1].length)[0] || ["", []];
    prices.sort((a, b) => a - b);
    const sellers = new Set(items.map(sellerKey).filter(Boolean));
    const stamps = items
        .map((l) => {
            const raw = shortString(field(l, "updated_at"))
                || shortString(field(l, "created_at"));
            return raw ? Date.parse(raw) : NaN;
        })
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
        currency: shortString(field(items.find((l) => honestPrice(l) != null
            && (shortString(field(l, "currency_code"), 16)
                || shortString(field(l, "currency"), 16)) === currencyKey),
            "currency"), 16)
            || currencyKey || null,
        updatedAt: stamps.length ? new Date(Math.max(...stamps)).toISOString() : null,
    };
}

/** empty | thin | indexable — same verdict shape as backend landing_gate. */
export function landingGate(kind, capsule) {
    // Own keys only: "constructor"/"__proto__" kinds otherwise
    // resolved through Object.prototype to a function threshold.
    const kindKey = codeOf(kind);
    const known = Boolean(kindKey)
        && Object.prototype.hasOwnProperty.call(LANDING_MIN_LISTINGS, kindKey);
    const threshold = known ? LANDING_MIN_LISTINGS[kindKey] : 8;
    const minSellers = known ? LANDING_MIN_SELLERS[kindKey] : 3;
    const count = cleanCount(field(capsule, "count")) ?? 0;
    if (count <= 0) return { state: "empty", indexable: false, threshold, minSellers };
    // Sellers unknown (sample carried no seller ids) must not mint an
    // indexable page the bot side would reject: stay thin.
    const sellersOk = (cleanCount(field(capsule, "distinctSellers")) ?? 0)
        >= minSellers;
    const indexable = count >= threshold && sellersOk;
    return { state: indexable ? "indexable" : "thin", indexable, threshold, minSellers };
}

/** Mirror of backend catalog_slug(): make/model URL segments are slugs
 *  of catalog names ('+' -> '-plus' so S24 and S24+ never collide). */
export function catalogSlug(name) {
    const text = typeof name === "string" ? name
        : typeof name === "number" && Number.isFinite(name) ? String(name) : "";
    return text.slice(0, 256).toLowerCase().replace(/\+/g, " plus ")
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** Resolve a URL slug back to its catalog entry (key/label/name). */
export function entryBySlug(entries, slug) {
    const wanted = catalogSlug(slug);
    if (!wanted || !Array.isArray(entries)) return null;
    return entries.slice(0, 2000).find((e) => isRecord(e)
        && ["key", "label", "label_ar", "name"].some((k) => {
            const v = field(e, k);
            return v != null && catalogSlug(v) === wanted;
        })) || null;
}

export function fillTemplate(template, values) {
    if (typeof template !== "string") return "";
    return template.slice(0, 8192).replace(/\{(\w+)\}/g, (m, key) => {
        const value = isRecord(values) ? field(values, key) : null;
        return typeof value === "string" && value !== ""
            ? value.slice(0, 512)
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
    const gate = field(data, "gate");
    if (!isRecord(gate) || typeof field(gate, "indexable") !== "boolean") {
        return null;
    }
    const canonicalPath = pathFromUrl(field(data, "canonical_path"));
    const count = cleanCount(field(data, "count"));
    if (!canonicalPath || count == null) return null;
    const rawAlternates = field(data, "alternates");
    const alternates = (Array.isArray(rawAlternates) ? rawAlternates : [])
        .slice(0, 64)
        .map((alt) => ({
            lang: shortString(field(alt, "hreflang"), 35)
                || shortString(field(alt, "lang"), 35),
            path: pathFromUrl(field(alt, "url") || field(alt, "path") || ""),
        }))
        .filter((alt) => alt.lang && alt.path);
    return {
        type: shortString(field(data, "type")),
        countryCode: shortString(field(data, "country_code"), 8),
        cityId: shortString(field(data, "city_id"), 128)
            || (typeof field(data, "city_id") === "number"
                && Number.isFinite(field(data, "city_id"))
                ? field(data, "city_id") : null),
        category: shortString(field(data, "category")) || null,
        canonicalPath,
        count,
        distinctSellers: cleanCount(field(data, "distinct_sellers")),
        pricedCount: cleanCount(field(data, "priced_count")) ?? 0,
        sampleSize: cleanCount(field(data, "sample_n")) ?? 0,
        sampleTruncated: field(data, "sample_truncated") === true,
        priceMin: cleanPrice(field(data, "price_min")),
        priceMedian: cleanPrice(field(data, "price_median")),
        priceMax: cleanPrice(field(data, "price_max")),
        statsKind: shortString(field(data, "stats_kind")) || null,
        statsPeriod: shortString(field(data, "stats_period")) || null,
        currency: shortString(field(data, "currency"), 16) || null,
        updatedAt: shortString(field(data, "updated_at")) || null,
        capsuleTextAr: cleanString(field(data, "capsule_text_ar"), 4096),
        facets: (Array.isArray(field(data, "facets"))
            ? field(data, "facets").slice(0, 64) : []).filter(isRecord),
        gate: {
            state: ["empty", "thin", "indexable"]
                    .includes(codeOf(field(gate, "state")))
                ? codeOf(field(gate, "state"))
                : (field(gate, "indexable") ? "indexable" : "thin"),
            indexable: field(gate, "indexable"),
            threshold: cleanCount(field(gate, "threshold")),
            minSellers: cleanCount(field(gate, "min_sellers")),
            reasons: (Array.isArray(field(gate, "reasons"))
                ? field(gate, "reasons").slice(0, 32) : [])
                .filter((r) => typeof r === "string" && r.length <= 128),
        },
        labels: cleanLabels(field(data, "labels")),
        availableLanguages: Array.isArray(field(data, "available_languages"))
            ? field(data, "available_languages").slice(0, 64)
                .map((lang) => shortString(lang, 35)).filter(Boolean)
            : alternates.map((a) => a.lang),
        alternates,
        siblings: {
            cities: siblingLinks(field(field(data, "siblings"), "cities")),
            models: siblingLinks(field(field(data, "siblings"), "models")),
            categories: siblingLinks(
                field(field(data, "siblings"), "categories")),
            sectors: siblingLinks(field(field(data, "siblings"), "sectors")),
        },
    };
}

const cleanPrice = (value) => {
    const num = cleanDecimal(value);
    return num != null && num >= 0 ? num : null;
};

function cleanLabels(labels) {
    if (!isRecord(labels)) return {};
    const out = {};
    let keys = [];
    try {
        keys = Object.keys(labels).slice(0, 64);
    } catch (_) {
        return {};
    }
    for (const key of keys) {
        if (key.length > 128) continue;
        const value = field(labels, key);
        if (typeof value === "string") out[key] = value.slice(0, 512);
    }
    return out;
}

function siblingLinks(rows) {
    return (Array.isArray(rows) ? rows.slice(0, 64) : [])
        .map((row) => ({
            label: cleanString(field(row, "label"), 256),
            // path is untrusted too: javascript:/protocol-relative
            // values must never become a rendered href.
            href: pathFromUrl(field(row, "path"))
                || pathFromUrl(field(row, "url")),
        }))
        .filter((row) => row.label && row.href);
}

/** Site-relative path (+query) from an absolute or relative URL. */
export function pathFromUrl(url) {
    if (typeof url !== "string" || !url || url.length > 2048) return "";
    // Control characters / backslashes are how browsers get talked
    // into re-reading a "local" href as protocol-relative.
    if (/[\u0000-\u001f\u007f\\]/.test(url)) return "";
    const trimmed = url.trim();
    if (!trimmed) return "";
    // Site-relative only: "//host" and "/\\host" are protocol-
    // relative open redirects, not local paths.
    if (trimmed.startsWith("/")) {
        return trimmed.startsWith("//") ? "" : trimmed;
    }
    try {
        const parsed = new URL(trimmed);
        if (!["http:", "https:"].includes(parsed.protocol)) return "";
        return `${parsed.pathname}${parsed.search}`;
    } catch {
        return "";
    }
}
