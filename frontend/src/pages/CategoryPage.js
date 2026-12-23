import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams, Link } from "react-router-dom";
import api from "@/lib/api";
import ListingCard from "@/components/listings/ListingCard";
import AdSlot from "@/components/listings/AdSlot";
import { Filter, ChevronLeft } from "lucide-react";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { PremiumCategoryIcon } from "@/lib/categoryIcons";
import { PageSEO } from "@/components/SEO";
import { landingFromEndpoint } from "@/lib/intentFacts";
import { LISTINGS_PAGE_LIMIT, listingPageState, nextListingPageParams, appendUniqueById } from "@/lib/cursorPaging";
import TaxonomyFilters, { cfParams, cfFromSearchParams } from "@/components/TaxonomyFilters";
import LocationPicker from "@/components/LocationPicker";
import {
    selectionLeaf, selectionPathLabel, selectionNames,
    fetchSelectionById, resolveLegacySelection,
} from "@/lib/locationSelection";

export default function CategoryPage() {
    const { categoryKey } = useParams();
    const [searchParams, setSearchParams] = useSearchParams();
    const { user } = useAuth();
    const { country } = useCountry();
    const { t, pickName, tr, lang } = useI18n();
    const [category, setCategory] = useState(null);
    const [listings, setListings] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [reloadTick, setReloadTick] = useState(0);
    const [filters, setFilters] = useState({
        subcategory: searchParams.get("sub") || "",
        city: searchParams.get("city") || "",
        min_price: searchParams.get("min") || "",
        max_price: searchParams.get("max") || "",
        sort: searchParams.get("sort") || "newest",
        days: searchParams.get("days") || "",
    });
    const [cfFilters, setCfFilters] = useState(() => cfFromSearchParams(searchParams));
    const [locationFilter, setLocationFilter] = useState({});
    const initialLocationId = searchParams.get("location_id") || "";
    const initialCityName = searchParams.get("city") || "";
    const [showFilters, setShowFilters] = useState(false);
    const [userLoc, setUserLoc] = useState(null);
    const [total, setTotal] = useState(0);
    // Cursor paging: newest/oldest keyset, offset ?page= fallback for
    // price/popular/nearest sorts (see lib/cursorPaging).
    const [page, setPage] = useState(1);
    const [nextCursor, setNextCursor] = useState(null);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const feedGenRef = useRef(0); // drops load-more replies after a filter change
    // S3: the bot hub URL pins its market (?country_code=); the human
    // page honours that pin over the visitor's stored country so both
    // render the same single-country market. Gate/capsule/canonical/
    // hreflang come from GET /api/seo/landing (same verdict as bot).
    const pinnedCountry = (searchParams.get("country_code") || "").toUpperCase();
    const effectiveCountry = pinnedCountry || country || "";
    const [landing, setLanding] = useState(null);

    // Cache geolocation once so nearest/farthest sort works
    useEffect(() => {
        if (navigator?.geolocation && (filters.sort === "nearest" || filters.sort === "farthest")) {
            navigator.geolocation.getCurrentPosition(
                (pos) => setUserLoc({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
                () => setUserLoc(null),
                { timeout: 4000 }
            );
        }
    }, [filters.sort]);

    // Preselect location from ?location_id= or legacy ?city= name.
    const preselectedRef = useRef(false);
    useEffect(() => {
        if (!effectiveCountry || preselectedRef.current) return;
        preselectedRef.current = true;
        const preselect = initialLocationId
            ? fetchSelectionById(initialLocationId, effectiveCountry, lang)
            : initialCityName
                ? resolveLegacySelection(country, initialCityName, "", lang)
                : Promise.resolve({});
        preselect.then((selection) => {
            if (selection && Object.keys(selection).length) setLocationFilter(selection);
        }).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [effectiveCountry]);

    const prevCategoryCountryRef = useRef("");
    useEffect(() => {
        if (!effectiveCountry) return;
        const prev = prevCategoryCountryRef.current;
        prevCategoryCountryRef.current = effectiveCountry;
        if (prev && prev !== effectiveCountry) setLocationFilter({});
    }, [effectiveCountry]);

    useEffect(() => {
        api.get("/meta/categories", { params: { lang } }).then(({ data }) => {
            setCategory(data.find((c) => c.key === categoryKey));
        });
    }, [categoryKey, lang, country]); // dialect labels follow country

    useEffect(() => {
        let cancelled = false;
        setLanding(null);
        api.get("/seo/landing", { params: {
            type: "country-category", category: categoryKey,
            ...(effectiveCountry ? { country_code: effectiveCountry } : {}),
        } }).then(({ data }) => {
            if (!cancelled) setLanding(landingFromEndpoint(data) || false);
        }).catch(() => { if (!cancelled) setLanding(false); });
        return () => { cancelled = true; };
    }, [categoryKey, effectiveCountry, reloadTick]);

    const listingParams = useCallback(() => {
                const params = {
                    category: categoryKey,
                    limit: LISTINGS_PAGE_LIMIT,
                };
                if (effectiveCountry) params.country_code = effectiveCountry;
                if (filters.subcategory) params.subcategory = filters.subcategory;
                const leaf = selectionLeaf(locationFilter);
                if (leaf?.id) params.location_id = leaf.id;
                else if (filters.city) params.city = filters.city;
                if (filters.min_price) params.min_price = filters.min_price;
                if (filters.max_price) params.max_price = filters.max_price;
                if (filters.sort) params.sort = filters.sort;
                if (filters.days) params.days = filters.days;
                Object.assign(params, cfParams(cfFilters));
                if ((filters.sort === "nearest" || filters.sort === "farthest") && userLoc) {
                    params.lat = userLoc.lat;
                    params.lng = userLoc.lng;
                }
                return params;
    }, [categoryKey, effectiveCountry, filters, cfFilters, locationFilter, userLoc]);

    useEffect(() => {
        const load = async () => {
            setLoading(true);
            setLoadError(false);
            setPage(1);
            setNextCursor(null);
            setHasMore(false);
            feedGenRef.current += 1;
            try {
                const { data } = await api.get("/listings", { params: listingParams() });
                const first = listingPageState(data);
                setListings(first.items);
                setNextCursor(first.nextCursor);
                setHasMore(first.hasMore);
                setTotal(Number(data.total) || first.items.length);
            } catch (_) {
                // A failed fetch is not an empty category: surface it with a
                // retry instead of silently rendering "no listings".
                setLoadError(true);
            } finally { setLoading(false); }
        };
        load();
    }, [categoryKey, user, filters, cfFilters, locationFilter, userLoc, effectiveCountry, reloadTick, listingParams]);

    const loadMore = async () => {
        if (loadingMore || loading || !hasMore) return;
        setLoadingMore(true);
        const gen = feedGenRef.current;
        const usedCursor = nextCursor;
        try {
            const params = { ...listingParams(),
                ...nextListingPageParams({ cursor: usedCursor, page, sort: filters.sort }) };
            const { data } = await api.get("/listings", { params });
            if (gen !== feedGenRef.current) return;
            const next = listingPageState(data, { loaded: listings.length });
            setListings((prev) => appendUniqueById(prev, next.items));
            setPage(page + 1);
            setNextCursor(next.nextCursor);
            setHasMore(next.hasMore);
        } catch (_) {
            // Keep rows + hasMore for retry; a rejected cursor drops
            // to the offset fallback instead of looping on it.
            if (usedCursor) setNextCursor(null);
            setLoadError(true);
        } finally { setLoadingMore(false); }
    };

    const syncUrl = (nextFilters, nextCf, nextLocation) => {
        const params = {};
        Object.entries(nextFilters).forEach(([key, val]) => {
            if (!val || key === "city") return;
            const shortKey = key === "subcategory" ? "sub" : key === "min_price" ? "min" : key === "max_price" ? "max" : key;
            params[shortKey] = val;
        });
        const leaf = selectionLeaf(nextLocation);
        if (leaf?.id) params.location_id = leaf.id;
        if (pinnedCountry) params.country_code = pinnedCountry;
        Object.assign(params, cfParams(nextCf));
        setSearchParams(params);
    };

    const updateFilter = (k, v) => {
        const newF = { ...filters, [k]: v };
        setFilters(newF);
        syncUrl(newF, cfFilters, locationFilter);
    };

    const updateCfFilters = (next) => {
        setCfFilters(next);
        syncUrl(filters, next, locationFilter);
    };

    const updateLocationFilter = (next) => {
        setLocationFilter(next);
        syncUrl(filters, cfFilters, next);
    };

    if (!category) return <div className="p-10 text-center font-arabic">{t("loading")}</div>;

    const categoryName = pickName(category);
    const seoCity = selectionNames(locationFilter).city || filters.city;
    // Filtered views are app state, not canonical content: canonical
    // stays the unfiltered hub and the page is noindex, matching the
    // bot hub (which ignores filter params). Unfiltered indexability
    // is the endpoint gate verdict, fail-closed while loading/down.
    const isFiltered = Boolean(filters.subcategory || filters.city
        || filters.min_price || filters.max_price || filters.days
        || selectionLeaf(locationFilter)?.id
        || Object.keys(cfFilters || {}).length);
    const hubCanonical = landing?.canonicalPath
        || `/category/${encodeURIComponent(categoryKey)}${effectiveCountry ? `?country_code=${encodeURIComponent(effectiveCountry)}` : ""}`;
    const hubIndexable = Boolean(landing && landing.gate.indexable
        && !isFiltered && !loading && !loadError);
    const hubAlternates = hubIndexable && landing.alternates.length
        ? landing.alternates
        : [{ lang: "x-default", path: hubCanonical }];
    const heading = (lang === "ar" && landing?.labels?.heading && !isFiltered)
        ? landing.labels.heading : categoryName;
    const fmt = (n) => Number(n).toLocaleString(lang === "ar" ? "ar-EG" : "en-US");
    const linkCls = "inline-flex items-center rounded-full bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-xs sm:text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)] hover:text-[var(--primary)] transition-colors";
    const siblingSection = (title, links) => links.length > 0 && (
        <nav aria-label={title} className="mt-6">
            <h2 className="font-arabic font-black text-base sm:text-lg text-[var(--text)] mb-2">{title}</h2>
            <div className="flex flex-wrap gap-2">
                {links.slice(0, 60).map((l) => (
                    <Link key={l.href} to={l.href} className={linkCls}>{l.label}</Link>
                ))}
            </div>
        </nav>
    );
    return (
        <>
        <PageSEO
            title={heading}
            description={(lang === "ar" && landing?.capsuleTextAr && !isFiltered)
                ? landing.capsuleTextAr
                : `${categoryName}${seoCity ? ` ${tr("في")} ${seoCity}` : ""}: ${tr("أحدث الإعلانات والعروض على الحراج بلس.")}`}
            keywords={[categoryName, seoCity, effectiveCountry, tr("إعلانات"), tr("بيع"), tr("شراء")].filter(Boolean).join(", ")}
            path={hubCanonical}
            lang={lang}
            noindex={!hubIndexable}
            alternates={hubAlternates}
        />
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6">
            <div className="flex items-center gap-2 mb-4 sm:mb-6">
                <Link to="/" className="text-[var(--text-muted)] hover:text-[var(--primary)]"><ChevronLeft className="w-5 h-5 rotate-180" /></Link>
                <div>
                    <h1 className="font-arabic font-black text-xl sm:text-3xl text-[var(--text)]">{heading}</h1>
                    <p className="text-xs sm:text-sm text-[var(--text-muted)] font-arabic-body">{fmt(isFiltered ? total : (landing?.count ?? total))} {tr("إعلان حالي")}</p>
                </div>
                <Link data-testid="category-map-link" to={`/map?category=${encodeURIComponent(categoryKey)}${filters.subcategory ? `&sub=${encodeURIComponent(filters.subcategory)}` : ""}`} className="ms-auto flex items-center gap-1.5 bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text)] px-3 sm:px-4 py-2 rounded-full text-xs sm:text-sm font-bold border border-[var(--border)] transition-all font-arabic">{tr("عرض على الخريطة")}</Link>
                <button data-testid="toggle-filters" onClick={() => setShowFilters(!showFilters)} className="ms-auto flex items-center gap-1.5 bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text)] px-3 sm:px-4 py-2 rounded-full text-xs sm:text-sm font-bold border border-[var(--border)] transition-all font-arabic">
                    <Filter className="w-3.5 h-3.5" /> فلترة
                </button>
            </div>

            {/* Subcategories chips */}
            <div className="flex gap-2 overflow-x-auto no-scrollbar mb-4 pb-2">
                <button data-testid="sub-all" onClick={() => updateFilter("subcategory", "")} className={`shrink-0 px-3 sm:px-4 py-1.5 rounded-full text-xs sm:text-sm font-arabic font-bold border ${!filters.subcategory ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>{tr("الكل")}</button>
                {category.subcategories?.map((s) => (
                    <button key={s.key} data-testid={`sub-${s.key}`} onClick={() => updateFilter("subcategory", s.key)} className={`shrink-0 px-3 sm:px-4 py-1.5 rounded-full text-xs sm:text-sm font-arabic font-bold border ${filters.subcategory === s.key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>
                        <PremiumCategoryIcon categoryKey={categoryKey} subcategoryKey={s.key} size={16} className="text-[var(--primary)]" />
                        <span>{pickName(s)}</span>
                    </button>
                ))}
            </div>

            <TaxonomyFilters category={category} subcategory={filters.subcategory} value={cfFilters} onChange={updateCfFilters} tr={tr} lang={lang} collapsed={!showFilters} />
            {showFilters && (
                <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 mb-4 grid grid-cols-2 sm:grid-cols-5 gap-3 font-arabic-body">
                    <input aria-label={tr("السعر من")} data-testid="filter-min-price" type="number" placeholder={tr("السعر من")} value={filters.min_price} onChange={(e) => updateFilter("min_price", e.target.value)} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <input aria-label={tr("السعر إلى")} data-testid="filter-max-price" type="number" placeholder={tr("السعر إلى")} value={filters.max_price} onChange={(e) => updateFilter("max_price", e.target.value)} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <select aria-label={tr("ترتيب النتائج")} data-testid="filter-sort" value={filters.sort} onChange={(e) => updateFilter("sort", e.target.value)} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none">
                        <option value="newest">{tr("الأحدث")}</option>
                        <option value="oldest">{tr("الأقدم")}</option>
                        <option value="price_asc">{tr("السعر: من الأقل")}</option>
                        <option value="price_desc">{tr("السعر: من الأعلى")}</option>
                        <option value="popular">{tr("الأكثر مشاهدة")}</option>
                        <option value="nearest">{tr("الأقرب")}</option>
                        <option value="farthest">{tr("الأبعد")}</option>
                    </select>
                    <select aria-label={tr("الفترة")} data-testid="filter-days" value={filters.days} onChange={(e) => updateFilter("days", e.target.value)} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none">
                        <option value="">{tr("كل الوقت")}</option>
                        <option value="1">{tr("آخر يوم")}</option>
                        <option value="7">{tr("آخر أسبوع")}</option>
                        <option value="30">{tr("آخر شهر")}</option>
                    </select>
                    <div className="col-span-2 sm:col-span-5">
                        {effectiveCountry ? <LocationPicker country={effectiveCountry} value={locationFilter} onChange={updateLocationFilter} /> : null}
                        {Object.keys(locationFilter).length > 0 && (
                            <div className="flex items-center gap-2 flex-wrap mt-2">
                                <span data-testid="category-location-chip" className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)]/10 border border-[var(--primary)]/30 px-3 py-1 text-[11px] font-arabic font-bold text-[var(--text)]">
                                    {selectionPathLabel(locationFilter, lang)}
                                </span>
                                <button type="button" data-testid="clear-category-location" onClick={() => updateLocationFilter({})} className="text-[11px] font-arabic text-[var(--danger)] hover:underline">
                                    {tr("مسح فلتر الموقع")}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {loadError && listings.length > 0 && (
                <div data-testid="category-load-error" className="mb-4 rounded-2xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 font-arabic-body flex items-center justify-between gap-3">
                    <span>{tr("تعذر تحميل البيانات")}</span>
                    <button data-testid="category-retry" onClick={() => setReloadTick((t) => t + 1)} className="font-bold underline shrink-0">{tr("إعادة المحاولة")}</button>
                </div>
            )}

            {loading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    {Array.from({ length: 10 }).map((_, i) => <div key={i} className="aspect-[4/3] rounded-2xl bg-[var(--surface-elevated)] animate-pulse"></div>)}
                </div>
            ) : loadError && listings.length === 0 ? (
                <div data-testid="category-load-error" className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-red-500/30">
                    <p className="text-red-700 font-arabic-body mb-4">{tr("تعذر تحميل البيانات")}</p>
                    <button data-testid="category-retry" onClick={() => setReloadTick((t) => t + 1)} className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("إعادة المحاولة")}</button>
                </div>
            ) : listings.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--border)]">
                    <p className="text-[var(--text-muted)] font-arabic-body">{tr("لا توجد إعلانات في هذه الفئة بعد")}</p>
                </div>
            ) : (
                <>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
                    {listings.map((l, i) => (
                        <ListingCard key={l.id} listing={l} compact eager={i < 4} />
                    ))}
                </div>
                {hasMore && (
                    <div className="mt-6 text-center">
                        <button data-testid="category-load-more" onClick={loadMore} disabled={loadingMore}
                            className="bg-[var(--surface)] border border-[var(--border)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm text-[var(--text)] hover:border-[var(--primary)] disabled:opacity-50">
                            {tr("عرض المزيد")}
                        </button>
                    </div>
                )}
                </>
            )}
            {!isFiltered && landing && (
                <section aria-label={tr("حقائق السوق الحالية")} data-testid="hub-capsule"
                    className="mt-4 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-3 sm:p-4 flex flex-wrap gap-x-6 gap-y-2 font-arabic-body text-sm text-[var(--text)]">
                    <span><strong className="font-arabic font-black">{fmt(landing.count)}</strong> {categoryKey === "jobs" ? tr("وظيفة حالية") : tr("إعلان حالي")}</span>
                    {landing.priceMedian != null && (
                        <span>{landing.statsKind === "salary" ? tr("الراتب الوسيط") : tr("السعر الوسيط")}: <strong className="font-arabic font-black">{fmt(landing.priceMedian)}</strong>{landing.currency ? ` ${landing.currency}` : ""}{landing.statsKind === "salary" ? ` ${tr("شهرياً")}` : ""}</span>
                    )}
                    {landing.priceMin != null && landing.priceMax != null && landing.priceMin !== landing.priceMax && (
                        <span>{landing.statsKind === "salary" ? tr("نطاق الراتب") : tr("نطاق الأسعار")}: {fmt(landing.priceMin)} – {fmt(landing.priceMax)}{landing.currency ? ` ${landing.currency}` : ""}</span>
                    )}
                    {lang === "ar" && landing.capsuleTextAr && (
                        <p className="w-full text-[var(--text-muted)]">{landing.capsuleTextAr}</p>
                    )}
                </section>
            )}
            {!isFiltered && landing && siblingSection(
                tr("{name} في مدن أخرى").replace("{name}", heading),
                landing.siblings.cities)}
            {!isFiltered && landing && siblingSection(
                tr("موديلات شائعة"), landing.siblings.models)}
            {!isFiltered && landing && siblingSection(
                tr("قطاعات وظائف أخرى"), landing.siblings.sectors)}
            <div className="mt-6">
                <AdSlot placement="home_middle" />
            </div>
        </div>
        </>
    );
}
