// The static shell (public/index.html) carries home-page meta so
// no-JS scrapers and social unfurlers see a title/description/OG card.
// Once the SPA boots, react-helmet-async owns per-page tags — but it
// only removes tags it created (data-rh), so the static canonical /
// description / og:* / twitter:* / robots would otherwise coexist
// with the Helmet ones. Two conflicting canonicals make Google ignore
// both, and a static robots=index next to a Helmet noindex is
// resolved to the most restrictive only by luck. Strip the static
// per-page tags at boot; every public route renders PageSEO /
// ListingSEO and every private route renders NoIndexSEO, so nothing
// is left without the tags it should have. Organization/WebSite
// JSON-LD stays: listing schema references it by @id.
const STATIC_SELECTORS = [
    'link[rel="canonical"]:not([data-rh])',
    'meta[name="title"]:not([data-rh])',
    'meta[name="description"]:not([data-rh])',
    'meta[name="keywords"]:not([data-rh])',
    'meta[name="robots"]:not([data-rh])',
    'meta[name="googlebot"]:not([data-rh])',
    'meta[property^="og:"]:not([data-rh])',
    'meta[name^="twitter:"]:not([data-rh])',
];

export function stripStaticPageMeta(doc) {
    const d = doc || (typeof document !== "undefined" ? document : null);
    if (!d || typeof d.querySelectorAll !== "function") return 0;
    let removed = 0;
    for (const selector of STATIC_SELECTORS) {
        try {
            d.querySelectorAll(selector).forEach((el) => { el.remove(); removed += 1; });
        } catch (_) { /* a bad selector must never block boot */ }
    }
    return removed;
}
