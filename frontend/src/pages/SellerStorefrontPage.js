import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { BadgeCheck, MapPin, Star, Users, ArrowLeft, MessageCircle, Grid3X3, UserPlus, UserCheck, Share2, Search } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import api, { formatApiError } from "@/lib/api";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
import { tr, useI18n } from "@/contexts/I18nContext";
import PriceDisplay from "@/components/listings/PriceDisplay";
import TrustBadge, { TrustEarnedChips, TrustMeaning } from "@/components/listings/TrustBadge";
import SellerTypeBadge from "@/components/listings/SellerTypeBadge";
import { BlockStatusBanner, BlockToggleButton, ReportUserButton } from "@/components/account/AccountPanels";
import { optimizeImage, buildSrcSet } from "@/lib/imageOptimizer";
import { PageSEO } from "@/components/SEO";
import { NoIndexSEO } from "@/components/NoIndexSEO";
import {
    SERIOUSNESS_LEVEL_LABELS, VERIFICATION_LEVEL_LABELS,
    VERIFICATION_STATUS_LABELS, labelOf,
} from "@/lib/trustSweep";
import { mergeRatingItems, normRatingsPage, ratingPayload } from "@/lib/sellerRatings";
import { storeHoursRows, isStoreOpenNow } from "@/lib/storeHours";


