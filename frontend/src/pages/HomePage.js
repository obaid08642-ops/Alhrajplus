import { useEffect, useState, Fragment, useRef, useCallback, lazy, Suspense } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { Plus, ChevronDown, Flame, Gavel, Clapperboard, MapPinned, CarFront, Building2, Smartphone, Gift, Megaphone } from "lucide-react";
import { CategoryIcon } from "@/components/ui";
// ListingCard (trust/decision/price-alert/hide-mute chain) only
// renders once the listings request resolves, so its chunk loads
// in parallel with that fetch instead of blocking first paint.
const ListingCard = lazy(() => import("@/components/listings/ListingCard"));
import PriceDisplay from "@/components/listings/PriceDisplay";
// Discovery sections sit below the carousel/categories and each
// self-fetches: lazy so their code stays out of the entry chunk
// (first paint is carousel + categories + listing grid).
const HomeDiscoveryModule = () => import("@/components/discovery/HomeDiscovery");
const StoryStrip = lazy(() => HomeDiscoveryModule().then((m) => ({ default: m.StoryStrip })));
const TrendingSection = lazy(() => HomeDiscoveryModule().then((m) => ({ default: m.TrendingSection })));
const RecommendedSection = lazy(() => HomeDiscoveryModule().then((m) => ({ default: m.RecommendedSection })));
const RecentSection = lazy(() => HomeDiscoveryModule().then((m) => ({ default: m.RecentSection })));
const LatestSection = lazy(() => HomeDiscoveryModule().then((m) => ({ default: m.LatestSection })));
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
function nextListingPageParams(opts) { let raw = {}; try { raw = rawNextListingPageParams({ cursor: safeCursor(opts && opts.cursor), page: safeInt(opts && opts.page, 10000) || 1, sort: safeSort(opts && opts.sort) }); } catch (_) { raw = {}; } const out = {}; try { if (isObj(raw)) { const cursor = safeCursor(raw.cursor); if (cursor) out.cursor = cursor; const page = safeInt(raw.page, 10000); if (page > 0) out.page = page; const limit = safeInt(raw.limit, 100); if (limit > 0) out.limit = limit; } } catch (_) {} return out; }
function appendUniqueById(prev, next) { const base = cleanListings(prev); const incoming = cleanListings(next); let merged = null; try { merged = rawAppendUniqueById(base, incoming); } catch (_) { merged = null; } const cleaned = cleanListings(merged); if (cleaned.length) return cleaned.slice(0, 500); const seen = new Set(base.map((x) => x.id)); return [...base, ...incoming.filter((x) => !seen.has(x.id))].slice(0, 500); }

