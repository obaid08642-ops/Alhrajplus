import { useEffect, useState, Fragment, useRef, useCallback } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { Plus, Sparkles, ChevronDown, Flame, Gavel, Clapperboard, Plane, MapPinned } from "lucide-react";
import ListingCard from "@/components/listings/ListingCard";
import PriceDisplay from "@/components/listings/PriceDisplay";
import AdSlot, { safeAdUrl as rawSafeAdUrl } from "@/components/listings/AdSlot";
import { StoryStrip, TrendingSection, RecommendedSection, RecentSection } from "@/components/discovery/HomeDiscovery";
import { PremiumCategoryIcon } from "@/lib/categoryIcons";
import { optimizeImage as rawOptimizeImage, buildSrcSet as rawBuildSrcSet } from "@/lib/imageOptimizer";
import { LISTINGS_PAGE_LIMIT, listingPageState as rawListingPageState, nextListingPageParams as rawNextListingPageParams, appendUniqueById as rawAppendUniqueById } from "@/lib/cursorPaging";
import { PageSEO } from "@/components/SEO";

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; if (typeof v === "string" && !/^\d{1,15}(\.\d{1,4})?$/.test(v.trim())) return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeInt(v, max = 1e9) { return Math.floor(safeNum(v, max)); }
function numOrNull(v) { try { if (v == null) return null; const n = safeNum(v); return n > 0 ? n : null; } catch (_) { return null; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function safeKey(v) { try { const s = typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : ""; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function safeUrl(v) { try { const s = safeStr(v, 2048).trim(); if (!s || /[\s\\]/.test(s)) return ""; if (s.startsWith("/") && !s.startsWith("//")) return s; const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : ""; } catch (_) { return ""; } }
function safeInternalPath(v) { try { const s = safeStr(v, 2048).trim(); return s.startsWith("/") && !s.startsWith("//") && !/[\s\\]/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeDateTime(v) { try { const s = safeStr(v, 64).trim(); if (!s) return null; const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); const d = new Date(s); if (Number.isNaN(d.getTime())) return null; if (m) { const chk = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); if (chk.getUTCFullYear() !== +m[1] || chk.getUTCMonth() !== +m[2] - 1 || chk.getUTCDate() !== +m[3]) return null; } return d.toISOString(); } catch (_) { return null; } }
function safeCountry(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return /^[A-Z]{2}$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeLang(v) { try { const s = typeof v === "string" ? v.trim() : ""; return /^[a-z]{2}(-[A-Za-z]{2})?$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeCurrency(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return /^[A-Z]{3}$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safePrimitives(raw, maxStr = 500) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 100)) { if (k === "__proto__" || k === "constructor" || k === "prototype") continue; try { const v = raw[k]; if (typeof v === "string") out[k] = safeStr(v, maxStr); else if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean" || v === null) out[k] = v; } catch (_) {} } } catch (_) {} return out; }
function safeDeep(v, depth = 0) { try { if (typeof v === "string") return safeStr(v, 1000); if (typeof v === "number") return Number.isFinite(v) ? Math.max(-1e15, Math.min(v, 1e15)) : 0; if (typeof v === "boolean" || v === null) return v; if (depth >= 4) return null; if (Array.isArray(v)) { const out = []; for (const it of v.slice(0, 100)) { try { out.push(safeDeep(it, depth + 1)); } catch (_) { out.push(null); } } return out; } if (isObj(v)) { const out = {}; for (const k of Object.keys(v).slice(0, 100)) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(k) || k === "__proto__" || k === "constructor" || k === "prototype") continue; try { out[k] = safeDeep(v[k], depth + 1); } catch (_) {} } return out; } return null; } catch (_) { return null; } }
function cleanList(raw, cleaner, cap = 200) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, cap)) { let c = null; try { c = cleaner(it); } catch (_) { c = null; } const key = c && (c.id || c.key); if (c && key && !seen.has(key)) { seen.add(key); out.push(c); } } return out; }
function tr(v) { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : safeStr(v, 2000); } catch (_) { return safeStr(v, 2000); } }
function strictPrice(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() : ""; return /^\d{1,12}(\.\d{1,2})?$/.test(s) ? s : ""; } catch (_) { return ""; } }
const SORT_KEYS = ["newest","oldest","price_asc","price_desc","popular","nearest","farthest"];
function safeSort(v) { return SORT_KEYS.includes(v) ? v : "newest"; }
function safeDays(v) { const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : ""; return ["1","7","30"].includes(s) ? s : ""; }
function safeCursor(v) { try { const s = typeof v === "string" ? v : ""; return s.length >= 1 && s.length <= 1024 && !/[\s\\\u0000-\u001f\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff]/.test(s) && s !== "__proto__" ? s : null; } catch (_) { return null; } }
function cleanImages(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 20)) { const u = safeUrl(it); if (u && !seen.has(u)) { seen.add(u); out.push(u); if (out.length >= 10) break; } } return out; }
function cleanListing(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; out.title = safeStr(raw.title, 500); out.description = safeStr(raw.description, 2000); out.city = safeStr(raw.city, 100); out.category = safeKey(raw.category); out.subcategory = safeKey(raw.subcategory); try { if ("price" in raw) out.price = safeNum(raw.price); } catch (_) { delete out.price; } try { out.images = cleanImages(raw.images); } catch (_) { out.images = []; } try { if ("created_at" in raw) out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } return out; }
function cleanListings(raw) { return cleanList(raw, cleanListing, 200); }
function cleanSubcategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; return out; }
function cleanCategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; try { out.subcategories = cleanList(raw.subcategories, cleanSubcategory, 100); } catch (_) { out.subcategories = []; } return out; }
function safeCfObject(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 50)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (typeof v === "string") { const s = safeStr(v, 200); if (s) out[key] = s; } else if (typeof v === "number" && Number.isFinite(v)) out[key] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean") out[key] = v; else if (Array.isArray(v)) { const arr = []; for (const it of v.slice(0, 20)) { if (typeof it === "string") { const s = safeStr(it, 200); if (s && !arr.includes(s)) arr.push(s); } else if (typeof it === "number" && Number.isFinite(it) && !arr.includes(it)) arr.push(it); } if (arr.length) out[key] = arr; } } catch (_) {} } } catch (_) {} return out; }
function cleanLinks(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 60)) { try { if (!isObj(it)) continue; const href = safeInternalPath(it.href); if (!href || seen.has(href)) continue; seen.add(href); out.push({ href, label: safeStr(it.label, 200) }); } catch (_) {} } return out; }
function safeListingPage(data, opts) { let raw = null; try { raw = rawListingPageState(data, opts); } catch (_) { raw = null; } if (!isObj(raw)) { let items = []; try { items = cleanListings(isObj(data) ? data.items : []); } catch (_) { items = []; } return { items, nextCursor: null, hasMore: false }; } let items = []; try { items = cleanListings(raw.items); } catch (_) { items = []; } let nextCursor = null, hasMore = false; try { nextCursor = safeCursor(raw.nextCursor); } catch (_) {} try { hasMore = raw.hasMore === true; } catch (_) {} return { items, nextCursor, hasMore }; }
function nextListingPageParams(opts) { let raw = {}; try { raw = rawNextListingPageParams({ cursor: safeCursor(opts && opts.cursor), page: safeInt(opts && opts.page, 10000) || 1, sort: safeSort(opts && opts.sort) }); } catch (_) { raw = {}; } const out = {}; try { if (isObj(raw)) { const cursor = safeCursor(raw.cursor); if (cursor) out.cursor = cursor; const page = safeInt(raw.page, 10000); if (page > 0) out.page = page; } } catch (_) {} return out; }
function appendUniqueById(prev, next) { const base = cleanListings(prev); const incoming = cleanListings(next); let merged = null; try { merged = rawAppendUniqueById(base, incoming); } catch (_) { merged = null; } const cleaned = cleanListings(merged); if (cleaned.length) return cleaned.slice(0, 500); const seen = new Set(base.map((x) => x.id)); return [...base, ...incoming.filter((x) => !seen.has(x.id))].slice(0, 500); }

