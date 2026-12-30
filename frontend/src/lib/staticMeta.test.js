import { stripStaticPageMeta } from "./staticMeta";

function seedHead() {
    document.head.innerHTML = [
        '<link rel="canonical" href="https://www.shaary.net/">',
        '<meta name="title" content="home">',
        '<meta name="description" content="home desc">',
        '<meta name="keywords" content="a,b">',
        '<meta name="robots" content="index, follow">',
        '<meta name="googlebot" content="index, follow">',
        '<meta property="og:title" content="home">',
        '<meta property="og:url" content="https://www.shaary.net/">',
        '<meta name="twitter:card" content="summary_large_image">',
        '<meta name="theme-color" content="var(--primary)">',
        '<link rel="manifest" href="/manifest.webmanifest">',
        '<script type="application/ld+json">{"@type":"Organization"}</script>',
        // Helmet-owned tags must survive.
        '<link data-rh="true" rel="canonical" href="https://www.shaary.net/eg/deals">',
        '<meta data-rh="true" name="robots" content="noindex, follow">',
    ].join("");
}

test("strips static per-page meta, keeps shell + helmet tags", () => {
    seedHead();
    const removed = stripStaticPageMeta(document);
    expect(removed).toBe(9);
    const canonicals = document.querySelectorAll('link[rel="canonical"]');
    expect(canonicals).toHaveLength(1);
    expect(canonicals[0].getAttribute("href")).toBe("https://www.shaary.net/eg/deals");
    expect(document.querySelector('meta[name="description"]')).toBeNull();
    expect(document.querySelector('meta[property="og:title"]')).toBeNull();
    expect(document.querySelector('meta[name="twitter:card"]')).toBeNull();
    const robots = document.querySelectorAll('meta[name="robots"]');
    expect(robots).toHaveLength(1);
    expect(robots[0].getAttribute("content")).toBe("noindex, follow");
    expect(document.querySelector('meta[name="theme-color"]')).not.toBeNull();
    expect(document.querySelector('link[rel="manifest"]')).not.toBeNull();
    expect(document.querySelector('script[type="application/ld+json"]')).not.toBeNull();
});

test("idempotent and safe without a document", () => {
    seedHead();
    stripStaticPageMeta(document);
    expect(stripStaticPageMeta(document)).toBe(0);
    expect(stripStaticPageMeta(null)).toBe(0);
    expect(stripStaticPageMeta({})).toBe(0);
});
