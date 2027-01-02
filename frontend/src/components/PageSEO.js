import { Helmet } from "react-helmet-async";

import { SITE_URL as SITE } from "@/lib/siteConfig"; // single domain plug-in (REACT_APP_SITE_URL)

// Split from SEO.js (post-762 speed audit): HomePage is eager, so its
// PageSEO import pulled all of SEO.js — including ListingSEO, which
// only lazy listing pages use — into the entry chunk and over the
// 205 KB gzip speed cap. PageSEO + the helpers ListingSEO shares live
// here; SEO.js re-exports PageSEO for the lazy pages and imports the
// helpers back, so no helper is duplicated.
export const SEO_BRAND = "شاري"; // i18n-data: brand name in SEO metadata
export const SEO_LANG_LOCALE = { ar: "ar_SA", en: "en_US", hi: "hi_IN", ur: "ur_PK", bn: "bn_BD", fr: "fr_FR" };

export const seoTextVal = (v) => {
    const s = v == null ? "" : String(v).trim();
    return s && !["other", "unknown"].includes(s.toLowerCase()) ? s : null;
};
// Listing fields are seller-controlled: a title containing "</script>"
// must never break out of the JSON-LD block when Helmet renders to a
// string (SSR/prerender), and U+2028/U+2029 stay escaped for parsers.
export const seoJsonLdText = (v) => JSON.stringify(v)
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
// Only http(s)/site-relative image URLs may reach og:image/schema;
// javascript:/data:/protocol-relative values degrade to the fallback.
export const seoSafeImageUrl = (v) => {
    if (typeof v !== "string") return null;
    const s = v.trim().slice(0, 2048);
    if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
    if (/^\/(?!\/)[^\s"'<>]*$/.test(s)) return `${SITE}${s}`;
    return null;
};
// PageSEO paths are internal: absolute/protocol-relative/backslash
// values would hijack the canonical to another origin.
const safePath = (v) => (typeof v === "string"
    && /^\/(?!\/)[^\s\\"'<>]*$/.test(v.trim()) ? v.trim().slice(0, 512) : "/");

export function PageSEO({ title, description, keywords, path, image, noindex = false, lang = "ar", alternates, jsonLd }) {
    const url = `${SITE}${safePath(path)}`;
    const safeTitle = seoTextVal(title);
    const safeDescription = seoTextVal(description);
    const safeKeywords = seoTextVal(keywords);
    const safeImage = seoSafeImageUrl(image) || `${SITE}/og-image.png`;
    const safeAlternates = (Array.isArray(alternates) ? alternates : [])
        .filter((alt) => alt && typeof alt === "object"
            // BCP47 with region (ar-SA, ar-EG...) for per-country homes:
            // hreflang is language+region, not bare language only.
            && (alt.lang === "x-default"
                || (typeof alt.lang === "string"
                    && /^(ar|en|hi|ur|bn|fr)(-[A-Z]{2})?$/.test(alt.lang)))
            && (safePath(alt.path) !== "/" || alt.lang === "x-default"))
        .slice(0, 12);
    const fullTitle = safeTitle ? `${safeTitle.slice(0, 180)} | ${SEO_BRAND}` : `${SEO_BRAND} | بيع، اشترِ، استأجر، وظّف`; // i18n-data: SEO title template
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
            <meta property="og:site_name" content={SEO_BRAND} />
            <meta property="og:locale" content={SEO_LANG_LOCALE[lang] || "ar_SA"} />
            <meta name="twitter:card" content="summary_large_image" />
            <meta name="twitter:title" content={fullTitle} />
            {safeDescription && <meta name="twitter:description" content={safeDescription.slice(0, 300)} />}
            <meta name="twitter:image" content={safeImage} />
            <meta name="twitter:image:alt" content={fullTitle} />
            {jsonLd && typeof jsonLd === "object" && <script type="application/ld+json">{seoJsonLdText(jsonLd)}</script>}
        </Helmet>
    );
}