function cleanCategories(raw) { return cleanList(raw, cleanCategory, 200); }
function cleanAd(raw) { if (!isObj(raw)) return null; let image = "", link = "", title = ""; try { image = safeUrl(raw.image_url); } catch (_) {} if (!image) return null; try { link = safeUrl(raw.link_url); } catch (_) {} try { title = safeStr(raw.title, 300); } catch (_) {} const out = safeDeep(raw) || {}; out.image_url = image; out.link_url = link; out.title = title; out.id = safeId(raw.id) || image; return out; }
function cleanAds(raw) { return cleanList(raw, cleanAd, 20); }
function safeAdUrl(v) { try { const r = rawSafeAdUrl(v); return safeUrl(r); } catch (_) { return ""; } }
function optimizeImage(v, opts) { const u = safeUrl(v); if (!u) return ""; try { const r = rawOptimizeImage(u, opts); return safeUrl(r) || u; } catch (_) { return u; } }
function buildSrcSet(v, widths) { const u = safeUrl(v); if (!u) return undefined; try { const r = rawBuildSrcSet(u, Array.isArray(widths) ? widths.filter((w) => Number.isInteger(w) && w > 0 && w <= 4096).slice(0, 8) : []); if (typeof r !== "string" || r.length > 4096) return undefined; const parts = r.split(",").map((x) => x.trim()).filter(Boolean); if (!parts.length || parts.length > 8) return undefined; for (const part of parts) { const bits = part.split(/\s+/); if (!safeUrl(bits[0])) return undefined; if (bits[1] && !/^\d+w$/.test(bits[1])) return undefined; } return parts.join(", "); } catch (_) { return undefined; } }
function safeStorage() { try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (_) { return null; } }