function cleanCategories(raw) {
    // /meta/categories answers { items: [...] }; treating the wrapper
    // as the list silently emptied the home categories section.
    const rows = Array.isArray(raw) ? raw : (isObj(raw) && Array.isArray(raw.items) ? raw.items : []);
    const out = [], seen = new Set();
    for (const it of rows.slice(0, 200)) {
        let c = null; try { c = cleanCategory(it); } catch (_) { c = null; }
        if (c && c.key && !seen.has(c.key)) { seen.add(c.key); out.push(c); }
    }
    return out;
}
// Instant fallback catalog (real taxonomy keys): the categories grid
// is core home navigation and must never vanish while the request is
// slow or failing. Live API rows replace it as soon as they arrive.
const FALLBACK_CATEGORIES = [
    ["cars", "السيارات", "Cars"], ["realestate", "العقار", "Real estate"], // i18n-data: taxonomy name_ar/name_en fallback data
    ["phones", "جوالات وتابلت", "Phones & tablets"], ["electronics", "إلكترونيات", "Electronics"], // i18n-data: taxonomy name_ar/name_en fallback data
    ["jobs", "وظائف", "Jobs"], ["services", "خدمات", "Services"], // i18n-data: taxonomy name_ar/name_en fallback data
    ["furniture", "الأثاث والمنزل", "Furniture & home"], ["livestock", "مواشي وحيوانات وطيور", "Livestock & pets"], // i18n-data: taxonomy name_ar/name_en fallback data
    ["personal", "أزياء ومستلزمات شخصية", "Fashion & personal"], ["beauty_health", "صحة وجمال", "Health & beauty"], // i18n-data: taxonomy name_ar/name_en fallback data
    ["kids", "أطفال ورضع", "Kids & babies"], ["games", "ألعاب إلكترونية", "Video games"], // i18n-data: taxonomy name_ar/name_en fallback data
    ["sports", "رياضة ولياقة", "Sports & fitness"], ["garden", "نباتات وحدائق", "Plants & garden"], // i18n-data: taxonomy name_ar/name_en fallback data
    ["books", "كتب ودورات", "Books & courses"], ["food", "أطعمة ومأكولات", "Food"], // i18n-data: taxonomy name_ar/name_en fallback data
    ["business", "أعمال ومشاريع", "Business"], ["equipment", "معدات وآليات", "Equipment"], // i18n-data: taxonomy name_ar/name_en fallback data
    ["tickets_events", "تذاكر وفعاليات", "Tickets & events"], ["auctions", "مزادات", "Auctions"], // i18n-data: taxonomy name_ar/name_en fallback data
].map(([key, name_ar, name_en]) => ({ key, name: name_ar, name_ar, name_en, subcategories: [] }));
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
    const [catsError, setCatsError] = useState(false);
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
    // Flight booking is removed from the home surface only (brief);
    // the feature and its routes elsewhere are untouched.
    const liveCategories = cleanCategories(categories)
        .filter((c) => !["flights", "flight", "travel_tickets"].includes(c.key));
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
        setCatsError(false);
        api.get("/meta/categories", { params: lang ? { lang, view: "summary" } : { view: "summary" } })
            // Workers returns { items, country }; the Python backend
            // returns a bare array. Reading only the array form left
            // the home categories section permanently empty in prod.
            .then((cats) => { if (!cancelled) setCategories(cleanCategories(Array.isArray(cats?.data) ? cats.data : cats?.data?.items)); })
            .catch(() => { if (!cancelled) { setCategories([]); setCatsError(true); } })
            .finally(() => { if (!cancelled) setCatsLoading(false); });
        return () => { cancelled = true; };
    }, [country, lang, reloadKey]);

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            setLoading(true);
            setLoadError(false);
            setPage(1);
            setNextCursor(null);
            setHasMore(true);
            try {
                const params = { limit: LISTINGS_PAGE_LIMIT, page: 1, view: "card" };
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
                    document.head.querySelectorAll('link[data-home-preload="1"]')
                        .forEach((el) => el.remove());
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
                            l.dataset.homePreload = "1";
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
            const params = { ...nextListingPageParams({ cursor: usedCursor, page: safePage, sort: "newest" }), view: "card" };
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
            <h1 className="sr-only">{tr("بيع، اشترِ، استأجر، وظّف")}</h1>
            <HomeCarousel country={homeCc} />
            <CategoriesStrip categories={liveCategories} loading={catsLoading === true} error={catsError === true} onRetry={() => setReloadKey((k) => (safeInt(k, 1000000) % 1000000) + 1)} t={t} pickName={pickName} expanded={safeShowAllCats} onToggle={() => setShowAllCats(!safeShowAllCats)} />
            <HomeChips country={homeCc} />
            <Suspense fallback={null}>
                <StoryStrip />
                <TrendingSection />
                <RecommendedSection />
                <RecentSection />
                <LatestSection />
            </Suspense>
            {safeLoadError && !safeLoading ? (
                <section className="max-w-7xl mx-auto px-[14px] sm:px-6" data-testid="home-load-error">
                    <div role="alert" className="bg-[var(--surface)] border border-[var(--border)] rounded-[20px] p-6 text-center">
                        <p className="font-arabic-body text-sm text-[var(--text-muted)] mb-4">{tr("تعذر تحميل الإعلانات حالياً. تحقق من الاتصال وحاول مرة أخرى.")}</p>
                        <button type="button" onClick={() => setReloadKey((k) => (safeInt(k, 1000000) % 1000000) + 1)} className="min-h-[48px] bg-[var(--primary)] text-[var(--on-primary)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">{tr("إعادة المحاولة")}</button>
                    </div>
                </section>
            ) : (
                <NearbySection listings={safeListings} loading={safeLoading} t={t} layout={safeLayout} setLayout={safeSetLayout} loadingMore={safeLoadingMore} hasMore={safeHasMore} sentinelRef={sentinelRef} />
            )}
            <CTASection t={t} user={user} />
        </div>
    );
}

