import { Helmet } from "react-helmet-async";

import { SITE_URL as SITE } from "@/lib/siteConfig"; // single domain plug-in (REACT_APP_SITE_URL)
import { currencyCodeFor, currencyLabelFor } from "../lib/currency";
export { NoIndexSEO } from "./NoIndexSEO"; // split out: App.js entry must not pull ListingSEO/PageSEO
const BRAND = "شاري"; // i18n-data: brand name in SEO metadata
const LANG_LOCALE = { ar: "ar_SA", en: "en_US", hi: "hi_IN", ur: "ur_PK", bn: "bn_BD", fr: "fr_FR" };
const SUPPORTED_COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];

const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
};
const textVal = (v) => {
    const s = v == null ? "" : String(v).trim();
    return s && !["other", "unknown"].includes(s.toLowerCase()) ? s : null;
};
// Listing fields are seller-controlled: a title containing "</script>"
// must never break out of the JSON-LD block when Helmet renders to a
// string (SSR/prerender), and U+2028/U+2029 stay escaped for parsers.
const jsonLdText = (v) => JSON.stringify(v)
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
// Only http(s)/site-relative image URLs may reach og:image/schema;
// javascript:/data:/protocol-relative values degrade to the fallback.
const safeImageUrl = (v) => {
    if (typeof v !== "string") return null;
    const s = v.trim().slice(0, 2048);
    if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
    if (/^\/(?!\/)[^\s"'<>]*$/.test(s)) return `${SITE}${s}`;
    return null;
};
const safeImages = (v) => (Array.isArray(v)
    ? [...new Set(v.map(safeImageUrl).filter(Boolean))].slice(0, 10) : []);
const safeLangs = (v) => (Array.isArray(v)
    ? [...new Set(v.filter((l) => typeof l === "string"
        && Object.hasOwn(LANG_LOCALE, l)))] : []);
const safeCoord = (v, min, max) => {
    const n = typeof v === "number" || (typeof v === "string" && v.trim())
        ? Number(v) : NaN;
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
const isoDate = (v) => {
    if (typeof v !== "string" && typeof v !== "number") return null;
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
};
// PageSEO paths are internal: absolute/protocol-relative/backslash
// values would hijack the canonical to another origin.
const safePath = (v) => (typeof v === "string"
    && /^\/(?!\/)[^\s\\"'<>]*$/.test(v.trim()) ? v.trim().slice(0, 512) : "/");

// Mirrors backend/seo_surfaces.py typed builders (jobs/cars/realestate);
// fields are emitted only when the listing actually carries them — no
// invented salary, brand, employer, or specs.
const EMPLOYMENT_TYPES = {
    full_time: "FULL_TIME", part_time: "PART_TIME", contract: "CONTRACTOR",
    temporary: "TEMPORARY", internship: "INTERN", freelance: "CONTRACTOR",
    seasonal: "TEMPORARY", volunteer: "VOLUNTEER",
    "دوام كامل": "FULL_TIME", "دوام جزئي": "PART_TIME", "عقد": "CONTRACTOR", // i18n-data: legacy stored values
    "مؤقت": "TEMPORARY", "تدريب": "INTERN", "عمل حر / فريلانس": "CONTRACTOR", // i18n-data: legacy stored values
    "موسمي": "TEMPORARY", "تطوع": "VOLUNTEER", // i18n-data: legacy stored values
};
const SALARY_UNITS = {
    monthly: "MONTH", annual: "YEAR", weekly: "WEEK", daily: "DAY", hourly: "HOUR",
    "شهري": "MONTH", "سنوي": "YEAR", "أسبوعي": "WEEK", "يومي": "DAY", "بالساعة": "HOUR", // i18n-data: legacy stored values
};

/**
 * Dynamic SEO meta tags + typed JSON-LD for listing detail pages.
 * Crawlers (Google, Bing) and AI agents read these to understand the page.
 * Open Graph + Twitter cards for rich social sharing.
 */
export function ListingSEO({ listing, language = "ar" }) {
    if (!listing || typeof listing !== "object" || Array.isArray(listing)) return null;
    const rawRef = typeof listing.slug === "string" && listing.slug.trim()
        ? listing.slug.trim() : listing.id;
    if (rawRef == null || String(rawRef).trim() === "") return null;
    // Slug is seller-influenced: encode so ?/#/../ cannot rewrite the
    // canonical path or inject query params.
    const ref = encodeURIComponent(String(rawRef).trim().slice(0, 200));
    const baseUrl = `${SITE}/listing/${ref}`;
    const effectiveLanguage = safeLangs([listing.seo_content_language])[0] || "ar";
    const url = effectiveLanguage === "ar" ? baseUrl : `${baseUrl}?lang=${effectiveLanguage}`;
    // Honest price (Phase 4): a salary/rate/starting-bid/on-request price
    // is never advertised as a sale price in title or schema.
    const cf = listing.custom_fields && typeof listing.custom_fields === "object"
        && !Array.isArray(listing.custom_fields) ? listing.custom_fields : {};
    const priceMode = cf.price_mode || null;
    const category = String(listing.category || "").toLowerCase();
    const isJobOrService = category === "jobs" || category === "services";
    const isAuction = category === "auctions" || listing.listing_format === "auction"
        || cf.is_auction === true || cf.is_auction === "yes";
    const salePrice = !isJobOrService && !isAuction && priceMode !== "on_request"
        && listing.status === "active" && Number(listing.price) > 0
        ? Number(listing.price) : null;
    const listingTitle = textVal(listing.title) || BRAND;
    const cityLabel = textVal(listing.city) || "";
    const title = `${listingTitle} ${salePrice ? `بسعر ${salePrice.toLocaleString("en-US")} ${currencyLabelFor(listing)}`.trimEnd() : ""} | ${cityLabel} - ${BRAND}`.slice(0, 200); // i18n-data: SEO title template
    const description = (textVal(listing.description) || listingTitle).slice(0, 300);
    const images = safeImages(listing.images);
    const hasOwnImage = images.length > 0;
    const image = images[0] || `${SITE}/og-image.png`;
    const categoryLabel = listing.category_name || listing.category_label
        || listing.categoryLabel || listing.category || null;
    const keywords = [...new Set([listingTitle, textVal(categoryLabel), cityLabel])].filter(Boolean).join(", ");
    const availableLanguages = safeLangs(listing.seo_available_languages).length
        ? safeLangs(listing.seo_available_languages)
        : ["ar"];

    // Lifecycle: anything not live (sold/expired/ended/paused/pending,
    // past expiry, or a time-ended auction still status=active) stays
    // reachable for humans but leaves the index; any Offer flips to
    // SoldOut/OutOfStock (backend parity).
    const expiryRaw = listing.expires_at || listing.expiry_date || listing.valid_until || null;
    const expiryMs = expiryRaw ? Date.parse(expiryRaw) : NaN;
    const auctionEndRaw = isAuction
        ? (listing.auction_end_at || cf.auction_end_at || cf.end_time || cf.end_date || null)
        : null;
    const auctionEndMs = auctionEndRaw ? Date.parse(auctionEndRaw) : NaN;
    const ended = ["sold", "expired", "ended"].includes(listing.status)
        || (Number.isFinite(expiryMs) && expiryMs <= Date.now())
        || (Number.isFinite(auctionEndMs) && auctionEndMs <= Date.now());
    const unavailable = ended || listing.status !== "active";

    const buildOffer = () => {
        if (isJobOrService || isAuction) return null;
        if (unavailable && !ended) return null; // paused/pending: no Offer
        const offerPrice = salePrice
            || (ended && priceMode !== "on_request" && Number(listing.price) > 0
                ? Number(listing.price) : null);
        if (!(offerPrice || priceMode === "free")) {
            // Ended on-request/legacy-no-price: availability-only Offer,
            // never an invented price (backend apply_ended_schema parity).
            return ended ? {
                "@type": "Offer", "url": url,
                "availability": listing.status === "sold"
                    ? "https://schema.org/SoldOut"
                    : "https://schema.org/OutOfStock",
            } : null;
        }
        const condition = cf.condition || "";
        return {
            "@type": "Offer",
            "url": url,
            ...(currencyCodeFor(listing) ? { "priceCurrency": currencyCodeFor(listing) } : {}),
            "price": priceMode === "free" ? 0 : offerPrice,
            "availability": ended
                ? (listing.status === "sold" ? "https://schema.org/SoldOut" : "https://schema.org/OutOfStock")
                : "https://schema.org/InStock",
            ...(condition ? { "itemCondition": String(condition).toLowerCase() === "new" || String(condition).startsWith("جديد") ? "https://schema.org/NewCondition" : "https://schema.org/UsedCondition" } : {}), // i18n-data: legacy stored condition value
            ...(textVal(listing.seller?.name) ? { seller: { "@type": "Person", name: textVal(listing.seller.name).slice(0, 120) } } : {}),
            ...(cityLabel ? { areaServed: { "@type": "Place", name: cityLabel } } : {}),
        };
    };

    const country = String(listing.country_code || "").toUpperCase();
    const address = () => {
        if (!cityLabel && !SUPPORTED_COUNTRIES.includes(country)) return null;
        return {
            "@type": "PostalAddress",
            ...(cityLabel ? { addressLocality: cityLabel } : {}),
            ...(textVal(listing.district) ? { addressRegion: textVal(listing.district).slice(0, 120) } : {}),
            ...(SUPPORTED_COUNTRIES.includes(country) ? { addressCountry: country } : {}),
        };
    };

    let schema;
    if (category === "jobs") {
        schema = {
            "@context": "https://schema.org",
            "@type": "JobPosting",
            "@id": `${url}#job`,
            "title": textVal(cf.job_title) || listingTitle,
            "description": description,
            "url": url,
            "mainEntityOfPage": { "@type": "WebPage", "@id": url },
            "inLanguage": effectiveLanguage,
        };
        const employer = textVal(cf.company_name) || textVal(listing.seller?.name);
        if (employer) schema.hiringOrganization = { "@type": "Organization", name: employer };
        if (isoDate(listing.created_at)) schema.datePosted = isoDate(listing.created_at);
        if (ended) {
            // Never advertise a future application deadline for an
            // ended job: clamp to the real end stamp, else omit.
            const endStamp = listing.ended_at || listing.sold_at || listing.expires_at;
            const endMs = endStamp ? Date.parse(endStamp) : NaN;
            if (Number.isFinite(endMs) && endMs <= Date.now()) {
                schema.validThrough = new Date(endMs).toISOString();
            }
        } else {
            const validThrough = isoDate(cf.application_deadline) || isoDate(listing.expires_at);
            if (validThrough) schema.validThrough = validThrough;
        }
        const employmentKey = String(cf.employment_type || "").trim();
        const employment = Object.hasOwn(EMPLOYMENT_TYPES, employmentKey)
            ? EMPLOYMENT_TYPES[employmentKey] : null;
        if (employment) schema.employmentType = employment;
        if (String(cf.workplace_type || "") === "remote") {
            schema.jobLocationType = "TELECOMMUTE";
            if (SUPPORTED_COUNTRIES.includes(country)) {
                schema.applicantLocationRequirements = { "@type": "Country", name: country };
            }
        }
        const addr = address();
        if (addr) schema.jobLocation = { "@type": "Place", address: addr };
        const salaryMin = num(cf.salary_min);
        const salaryMax = num(cf.salary_max);
        if (salaryMin || salaryMax) {
            const unitKey = String(cf.salary_period || "monthly");
            const value = { "@type": "QuantitativeValue", unitText: Object.hasOwn(SALARY_UNITS, unitKey) ? SALARY_UNITS[unitKey] : "MONTH" };
            if (salaryMin && salaryMax && salaryMin !== salaryMax) {
                // Inverted stored ranges must not emit min > max.
                value.minValue = Math.min(salaryMin, salaryMax);
                value.maxValue = Math.max(salaryMin, salaryMax);
            } else {
                value.value = salaryMax || salaryMin;
            }
            schema.baseSalary = {
                "@type": "MonetaryAmount",
                ...(currencyCodeFor({ currency: cf.salary_currency, currency_code: listing.currency_code, country_code: listing.country_code }) ? { currency: currencyCodeFor({ currency: cf.salary_currency, currency_code: listing.currency_code, country_code: listing.country_code }) } : {}),
                value,
            };
        }
        const vacancies = num(cf.vacancies);
        if (vacancies) schema.totalJobOpenings = Math.trunc(vacancies);
    } else if (category === "cars") {
        schema = {
            "@context": "https://schema.org",
            "@type": "Vehicle",
            "@id": `${url}#vehicle`,
            "name": listingTitle,
            "description": description,
            "url": url,
            "mainEntityOfPage": { "@type": "WebPage", "@id": url },
            "inLanguage": effectiveLanguage,
        };
        const brand = textVal(cf.brand) || textVal(cf.make);
        if (brand) schema.brand = { "@type": "Brand", name: brand };
        const model = textVal(cf.model);
        if (model) schema.model = model;
        const year = num(cf.year);
        if (year && year >= 1900 && year <= 2100) {
            schema.vehicleModelDate = String(Math.trunc(year));
            schema.modelDate = String(Math.trunc(year));
        }
        const km = num(cf.kilometers);
        if (km) schema.mileageFromOdometer = { "@type": "QuantitativeValue", value: km, unitCode: "KMT" };
        if (textVal(cf.fuel)) schema.fuelType = textVal(cf.fuel);
        if (textVal(cf.transmission)) schema.vehicleTransmission = textVal(cf.transmission);
        // vehicleIdentificationNumber never emitted: stored cf.vin
        // is masked (false structured data); legacy full values
        // must not leak (batch4 re-review).
        const offer = buildOffer();
        if (offer) schema.offers = offer;
    } else if (category === "realestate") {
        const about = { "@type": "Accommodation" };
        const rooms = num(cf.rooms);
        if (rooms) about.numberOfRooms = Math.trunc(rooms);
        const bathrooms = num(cf.bathrooms);
        if (bathrooms) about.numberOfBathroomsTotal = Math.trunc(bathrooms);
        const area = num(cf.area_m2);
        if (area) about.floorSize = { "@type": "QuantitativeValue", value: area, unitCode: "MTK" };
        const addr = address();
        if (addr) about.address = addr;
        const lat = safeCoord(listing.lat, -90, 90);
        const lng = safeCoord(listing.lng, -180, 180);
        if (lat != null && lng != null && !(lat === 0 && lng === 0)) {
            about.geo = { "@type": "GeoCoordinates", latitude: lat, longitude: lng };
        }
        schema = {
            "@context": "https://schema.org",
            "@type": "RealEstateListing",
            "@id": `${url}#realestate`,
            "name": listingTitle,
            "description": description,
            "url": url,
            "mainEntityOfPage": { "@type": "WebPage", "@id": url },
            "inLanguage": effectiveLanguage,
            "about": about,
        };
        if (isoDate(listing.created_at)) schema.datePosted = isoDate(listing.created_at);
        const offer = buildOffer();
        if (offer) schema.offers = offer;
    } else {
        schema = {
            "@context": "https://schema.org",
            "@id": `${url}#product`,
            "@type": "Product",
            "name": listingTitle,
            "description": description,
            "url": url,
            "mainEntityOfPage": { "@type": "WebPage", "@id": url },
            "sku": listing.id,
            "inLanguage": effectiveLanguage,
        };
        if (textVal(cf.brand)) schema.brand = { "@type": "Brand", name: textVal(cf.brand) };
        const offer = buildOffer();
        if (offer) schema.offers = offer;
    }
    schema.isPartOf = { "@id": `${SITE}/#website` };
    schema.publisher = { "@id": `${SITE}/#organization` };
    if (images.length) schema.image = images;
    if (textVal(categoryLabel)) schema.category = textVal(categoryLabel).slice(0, 120);

    const categoryItem = listing.category
        ? `${SITE}/category/${encodeURIComponent(listing.category)}${listing.country_code ? `?country_code=${encodeURIComponent(listing.country_code)}` : ""}`
        : null;
    const breadcrumbSchema = {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            { "@type": "ListItem", position: 1, name: BRAND, item: `${SITE}/` },
            ...(categoryItem ? [{ "@type": "ListItem", position: 2, name: textVal(categoryLabel) || category, item: categoryItem }] : []),
            { "@type": "ListItem", position: categoryItem ? 3 : 2, name: listingTitle, item: url },
        ],
    };

    return (
        <Helmet>
            <title>{title}</title>
            <meta name="title" content={title} />
            <meta name="description" content={description} />
            <meta name="keywords" content={keywords} />
            <meta name="robots" content={unavailable ? "noindex, follow" : "index, follow, max-image-preview:large, max-snippet:-1"} />
            <link rel="canonical" href={url} />

            {/* hreflang alternates — tells Google which URL serves which language */}
            {availableLanguages.map((lng) => (
                <link key={lng} rel="alternate" hrefLang={lng} href={lng === "ar" ? baseUrl : `${baseUrl}?lang=${lng}`} />
            ))}
            <link rel="alternate" hrefLang="x-default" href={baseUrl} />

            <meta property="og:type" content={schema["@type"] === "Product" ? "product" : "website"} />
            <meta property="og:url" content={url} />
            <meta property="og:title" content={title} />
            <meta property="og:description" content={description} />
            <meta property="og:image" content={image} />
            {/* Dimensions are claimed only for our own fallback og-image
                (512x512 on disk); user images have unknown dimensions. */}
            {!hasOwnImage && <meta property="og:image:width" content="512" />}
            {!hasOwnImage && <meta property="og:image:height" content="512" />}
            <meta property="og:site_name" content={BRAND} />
            <meta property="og:locale" content={LANG_LOCALE[effectiveLanguage] || "ar_SA"} />
            {availableLanguages.filter(l => l !== effectiveLanguage).map((lng) => (
                <meta key={`alt-${lng}`} property="og:locale:alternate" content={LANG_LOCALE[lng]} />
            ))}

            <meta name="twitter:card" content="summary_large_image" />
            <meta name="twitter:title" content={title} />
            <meta name="twitter:description" content={description} />
            <meta name="twitter:image" content={image} />

            {/* Typed + breadcrumb JSON-LD mirrors visible facts; it does not guarantee ranking or AI inclusion. */}
            <script type="application/ld+json">{jsonLdText([schema, breadcrumbSchema])}</script>
        </Helmet>
    );
}

/**
 * Generic SEO for static pages (Home, Category, About, etc.).
 * `alternates`: optional [{ lang, path }] hreflang set; `noindex` for
 * private/search surfaces that still want a title/canonical.
 */
export function PageSEO({ title, description, keywords, path, image, noindex = false, lang = "ar", alternates, jsonLd }) {
    const url = `${SITE}${safePath(path)}`;
    const safeTitle = textVal(title);
    const safeDescription = textVal(description);
    const safeKeywords = textVal(keywords);
    const safeImage = safeImageUrl(image) || `${SITE}/og-image.png`;
    const safeAlternates = (Array.isArray(alternates) ? alternates : [])
        .filter((alt) => alt && typeof alt === "object"
            // BCP47 with region (ar-SA, ar-EG...) for per-country homes:
            // hreflang is language+region, not bare language only.
            && (alt.lang === "x-default"
                || (typeof alt.lang === "string"
                    && /^(ar|en|hi|ur|bn|fr)(-[A-Z]{2})?$/.test(alt.lang)))
            && (safePath(alt.path) !== "/" || alt.lang === "x-default"))
        .slice(0, 12);
    const fullTitle = safeTitle ? `${safeTitle.slice(0, 180)} | ${BRAND}` : `${BRAND} | بيع، اشترِ، استأجر، وظّف`; // i18n-data: SEO title template
    return (
        <Helmet>
            <title>{fullTitle}</title>
            <meta name="title" content={fullTitle} />
            {safeDescription && <meta name="description" content={safeDescription.slice(0, 300)} />}
            {safeKeywords && <meta name="keywords" content={safeKeywords.slice(0, 300)} />}
            <meta name="robots" content={noindex ? "noindex, follow" : "index, follow, max-image-preview:large, max-snippet:-1"} />
            <link rel="canonical" href={url} />
            {safeAlternates.map((alt) => (
                <link key={alt.lang} rel="alternate" hrefLang={alt.lang} href={`${SITE}${safePath(alt.path)}`} />
            ))}
            {safeAlternates.length > 0
                && !safeAlternates.some((alt) => alt.lang === "x-default") && (
                <link rel="alternate" hrefLang="x-default" href={url} />
            )}
            <meta property="og:type" content="website" />
            <meta property="og:url" content={url} />
            <meta property="og:title" content={fullTitle} />
            {safeDescription && <meta property="og:description" content={safeDescription.slice(0, 300)} />}
            <meta property="og:image" content={safeImage} />
            <meta property="og:image:alt" content={fullTitle} />
            <meta property="og:site_name" content={BRAND} />
            <meta property="og:locale" content={LANG_LOCALE[lang] || "ar_SA"} />
            <meta name="twitter:card" content="summary_large_image" />
            <meta name="twitter:title" content={fullTitle} />
            {safeDescription && <meta name="twitter:description" content={safeDescription.slice(0, 300)} />}
            <meta name="twitter:image" content={safeImage} />
            <meta name="twitter:image:alt" content={fullTitle} />
            {jsonLd && typeof jsonLd === "object" && <script type="application/ld+json">{jsonLdText(jsonLd)}</script>}
        </Helmet>
    );
}