export default function HomePage() {
    const i18n = (() => { try { const r = rawUseI18n(); return isObj(r) ? r : {}; } catch (_) { return {}; } })();
    const lang = (() => { try { return safeLang(i18n.lang); } catch (_) { return ""; } })();
    const t = (v) => { try { const r = typeof i18n.t === "function" ? i18n.t(v) : ""; return typeof r === "string" ? safeStr(r, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } };
    const pickName = (obj) => { try { const r = typeof i18n.pickName === "function" ? i18n.pickName(obj) : ""; return safeStr(r, 300); } catch (_) { return ""; } };
    const user = (() => { try { const r = rawUseAuth(); return isObj(r) ? r.user ?? null : null; } catch (_) { return null; } })();
    const country = (() => { try { const r = rawUseCountry(); return isObj(r) ? safeCountry(r.country) : ""; } catch (_) { return ""; } })();
    const [categories, setCategories] = useState([]);
    const [catsLoading, setCatsLoading] = useState(true);
    const [listings, setListings] = useState([]);
    const [loading, setLoading] = useState(true);
    const [layout, setLayout] = useState(() => { try { const st = safeStorage(); return st && st.getItem("hp_layout") === "wide" ? "wide" : "grid"; } catch { return "grid"; } });
    const [showAllCats, setShowAllCats] = useState(false);
    const [page, setPage] = useState(1);
    // Keyset cursor from the last /listings page (next_cursor); null
    // means load-more falls back to offset ?page= (see cursorPaging).
    const [nextCursor, setNextCursor] = useState(null);
    const [hasMore, setHasMore] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [loadError, setLoadError] = useState(false);
    const [reloadKey, setReloadKey] = useState(0);
    const sentinelRef = useRef(null);
    // Dedupe concurrent loadMore() calls — IntersectionObserver can fire twice
    // in rapid succession while the DOM settles. Skip if a fetch is in flight.
    const inflightRef = useRef(false);
    const lastLoadTsRef = useRef(0);
    const safeCategories = cleanCategories(categories);
    const safeListings = cleanListings(listings);
    const safeLayout = layout === "wide" ? "wide" : "grid";
    const safeSetLayout = (v) => setLayout(v === "wide" ? "wide" : "grid");
    const safeShowAllCats = showAllCats === true;
    const safePage = Math.min(safeInt(page, 10000) || 1, 10000);
    const safeNextCursor = safeCursor(nextCursor);
    const safeHasMore = hasMore === true;
    const safeLoading = loading === true;
    const safeLoadingMore = loadingMore === true;
    const safeLoadError = loadError === true;

    useEffect(() => { try { const st = safeStorage(); if (st) st.setItem("hp_layout", layout === "wide" ? "wide" : "grid"); } catch { /* blocked storage: layout just does not persist */ } }, [layout]);

    // Initial load — categories and page 1 of listings load
    // INDEPENDENTLY. Coupling them in one Promise.all meant a slow or
    // failing categories request left "nearby" on skeletons (and a
    // failing listings request discarded good categories), so both
    // sections looked empty/broken together.
    useEffect(() => {
        let cancelled = false;
        setCatsLoading(true);
        api.get("/meta/categories", { params: lang ? { lang, view: "summary" } : { view: "summary" } })
            .then((cats) => { if (!cancelled) setCategories(cleanCategories(cats && cats.data)); })
            .catch(() => { if (!cancelled) setCategories([]); })
            .finally(() => { if (!cancelled) setCatsLoading(false); });
        return () => { cancelled = true; };
    }, [lang, reloadKey]);

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            setLoading(true);
            setLoadError(false);
            setPage(1);
            setNextCursor(null);
            setHasMore(true);
            try {
                const params = { limit: LISTINGS_PAGE_LIMIT, page: 1 };
                if (country) params.country_code = country;
                const lists = await api.get("/listings", { params });
                if (cancelled) return;
                const first = safeListingPage(lists && lists.data);
                const items = first.items;
                setListings(items);
                setNextCursor(first.nextCursor);
                // Preload the first 2 listing images so LCP fires immediately.
                // We inject <link rel="preload"> tags into <head> (one-shot, no React).
                try {
                    items.slice(0, 2).forEach((it) => {
                        try {
                            const url = safeUrl(it && Array.isArray(it.images) ? it.images[0] : "");
                            if (!url) return;
                            const href = optimizeImage(url, { w: 480 });
                            if (!href) return;
                            const l = document.createElement("link");
                            l.rel = "preload";
                            l.as = "image";
                            l.href = href;
                            l.fetchPriority = "high";
                            document.head.appendChild(l);
                        } catch (_) {}
                    });
                } catch (_) {}
                setHasMore(first.hasMore);
            } catch (e) {
                // A failed first load is a user-visible state with retry —
                // never a silent empty feed, and never data in the console.
                if (!cancelled) setLoadError(true);
            } finally { if (!cancelled) setLoading(false); }
        };
        load();
        return () => { cancelled = true; };
    }, [country, reloadKey]);

    // Infinite scroll — fetches the next 20 when the sentinel scrolls into view
    const loadMore = useCallback(async () => {
        if (safeLoadingMore || safeLoading || !safeHasMore) return;
        // Dedupe: skip if a previous call is still in flight, or fired <300ms ago
        if (inflightRef.current) return;
        const now = Date.now();
        if (now - lastLoadTsRef.current < 300) return;
        inflightRef.current = true;
        lastLoadTsRef.current = now;
        setLoadingMore(true);
        // Cursor (keyset) when the last page issued one; offset ?page=
        // fallback otherwise (older backend / cursor rejected below).
        const usedCursor = safeNextCursor;
        try {
            const params = nextListingPageParams({ cursor: usedCursor, page: safePage, sort: "newest" });
            if (country) params.country_code = country;
            const { data } = await api.get("/listings", { params });
            const next = safeListingPage(data, { loaded: safeListings.length });
            setListings((prev) => appendUniqueById(prev, next.items));
            setPage(Math.min(safePage + 1, 10000));
            setNextCursor(next.nextCursor);
            setHasMore(next.hasMore);
        } catch (_) {
            // Transient network error: keep hasMore so the next sentinel
            // intersection retries. Ending the feed here silently killed it
            // for the whole session after a single dropped request. A
            // rejected cursor (422) drops to the offset fallback instead
            // of retrying the same cursor forever.
            if (usedCursor) setNextCursor(null);
        }
        finally { setLoadingMore(false); inflightRef.current = false; }
    }, [country, safePage, safeNextCursor, safeListings.length, safeHasMore, safeLoadingMore, safeLoading]);

    useEffect(() => {
        let io = null;
        try {
            if (!sentinelRef.current || !safeHasMore || typeof IntersectionObserver !== "function") return;
            io = new IntersectionObserver(
                (entries) => { try { if (Array.isArray(entries) && entries[0] && entries[0].isIntersecting === true) loadMore(); } catch (_) {} },
                { rootMargin: "400px" }
            );
            io.observe(sentinelRef.current);
        } catch (_) { return; }
        return () => { try { io.disconnect(); } catch (_) {} };
    }, [loadMore, safeHasMore]);

    const homeCc = country ? country.toLowerCase() : "";
    return (
        <div className="space-y-5 sm:space-y-8 pb-6">
            <PageSEO title={tr("بيع، اشترِ، استأجر، وظّف")}
                description={tr("شاري - سوق رقمي للإعلانات المبوبة في السعودية، الإمارات، الكويت، قطر، البحرين، عُمان ومصر. سيارات، عقارات، إلكترونيات، وظائف وخدمات.")}
                path={homeCc ? `/${homeCc}` : "/"}
                alternates={[...["sa", "ae", "kw", "qa", "bh", "om", "eg"].map((c) => ({ lang: `ar-${c.toUpperCase()}`, path: `/${c}` })), { lang: "x-default", path: "/" }]} />
            <Hero t={t} />
            <QuickActions country={homeCc} />
            <CategoriesStrip categories={safeCategories} loading={catsLoading === true} t={t} pickName={pickName} expanded={safeShowAllCats} onToggle={() => setShowAllCats(!safeShowAllCats)} />
            <StoryStrip />
            <TrendingSection />
            <RecommendedSection />
            <RecentSection />
            {safeLoadError && !safeLoading ? (
                <section className="max-w-7xl mx-auto px-3 sm:px-6" data-testid="home-load-error">
                    <div role="alert" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6 text-center">
                        <p className="font-arabic-body text-sm text-[var(--text-muted)] mb-4">{tr("تعذر تحميل الإعلانات حالياً. تحقق من الاتصال وحاول مرة أخرى.")}</p>
                        <button onClick={() => setReloadKey((k) => (safeInt(k, 1000000) % 1000000) + 1)} className="bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("إعادة المحاولة")}</button>
                    </div>
                </section>
            ) : (
                <NearbySection listings={safeListings} loading={safeLoading} t={t} layout={safeLayout} setLayout={safeSetLayout} loadingMore={safeLoadingMore} hasMore={safeHasMore} sentinelRef={sentinelRef} />
            )}
            <CTASection t={t} user={user} />
        </div>
    );
}