const CAROUSEL_AUTOPLAY_MS = 4000;

function HomeCarousel({ country = "" }) {
    // Always multi-slide: the evergreen destinations (post, cars,
    // real estate, phones/electronics, free section) are real routes
    // that exist regardless of inventory, so the carousel never
    // collapses to one card. Orange deals and black auctions cards
    // join ONLY when those surfaces actually have content (checked
    // against the same endpoints their pages use) — no unbacked claim.
    // Artwork is original inline SVG + Lucide icons; no external images.
    const [hasDeals, setHasDeals] = useState(false);
    const [hasAuctions, setHasAuctions] = useState(false);
    const [index, setIndex] = useState(0);
    const [paused, setPaused] = useState(false);
    const [reducedMotion, setReducedMotion] = useState(false);
    const [cycle, setCycle] = useState(0);
    const touchX = useRef(null);
    // Remaining autoplay time, so hover/touch/focus pauses resume the
    // same slide (and its progress bar) instead of restarting it.
    const remainingRef = useRef(CAROUSEL_AUTOPLAY_MS);
    const cycleRef = useRef(0);
    const bumpCycle = () => { cycleRef.current += 1; setCycle(cycleRef.current); };
    useEffect(() => {
        let cancelled = false;
        const countOf = (data) => {
            const rows = Array.isArray(data) ? data
                : (Array.isArray(data?.items) ? data.items : []);
            return rows.length;
        };
        api.get("/deals/today", { params: { limit: 1 } })
            .then((r) => { if (!cancelled) setHasDeals(countOf(r && r.data) > 0); })
            .catch(() => {});
        api.get("/auctions/active", { params: { limit: 1 } })
            .then((r) => { if (!cancelled) setHasAuctions(countOf(r && r.data) > 0); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [country]);
    useEffect(() => {
        let mq = null;
        const onChange = () => setReducedMotion(mq.matches === true);
        try {
            mq = window.matchMedia("(prefers-reduced-motion: reduce)");
            onChange();
            mq.addEventListener("change", onChange);
        } catch (_) { return undefined; }
        return () => { try { mq.removeEventListener("change", onChange); } catch (_) {} };
    }, []);
    const cat = (key) => (country ? `/${country}/category/${key}` : `/category/${key}`);
    const slides = [
        { key: "post", to: "/post", Icon: Megaphone, title: tr("أضف إعلانك"), subtitle: tr("انشر إعلانك مجاناً في دقائق"), cta: tr("أنشر مجاناً"), bg: "var(--lime)", fg: "var(--on-lime)", testid: "home-carousel-post" },
        ...(hasDeals ? [{ key: "deals", to: country ? `/${country}/deals` : "/deals", Icon: Flame, title: tr("صفقات اليوم"), subtitle: tr("صفقات مختارة لك اليوم"), cta: tr("عرض الكل"), bg: "var(--primary)", fg: "var(--on-primary)", testid: "home-carousel-deals" }] : []),
        ...(hasAuctions ? [{ key: "auctions", to: "/auctions", Icon: Gavel, title: tr("المزادات"), subtitle: tr("زايد واكسب أفضل الأسعار"), cta: tr("عرض الكل"), bg: "var(--secondary)", fg: "var(--secondary-fg)", testid: "home-carousel-auctions" }] : []),
        { key: "cars", to: cat("cars"), Icon: CarFront, title: tr("سيارات"), subtitle: tr("سيارات جديدة ومستعملة بالقرب منك"), cta: tr("عرض الكل"), bg: "color-mix(in srgb, var(--primary-tint-bg) 55%, var(--primary-tint))", fg: "var(--text)", testid: "home-carousel-cars" },
        { key: "realestate", to: cat("realestate"), Icon: Building2, title: tr("عقارات"), subtitle: tr("شقق وفلل وأراضٍ للبيع والإيجار"), cta: tr("عرض الكل"), bg: "color-mix(in srgb, var(--secondary) 78%, var(--primary))", fg: "var(--secondary-fg)", testid: "home-carousel-realestate" },
        { key: "phones", to: cat("phones"), Icon: Smartphone, title: tr("هواتف وإلكترونيات"), subtitle: tr("أحدث الهواتف والأجهزة بأسعار منافسة"), cta: tr("عرض الكل"), bg: "color-mix(in srgb, var(--primary) 72%, var(--secondary))", fg: "var(--on-primary)", testid: "home-carousel-phones" },
        { key: "free", to: "/free", Icon: Gift, title: tr("القسم المجاني"), subtitle: tr("عطاءات مجانية وإعادة استخدام"), cta: tr("عرض الكل"), bg: "color-mix(in srgb, var(--lime) 62%, var(--surface))", fg: "var(--on-lime)", testid: "home-carousel-free" },
    ];
    const safeIndex = slides.length ? Math.min(index, slides.length - 1) : 0;
    useEffect(() => { if (index !== safeIndex) setIndex(safeIndex); }, [index, safeIndex]);
    const jumpTo = useCallback((i) => {
        remainingRef.current = CAROUSEL_AUTOPLAY_MS;
        bumpCycle();
        setIndex(i);
    }, []);
    useEffect(() => {
        if (paused || reducedMotion || slides.length < 2) return undefined;
        const started = Date.now();
        const epoch = cycleRef.current;
        const id = setTimeout(() => {
            remainingRef.current = CAROUSEL_AUTOPLAY_MS;
            bumpCycle();
            setIndex((i) => (i + 1) % slides.length);
        }, Math.max(remainingRef.current, 0));
        return () => {
            clearTimeout(id);
            // A manual jump / fired timer already reset the budget and
            // bumped the epoch; only a plain pause banks elapsed time.
            if (cycleRef.current === epoch) {
                remainingRef.current = Math.max(remainingRef.current - (Date.now() - started), 0);
            }
        };
    }, [paused, reducedMotion, safeIndex, cycle, slides.length]);
    const go = (dir) => jumpTo((safeIndex + dir + slides.length) % slides.length);
    const onTouchStart = (e) => { setPaused(true); touchX.current = e.touches?.[0]?.clientX ?? null; };
    const onTouchEnd = (e) => {
        const start = touchX.current;
        const end = e.changedTouches?.[0]?.clientX ?? null;
        touchX.current = null;
        setPaused(false);
        if (start == null || end == null || Math.abs(end - start) < 40) return;
        // Swipe follows the reading direction: in RTL a leftward swipe
        // advances, in LTR a rightward one does.
        const rtl = typeof document !== "undefined" && document.documentElement.dir === "rtl";
        go((end < start) === rtl ? 1 : -1);
    };
    const rtl = typeof document !== "undefined" && document.documentElement.dir === "rtl";
    return (
        <section className="max-w-7xl mx-auto px-[14px] sm:px-6" data-testid="home-carousel"
            aria-roledescription="carousel" aria-label={tr("أضف إعلانك")}
            onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
            onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
            <div className="relative overflow-hidden rounded-[22px]" style={{ height: 148 }}
                onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
                <div className="flex h-full transition-transform duration-300 motion-reduce:transition-none"
                    style={{ transform: `translateX(${safeIndex * (rtl ? 100 : -100)}%)` }}>
                    {slides.map((s, i) => (
                        <Link key={s.key} to={s.to} data-testid={s.testid}
                            aria-hidden={i !== safeIndex} tabIndex={i === safeIndex ? 0 : -1}
                            aria-roledescription="slide" aria-label={`${i + 1} / ${slides.length}: ${s.title}`}
                            className="relative flex h-full w-full shrink-0 items-center justify-between gap-3 overflow-hidden px-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)] sm:px-8"
                            style={{ background: s.bg, color: s.fg }}>
                            {/* Original decorative SVG: concentric arcs +
                                dot grid, tinted by the slide foreground. */}
                            <svg aria-hidden="true" focusable="false" viewBox="0 0 200 200"
                                className="pointer-events-none absolute -top-16 end-[-40px] h-[220px] w-[220px] opacity-25">
                                <circle cx="150" cy="60" r="34" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                <circle cx="150" cy="60" r="58" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 7" />
                                <circle cx="150" cy="60" r="84" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                <circle cx="150" cy="60" r="112" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 9" />
                                {Array.from({ length: 4 }).map((_, r) => Array.from({ length: 5 }).map((__, c) => (
                                    <circle key={`${r}-${c}`} cx={18 + c * 14} cy={150 + r * 14} r="2.2" fill="currentColor" />
                                )))}
                            </svg>
                            <span className="relative z-10 flex min-w-0 flex-col items-start gap-1.5">
                                <span className="font-arabic text-[26px] font-bold leading-tight">{s.title}</span>
                                <span className="font-arabic-body text-[14px] leading-snug opacity-80">{s.subtitle}</span>
                                <span className="mt-1 inline-flex min-h-[44px] items-center gap-1 rounded-full border border-current px-4 font-arabic text-[14px] font-bold"
                                    style={{ backgroundColor: "color-mix(in srgb, currentColor 10%, transparent)" }}>
                                    {s.key === "post" ? <Plus className="h-4 w-4" strokeWidth={3} aria-hidden="true" /> : null}
                                    {s.cta}
                                </span>
                            </span>
                            <span aria-hidden="true" className="relative z-10 hidden h-[76px] w-[76px] shrink-0 items-center justify-center rounded-full border border-current min-[400px]:flex sm:h-[92px] sm:w-[92px]"
                                style={{ backgroundColor: "color-mix(in srgb, currentColor 14%, transparent)" }}>
                                <s.Icon className="h-9 w-9 sm:h-11 sm:w-11" strokeWidth={1.6} aria-hidden="true" />
                            </span>
                        </Link>
                    ))}
                </div>
                {/* Thin autoplay progress for the current slide; frozen
                    while paused, absent under reduced motion. */}
                {!reducedMotion && slides.length > 1 && (
                    <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[3px]"
                        style={{ color: slides[safeIndex].fg, backgroundColor: "color-mix(in srgb, currentColor 18%, transparent)" }}>
                        <div key={`${safeIndex}-${cycle}`} data-testid="home-carousel-progress"
                            className="home-carousel-progress h-full"
                            style={{
                                backgroundColor: "currentColor",
                                opacity: 0.55,
                                animationDuration: `${CAROUSEL_AUTOPLAY_MS}ms`,
                                animationPlayState: paused ? "paused" : "running",
                                transformOrigin: rtl ? "right" : "left",
                            }} />
                    </div>
                )}
            </div>
            {slides.length > 1 && (
                <div className="flex items-center justify-center" data-testid="home-carousel-dots">
                    {slides.map((s, i) => (
                        <button key={s.key} type="button" data-testid={`home-carousel-dot-${s.key}`}
                            aria-label={`${tr("الشريحة")} ${i + 1}`}
                            aria-current={i === safeIndex ? "true" : undefined}
                            onClick={() => jumpTo(i)}
                            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
                            <span className="block h-2 rounded-full transition-all motion-reduce:transition-none"
                                style={{ width: i === safeIndex ? 20 : 8, backgroundColor: i === safeIndex ? "var(--primary-strong)" : "var(--border-strong)" }} />
                        </button>
                    ))}
                </div>
            )}
        </section>
    );
}

function HomeChips({ country = "" }) {
    const items = [
        { to: country ? `/${country}/deals` : "/deals", Icon: Flame, label: tr("صفقات اليوم"), testid: "quick-deals" },
        { to: "/auctions", Icon: Gavel, label: tr("مزادات"), testid: "quick-auctions" },
        { to: "/reels", Icon: Clapperboard, label: tr("قصص"), testid: "quick-reels" },
        { to: "/map", Icon: MapPinned, label: tr("الخريطة"), testid: "quick-map" },
    ];
    return (
        <section className="max-w-7xl mx-auto px-[14px] sm:px-6">
            <div className="flex gap-2 overflow-x-auto pb-1" data-testid="home-chips">
                {items.map((it) => (
                    <Link key={it.testid} to={it.to} data-testid={it.testid}
                        className="inline-flex min-h-[48px] shrink-0 items-center gap-1.5 rounded-pill border border-[var(--border)] bg-[var(--surface)] px-4 font-arabic text-[14px] font-bold text-[var(--text)] transition-colors hover:border-[var(--primary-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
                        <it.Icon className="h-4 w-4 text-[var(--primary-strong)]" aria-hidden="true" />
                        {it.label}
                    </Link>
                ))}
            </div>
        </section>
    );
}

function CategoriesStrip({ categories, loading, error, onRetry, t, pickName, expanded, onToggle }) {
    const browseCc = (() => { try { const r = rawUseCountry(); return isObj(r) ? safeCountry(r.country) : ""; } catch (_) { return ""; } })();
    const ccPrefix = typeof browseCc === "string" && /^[A-Za-z]{2}$/.test(browseCc)
        ? `/${browseCc.toLowerCase()}` : "";
    const safeCats = cleanCategories(categories);
    const cats = safeCats.length ? safeCats : FALLBACK_CATEGORIES;
    const safeExpanded = expanded === true;
    const safeT = (v) => { try { const r = typeof t === "function" ? t(v) : ""; return typeof r === "string" ? safeStr(r, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } };
    const safePick = (c) => { try { const r = typeof pickName === "function" ? pickName(c) : ""; return safeStr(r, 300) || safeStr(c && c.name_ar, 300) || safeStr(c && c.key, 300); } catch (_) { return safeStr(c && c.key, 300); } };
    const safeToggle = () => { try { if (typeof onToggle === "function") onToggle(); } catch (_) {} };
    if (loading === true && safeCats.length === 0) {
        return (
            <section className="max-w-7xl mx-auto px-[14px] sm:px-6" aria-busy="true" data-testid="categories-loading">
                <div className="h-6 w-32 rounded-lg bg-[var(--surface-elevated)] animate-pulse mb-3"></div>
                <div className="grid grid-cols-4 lg:grid-cols-8 gap-2 sm:gap-3">
                    {Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-[104px] rounded-[22px] bg-[var(--skeleton)] animate-pulse"></div>)}
                </div>
            </section>
        );
    }
    if (safeCats.length === 0) {
        // A failed categories request is a visible, retryable state --
        // silently returning null is what made the section "absent".
        if (error !== true) return null;
        return (
            <section className="max-w-7xl mx-auto px-[14px] sm:px-6" data-testid="categories-error">
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-[var(--border)] bg-[var(--surface)] p-4">
                    <p className="font-arabic-body text-[14px] text-[var(--text-muted)]">{tr("تعذر تحميل الفئات حالياً.")}</p>
                    <button type="button" data-testid="categories-retry" onClick={() => { try { if (typeof onRetry === "function") onRetry(); } catch (_) {} }} className="min-h-[48px] rounded-pill bg-[var(--primary)] px-5 font-arabic text-[14px] hover:opacity-90 font-bold text-[var(--on-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">{tr("إعادة المحاولة")}</button>
                </div>
            </section>
        );
    }
    // Collapsed = exactly two rows at every width (4x2 / 6x2 / 8x2);
    // rows beyond the breakpoint stay mounted but hidden so expanding
    // is instant and layout never jumps.
    const visible = safeExpanded ? cats : cats.slice(0, 16);
    const rowClass = (i) => {
        if (safeExpanded || i < 8) return "flex";
        if (i < 12) return "hidden sm:flex";
        return "hidden lg:flex";
    };
    return (
        <section className="max-w-7xl mx-auto px-[14px] sm:px-6" data-testid="home-categories" aria-busy={loading === true || undefined}>
            <div className="flex items-end justify-between gap-3 mb-3">
                <div>
                    <h2 className="font-arabic font-bold text-[20px] leading-tight text-[var(--text)]">{safeT("sec_categories")}</h2>
                    <p className="font-arabic-body text-[14px] text-[var(--text-muted)]">{tr("تصفح حسب القسم واعثر على ما تريد بسرعة")}</p>
                </div>
                {cats.length > 8 && (
                    <button type="button" data-testid="toggle-categories" onClick={safeToggle} aria-expanded={safeExpanded}
                        className="inline-flex min-h-[48px] shrink-0 items-center gap-1.5 rounded-pill border border-[var(--border)] bg-[var(--surface)] px-4 font-arabic text-[14px] font-bold text-[var(--primary-text)] shadow-[0_2px_10px_color-mix(in_srgb,var(--brand-black)_8%,transparent)] transition hover:border-[var(--primary-strong)] hover:-translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
                        {safeExpanded ? tr("عرض أقل") : tr("عرض المزيد")}
                        <ChevronDown className={`w-4 h-4 transition-transform motion-reduce:transition-none ${safeExpanded ? "rotate-180" : ""}`} aria-hidden="true" />
                    </button>
                )}
            </div>
            <div className="grid grid-cols-4 sm:grid-cols-6 lg:grid-cols-8 gap-x-2 gap-y-3 sm:gap-x-3 sm:gap-y-4" data-testid="home-categories-grid">
                {visible.map((c, i) => (
                    <Link key={c.key} to={`${ccPrefix}/category/${encodeURIComponent(c.key)}`} data-testid={`cat-${c.key}`}
                        className={`group min-h-[48px] flex-col items-center gap-1.5 rounded-[22px] p-1 transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] animate-fade-up ${rowClass(i)}`}
                        style={{ animationDelay: `${Math.min(i, 7) * 40}ms` }}>
                        <CategoryIcon category={c.key} size={64} />
                        <span className="font-arabic font-bold text-[14px] leading-snug text-[var(--text)] text-center line-clamp-2" style={{ minHeight: 34 }}>{safePick(c)}</span>
                    </Link>
                ))}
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
        <section className="max-w-7xl mx-auto px-[14px] sm:px-6">
            <div className="flex items-center justify-between mb-3 sm:mb-4 gap-2">
                <div>
                    <h2 className="font-arabic font-bold text-[20px] text-[var(--text)]">{safeT("sec_nearby")}</h2>
                    <p className="text-[14px] text-[var(--text-muted)] font-arabic-body">{safeT("sec_nearby_sub")}</p>
                </div>
                <div className="flex items-center gap-2">
                    <div className="bg-[var(--surface)] rounded-full p-1 flex border border-[var(--border)]">
                        <button type="button" data-testid="safeLayout-grid" onClick={() => safeSetLayout("grid")} className={`min-h-[44px] px-3 rounded-full text-[14px] font-arabic font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${safeLayout === "grid" ? "bg-[var(--primary)] text-[var(--on-primary)]" : "text-[var(--text-muted)]"}`}>{safeT("layout_grid")}</button>
                        <button type="button" data-testid="safeLayout-wide" onClick={() => safeSetLayout("wide")} className={`min-h-[44px] px-3 rounded-full text-[14px] font-arabic font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${safeLayout === "wide" ? "bg-[var(--primary)] text-[var(--on-primary)]" : "text-[var(--text-muted)]"}`}>{safeT("layout_wide")}</button>
                    </div>
                </div>
            </div>
            {safeLoading ? (
                <div className={safeLayout === "wide" ? "space-y-3" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3"}>
                    {Array.from({ length: 8 }).map((_, i) => <div key={i} className={`${safeLayout === "wide" ? "h-28" : "aspect-[4/3]"} rounded-[20px] bg-[var(--skeleton)] animate-pulse`}></div>)}
                </div>
            ) : safeListings.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-[20px] p-8 text-center border border-[var(--border)]" data-testid="home-empty">
                    <p className="font-arabic font-bold text-[20px] text-[var(--text)] mb-4">{tr("كن أول من يعلن في مدينتك")}</p>
                    <Link to="/post" data-testid="home-empty-post-btn" className="inline-flex items-center gap-1 min-h-[48px] rounded-full px-6 py-2.5 font-bold text-sm font-arabic focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]" style={{ backgroundColor: "var(--lime)", color: "var(--on-lime)" }}><Plus className="h-4 w-4" strokeWidth={3} aria-hidden="true" />{tr("أضف إعلانك")}</Link>
                </div>
            ) : safeLayout === "wide" ? (
                <div className="space-y-3">
                    {safeListings.map((l) => (
                        <Fragment key={l.id}>
                            <WideListingCard listing={l} />
                        </Fragment>
                    ))}
                </div>
            ) : (
                <Suspense fallback={(
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                        {Array.from({ length: 8 }).map((_, i) => <div key={i} className="aspect-[4/3] rounded-[20px] bg-[var(--skeleton)] animate-pulse"></div>)}
                    </div>
                )}>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                        {safeListings.map((l) => (
                            <Fragment key={l.id}>
                                <ListingCard listing={l} compact />
                            </Fragment>
                        ))}
                    </div>
                </Suspense>
            )}

            {/* Infinite-scroll sentinel + skeleton row for next page */}
            {!safeLoading && safeHasMore && (
                <div ref={sentinelRef} className="mt-4">
                    {safeLoadingMore && (
                        <div className={safeLayout === "wide" ? "space-y-3" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3"}>
                            {Array.from({ length: 4 }).map((_, i) => (
                                <div key={i} className={`${safeLayout === "wide" ? "h-28" : "aspect-[4/3]"} rounded-[20px] bg-[var(--skeleton)] animate-pulse`}></div>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}


function WideListingCard({ listing }) {
    const safeListing = cleanListing(listing);
    if (!safeListing) return null;
    const safeImage = safeListing.images[0] || "";
    return (
        <Link to={`/listing/${encodeURIComponent(safeListing.id)}`} className="shaary-card-enter group flex bg-[var(--surface)] rounded-[20px] overflow-hidden border border-[var(--border)] hover:border-[var(--primary-strong)] hover:shadow-lg transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
            <div className="w-32 sm:w-48 shrink-0 aspect-square overflow-hidden bg-[var(--surface-sunken)]">
                {safeImage ? (
                    <img src={optimizeImage(safeImage, { w: 480 })} srcSet={buildSrcSet(safeImage, [240, 320, 480, 640])} sizes="(max-width: 640px) 128px, 192px" alt={safeListing.title} loading="lazy" decoding="async" width={480} height={480} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                ) : <div className="w-full h-full bg-[var(--category-bg)] flex flex-col items-center justify-center gap-2 p-3 text-center"><CategoryIcon category={safeListing.category} size={56} /><span className="text-[14px] font-arabic font-bold text-[var(--text)] line-clamp-3">{safeListing.title}</span></div>}
            </div>
            <div className="flex-1 p-3 sm:p-4 flex flex-col justify-between min-w-0">
                <div>
                    <h3 className="font-arabic font-bold text-sm sm:text-base text-[var(--text)] line-clamp-2 mb-1 group-hover:text-[var(--primary-text)]">{safeListing.title}</h3>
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
        <section className="max-w-7xl mx-auto px-[14px] sm:px-6 mt-6">
            <div className="rounded-[20px] bg-[var(--secondary)] p-5 sm:p-10">
                <h3 className="font-arabic font-bold text-[20px] sm:text-[26px] text-[var(--secondary-fg)] mb-2">{tr("انضم اليوم — مجاناً تماماً")}</h3>
                <Link to="/register" data-testid="cta-register-btn" className="mt-2 inline-flex min-h-[48px] items-center rounded-full bg-[var(--primary)] px-5 py-2 font-arabic text-sm font-bold text-[var(--on-primary)] transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">{safeT("register")}</Link>
            </div>
        </section>
    );
}
