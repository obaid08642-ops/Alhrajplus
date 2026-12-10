import { Helmet } from "react-helmet-async";

/**
 * Dynamic SEO meta tags + JSON-LD Product schema for listing detail pages.
 * Crawlers (Google, Bing) and AI agents (ChatGPT, Perplexity, Claude) read these
 * to understand the page content. Open Graph + Twitter cards for rich social sharing.
 */
export function ListingSEO({ listing, language = "ar" }) {
    if (!listing) return null;
    const SITE = "https://www.alhraj.online";
    // Prefer SEO-friendly slug; fall back to id for older listings.
    const ref = listing.slug || listing.id;
    const baseUrl = `${SITE}/listing/${ref}`;
    const effectiveLanguage = listing.seo_content_language || "ar";
    const url = effectiveLanguage === "ar" ? baseUrl : `${baseUrl}?lang=${effectiveLanguage}`;
    // Honest price (Phase 4): a salary/rate/starting-bid/on-request price
    // is never advertised as a sale price in title or schema.
    const cf = listing.custom_fields || {};
    const priceMode = cf.price_mode || null;
    const isJobOrService = listing.category === "jobs" || listing.category === "services";
    const isAuction = listing.category === "auctions" || listing.listing_format === "auction"
        || cf.is_auction === true || cf.is_auction === "yes";
    const salePrice = !isJobOrService && !isAuction && priceMode !== "on_request"
        && Number(listing.price) > 0 ? Number(listing.price) : null;
    const title = `${listing.title} ${salePrice ? `بسعر ${salePrice.toLocaleString("en-US")} ${listing.currency || "ر.س"}` : ""} | ${listing.city || ""} - الحراج بلس`.slice(0, 200); // i18n-data: SEO title template
    const description = (listing.description || listing.title).slice(0, 300);
    const image = listing.images?.[0] || `${SITE}/og-image.png`;
    const tokens = (listing.title + " " + (listing.description || "")).split(/\s+/).filter(w => w.length > 2).slice(0, 30);
    const keywords = [...new Set([listing.title, listing.category, listing.city, ...tokens, "حراج", "بيع", "شراء"])].filter(Boolean).join(", ");
    const availableLanguages = Array.isArray(listing.seo_available_languages) && listing.seo_available_languages.length
        ? listing.seo_available_languages
        : ["ar"];
    const LANG_LOCALE = { ar: "ar_SA", en: "en_US", hi: "hi_IN", ur: "ur_PK", bn: "bn_BD", fr: "fr_FR" };

    // Schema.org Product JSON-LD. It mirrors published facts only; no fallback
    // brand, zero-price offer, expiry date, rating, or seller identity is invented.
    const schema = {
        "@context": "https://schema.org",
        "@id": `${url}#product`,
        "@type": "Product",
        "name": listing.title,
        "description": description,
        "image": listing.images || [image],
        "url": url,
        "mainEntityOfPage": { "@type": "WebPage", "@id": url },
        "sku": listing.id,
        "inLanguage": effectiveLanguage,
        "category": listing.category,
    };
    if (listing.custom_fields?.brand) schema.brand = { "@type": "Brand", name: listing.custom_fields.brand };
    const breadcrumbSchema = {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            { "@type": "ListItem", position: 1, name: "الحراج بلس", item: `${SITE}/` },
            ...(listing.category ? [{ "@type": "ListItem", position: 2, name: listing.category, item: `${SITE}/category/${encodeURIComponent(listing.category)}` }] : []),
            { "@type": "ListItem", position: listing.category ? 3 : 2, name: listing.title, item: url },
        ],
    };
    if ((salePrice || priceMode === "free") && listing.status === "active" && !isJobOrService) {
        const condition = listing.custom_fields?.condition || "";
        schema.offers = {
            "@type": "Offer",
            "url": url,
            "priceCurrency": listing.currency_code || "SAR",
            "price": priceMode === "free" ? 0 : salePrice,
            "availability": "https://schema.org/InStock",
            ...(condition ? { "itemCondition": String(condition).toLowerCase() === "new" || String(condition).startsWith("جديد") ? "https://schema.org/NewCondition" : "https://schema.org/UsedCondition" } : {}),
            ...(listing.seller?.name ? { seller: { "@type": "Person", name: listing.seller.name } } : {}),
            ...(listing.city ? { areaServed: { "@type": "Place", name: listing.city } } : {}),
        };
    }

    return (
        <Helmet>
            <title>{title}</title>
            <meta name="title" content={title} />
            <meta name="description" content={description} />
            <meta name="keywords" content={keywords} />
            <link rel="canonical" href={url} />

            {/* hreflang alternates — tells Google which URL serves which language */}
            {availableLanguages.map((lng) => (
                <link key={lng} rel="alternate" hrefLang={lng} href={lng === "ar" ? baseUrl : `${baseUrl}?lang=${lng}`} />
            ))}
            <link rel="alternate" hrefLang="x-default" href={baseUrl} />

            {/* The verified HTTPS URL is the deep link. Store-specific metadata is
                added only once actual App Store identifiers are provisioned. */}
            <link rel="alternate" href={baseUrl} />

            <meta property="og:type" content="product" />
            <meta property="og:url" content={url} />
            <meta property="og:title" content={title} />
            <meta property="og:description" content={description} />
            <meta property="og:image" content={image} />
            <meta property="og:image:width" content="1200" />
            <meta property="og:image:height" content="630" />
            <meta property="og:site_name" content="الحراج بلس" />
            <meta property="og:locale" content={LANG_LOCALE[effectiveLanguage] || "ar_SA"} />
            {availableLanguages.filter(l => l !== effectiveLanguage).map((lng) => (
                <meta key={`alt-${lng}`} property="og:locale:alternate" content={LANG_LOCALE[lng]} />
            ))}

            <meta name="twitter:card" content="summary_large_image" />
            <meta name="twitter:title" content={title} />
            <meta name="twitter:description" content={description} />
            <meta name="twitter:image" content={image} />

            {/* Product + breadcrumb JSON-LD mirrors visible facts for eligible rich results; it does not guarantee ranking or AI inclusion. */}
            <script type="application/ld+json">{JSON.stringify([schema, breadcrumbSchema])}</script>
        </Helmet>
    );
}

/**
 * Generic SEO for static pages (Home, Category, About, etc.)
 */
export function PageSEO({ title, description, keywords, path, image }) {
    const SITE = "https://www.alhraj.online";
    const url = `${SITE}${path || "/"}`;
    const fullTitle = title ? `${title} | الحراج بلس` : "الحراج بلس | بيع، اشترِ، استأجر، وظّف";
    return (
        <Helmet>
            <title>{fullTitle}</title>
            <meta name="title" content={fullTitle} />
            {description && <meta name="description" content={description} />}
            {keywords && <meta name="keywords" content={keywords} />}
            <link rel="canonical" href={url} />
            <meta property="og:type" content="website" />
            <meta property="og:url" content={url} />
            <meta property="og:title" content={fullTitle} />
            {description && <meta property="og:description" content={description} />}
            {image && <meta property="og:image" content={image} />}
            <meta property="og:locale" content="ar_SA" />
        </Helmet>
    );
}