function QuickActions({ country = "" }) {
    const items = [
        { to: country ? `/${country}/deals` : "/deals", Icon: Flame, label: tr("صفقات اليوم"), color: "from-emerald-100 to-red-50 dark:from-emerald-900/20 dark:to-red-900/10" },
        { to: "/auctions", Icon: Gavel, label: tr("مزادات"), color: "from-amber-100 to-yellow-50 dark:from-amber-900/20 dark:to-yellow-900/10" },
        { to: "/reels", Icon: Clapperboard, label: tr("قصص فيديو"), color: "from-pink-100 to-rose-50 dark:from-pink-900/20 dark:to-rose-900/10" },
        { to: "/flights", Icon: Plane, label: tr("حجز طيران"), color: "from-blue-100 to-sky-50 dark:from-blue-900/20 dark:to-sky-900/10" },
        { to: "/map", Icon: MapPinned, label: tr("خريطة"), color: "from-emerald-100 to-green-50 dark:from-emerald-900/20 dark:to-green-900/10" },
    ];
    return (
        <section className="max-w-7xl mx-auto px-3 sm:px-6">
            <div className="grid grid-cols-5 gap-1.5 sm:gap-3">
                {items.map((it) => (
                    <Link key={it.label} to={it.to} data-testid={`quick-${it.label}`} className={`relative bg-gradient-to-br ${it.color} rounded-2xl p-1.5 sm:p-4 border border-[var(--border)] hover:border-[var(--primary)] hover:-translate-y-0.5 transition-all flex flex-col items-center gap-1.5`}>
                        <span className="w-8 h-8 sm:w-12 sm:h-12 rounded-2xl bg-[var(--primary)]/15 text-[var(--primary)] flex items-center justify-center"><it.Icon className="w-5 h-5 sm:w-6 sm:h-6" strokeWidth={2.2} /></span>
                        <span className="font-arabic font-bold text-xs sm:text-sm text-[var(--text)] text-center">{it.label}</span>
                    </Link>
                ))}
            </div>
        </section>
    );
}

