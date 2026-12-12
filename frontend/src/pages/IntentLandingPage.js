import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import api from "@/lib/api";
import ListingCard from "@/components/listings/ListingCard";
import { PageSEO } from "@/components/SEO";
import { useI18n } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { nodeLabel, selectionFromPath, selectionLeaf } from "@/lib/locationSelection";
import {
    factCapsule, landingGate, landingFromEndpoint, fillTemplate,
    catalogSlug, entryBySlug,
} from "@/lib/intentFacts";
import { LISTINGS_PAGE_LIMIT, listingPageState, nextListingPageParams, appendUniqueById } from "@/lib/cursorPaging";

/**
 * S3 intent landing pages (plan §5.9) — the human twin of the bot
 * landing surfaces: same URLs, same live facts, same quality gate,
 * so there is no cloaking gap between what crawlers index and what
 * people see.
 *
 * Routes (App.js):
 *   city             /city/:slug
 *   city-category    /city/:slug/:categoryKey        (slug = location node id)
 *   make-model       /model/:category/:brand/:model?country_code=CC
 *   city-make-model  /city/:slug/model/:category/:brand/:model
 *   jobs-segment     /jobs/:sector?country_code=CC    (sector = jobs subcategory)
 *   jobs-city        /city/:slug/jobs/:sector
 *
 * Gate verdict, fact capsule, canonical, hreflang alternates and
 * indexable sibling links come from GET /api/seo/landing — the same
 * query/capsule/gate the bot HTML uses (env-retuned thresholds
 * included). If that endpoint is unreachable the page falls back to
 * the local mirror in lib/intentFacts and stays noindex
 * (fail-closed: never indexable on a verdict the bot might reject).
 * The listing grid itself uses the existing listings API filters in
 * the endpoint-resolved country scope. Lazy-loaded from App.js:
 * nothing here ships in the entry bundle.
 */
const PAGE_SIZE = LISTINGS_PAGE_LIMIT; // backend hard-caps /listings at 20
const LINK_CAP = 60;
const enc = encodeURIComponent;
const humanize = (key) => String(key || "").replace(/[-_]+/g, " ").trim();
const entryLabel = (entry, fallbackKey) =>
    entry?.label || entry?.label_ar || entry?.name || humanize(fallbackKey);