const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function safeUrl(v) { try { const s = safeStr(v, 2048).trim(); if (!s || /[\s\\]/.test(s)) return ""; if (s.startsWith("/")) return s.startsWith("//") ? "" : s; const u = new URL(s); if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return ""; return u.href; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }

function cleanSeller(raw, seriousness) {
    try {
        if (!isObj(raw)) return null;
        const levels = [];
        const seenLevels = new Set();
        if (Array.isArray(raw.verification?.levels)) {
            for (const lv of raw.verification.levels.slice(0, 50)) {
                try {
                    if (!isObj(lv)) continue;
                    const key = safeStr(lv.key, 64), status = safeStr(lv.status, 64);
                    if (!key || seenLevels.has(key)) continue;
                    seenLevels.add(key); levels.push({ key, status });
                    if (levels.length >= 20) break;
                } catch (_) {}
            }
        }
        const created = safeStr(raw.created_at, 64);
        const trust = isObj(raw.seller_trust) ? raw.seller_trust : null;
        return {
            ...raw,
            id: safeId(raw.id),
            store_name: safeStr(raw.store_name, 200), name: safeStr(raw.name, 200),
            city: safeStr(raw.city, 100), country_code: safeStr(raw.country_code, 8),
            bio: safeStr(raw.bio, 2000), store_description: safeStr(raw.store_description, 2000),
            store_cover: safeUrl(raw.store_cover), store_logo: safeUrl(raw.store_logo),
            avatar_url: safeUrl(raw.avatar_url), verified: raw.verified === true,
            store_slug: safeStr(raw.store_slug, 120),
            business_hours: isObj(raw.business_hours) ? raw.business_hours : null,
            // Explicit null stays null (unknown), never a fake 0.
            followers: raw.followers == null ? null : Math.floor(safeNum(raw.followers)),
            rating_avg: raw.rating_avg == null ? null : Math.min(5, safeNum(raw.rating_avg, 5)),
            rating_count: raw.rating_count == null ? null : Math.floor(safeNum(raw.rating_count)),
            seller_type: safeStr(raw.seller_type, 64),
            created_at: created && Number.isFinite(Date.parse(created)) ? created : null,
            seller_trust: trust ? { ...trust, badge: trust.badge === true } : null,
            verification: levels.length ? { levels } : null,
            seriousness: isObj(seriousness) ? {
                available: seriousness.available === true,
                score: Math.round(Math.min(100, safeNum(seriousness.score, 100))),
                level: safeStr(seriousness.level, 64),
            } : null,
        };
    } catch (_) { return null; }
}
function cleanItems(raw) {
    const out = [], seen = new Set();
    if (!Array.isArray(raw)) return out;
    for (const it of raw.slice(0, 200)) {
        try {
            if (!isObj(it)) continue;
            const id = safeId(it.id);
            if (!id || seen.has(id)) continue;
            seen.add(id);
            out.push({ ...it, id, title: safeStr(it.title, 300),
                views: Math.floor(safeNum(it.views)),
                images: (Array.isArray(it.images) ? it.images : []).map(safeUrl).filter(Boolean).slice(0, 10) });
        } catch (_) {}
    }
    return out;
}

function cleanFacets(raw) {
    const rows = isObj(raw) && Array.isArray(raw.categories) ? raw.categories : [];
    const out = [], seen = new Set();
    for (const r of rows.slice(0, 50)) {
        if (!isObj(r)) continue;
        const id = safeId(r.category_id);
        const count = Math.floor(safeNum(r.count));
        if (!id || seen.has(id) || count <= 0) continue;
        seen.add(id); out.push({ category_id: id, count });
    }
    return out;
}

export default function SellerStorefrontPage() {
    const params = useParams();
    // Country isolation: a /{cc}/store/{slug} canonical URL (sitemap,
    // store-share) names its country. Resolve the store IN that
    // country, never in the visitor's stored browsing country —
    // otherwise an EG-browsing visitor opening an SA store link got
    // 404, or the EG store that happens to share the slug rendered
    // under the SA URL. Explicit country_code wins over the api
    // interceptor's stored-country default.
    const { pathname } = useLocation();
    const urlCountry = (() => {
        const seg = String(pathname || "").split("/").filter(Boolean)[0] || "";
        return /^(sa|ae|kw|qa|bh|om|eg)$/.test(seg) ? seg.toUpperCase() : "";
    })();
    const countryParams = useMemo(
        () => (urlCountry ? { country_code: urlCountry } : {}), [urlCountry]);
    const storeSlug = params.storeSlug || "";
    const [resolvedId, setResolvedId] = useState(params.sellerId || "");
    const sellerId = resolvedId;
    const { user } = useAuth();
    const { lang } = useI18n();
    const [ratings, setRatings] = useState([]);
    const [ratingAgg, setRatingAgg] = useState({ count: 0, average: null });
    const [rateListingId, setRateListingId] = useState("");
    const [stars, setStars] = useState(5);
    const [comment, setComment] = useState("");
    const [rateBusy, setRateBusy] = useState(false);
    const [rateMsg, setRateMsg] = useState("");
    const [seller, setSeller] = useState(null);
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [loadingMore, setLoadingMore] = useState(false);
    const [loading, setLoading] = useState(true);
    // D8: a 404 (no such seller) is distinct from a load failure (retryable).
    const [loadError, setLoadError] = useState(null); // null | "not_found" | "error"
    const [following, setFollowing] = useState(false);
    const [followers, setFollowers] = useState(null);
    const [followBusy, setFollowBusy] = useState(false);
    const sellerRef = useRef(null);
    // In-store search + category facets (GET /sellers/{id}/listings
    // ?q=&category_id=, facets.categories in the same response).
    const [storeQuery, setStoreQuery] = useState("");
    const [appliedQuery, setAppliedQuery] = useState("");
    const [facetCategory, setFacetCategory] = useState("");
    const [facets, setFacets] = useState([]);
    const [catNames, setCatNames] = useState({});
    const [storeTotal, setStoreTotal] = useState(0);
    const [ratingItems, setRatingItems] = useState([]);
    const [searching, setSearching] = useState(false);
    const [ratingsTotal, setRatingsTotal] = useState(0);
    const [ratingsBusy, setRatingsBusy] = useState(false);
    const [followersTotal, setFollowersTotal] = useState(0);
    const [followersBusy, setFollowersBusy] = useState(false);
    const [sort, setSort] = useState("newest");
    const searchSeqRef = useRef(0);
    useEffect(() => {
        if (!storeSlug) return undefined;
        let active = true;
        api.get(`/stores/${encodeURIComponent(storeSlug)}`, { params: countryParams })
            .then(({ data }) => { if (active && data?.seller_id) setResolvedId(String(data.seller_id)); })
            .catch(() => { if (active) { setLoadError("not_found"); setLoading(false); } });
        return () => { active = false; };
    }, [storeSlug, countryParams]);
    const load = useCallback(() => {
        if (!sellerId) return () => {};
        let active = true;
        sellerRef.current = sellerId;
        searchSeqRef.current += 1;
        setStoreQuery(""); setAppliedQuery(""); setFacetCategory("");
        const encId = encodeURIComponent(safeStr(String(sellerId ?? ""), 128));
        setLoading(true); setLoadError(null);
        Promise.all([api.get(`/sellers/${encId}`, { params: countryParams }), api.get(`/sellers/${encId}/listings`, { params: { limit: 20, ...countryParams } }),
                     api.get(`/sellers/${encId}/seriousness`, { params: countryParams }).catch(() => null),
                     api.get(`/sellers/${encId}/ratings`, { params: { limit: 20, ...countryParams } }).catch(() => null)])
            .then(([s, l, ser, r]) => { if (active) {
                const rp = normRatingsPage(r?.data); setRatings(rp.items); setRatingAgg(rp.aggregate); setRatingsTotal(rp.items_total);
                setSeller(cleanSeller(s?.data, ser?.data));
                const firstItems = cleanItems(l?.data?.items);
                setItems(firstItems); setRatingItems(firstItems);
                setFacets(cleanFacets(l?.data?.facets));
                setTotal(Math.floor(safeNum(l?.data?.total)));
                setStoreTotal(Math.floor(safeNum(l?.data?.total))); } })
            .catch((e) => { if (active) { setSeller(null); let st = 0; try { st = e?.response?.status; } catch (_) {} setLoadError(st === 404 ? "not_found" : "error"); } })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [sellerId, countryParams]);
    useEffect(() => load(), [load]);
    useEffect(() => {
        const cc = seller?.country_code;
        if (!cc || !facets.length) return undefined;
        let active = true;
        api.get("/meta/categories", { params: { lang, country_code: cc, view: "summary" } })
            .then(({ data }) => {
                if (!active) return;
                const rows = Array.isArray(data) ? data
                    : Array.isArray(data?.items) ? data.items : [];
                const names = {};
                const walk = (list, depth) => {
                    for (const c of (Array.isArray(list) ? list : []).slice(0, 200)) {
                        if (!isObj(c)) continue;
                        const label = safeStr(c.label || c.name_ar || c.name, 200);
                        for (const key of [c.key, c.id, c.slug]) {
                            const id = safeId(key);
                            if (id && label && !names[id]) names[id] = label;
                        }
                        if (depth < 2) walk(c.subcategories, depth + 1);
                    }
                };
                walk(rows, 0);
                setCatNames(names);
            }).catch(() => {});
        return () => { active = false; };
    }, [seller?.country_code, facets.length, lang]);
    useEffect(() => {
        let active = true;
        if (!user || !sellerId || String(user.id) === String(sellerId)) { setFollowing(false); return undefined; }
        api.get(`/sellers/${encodeURIComponent(safeStr(String(sellerId), 128))}/follow-status`,
            { params: countryParams })
            .then(({ data }) => { if (active) setFollowing(data?.following === true); })
            .catch(() => {});
        return () => { active = false; };
    }, [user, sellerId, countryParams]);
    useEffect(() => {
        if (!sellerId) return undefined;
        let active = true;
        api.get(`/sellers/${encodeURIComponent(safeStr(String(sellerId), 128))}/followers`,
            { params: { limit: 20, ...countryParams } })
            .then(({ data }) => {
                if (!active) return;
                const rows = Array.isArray(data?.items) ? data.items : [];
                const cleaned = rows.slice(0, 20).map((r) => ({
                    id: safeStr(String(r?.id ?? ""), 128),
                    display_name: safeStr(r?.display_name, 120),
                })).filter((r) => r.id);
                setFollowers(cleaned);
                setFollowersTotal(Math.floor(safeNum(data?.total))
                    || cleaned.length);
            })
            .catch(() => { if (active) setFollowers(null); });
        return () => { active = false; };
    }, [sellerId, countryParams]);
    const toggleFollow = async () => {
        if (followBusy || !seller) return;
        if (!user) { window.location.href = loginUrlFor(window.location.pathname); return; }
        setFollowBusy(true);
        try {
            const { data } = await api.post(`/sellers/${encodeURIComponent(seller.id)}/follow`, null, { params: countryParams });
            setFollowing(data?.following === true);
            if (data?.followers != null) {
                setSeller((prev) => prev ? { ...prev, followers: Math.floor(safeNum(data.followers)) } : prev);
            }
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); } finally { setFollowBusy(false); }
    };
    // Task D: other ads must be reachable beyond the first page —
    // backend caps a page at 20, so page with skip until total.
    const fetchFiltered = async (q, categoryId, sortOverride) => {
        const seq = ++searchSeqRef.current;
        const forSeller = sellerId;
        setSearching(true);
        try {
            const params = { limit: 20, sort: sortOverride || sort, ...countryParams };
            if (q) params.q = q;
            if (categoryId) params.category_id = categoryId;
            const { data } = await api.get(
                `/sellers/${encodeURIComponent(safeStr(String(sellerId ?? ""), 128))}/listings`,
                { params });
            if (searchSeqRef.current !== seq || sellerRef.current !== forSeller) return;
            setItems(cleanItems(data?.items));
            setTotal(Math.floor(safeNum(data?.total)));
            setFacets(cleanFacets(data?.facets));
            if (!q && !categoryId) setStoreTotal(Math.floor(safeNum(data?.total)));
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
        finally { if (searchSeqRef.current === seq) setSearching(false); }
    };
    const submitStoreSearch = (e) => {
        e?.preventDefault?.();
        const q = safeStr(storeQuery, 100).trim();
        setAppliedQuery(q);
        fetchFiltered(q, facetCategory);
    };
    const pickFacet = (categoryId) => {
        const next = facetCategory === categoryId ? "" : categoryId;
        setFacetCategory(next);
        fetchFiltered(appliedQuery, next);
    };
    const clearStoreSearch = () => {
        setStoreQuery(""); setAppliedQuery(""); setFacetCategory("");
        fetchFiltered("", "");
    };
    const loadMore = async () => {
        if (loadingMore) return;
        const forSeller = sellerId;
        setLoadingMore(true);
        try {
            const params = { limit: 20, skip: items.length, sort };
            if (appliedQuery) params.q = appliedQuery;
            if (facetCategory) params.category_id = facetCategory;
            const { data } = await api.get(`/sellers/${encodeURIComponent(safeStr(String(sellerId ?? ""), 128))}/listings`,
                { params: { ...params, ...countryParams } });
            if (sellerRef.current !== forSeller) return;
            const next = cleanItems(data?.items);
            setItems((prev) => [...prev, ...next.filter(
                (n) => !prev.some((p) => p.id === n.id))]);
            setTotal((prev) => Math.floor(safeNum(data?.total)) || prev);
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); } finally { setLoadingMore(false); }
    };
    const loadMoreRatings = async () => {
        if (ratingsBusy || ratings.length >= ratingsTotal) return;
        setRatingsBusy(true);
        try {
            const encId = encodeURIComponent(safeStr(String(sellerId ?? ""), 128));
            const { data } = await api.get(`/sellers/${encId}/ratings`,
                { params: { limit: 20, offset: ratings.length,
                    ...countryParams } });
            const page = normRatingsPage(data);
            setRatings((prev) => mergeRatingItems(prev, page.items));
            setRatingsTotal(page.items_total);
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
        finally { setRatingsBusy(false); }
    };
    const loadMoreFollowers = async () => {
        if (followersBusy || !followers ||
            followers.length >= followersTotal) return;
        setFollowersBusy(true);
        try {
            const { data } = await api.get(
                `/sellers/${encodeURIComponent(safeStr(String(sellerId ?? ""), 128))}/followers`,
                { params: { limit: 20, offset: followers.length,
                    ...countryParams } });
            const rows = Array.isArray(data?.items) ? data.items : [];
            const cleaned = rows.map((r) => ({
                id: safeStr(String(r?.id ?? ""), 128),
                display_name: safeStr(r?.display_name, 120),
            })).filter((r) => r.id);
            setFollowers((prev) => [...(prev || []),
                ...cleaned.filter((r) => !(prev || [])
                    .some((x) => x.id === r.id))]);
            if (data?.total != null) {
                setFollowersTotal(Math.floor(safeNum(data.total)));
            }
        } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
        finally { setFollowersBusy(false); }
    };
    const submitRating = async () => {
        if (rateBusy) return;
        const encId = encodeURIComponent(safeStr(String(sellerId ?? ""), 128));
        setRateBusy(true); setRateMsg("");
        try {
            const payload = ratingPayload({ listingId: rateListingId || ratingItems[0]?.id,
                stars: Math.max(1, Math.min(5, Math.round(safeNum(stars, 5)) || 1)),
                body: safeStr(comment, 1000) });
            if (!payload) { setRateMsg(tr("تعذر تنفيذ الإجراء")); return; }
            await api.post(`/sellers/${encId}/ratings`, payload, { params: countryParams });
            setRateMsg(tr("شكراً لك!")); setComment("");
            const r = await api.get(`/sellers/${encId}/ratings`, { params: { limit: 20, ...countryParams } });
            const rp2 = normRatingsPage(r?.data); setRatings(rp2.items); setRatingAgg(rp2.aggregate); setRatingsTotal(rp2.items_total);
            const s = await api.get(`/sellers/${encId}`, { params: countryParams });
            setSeller((prev) => prev ? { ...prev, rating_avg: Math.min(5, safeNum(s?.data?.rating_avg, 5)), rating_count: Math.floor(safeNum(s?.data?.rating_count)) } : prev);
        } catch (e) {
            let msg = ""; try { msg = safeStr(formatApiError(e?.response?.data?.detail), 300); } catch (_) {} setRateMsg(msg || tr("تعذر تنفيذ الإجراء"));
        } finally { setRateBusy(false); }
    };
    if (loading) return <><NoIndexSEO /><div className="min-h-[60vh] flex items-center justify-center font-arabic">{tr("جاري التحميل...")}</div></>;
    if (!seller && loadError === "error") return (
        <><NoIndexSEO /><div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 font-arabic" role="alert" data-testid="seller-storefront-error">
            <p className="text-[var(--text-muted)]">{tr("تعذر تحميل البيانات")}</p>
            <button type="button" onClick={load} data-testid="seller-storefront-retry" className="px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-bold text-sm">{tr("إعادة المحاولة")}</button>
        </div></>
    );
    if (!seller) return <><NoIndexSEO /><div className="min-h-[60vh] flex items-center justify-center font-arabic text-[var(--text-muted)]" data-testid="seller-storefront-not-found">{tr("البائع غير موجود")}</div></>;
    const title = seller.store_name || seller.name;
    return (
        <main className="max-w-7xl mx-auto px-3 sm:px-6 py-5 space-y-5" data-testid="seller-storefront-page">
            <PageSEO title={title} description={seller.store_description || seller.bio || tr("إعلانات البائع على شاري — بيع وشراء مباشر بدون وسيط")}
                path={seller.store_slug && seller.country_code
                    ? `/${seller.country_code.toLowerCase()}/store/${encodeURIComponent(seller.store_slug)}`
                    : `/seller/${encodeURIComponent(safeStr(String(sellerId ?? ""), 128))}`}
                image={seller.store_cover || seller.avatar_url}
                jsonLd={{
                    "@context": "https://schema.org",
                    "@type": "Store",
                    name: title,
                    description: seller.store_description || seller.bio || undefined,
                    image: seller.store_cover || seller.store_logo || seller.avatar_url || undefined,
                    url: typeof window !== "undefined" ? window.location.href : undefined,
                    ...(seller.rating_avg != null && seller.rating_count > 0 ? {
                        aggregateRating: {
                            "@type": "AggregateRating",
                            ratingValue: seller.rating_avg,
                            reviewCount: seller.rating_count,
                        },
                    } : {}),
                }} />
            <div className="relative overflow-hidden rounded-[2rem] border border-[var(--border)] bg-[var(--surface)] shadow-xl">
                <div className="h-36 sm:h-52 bg-[var(--brand-black)]">
                    {seller.store_cover && <img src={optimizeImage(seller.store_cover, { w: 1024 })} srcSet={buildSrcSet(seller.store_cover, [480, 768, 1024, 1280])} sizes="100vw" alt={title || ""} loading="eager" fetchPriority="high" decoding="async" width={1024} height={208} className="w-full h-full object-cover opacity-70" />}
                </div>
                <div className="px-4 sm:px-8 pb-6 -mt-10 relative">
                    <div className="flex flex-wrap items-end gap-4">
                        <div className="w-24 h-24 rounded-3xl bg-[var(--surface)] border-4 border-[var(--surface)] shadow-lg overflow-hidden flex items-center justify-center text-3xl font-black text-[var(--primary-text)]">
                            {seller.store_logo || seller.avatar_url ? <img src={seller.store_logo || seller.avatar_url} alt={title || ""} loading="lazy" decoding="async" width={96} height={96} className="w-full h-full object-cover" /> : (seller.name || "U")[0]}
                        </div>
                        <div className="flex-1 min-w-[220px] pt-8"><h1 className="font-arabic font-bold text-2xl text-[var(--text)] flex items-center gap-2">{title}{seller.verified && <span data-testid="seller-verified-badge" role="img" aria-label={tr("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")} title={tr("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")}><BadgeCheck className="w-5 h-5 text-[var(--success)]" /></span>}<TrustBadge trust={seller.seller_trust} /><SellerTypeBadge sellerType={seller.seller_type} /></h1><div className="flex flex-wrap gap-3 mt-2 text-xs text-[var(--text-muted)] font-arabic-body"><span className="flex items-center gap-1"><MapPin className="w-4 h-4" />{[seller.city, seller.country_code].filter(Boolean).join("، ") || tr("الموقع غير محدد")}</span><span className="flex items-center gap-1"><Users className="w-4 h-4" />{seller.followers ?? "—"} {tr("متابع")}</span>{seller.created_at && <span>{tr("عضو منذ")} {new Date(seller.created_at).getFullYear()}</span>}<span className="flex items-center gap-1"><Star className="w-4 h-4 fill-[var(--warning)] text-[var(--warning)]" />{seller.rating_avg ?? "—"} ({seller.rating_count ?? "—"})</span></div></div>
                        {String(user?.id || "") !== String(seller.id) && <Link to={`/chat?to=${encodeURIComponent(seller.id || "")}`} className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm"><MessageCircle className="w-4 h-4" />{tr("تواصل مع المتجر")}</Link>}{(!user || String(user.id) !== String(seller.id)) && <button type="button" onClick={toggleFollow} disabled={followBusy} data-testid="seller-follow-toggle" aria-pressed={following} className="flex items-center gap-2 px-4 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic font-bold text-sm disabled:opacity-50">{following ? <UserCheck className="w-4 h-4" /> : <UserPlus className="w-4 h-4" />}{following ? tr("متابَع") : tr("متابعة")}</button>}<BlockToggleButton userId={seller.id} /><ReportUserButton userId={seller.id} userName={title || ""} />
                    </div>
                    {seller.seller_trust?.badge === true && <div className="mt-4"><TrustEarnedChips trust={seller.seller_trust} />{!(Array.isArray(seller.seller_trust.earned) && seller.seller_trust.earned.length) && <TrustMeaning trust={seller.seller_trust} />}</div>}
                    {seller.verification?.levels && (
                        <div className="mt-4 flex flex-wrap gap-2 font-arabic">
                            {seller.verification.levels.map((level) => (
                                <span key={level.key} className={`rounded-full px-3 py-1 text-[12px] font-bold ${level.status === "verified" ? "bg-[var(--success)]/15 text-[var(--success)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>
                                    {tr(labelOf(VERIFICATION_LEVEL_LABELS, level.key) || level.key)}
                                    {": "}
                                    {tr(labelOf(VERIFICATION_STATUS_LABELS, level.status) || level.status)}
                                </span>
                            ))}
                            {seller.seriousness?.available && (
                                <span className="rounded-full bg-[var(--primary)]/10 text-[var(--primary-text)] px-3 py-1 text-[12px] font-bold">
                                    {tr("سجل الجدية")}: {seller.seriousness.score}/100
                                    {" · "}
                                    {tr(labelOf(SERIOUSNESS_LEVEL_LABELS, seller.seriousness.level) || "")}
                                </span>
                            )}
                        </div>
                    )}
                    {(seller.store_description || seller.bio) && <p className="max-w-3xl mt-5 text-sm leading-7 text-[var(--text-muted)] font-arabic-body">{seller.store_description || seller.bio}</p>}
                    {(() => { const { rows, note } = storeHoursRows(seller.business_hours); const openNow = isStoreOpenNow(seller.business_hours); if (!rows.length && !note) return null; return (
                        <div className="mt-3 text-xs text-[var(--text-muted)] font-arabic-body" data-testid="seller-business-hours">
                            <p className="font-arabic font-bold text-[var(--text)]">{tr("ساعات العمل")}{openNow !== null && <span data-testid="seller-open-now" className={openNow ? " text-[var(--success)]" : " text-[var(--danger)]"}> · {openNow ? tr("مفتوح الآن") : tr("مغلق")}</span>}</p>
                            {rows.map((row) => <p key={row.key} data-testid={`seller-hours-${row.key}`}>{tr(row.label)}: {row.closed ? tr("مغلق") : <span dir="ltr">{row.open} – {row.close}</span>}</p>)}
                            {note && <p>{safeStr(note, 200)}</p>}
                        </div>); })()}
                </div>
            </div>
            <BlockStatusBanner userId={seller.id} />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3"><StoreStat label={tr("الإعلانات النشطة")} value={storeTotal || items.length} icon={<Grid3X3 className="w-4 h-4" />} /><StoreStat label={tr("المتابعون")} value={seller.followers ?? "—"} icon={<Users className="w-4 h-4" />} /><StoreStat label={tr("التقييم")} value={seller.rating_avg ?? "—"} icon={<Star className="w-4 h-4" />} /><StoreStat label={tr("التوثيق")} value={seller.verified ? tr("موثّق") : tr("حساب عادي")} icon={<BadgeCheck className="w-4 h-4" />} /></div>
            {followers && followers.length > 0 && (
                <section data-testid="seller-followers" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4">
                    <h2 className="font-arabic font-bold text-xl text-[var(--text)] mb-2">{tr("المتابعون")}</h2>
                    <ul className="flex flex-wrap gap-2">
                        {followers.map((f) => (
                            <li key={f.id}>
                                <Link to={`/seller/${encodeURIComponent(f.id)}`}
                                    className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-arabic font-bold text-[var(--text)] hover:underline">
                                    {f.display_name || tr("مستخدم")}
                                </Link>
                            </li>
                        ))}
                    </ul>
                    {followers.length < followersTotal && (
                        <button type="button" data-testid="seller-followers-more"
                            onClick={loadMoreFollowers} disabled={followersBusy}
                            className="mt-3 min-h-[44px] px-5 rounded-xl border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)] disabled:opacity-50">
                            {followersBusy ? tr("جاري التحميل...") : tr("عرض المزيد")}
                            {" "}({followers.length} / {followersTotal})
                        </button>
                    )}
                </section>
            )}
            <section data-testid="store-share" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 flex flex-wrap items-center gap-4">
                <div className="bg-[var(--surface)] p-2 rounded-2xl">
                    <QRCodeSVG value={typeof window !== "undefined" ? window.location.href : ""} size={104} />
                </div>
                <div className="space-y-2">
                    <p className="font-arabic font-black text-[var(--text)]">{tr("شارك المتجر")}</p>
                    {seller.store_slug && <p className="text-xs font-latin text-[var(--text-muted)]" dir="ltr">/{seller.country_code?.toLowerCase()}/store/{seller.store_slug}</p>}
                    <button type="button" data-testid="store-share-btn"
                        onClick={() => {
                            const url = window.location.href;
                            if (navigator.share) navigator.share({ title, url })
                                .catch((e) => { if (e?.name !== "AbortError") toast.error(tr("تعذر تنفيذ الإجراء")); });
                            else if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url)
                                .then(() => toast.success(tr("تم نسخ رابط المتجر")))
                                .catch(() => toast.error(tr("تعذر تنفيذ الإجراء")));
                            else toast.error(tr("تعذر تنفيذ الإجراء"));
                        }}
                        className="inline-flex items-center gap-2 min-h-[44px] px-4 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                        <Share2 className="w-4 h-4" />{tr("مشاركة / نسخ الرابط")}
                    </button>
                </div>
            </section>
            <section data-testid="seller-ratings" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 space-y-3">
                <h2 className="font-arabic font-bold text-xl text-[var(--text)]">{tr("التقييمات")}{ratingAgg.average !== null && <span className="text-sm font-latin"> {ratingAgg.average} ({ratingAgg.count})</span>}</h2>
                {ratings.length === 0
                    ? <p className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد تقييمات بعد")}</p>
                    : ratings.map((r) => (
                        <div key={r.id} className="border-b border-[var(--border)] pb-2">
                            <p className="font-arabic font-bold text-sm text-[var(--text)]">{r.buyer?.display_name || tr("مستخدم")} <span className="inline-flex align-middle text-[var(--warning)]" role="img" aria-label={`${r.stars}/5`}>{Array.from({ length: Math.max(0, Math.min(5, r.stars || 0)) }).map((_, i) => <Star key={i} aria-hidden="true" className="w-4 h-4 fill-[var(--warning)]" />)}</span></p>
                            {r.body && <p className="text-sm text-[var(--text-muted)] font-arabic-body">{r.body}</p>}
                        </div>))}
                {ratings.length < ratingsTotal && (
                    <button type="button" data-testid="seller-ratings-more"
                        onClick={loadMoreRatings} disabled={ratingsBusy}
                        className="min-h-[44px] px-5 rounded-xl border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)] disabled:opacity-50">
                        {ratingsBusy ? tr("جاري التحميل...") : tr("عرض المزيد")}
                        {" "}({ratings.length} / {ratingsTotal})
                    </button>
                )}
                {!!user && user.id !== seller.id && ratingItems.length > 0 && (
                    <div className="space-y-2">
                        <p className="font-arabic font-bold text-sm text-[var(--text)]">{tr("قيّم البائع")}</p>
                        <select value={rateListingId || ratingItems[0]?.id || ""} onChange={(e) => setRateListingId(e.target.value)}
                            aria-label={tr("قيّم البائع")} data-testid="rating-listing-picker"
                            className="w-full min-h-[48px] rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2 text-sm font-arabic-body text-[var(--text)]">
                            {ratingItems.map((it) => <option key={it.id} value={it.id}>{it.title || it.id}</option>)}
                        </select>
                        <div className="flex gap-1" role="radiogroup" aria-label={tr("قيّم البائع")}>
                            {[1, 2, 3, 4, 5].map((n) => (
                                <button key={n} type="button" role="radio" aria-checked={stars === n}
                                    data-testid={`rate-star-${n}`} aria-label={`${tr("قيّم البائع")} ${n} / 5`} onClick={() => setStars(n)}
                                    className={`min-w-[44px] min-h-[44px] grid place-items-center ${n <= stars ? "text-[var(--warning)]" : "text-[var(--text-muted)]"}`}><Star aria-hidden="true" className={`w-6 h-6 ${n <= stars ? "fill-[var(--warning)]" : ""}`} /></button>))}
                        </div>
                        <textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500}
                            placeholder={tr("اكتب تعليقك (اختياري)")} aria-label={tr("اكتب تعليقك (اختياري)")}
                            data-testid="rating-comment"
                            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2 text-sm font-arabic-body text-[var(--text)]" />
                        <button type="button" disabled={rateBusy} onClick={submitRating} data-testid="rating-submit"
                            className="rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 font-arabic font-bold text-sm disabled:opacity-50">{tr("إرسال")}</button>
                        {rateMsg && <p role="status" className="text-xs font-arabic-body text-[var(--text-muted)]">{rateMsg}</p>}
                    </div>)}
            </section>
            <section><div className="flex flex-wrap items-center justify-between gap-2 mb-3"><h2 className="font-arabic font-bold text-xl text-[var(--text)]">{tr("كتالوج المتجر")}</h2><span className="text-xs text-[var(--text-muted)] font-arabic-body">{total || items.length} {tr("إعلان")}</span>
                <select value={sort} onChange={(e) => { setSort(e.target.value); fetchFiltered(appliedQuery, facetCategory, e.target.value); }}
                    aria-label={tr("ترتيب النتائج")} data-testid="seller-store-sort"
                    className="min-h-[44px] rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-sm font-arabic-body text-[var(--text)]">
                    <option value="newest">{tr("الأحدث")}</option>
                    <option value="oldest">{tr("الأقدم")}</option>
                    <option value="price_asc">{tr("الأقل سعرًا")}</option>
                    <option value="price_desc">{tr("الأعلى سعرًا")}</option>
                    <option value="views">{tr("الأكثر مشاهدة")}</option>
                </select></div>
            <form onSubmit={submitStoreSearch} className="flex gap-2 mb-3" data-testid="seller-store-search">
                <div className="relative flex-1">
                    <Search className="w-4 h-4 absolute top-1/2 -translate-y-1/2 start-3 text-[var(--text-muted)]" aria-hidden="true" />
                    <input value={storeQuery} onChange={(e) => setStoreQuery(e.target.value.slice(0, 100))}
                        placeholder={tr("ابحث في إعلانات هذا البائع")} aria-label={tr("ابحث في إعلانات هذا البائع")}
                        data-testid="seller-store-search-input" maxLength={100}
                        className="w-full min-h-[48px] rounded-xl border border-[var(--border)] bg-[var(--surface)] ps-9 pe-3 text-sm font-arabic-body text-[var(--text)]" />
                </div>
                <button type="submit" disabled={searching} data-testid="seller-store-search-submit"
                    className="min-h-[48px] px-4 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm disabled:opacity-50 hover:bg-[var(--primary-hover)]">
                    {searching ? tr("جاري التحميل...") : tr("بحث")}
                </button>
                {(appliedQuery || facetCategory) && (
                    <button type="button" onClick={clearStoreSearch} data-testid="seller-store-search-clear"
                        className="min-h-[48px] px-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic font-bold text-sm hover:bg-[var(--surface-elevated)]">
                        {tr("مسح البحث")}
                    </button>)}
            </form>
            {facets.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-4" data-testid="seller-store-facets" role="group" aria-label={tr("كل الفئات")}>
                    <button type="button" aria-pressed={!facetCategory}
                        data-testid="seller-facet-all"
                        className={`min-h-[44px] px-3 rounded-full border text-xs font-arabic font-bold hover:opacity-90 ${!facetCategory ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}
                        onClick={() => pickFacet("")}>
                        {tr("كل الفئات")} ({facets.reduce((n, f) => n + f.count, 0)})
                    </button>
                    {facets.map((f) => (
                        <button key={f.category_id} type="button"
                            aria-pressed={facetCategory === f.category_id}
                            data-testid={`seller-facet-${f.category_id}`}
                            className={`min-h-[44px] px-3 rounded-full border text-xs font-arabic font-bold hover:opacity-90 ${facetCategory === f.category_id ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}
                            onClick={() => pickFacet(f.category_id)}>
                            {catNames[f.category_id] || f.category_id} ({f.count})
                        </button>))}
                </div>)}<div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">{items.map((item) => <Link key={item.id} to={`/listing/${encodeURIComponent(item.id)}`} className="shaary-card-enter bg-[var(--surface)] rounded-2xl overflow-hidden border border-[var(--border)] hover:-translate-y-0.5 hover:shadow-lg transition-all"><div className="aspect-[4/3] bg-[var(--surface-elevated)]">{item.images?.[0] && <img src={optimizeImage(item.images[0], { w: 480 })} srcSet={buildSrcSet(item.images[0], [240, 320, 480, 640])} sizes="(max-width: 640px) 50vw, 320px" alt={item.title || ""} width={480} height={360} className="w-full h-full object-cover" loading="lazy" decoding="async" />}</div><div className="p-3"><div className="font-arabic font-bold text-sm text-[var(--text)] line-clamp-2 min-h-10">{item.title}</div><div className="mt-2 flex justify-between gap-2 text-xs"><PriceDisplay listing={item} /><span className="text-[var(--text-muted)]">{item.views || 0} {tr("مشاهدة")}</span></div></div></Link>)}</div>{items.length === 0 && <div role="status" data-testid="seller-store-empty" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-10 text-center"><p className="text-[var(--text-muted)] font-arabic-body">{(appliedQuery || facetCategory) ? tr("لا نتائج مطابقة") : tr("لا توجد إعلانات نشطة")}</p>{(appliedQuery || facetCategory)
                    ? <button type="button" onClick={clearStoreSearch} data-testid="seller-store-empty-clear" className="mt-4 inline-block rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 font-arabic font-bold text-sm hover:bg-[var(--primary-hover)]">{tr("مسح البحث")}</button>
                    : <Link to="/" className="mt-4 inline-block rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 font-arabic font-bold text-sm">{tr("العودة للرئيسية")}</Link>}</div>}{items.length < total && <div className="mt-4 text-center"><button type="button" onClick={loadMore} disabled={loadingMore} data-testid="seller-listings-more" className="rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 font-arabic font-bold text-sm disabled:opacity-50 hover:bg-[var(--primary-hover)]">{loadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}</button></div>}</section>
        </main>
    );
}

function StoreStat({ label, value, icon }) { return <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 flex items-center gap-3"><div className="w-9 h-9 rounded-xl bg-[var(--primary)]/10 text-[var(--primary-text)] flex items-center justify-center">{icon}</div><div><div className="font-bold font-latin text-lg text-[var(--text)]">{value}</div><div className="text-xs text-[var(--text-muted)] font-arabic-body">{label}</div></div></div>; }