function Hero({ t }) {
    return (
        <section className="max-w-7xl mx-auto mt-3 px-3 sm:px-6">
            <div className="relative rounded-3xl overflow-hidden bg-gradient-to-br from-[var(--secondary)] via-[#1A2952] to-[var(--secondary)] grain-overlay shadow-lg">
                <div className="absolute top-0 right-0 w-72 h-72 bg-[var(--primary)]/20 rounded-full blur-3xl"></div>
                <div className="absolute bottom-0 left-0 w-80 h-80 bg-[var(--accent)]/10 rounded-full blur-3xl"></div>
                <div className="relative px-5 py-7 sm:px-12 sm:py-10 flex items-center gap-5">
                    <picture className="hidden sm:block shrink-0"><source media="(min-width: 640px)" srcSet="/logo-haraj-320.png" /><img src="/logo-haraj-72.png" alt={tr("شاري")} width={128} height={128} fetchPriority="high" decoding="async" className="w-24 h-24 lg:w-32 lg:h-32 object-contain drop-shadow-2xl" /></picture>
                    <div className="flex-1">
                        <span className="inline-flex items-center gap-1.5 bg-[var(--primary)]/15 backdrop-blur-md border border-[var(--primary)]/30 text-[var(--primary)] rounded-full px-2.5 py-1 text-xs font-bold mb-2 font-arabic">
                            <Sparkles className="w-3 h-3" /> {tr("مدعوم بالذكاء الاصطناعي")}
                        </span>
                        <h1 className="font-arabic font-black text-2xl sm:text-4xl text-white leading-tight tracking-tight mb-2">
                            {tr("بيع، اشترِ، استأجر،")}<br className="sm:hidden"/> <span className="text-[var(--primary)]">{tr("وظّف")}</span>
                        </h1>
                        <p className="text-white/70 text-xs sm:text-sm font-arabic-body mb-4 max-w-md">{tr("أكبر سوق رقمي للخليج العربي — كل شيء في مكان واحد")}</p>
                        <div className="flex gap-2">
                            <Link to="/post" data-testid="hero-post-btn" className="bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] rounded-full px-4 sm:px-5 py-2 sm:py-2.5 font-bold text-xs sm:text-sm transition-all flex items-center gap-1.5 font-arabic">
                                <Plus className="w-4 h-4" /> {tr("أنشر مجاناً")}
                            </Link>
                            <Link to="/map" data-testid="hero-map-btn" className="bg-white/10 backdrop-blur border border-white/30 text-white rounded-full px-4 sm:px-5 py-2 sm:py-2.5 font-bold text-xs sm:text-sm hover:bg-white/20 transition-all font-arabic">
                                <MapPinned className="w-4 h-4" /> {tr("خريطة قريبة منك")}
                            </Link>
                        </div>
                    </div>
                </div>
            </div>
        </section>
    );
}