export default function IntentLandingPage({ kind }) {
    const params = useParams();
    const { slug, brand, model, sector } = params;
    const rawCategory = params.categoryKey || (kind.startsWith("jobs") ? "jobs" : "");
    const categoryKey = rawCategory.toLowerCase();
    const [searchParams] = useSearchParams();
    // Country pinned by the URL (bot/sitemap links) wins over the
    // visitor's stored country, exactly like category hubs. A city
    // node's own country outranks both (isolation authority).
    const pinnedCountry = (searchParams.get("country_code") || "").toUpperCase();
    const { tr, pickName, lang } = useI18n();
    const { country } = useCountry();

    const [categories, setCategories] = useState([]);
    const [cityNode, setCityNode] = useState(null);
    const [cityCountry, setCityCountry] = useState("");
    const [brands, setBrands] = useState([]);
    const [models, setModels] = useState([]);
    const [siblingCities, setSiblingCities] = useState([]);
    const [listings, setListings] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [nextCursor, setNextCursor] = useState(null);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const feedGenRef = useRef(0);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [reloadTick, setReloadTick] = useState(0);
    // Landing endpoint state: null = loading, false = failed
    // (fail-closed fallback), object = normalized payload.
    const [landing, setLanding] = useState(null);

    const hasCity = ["city", "city-category", "city-make-model", "jobs-city"].includes(kind);
    const hasModel = kind === "make-model" || kind === "city-make-model";
    const isJobs = kind.startsWith("jobs");

    // Category names arrive dialect-scoped from the backend (EG/SA labels
    // differ); the H1 templates below are the local-intent phrasing.
    useEffect(() => {
        let cancelled = false;
        api.get("/meta/categories", { params: { lang } })
            .then(({ data }) => { if (!cancelled) setCategories(Array.isArray(data) ? data : []); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [lang, country]);

    useEffect(() => {
        if (!hasCity || !slug) return undefined;
        let cancelled = false;
        api.get(`/locations/path/${enc(String(slug).toLowerCase())}`, { params: { lang } })
            .then(({ data }) => {
                if (cancelled) return;
                const leaf = selectionLeaf(selectionFromPath(Array.isArray(data) ? data : []));
                setCityNode(leaf);
                setCityCountry(leaf?.country || "");
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [hasCity, slug, lang]);

    // The landing-data endpoint: gate/capsule/canonical/hreflang.
    useEffect(() => {
        let cancelled = false;
        setLanding(null);
        const p = { type: kind };
        if (hasCity && slug) p.city_id = String(slug).toLowerCase();
        if (categoryKey) p.category = categoryKey;
        if (hasModel) { p.brand = brand; p.model = model; }
        if (isJobs && sector) p.sector = sector;
        if (!hasCity && pinnedCountry) p.country_code = pinnedCountry;
        api.get("/seo/landing", { params: p })
            .then(({ data }) => {
                if (!cancelled) setLanding(landingFromEndpoint(data) || false);
            })
            .catch(() => { if (!cancelled) setLanding(false); });
        return () => { cancelled = true; };
    }, [kind, hasCity, slug, categoryKey, hasModel, brand, model,
        isJobs, sector, pinnedCountry, reloadTick]);

    const [catalogLoaded, setCatalogLoaded] = useState(false);
    useEffect(() => {
        if (!hasModel) return undefined;
        let cancelled = false;
        api.get(`/meta/catalog/${categoryKey}`, { params: { lang } })
            .then(({ data }) => { if (!cancelled) setBrands(data?.entries || []); })
            .catch(() => {})
            .finally(() => { if (!cancelled) setCatalogLoaded(true); });
        return () => { cancelled = true; };
    }, [hasModel, categoryKey, lang]);

    // URL segments are catalog slugs; listings store stable keys. The
    // endpoint's resolved catalog names win when available.
    const brandEntry = entryBySlug(brands, brand);
    const brandKey = landing?.labels?.brand || brandEntry?.key || brand;
    useEffect(() => {
        if (!hasModel || !catalogLoaded) return undefined;
        let cancelled = false;
        api.get(`/meta/catalog/${categoryKey}`, { params: { lang, brand: brandKey } })
            .then(({ data }) => { if (!cancelled) setModels(data?.entries || []); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [hasModel, catalogLoaded, categoryKey, brandKey, lang]);
    const modelEntry = entryBySlug(models, model);
    const modelKey = landing?.labels?.model || modelEntry?.key || model;
    const sectorKey = landing?.labels?.sector_key
        || String(sector || "").toLowerCase();

    // Effective country scope: endpoint-resolved (city node / pinned /
    // geo) first, then the city node's, then pinned/visitor. For city
    // pages the visitor's country must never scope the grid — a
    // Riyadh page viewed from Egypt is still the Saudi market.
    const effectiveCountry = landing?.countryCode
        || (hasCity ? cityCountry : (pinnedCountry || country || ""));
    const effectiveCityId = landing?.cityId
        || (slug ? String(slug).toLowerCase() : "");

    // Sibling cities for fallback cross-links; needs a country scope.
    const linkCountry = effectiveCountry || pinnedCountry || country || "";
    useEffect(() => {
        if (!linkCountry) { setSiblingCities([]); return undefined; }
        let cancelled = false;
        api.get("/locations/children", {
            params: { country: linkCountry, level: "adm2", lang, limit: 50 },
        }).then(({ data }) => {
            if (!cancelled) setSiblingCities(Array.isArray(data) ? data : []);
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [linkCountry, lang]);

    const listingParams = useCallback((paging = {}) => {
        const p = { limit: PAGE_SIZE, sort: "newest", ...paging };
        if (categoryKey) p.category = categoryKey;
        if (effectiveCountry) p.country_code = effectiveCountry;
        if (hasCity && effectiveCityId) p.location_id = effectiveCityId;
        if (isJobs && sectorKey) p.subcategory = sectorKey;
        if (hasModel) { p["cf[brand]"] = brandKey; p["cf[model]"] = modelKey; }
        return p;
    }, [categoryKey, effectiveCountry, hasCity, effectiveCityId,
        isJobs, sectorKey, hasModel, brandKey, modelKey]);

    useEffect(() => {
        // Wait for slug->key resolution and (on city pages) the city
        // country, so the first listings query is the real one. If
        // both the endpoint and the city lookup failed, fetch anyway
        // and render the honest empty/error state.
        if (hasModel && !catalogLoaded && !landing) return undefined;
        if (hasCity && !effectiveCountry && landing === null) return undefined;
        let cancelled = false;
        setLoading(true);
        setLoadError(false);
        setPage(1);
        setNextCursor(null);
        setHasMore(false);
        feedGenRef.current += 1;
        api.get("/listings", { params: listingParams() })
            .then(({ data }) => {
                if (cancelled) return;
                const first = listingPageState(data, { limit: PAGE_SIZE });
                setListings(first.items);
                setNextCursor(first.nextCursor);
                setHasMore(first.hasMore);
                setTotal(Number(data.total) || first.items.length);
            })
            .catch(() => { if (!cancelled) setLoadError(true); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [listingParams, reloadTick, hasModel, catalogLoaded, hasCity,
        effectiveCountry, landing]);

    const loadMore = () => {
        if (loadingMore || !hasMore) return;
        setLoadingMore(true);
        const gen = feedGenRef.current;
        const usedCursor = nextCursor;
        const paging = nextListingPageParams(
            { cursor: usedCursor, page, sort: "newest", limit: PAGE_SIZE });
        api.get("/listings", { params: listingParams(paging) })
            .then(({ data }) => {
                if (gen !== feedGenRef.current) return;
                const next = listingPageState(data,
                    { limit: PAGE_SIZE, loaded: listings.length });
                setListings((prev) => appendUniqueById(prev, next.items));
                setPage(page + 1);
                setNextCursor(next.nextCursor);
                setHasMore(next.hasMore);
            })
            .catch(() => {
                if (usedCursor) setNextCursor(null); // offset fallback on retry
                setLoadError(true);
            })
            .finally(() => setLoadingMore(false));
    };

    const category = categories.find((c) => c.key === categoryKey);
    const categoryName = category ? pickName(category) : humanize(categoryKey);
    const cityName = cityNode ? nodeLabel(cityNode, lang)
        : (landing?.labels?.city || "");
    const brandLabel = landing?.labels?.brand || entryLabel(brandEntry, brand);
    const modelLabel = landing?.labels?.model || entryLabel(modelEntry, model);
    const jobsCategory = categories.find((c) => c.key === "jobs");
    const sectorEntry = (jobsCategory?.subcategories || []).find((s) => s.key === sectorKey);
    const sectorLabel = sectorEntry
        ? (sectorEntry.label || pickName(sectorEntry))
        : (landing?.labels?.sector || humanize(sector));

    const localHeading = useMemo(() => {
        if (kind === "city") return fillTemplate(tr("إعلانات {city}"), { city: cityName });
        if (kind === "jobs-segment") return fillTemplate(tr("وظائف {sector}"), { sector: sectorLabel });
        if (kind === "jobs-city") return fillTemplate(tr("وظائف {sector} في {city}"), { sector: sectorLabel, city: cityName });
        if (kind === "make-model") return fillTemplate(tr("{brand} {model} للبيع"), { brand: brandLabel, model: modelLabel });
        if (kind === "city-make-model") return fillTemplate(tr("{brand} {model} للبيع في {city}"), { brand: brandLabel, model: modelLabel, city: cityName });
        if (categoryKey === "jobs" || categoryKey === "services") {
            return fillTemplate(tr("{name} في {city}"), { name: categoryName, city: cityName });
        }
        return fillTemplate(tr("{name} للبيع في {city}"), { name: categoryName, city: cityName });
    }, [kind, categoryKey, categoryName, cityName, brandLabel, modelLabel, sectorLabel, tr]);
    // Arabic H1/title exactly as the bot page (dialect heading from
    // the endpoint); other languages keep the localized template.
    const heading = (lang === "ar" && landing?.labels?.heading)
        ? landing.labels.heading : localHeading;

    const localCanonicalPath = useMemo(() => {
        const cc = pinnedCountry ? `?country_code=${enc(pinnedCountry)}` : "";
        const cityId = enc(effectiveCityId || slug || "");
        if (kind === "city") return `/city/${cityId}`;
        if (kind === "jobs-segment") return `/jobs/${enc(sectorKey)}${cc}`;
        if (kind === "jobs-city") return `/city/${cityId}/jobs/${enc(sectorKey)}`;
        if (kind === "make-model") {
            return `/model/${categoryKey}/${enc(catalogSlug(brand))}/${enc(catalogSlug(model))}${cc}`;
        }
        if (kind === "city-make-model") {
            return `/city/${cityId}/model/${categoryKey}/${enc(catalogSlug(brand))}/${enc(catalogSlug(model))}`;
        }
        return `/city/${cityId}/${enc(categoryKey)}`;
    }, [kind, slug, effectiveCityId, categoryKey, brand, model,
        sectorKey, pinnedCountry]);
    const canonicalPath = landing?.canonicalPath || localCanonicalPath;

    // Capsule + gate: endpoint truth, else fail-closed local mirror.
    const localCapsule = useMemo(
        () => factCapsule(listings.slice(0, PAGE_SIZE), total),
        [listings, total]);
    const capsule = landing ? {
        count: landing.count,
        sampleSize: landing.sampleSize,
        pricedCount: landing.pricedCount,
        priceMin: landing.priceMin,
        priceMax: landing.priceMax,
        priceMedian: landing.priceMedian,
        currency: landing.currency,
        updatedAt: landing.updatedAt,
        statsKind: landing.statsKind,
        sampleTruncated: landing.sampleTruncated,
    } : { ...localCapsule, statsKind: isJobs ? null : "price",
          sampleTruncated: localCapsule.count > localCapsule.sampleSize };
    const gate = landing ? landing.gate : landingGate(kind, localCapsule);
    const indexable = Boolean(landing && gate.indexable && !loading && !loadError);
    const fmt = (n) => Number(n).toLocaleString(lang === "ar" ? "ar-EG" : "en-US");
    const updatedLabel = capsule.updatedAt
        ? new Intl.DateTimeFormat(lang === "ar" ? "ar-EG" : "en-GB",
            { year: "numeric", month: "long", day: "numeric" })
            .format(new Date(capsule.updatedAt))
        : "";

    const description = (lang === "ar" && landing?.capsuleTextAr)
        ? landing.capsuleTextAr
        : isJobs
            ? fillTemplate(tr("أحدث وظائف {name} مع تفاصيل الشركات ومواعيد التقديم المحدثة."), { name: heading })
            : fillTemplate(tr("أحدث إعلانات {name} مع الصور والأسعار الحالية وروابط الإعلانات ذات الصلة."), { name: heading });

    // Hreflang: only indexable equivalents from the endpoint; a thin
    // page emits x-default only, exactly like the bot HTML.
    const alternates = indexable && landing.alternates.length
        ? landing.alternates
        : [{ lang: "x-default", path: canonicalPath }];

    const itemListLd = listings.length ? [{
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: heading,
        numberOfItems: capsule.count,
        itemListElement: listings.slice(0, 20).map((l, i) => ({
            "@type": "ListItem",
            position: i + 1,
            name: l.title,
            url: `${window.location.origin}/listing/${l.slug || l.id}`,
        })),
    }] : undefined;

    const cityLink = (node, suffix) => `/city/${enc(node.id)}${suffix}`;
    const otherCities = siblingCities
        .filter((n) => String(n.id) !== String(effectiveCityId)).slice(0, 12);
    const linkCls = "inline-flex items-center rounded-full bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-xs sm:text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)] hover:text-[var(--primary)] transition-colors";

    const linkSection = (title, links) => links.length > 0 && (
        <nav aria-label={title} className="mt-6">
            <h2 className="font-arabic font-black text-base sm:text-lg text-[var(--text)] mb-2">{title}</h2>
            <div className="flex flex-wrap gap-2">
                {links.slice(0, LINK_CAP).map((l) => (
                    <Link key={l.href} to={l.href} className={linkCls}>{l.label}</Link>
                ))}
            </div>
        </nav>
    );

    // Sibling links: indexable children from the endpoint when it
    // answered (orphan prevention without thin links); local
    // derivation only as the endpoint-down fallback.
    const fallbackCategoryLinks = hasCity && kind !== "city" && !isJobs
        ? categories.filter((c) => c.key !== categoryKey).slice(0, 12)
            .map((c) => ({ href: `/city/${enc(effectiveCityId)}/${enc(c.key)}`, label: pickName(c) }))
        : kind === "city"
            ? categories.slice(0, 12)
                .map((c) => ({ href: `/city/${enc(effectiveCityId)}/${enc(c.key)}`, label: pickName(c) }))
            : [];
    const fallbackCityLinks = kind === "city-category"
        ? otherCities.map((n) => ({ href: cityLink(n, `/${enc(categoryKey)}`), label: nodeLabel(n, lang) }))
        : kind === "city-make-model"
            ? otherCities.map((n) => ({ href: cityLink(n, `/model/${categoryKey}/${enc(catalogSlug(brand))}/${enc(catalogSlug(model))}`), label: nodeLabel(n, lang) }))
            : kind === "jobs-city"
                ? otherCities.map((n) => ({ href: cityLink(n, `/jobs/${enc(sectorKey)}`), label: nodeLabel(n, lang) }))
                : kind === "make-model"
                    ? siblingCities.slice(0, 12).map((n) => ({ href: cityLink(n, `/model/${categoryKey}/${enc(catalogSlug(brand))}/${enc(catalogSlug(model))}`), label: nodeLabel(n, lang) }))
                    : kind === "jobs-segment"
                        ? siblingCities.slice(0, 12).map((n) => ({ href: cityLink(n, `/jobs/${enc(sectorKey)}`), label: nodeLabel(n, lang) }))
                        : otherCities.map((n) => ({ href: cityLink(n, ""), label: nodeLabel(n, lang) }));
    const fallbackModelLinks = hasModel
        ? models.filter((m) => m !== modelEntry).slice(0, 16)
            .map((m) => {
                const mSlug = catalogSlug(m.label || m.name || m.key);
                const cc = !hasCity && pinnedCountry ? `?country_code=${enc(pinnedCountry)}` : "";
                return {
                    href: hasCity
                        ? `/city/${enc(effectiveCityId)}/model/${categoryKey}/${enc(catalogSlug(brand))}/${enc(mSlug)}`
                        : `/model/${categoryKey}/${enc(catalogSlug(brand))}/${enc(mSlug)}${cc}`,
                    label: entryLabel(m, m.key),
                };
            })
        : [];
    const fallbackSectorLinks = isJobs
        ? (jobsCategory?.subcategories || []).filter((s) => s.key !== sectorKey).slice(0, 16)
            .map((s) => ({
                href: hasCity
                    ? `/city/${enc(effectiveCityId)}/jobs/${enc(s.key)}`
                    : `/jobs/${enc(s.key)}${pinnedCountry ? `?country_code=${enc(pinnedCountry)}` : ""}`,
                label: s.label || pickName(s),
            }))
        : [];
    const siblingCategoryLinks = landing ? landing.siblings.categories : fallbackCategoryLinks;
    const siblingCityLinks = landing ? landing.siblings.cities : fallbackCityLinks;
    const siblingModelLinks = landing ? landing.siblings.models : fallbackModelLinks;
    const siblingSectorLinks = landing ? landing.siblings.sectors : fallbackSectorLinks;

    const isSalary = capsule.statsKind === "salary";
    const medianLabel = isSalary ? tr("الراتب الوسيط") : tr("السعر الوسيط");
    const rangeLabel = isSalary ? tr("نطاق الراتب") : tr("نطاق الأسعار");
    const gridEmptyButCounted = !loading && !loadError
        && listings.length === 0 && capsule.count > 0;

    return (
        <>
            <PageSEO
                title={heading}
                description={description}
                path={canonicalPath}
                lang={lang}
                noindex={!indexable}
                alternates={alternates}
                jsonLd={itemListLd}
            />
            <main className="max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6" data-testid={`intent-${kind}`}>
                <nav aria-label={tr("مسار التنقل")} className="flex flex-wrap items-center gap-1.5 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)] mb-3">
                    <Link to="/" className="hover:text-[var(--primary)]">{tr("الرئيسية")}</Link>
                    {categoryKey && (<>
                        <span aria-hidden="true">/</span>
                        <Link
                            to={`/category/${enc(categoryKey)}${effectiveCountry ? `?country_code=${enc(effectiveCountry)}` : ""}`}
                            className="hover:text-[var(--primary)]">{categoryName}</Link>
                    </>)}
                    {hasCity && cityName && kind !== "city" && (<>
                        <span aria-hidden="true">/</span>
                        <Link to={`/city/${enc(effectiveCityId)}`} className="hover:text-[var(--primary)]">{cityName}</Link>
                    </>)}
                    <span aria-hidden="true">/</span>
                    <span className="text-[var(--text)] font-bold">{heading}</span>
                </nav>

                <h1 className="font-arabic font-black text-xl sm:text-3xl text-[var(--text)]">{heading}</h1>

                {/* Live fact capsule: the same numbers the bot page quotes.
                    A reserved-height spacer while loading keeps the grid
                    from shifting when the capsule lands (CLS). */}
                {loading && <div aria-hidden="true" className="mt-3 h-[52px]" />}
                {!loading && !loadError && (
                    <section aria-label={tr("حقائق السوق الحالية")} data-testid="intent-capsule"
                        className="mt-3 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-3 sm:p-4 flex flex-wrap gap-x-6 gap-y-2 font-arabic-body text-sm text-[var(--text)]">
                        <span><strong className="font-arabic font-black">{fmt(capsule.count)}</strong> {isJobs ? tr("وظيفة حالية") : tr("إعلان حالي")}</span>
                        {capsule.priceMedian != null && (
                            <span>{medianLabel}: <strong className="font-arabic font-black">{fmt(capsule.priceMedian)}</strong>{capsule.currency ? ` ${capsule.currency}` : ""}{isSalary ? ` ${tr("شهرياً")}` : ""}</span>
                        )}
                        {capsule.priceMin != null && capsule.priceMax != null && capsule.priceMin !== capsule.priceMax && (
                            <span>{rangeLabel}: {fmt(capsule.priceMin)} – {fmt(capsule.priceMax)}{capsule.currency ? ` ${capsule.currency}` : ""}{isSalary ? ` ${tr("شهرياً")}` : ""}</span>
                        )}
                        {capsule.priceMedian != null && capsule.sampleTruncated && (
                            <span className="text-[var(--text-muted)]">
                                {fillTemplate(
                                    isSalary
                                        ? tr("الرواتب من أحدث {count} وظيفة")
                                        : tr("الأسعار من أحدث {count} إعلان"),
                                    { count: fmt(capsule.pricedCount) })}
                            </span>
                        )}
                        {updatedLabel && (
                            <span className="text-[var(--text-muted)]">{tr("آخر تحديث")}: <time dateTime={capsule.updatedAt}>{updatedLabel}</time></span>
                        )}
                        {lang === "ar" && landing?.capsuleTextAr && (
                            <p className="w-full text-[var(--text-muted)]">{landing.capsuleTextAr}</p>
                        )}
                    </section>
                )}

                <div className="mt-4">
                    {loading ? (
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3" aria-busy="true">
                            {Array.from({ length: 10 }).map((_, i) => (
                                <div key={i} className="aspect-[4/3] rounded-2xl bg-[var(--surface-elevated)] animate-pulse" />
                            ))}
                        </div>
                    ) : loadError || gridEmptyButCounted ? (
                        <div data-testid="intent-load-error" className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-red-500/30">
                            <p className="text-red-700 font-arabic-body mb-4">{tr("تعذر تحميل البيانات")}</p>
                            <button data-testid="intent-retry" onClick={() => setReloadTick((t) => t + 1)}
                                className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">
                                {tr("إعادة المحاولة")}
                            </button>
                        </div>
                    ) : listings.length === 0 ? (
                        <div data-testid="intent-empty" className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--border)]">
                            <p className="text-[var(--text-muted)] font-arabic-body mb-4">
                                {fillTemplate(tr("لا توجد إعلانات مطابقة لـ{heading} حالياً."), { heading })}
                            </p>
                            <Link to="/post" className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">
                                {tr("انشر إعلانك مجاناً")}
                            </Link>
                        </div>
                    ) : (
                        <>
                            {gate.state === "thin" && (
                                <p data-testid="intent-thin" className="mb-3 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)]">
                                    {tr("الإعلانات الحالية قليلة في هذه الصفحة، وستظهر إعلانات أكثر هنا تلقائياً عند نشرها.")}
                                </p>
                            )}
                            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
                                {listings.map((l, i) => <ListingCard key={l.id} listing={l} compact eager={i < 4} />)}
                            </div>
                            {hasMore && (
                                <div className="mt-6 text-center">
                                    <button data-testid="intent-load-more" onClick={loadMore} disabled={loadingMore}
                                        className="bg-[var(--surface)] border border-[var(--border)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm text-[var(--text)] hover:border-[var(--primary)]">
                                        {tr("عرض المزيد")}
                                    </button>
                                </div>
                            )}
                        </>
                    )}
                </div>

                {linkSection(fillTemplate(tr("موديلات أخرى من {brand}"), { brand: brandLabel }), siblingModelLinks)}
                {linkSection(tr("قطاعات وظائف أخرى"), siblingSectorLinks)}
                {linkSection(
                    hasCity
                        ? fillTemplate(tr("فئات أخرى في {city}"), { city: cityName })
                        : tr("فئات أخرى"),
                    siblingCategoryLinks)}
                {linkSection(
                    kind === "make-model" || kind === "jobs-segment"
                        ? fillTemplate(tr("{name} في مدن أخرى"), { name: heading })
                        : tr("في مدن أخرى"),
                    siblingCityLinks)}
            </main>
        </>
    );
}