function CategoriesStrip({ categories, loading, t, pickName, expanded, onToggle }) {
    const safeCats = cleanCategories(categories);
    const safeExpanded = expanded === true;
    const safeT = (v) => { try { const r = typeof t === "function" ? t(v) : ""; return typeof r === "string" ? safeStr(r, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } };
    const safePick = (c) => { try { const r = typeof pickName === "function" ? pickName(c) : ""; return safeStr(r, 300); } catch (_) { return ""; } };
    const safeToggle = () => { try { if (typeof onToggle === "function") onToggle(); } catch (_) {} };
    const visibleCount = safeExpanded ? Math.min(safeCats.length, 200) : 7;
    const visible = safeCats.slice(0, visibleCount);
    if (loading === true && safeCats.length === 0) {
        return (
            <section className="max-w-7xl mx-auto px-3 sm:px-6" aria-busy="true" data-testid="categories-loading">
                <div className="h-6 w-32 rounded-lg bg-[var(--surface-elevated)] animate-pulse mb-3"></div>
                <div className="grid grid-cols-4 sm:grid-cols-6 lg:grid-cols-7 gap-2 sm:gap-3">
                    {Array.from({ length: 7 }).map((_, i) => <div key={i} className="h-20 rounded-2xl bg-[var(--surface-elevated)] animate-pulse"></div>)}
                </div>
            </section>
        );
    }
    if (safeCats.length === 0) return null;
    return (
        <section className="max-w-7xl mx-auto px-3 sm:px-6">
            <div className="flex items-center justify-between mb-3">
                <h2 className="font-arabic font-black text-lg sm:text-xl text-[var(--text)]">{safeT("sec_categories")}</h2>
                <button data-testid="toggle-categories" onClick={safeToggle} className="text-xs text-[var(--primary)] font-bold font-arabic flex items-center gap-1">
                    {safeExpanded ? tr("عرض أقل") : tr("عرض الكل")} <ChevronDown className={`w-3.5 h-3.5 transition-transform ${safeExpanded ? "rotate-180" : ""}`} />
                </button>
            </div>
            <div className={`grid ${safeExpanded ? "grid-cols-4 sm:grid-cols-6 lg:grid-cols-8" : "grid-cols-4 sm:grid-cols-6 lg:grid-cols-7"} gap-2 sm:gap-3`}>
                {visible.map((c, i) => {
                    return (
                        <Link key={c.key} to={`/category/${encodeURIComponent(c.key)}`} data-testid={`cat-${c.key}`}
                            className="group flex flex-col items-center gap-1.5 p-2 sm:p-3 rounded-2xl bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--primary)] hover:shadow-md hover:-translate-y-0.5 transition-all animate-fade-up"
                            style={{ animationDelay: `${Math.min(i, 50) * 20}ms` }}>
                            <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-[var(--primary)]/15 group-hover:bg-[var(--primary)]/25 flex items-center justify-center transition-all">
                                <PremiumCategoryIcon categoryKey={c.key} size={24} className="text-[var(--primary)]" />
                            </div>
                            <span className="font-arabic font-bold text-xs sm:text-xs text-[var(--text)] text-center line-clamp-1">{safePick(c)}</span>
                        </Link>
                    );
                })}
            </div>
        </section>
    );
}

function NearbySection({ listings, loading, t, layout, setLayout, loadingMore, hasMore, sentinelRef }) {
    const safeListings = cleanListings(listings);
    const safeLoading = loading === true;
    const safeLayout = layout === "wide" ? "wide" : "grid";
    const safeHasMore = hasMore === true;
    const safeLoadingMore = loadingMore === true;
    const safeT = (v) => { try { const r = typeof t === "function" ? t(v) : ""; return typeof r === "string" ? safeStr(r, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } };
    const safeSetLayout = (v) => { try { if (typeof setLayout === "function") setLayout(v === "wide" ? "wide" : "grid"); } catch (_) {} };
    return (
        <section className="max-w-7xl mx-auto px-3 sm:px-6">
            <div className="flex items-center justify-between mb-3 sm:mb-4 gap-2">
                <div>
                    <h2 className="font-arabic font-black text-lg sm:text-xl text-[var(--text)]">{safeT("sec_nearby")}</h2>
                    <p className="text-xs sm:text-xs text-[var(--text-muted)] font-arabic-body">{safeT("sec_nearby_sub")}</p>
                </div>
                <div className="flex items-center gap-2">
                    <div className="bg-[var(--surface-elevated)] rounded-full p-1 flex border border-[var(--border)]">
                        <button data-testid="safeLayout-grid" onClick={() => safeSetLayout("grid")} className={`px-2.5 py-1 rounded-full text-xs font-arabic font-bold ${safeLayout === "grid" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "text-[var(--text-muted)]"}`}>{safeT("layout_grid")}</button>
                        <button data-testid="safeLayout-wide" onClick={() => safeSetLayout("wide")} className={`px-2.5 py-1 rounded-full text-xs font-arabic font-bold ${safeLayout === "wide" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "text-[var(--text-muted)]"}`}>{safeT("layout_wide")}</button>
                    </div>
                </div>
            </div>
            {safeLoading ? (
                <div className={safeLayout === "wide" ? "space-y-3" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3"}>
                    {Array.from({ length: 8 }).map((_, i) => <div key={i} className={`${safeLayout === "wide" ? "h-28" : "aspect-[4/3]"} rounded-2xl bg-[var(--surface-elevated)] animate-pulse`}></div>)}
                </div>
            ) : safeListings.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)]" data-testid="home-empty">
                    <p className="font-arabic font-black text-base text-[var(--text)] mb-1">{tr("السوق يبدأ بإعلانك")}</p>
                    <p className="text-[var(--text-muted)] font-arabic-body text-sm mb-4">{tr("لا توجد إعلانات هنا بعد — انشر إعلانك مجانًا وكن أول من يبيع")}</p>
                    <Link to="/post" data-testid="home-empty-post-btn" className="inline-flex items-center min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-6 py-2.5 font-bold text-sm hover:bg-[var(--primary-hover)] font-arabic">{tr("انشر إعلانك مجانًا")}</Link>
                </div>
            ) : safeLayout === "wide" ? (
                <div className="space-y-3">
                    {safeListings.map((l, i) => (
                        <Fragment key={l.id}>
                            <WideListingCard listing={l} />
                            {i === 4 && <AdSlotInline />}
                        </Fragment>
                    ))}
                </div>
            ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    {safeListings.map((l, i) => (
                        <Fragment key={l.id}>
                            <ListingCard listing={l} compact />
                            {(i === 7 || i === 15) && <AdSlotInline />}
                        </Fragment>
                    ))}
                </div>
            )}

            {/* Infinite-scroll sentinel + skeleton row for next page */}
            {!safeLoading && safeHasMore && (
                <div ref={sentinelRef} className="mt-4">
                    {safeLoadingMore && (
                        <div className={safeLayout === "wide" ? "space-y-3" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3"}>
                            {Array.from({ length: 4 }).map((_, i) => (
                                <div key={i} className={`${safeLayout === "wide" ? "h-28" : "aspect-[4/3]"} rounded-2xl bg-[var(--surface-elevated)] animate-pulse`}></div>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}

function AdSlotInline() {
    const i18n = (() => { try { const r = rawUseI18n(); return isObj(r) ? r : {}; } catch (_) { return {}; } })();
    const t = (v) => { try { const r = typeof i18n.t === "function" ? i18n.t(v) : ""; return typeof r === "string" ? safeStr(r, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } };
    const [ads, setAds] = useState([]);
    useEffect(() => { let cancelled = false; api.get("/ads", { params: { placement: "home_middle" } }).then(({ data }) => { if (!cancelled) setAds(cleanAds(data)); }).catch(() => {}); return () => { cancelled = true; }; }, []);
    const ad = cleanAds(ads)[0];
    if (!ad) return null;
    const title = ad.title;
    // No usable link: render a plain card, not href="#" target="_blank"
    // (which opened a duplicate home tab). Unsafe schemes are dropped by
    // safeAdUrl, matching AdSlot.
    const linkUrl = safeAdUrl(ad.link_url);
    const cardClass = "group bg-[var(--surface)] rounded-2xl overflow-hidden border border-[var(--border)] hover:border-[var(--primary)] transition-all relative block";
    const inner = (
        <>
            <div className="aspect-[4/3] overflow-hidden">
                <img src={optimizeImage(ad.image_url, { w: 768 })} srcSet={buildSrcSet(ad.image_url, [320, 480, 768, 1024])} sizes="(max-width: 768px) 100vw, 768px" alt={title} loading="lazy" decoding="async" width={768} height={576} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
            </div>
            <div className="p-2.5">
                <div className="flex items-center gap-1 mb-1">
                    <span className="bg-[var(--accent)]/15 text-[var(--accent)] text-[8px] font-bold px-1.5 py-0.5 rounded font-arabic">{t("ad_label")}</span>
                </div>
                <h3 className="font-arabic font-bold text-sm text-[var(--text)] line-clamp-2">{title}</h3>
            </div>
        </>
    );
    return linkUrl ? (
        <a href={linkUrl} target="_blank" rel="noopener noreferrer" data-testid="ad-inline" className={cardClass}>{inner}</a>
    ) : (
        <div data-testid="ad-inline" className={cardClass}>{inner}</div>
    );
}

function WideListingCard({ listing }) {
    const safeListing = cleanListing(listing);
    if (!safeListing) return null;
    const safeImage = safeListing.images[0] || "";
    return (
        <Link to={`/listing/${encodeURIComponent(safeListing.id)}`} className="group flex bg-[var(--surface)] rounded-2xl overflow-hidden border border-[var(--border)] hover:border-[var(--primary)] hover:shadow-lg transition-all">
            <div className="w-32 sm:w-48 shrink-0 aspect-square overflow-hidden bg-[var(--surface-elevated)]">
                {safeImage ? (
                    <img src={optimizeImage(safeImage, { w: 480 })} srcSet={buildSrcSet(safeImage, [240, 320, 480, 640])} sizes="(max-width: 640px) 128px, 192px" alt={safeListing.title} loading="lazy" decoding="async" width={480} height={480} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                ) : <div className="w-full h-full bg-gradient-to-br from-[var(--surface-elevated)] to-[var(--primary)]/10 flex flex-col items-center justify-center gap-2 p-3 text-center"><span className="text-[var(--primary)]"><PremiumCategoryIcon categoryKey={safeListing.category} subcategoryKey={safeListing.subcategory} size={30} /></span><span className="text-xs font-arabic font-bold text-[var(--text)] line-clamp-3">{safeListing.title}</span></div>}
            </div>
            <div className="flex-1 p-3 sm:p-4 flex flex-col justify-between min-w-0">
                <div>
                    <h3 className="font-arabic font-bold text-sm sm:text-base text-[var(--text)] line-clamp-2 mb-1 group-hover:text-[var(--primary)]">{safeListing.title}</h3>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body line-clamp-2">{safeListing.description}</p>
                </div>
                <div className="flex items-baseline justify-between mt-2 gap-2">
                    <div><PriceDisplay listing={safeListing} size="wide" /></div>
                    <span className="text-xs text-[var(--text-muted)] font-arabic-body truncate">{safeListing.city}</span>
                </div>
            </div>
        </Link>
    );
}

function CTASection({ t, user }) {
    const hasUser = (() => { try { return !!user; } catch (_) { return false; } })();
    const safeT = (v) => { try { const r = typeof t === "function" ? t(v) : ""; return typeof r === "string" ? safeStr(r, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } };
    if (hasUser) return null;
    return (
        <section className="max-w-7xl mx-auto px-3 sm:px-6 mt-6">
            <div className="rounded-3xl bg-gradient-to-r from-[var(--secondary)] to-[#1A2952] dark:from-[var(--surface)] dark:to-[var(--surface-elevated)] p-5 sm:p-10 border border-[var(--border)] relative overflow-hidden">
                <div className="absolute top-0 right-0 w-64 h-64 bg-[var(--primary)]/10 rounded-full blur-3xl"></div>
                <div className="relative">
                    <h3 className="font-arabic font-black text-lg sm:text-2xl text-white dark:text-[var(--text)] mb-2">{tr("انضم اليوم — مجاناً تماماً")}</h3>
                    <p className="text-white/80 dark:text-[var(--text-muted)] font-arabic-body mb-4 text-xs sm:text-sm">{tr("سجّل في دقيقة وابدأ البيع والشراء")}</p>
                    <Link to="/register" data-testid="cta-register-btn" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-5 py-2 font-bold text-xs sm:text-sm hover:bg-[var(--primary-hover)] font-arabic">{safeT("register")}</Link>
                </div>
            </div>
        </section>
    );
}
