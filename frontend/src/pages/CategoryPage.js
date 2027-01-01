import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams as rawUseParams, useSearchParams as rawUseSearchParams, Link, useNavigate } from "react-router-dom";
import api from "@/lib/api";
import ListingCard from "@/components/listings/ListingCard";
import { Filter, ChevronLeft, LayoutGrid, List, Search as SearchIcon } from "lucide-react";
import { BottomSheet, EmptyState, ErrorState, ListingCardSkeleton } from "@/components/ui";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
import { PremiumCategoryIcon } from "@/lib/categoryIcons";
import { PageSEO } from "@/components/SEO";
import { landingFromEndpoint as rawLandingFromEndpoint } from "@/lib/intentFacts";
import { LISTINGS_PAGE_LIMIT, listingPageState as rawListingPageState, nextListingPageParams as rawNextListingPageParams, appendUniqueById as rawAppendUniqueById } from "@/lib/cursorPaging";
import TaxonomyFilters, { cfParams as rawCfParams, cfFromSearchParams as rawCfFromSearchParams, pruneCfForCategory } from "@/components/TaxonomyFilters";
import LocationPicker from "@/components/LocationPicker";
import { majorToMinor as rawMajorToMinor } from "@/lib/currency";
import FollowTargetButton from "@/components/FollowTargetButton";
import {
    selectionLeaf as rawSelectionLeaf, selectionPathLabel as rawSelectionPathLabel, selectionNames as rawSelectionNames,
    fetchSelectionById as rawFetchSelectionById, resolveLegacySelection as rawResolveLegacySelection,
} from "@/lib/locationSelection";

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
const SORT_KEYS = ["newest","oldest","price_asc","price_desc","popular","nearest","farthest","fastest_response"];
function safeSort(v) { return SORT_KEYS.includes(v) ? v : "newest"; }
function safeDays(v) { const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : ""; return ["1","7","30"].includes(s) ? s : ""; }
function safeCursor(v) { try { const s = typeof v === "string" ? v : ""; return s.length >= 1 && s.length <= 1024 && !/[\s\\\u0000-\u001f\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff]/.test(s) && s !== "__proto__" ? s : null; } catch (_) { return null; } }
function cleanImages(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 20)) { const u = safeUrl(it); if (u && !seen.has(u)) { seen.add(u); out.push(u); if (out.length >= 10) break; } } return out; }
function cleanListing(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; out.title = safeStr(raw.title, 500); out.description = safeStr(raw.description, 2000); out.city = safeStr(raw.city, 100); out.category = safeKey(raw.category); out.subcategory = safeKey(raw.subcategory); try { if ("price" in raw) out.price = safeNum(raw.price); } catch (_) { delete out.price; } try { out.images = cleanImages(raw.images); } catch (_) { out.images = []; } try { if ("created_at" in raw) out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } return out; }
function cleanListings(raw) { return cleanList(raw, cleanListing, 200); }
function cleanSubcategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; return out; }
function cleanCategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; try { out.subcategories = cleanList(raw.subcategories, cleanSubcategory, 100); } catch (_) { out.subcategories = []; } try { out.fields = Array.isArray(raw.fields) ? raw.fields.slice(0, 120).map((f) => { if (!isObj(f)) return null; const fk = safeKey(f.key); if (!fk) return null; const fo = safeDeep(f) || {}; fo.key = fk; return fo; }).filter(Boolean) : []; } catch (_) { out.fields = []; } return out; }
function safeCfObject(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 80)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (typeof v === "string") { const s = safeStr(v, 200); if (s) out[key] = s; } else if (typeof v === "number" && Number.isFinite(v)) out[key] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean") out[key] = v; else if (Array.isArray(v)) { const arr = []; for (const it of v.slice(0, 20)) { if (typeof it === "string") { const s = safeStr(it, 200); if (s && !arr.includes(s)) arr.push(s); } else if (typeof it === "number" && Number.isFinite(it) && !arr.includes(it)) arr.push(it); } if (arr.length) out[key] = arr; } else if (isObj(v)) { const range = {}; for (const b of ["min", "max"]) { const bv = v[b]; if (typeof bv === "string" && safeStr(bv, 32)) range[b] = safeStr(bv, 32); else if (typeof bv === "number" && Number.isFinite(bv)) range[b] = String(bv); } if (Object.keys(range).length) out[key] = range; } } catch (_) {} } } catch (_) {} return out; }
function cfParams(v) { try { const r = rawCfParams(safeCfObject(v)); const out = {}; if (isObj(r)) for (const k of Object.keys(r).slice(0, 80)) { if (!/^cf\[[a-z0-9_]{1,64}\](\[(min|max)\])?$/.test(k)) continue; const val = r[k]; if (typeof val === "string" && safeStr(val, 500)) out[k] = safeStr(val, 500); } return out; } catch (_) { return {}; } }
function cfFromSearchParams(sp) { try { return safeCfObject(rawCfFromSearchParams(sp)); } catch (_) { return {}; } }
function safeSelection(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 20)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (isObj(v)) { const node = safeDeep(v) || {}; const id = safeId(v.id); if (id) node.id = id; else delete node.id; if (Object.keys(node).length) out[key] = node; } else if (typeof v === "string") { const s = safeStr(v, 200); if (s) out[key] = s; } else if (typeof v === "number" && Number.isFinite(v)) out[key] = v; } catch (_) {} } } catch (_) {} return out; }
function selectionLeaf(sel) { try { const leaf = rawSelectionLeaf(safeSelection(sel)); if (!isObj(leaf)) return null; const id = safeId(leaf.id); return id ? { ...safePrimitives(leaf, 200), id } : null; } catch (_) { return null; } }
function selectionNames(sel) { try { const r = rawSelectionNames(safeSelection(sel)); if (!isObj(r)) return {}; const out = {}; for (const k of Object.keys(r).slice(0, 20)) { const key = safeKey(k); if (key) { try { out[key] = safeStr(r[k], 100); } catch (_) {} } } return out; } catch (_) { return {}; } }
function selectionPathLabel(sel, lang) { try { const r = rawSelectionPathLabel(safeSelection(sel), safeLang(lang)); return safeStr(r, 300); } catch (_) { return ""; } }
function cleanLinks(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 60)) { try { if (!isObj(it)) continue; const href = safeInternalPath(it.href); if (!href || seen.has(href)) continue; seen.add(href); out.push({ href, label: safeStr(it.label, 200) }); } catch (_) {} } return out; }
function safeLanding(raw) { if (raw === false) return false; if (!isObj(raw)) return null; const out = safePrimitives(raw, 1000); try { out.canonicalPath = safeInternalPath(raw.canonicalPath); } catch (_) { out.canonicalPath = ""; } let indexable = false; try { indexable = isObj(raw.gate) && raw.gate.indexable === true; } catch (_) {} out.gate = { indexable }; const alts = [], seenAlt = new Set(); let altArr = []; try { altArr = Array.isArray(raw.alternates) ? raw.alternates : []; } catch (_) {} for (const a of altArr.slice(0, 50)) { try { if (!isObj(a)) continue; const path = safeInternalPath(a.path); const lang = a.lang === "x-default" ? "x-default" : safeLang(a.lang); if (!path || !lang || seenAlt.has(lang)) continue; seenAlt.add(lang); alts.push({ lang, path }); } catch (_) {} } out.alternates = alts; try { out.count = safeInt(raw.count); } catch (_) { out.count = 0; } try { out.priceMedian = numOrNull(raw.priceMedian); } catch (_) { out.priceMedian = null; } try { out.priceMin = numOrNull(raw.priceMin); } catch (_) { out.priceMin = null; } try { out.priceMax = numOrNull(raw.priceMax); } catch (_) { out.priceMax = null; } try { out.currency = safeCurrency(raw.currency); } catch (_) { out.currency = ""; } try { out.capsuleTextAr = safeStr(raw.capsuleTextAr, 1000); } catch (_) { out.capsuleTextAr = ""; } let heading = ""; try { heading = isObj(raw.labels) ? safeStr(raw.labels.heading, 200) : ""; } catch (_) {} out.labels = { heading }; try { out.statsKind = raw.statsKind === "salary" ? "salary" : ""; } catch (_) { out.statsKind = ""; } let sib = {}; try { sib = isObj(raw.siblings) ? raw.siblings : {}; } catch (_) {} out.siblings = { cities: cleanLinks(sib.cities), models: cleanLinks(sib.models), sectors: cleanLinks(sib.sectors) }; return out; }
function landingFromEndpoint(data) { try { return safeLanding(rawLandingFromEndpoint(data)); } catch (_) { return false; } }
function safeListingPage(data, opts) { let raw = null; try { raw = rawListingPageState(data, opts); } catch (_) { raw = null; } if (!isObj(raw)) { let items = []; try { items = cleanListings(isObj(data) ? data.items : []); } catch (_) { items = []; } return { items, nextCursor: null, hasMore: false }; } let items = []; try { items = cleanListings(raw.items); } catch (_) { items = []; } let nextCursor = null, hasMore = false; try { nextCursor = safeCursor(raw.nextCursor); } catch (_) {} try { hasMore = raw.hasMore === true; } catch (_) {} return { items, nextCursor, hasMore }; }
function nextListingPageParams(opts) { let raw = {}; try { raw = rawNextListingPageParams({ cursor: safeCursor(opts && opts.cursor), page: safeInt(opts && opts.page, 10000) || 1, sort: safeSort(opts && opts.sort) }); } catch (_) { raw = {}; } const out = {}; try { if (isObj(raw)) { const cursor = safeCursor(raw.cursor); if (cursor) out.cursor = cursor; const page = safeInt(raw.page, 10000); if (page > 0) out.page = page; const limit = safeInt(raw.limit, 100); if (limit > 0) out.limit = limit; } } catch (_) {} return out; }
function appendUniqueById(prev, next) { const base = cleanListings(prev); const incoming = cleanListings(next); let merged = null; try { merged = rawAppendUniqueById(base, incoming); } catch (_) { merged = null; } const cleaned = cleanListings(merged); if (cleaned.length) return cleaned.slice(0, 500); const seen = new Set(base.map((x) => x.id)); return [...base, ...incoming.filter((x) => !seen.has(x.id))].slice(0, 500); }
function sanitizeFilters(raw) { const f = isObj(raw) ? raw : {}; let sub = "", city = "", min = "", max = "", sort = "newest", days = ""; try { sub = safeKey(f.subcategory); } catch (_) {} try { city = safeStr(f.city, 100); } catch (_) {} try { min = typeof f.min_price === "string" ? safeStr(f.min_price, 32) : strictPrice(f.min_price); } catch (_) {} try { max = typeof f.max_price === "string" ? safeStr(f.max_price, 32) : strictPrice(f.max_price); } catch (_) {} try { sort = safeSort(f.sort); } catch (_) {} try { days = safeDays(f.days); } catch (_) {} return { subcategory: sub, city, min_price: min, max_price: max, sort, days }; }

export default function CategoryPage() {
    const rawParams = (() => { try { const r = rawUseParams(); return isObj(r) ? r : {}; } catch (_) { return {}; } })();
    const categoryKey = (() => { try { return safeKey(rawParams.categoryKey); } catch (_) { return ""; } })();
    const [rawSearchParams, rawSetSearchParams] = (() => { try { const r = rawUseSearchParams(); return Array.isArray(r) ? r : [null, null]; } catch (_) { return [null, null]; } })();
    const searchParams = rawSearchParams && typeof rawSearchParams.get === "function" ? rawSearchParams : new URLSearchParams();
    // Post-737 audit: filter edits replace the history entry (each
    // price keystroke used to push one, so Back crawled through
    // filter states) and the written query is remembered so the
    // adoption effect below can tell our writes from external
    // navigation (back/forward, category switch, shared link).
    const lastWrittenUrlRef = useRef(null);
    const setSearchParams = (params) => { try { if (typeof rawSetSearchParams !== "function" || !isObj(params)) return; const out = {}; for (const k of Object.keys(params).slice(0, 80)) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(k) && !/^cf\[[a-z0-9_]{1,64}\](\[(min|max)\])?$/.test(k)) continue; const val = params[k]; if (typeof val === "string" && safeStr(val, 500)) out[k] = safeStr(val, 500); } lastWrittenUrlRef.current = new URLSearchParams(out).toString(); rawSetSearchParams(out, { replace: true }); } catch (_) {} };
    const param = (name) => { try { const v = searchParams.get(name); return typeof v === "string" ? safeStr(v, 500) : ""; } catch (_) { return ""; } };
    const user = (() => { try { const r = rawUseAuth(); return isObj(r) ? r.user ?? null : null; } catch (_) { return null; } })();
    const country = (() => { try { const r = rawUseCountry(); return isObj(r) ? safeCountry(r.country) : ""; } catch (_) { return ""; } })();
    const i18n = (() => { try { const r = rawUseI18n(); return isObj(r) ? r : {}; } catch (_) { return {}; } })();
    const lang = (() => { try { return safeLang(i18n.lang); } catch (_) { return ""; } })();
    const t = (v) => { try { const r = typeof i18n.t === "function" ? i18n.t(v) : ""; return typeof r === "string" ? safeStr(r, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } };
    const pickName = (obj) => { try { const r = typeof i18n.pickName === "function" ? i18n.pickName(obj) : ""; return safeStr(r, 300); } catch (_) { return ""; } };
    const [category, setCategory] = useState(null);
    const [listings, setListings] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [reloadTick, setReloadTick] = useState(0);
    const [filters, setFilters] = useState({
        subcategory: safeKey(param("sub")),
        city: safeStr(param("city"), 100),
        min_price: strictPrice(param("min")),
        max_price: strictPrice(param("max")),
        sort: safeSort(param("sort") || "newest"),
        days: safeDays(param("days")),
    });
    const [cfFilters, setCfFilters] = useState(() => cfFromSearchParams(searchParams));
    const [locationFilter, setLocationFilter] = useState({});
    const initialLocationId = safeId(param("location_id")) || "";
    const initialCityName = safeStr(param("city"), 100);
    const [showFilters, setShowFilters] = useState(false);
    const navigate = useNavigate();
    const [catQuery, setCatQuery] = useState("");
    const [viewMode, setViewModeState] = useState(() => {
        try { return window.localStorage.getItem("shaary_view_mode") === "list" ? "list" : "grid"; }
        catch (_) { return "grid"; }
    });
    const setViewMode = (mode) => {
        setViewModeState(mode);
        try { window.localStorage.setItem("shaary_view_mode", mode); } catch (_) {}
    };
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
    const pinnedCountry = safeCountry(param("country_code"));
    const effectiveCountry = pinnedCountry || country || "";
    const [landing, setLanding] = useState(null);
    const loadMoreRef = useRef(false);
    const loadMoreSentinelRef = useRef(null);
    const safeFilters = sanitizeFilters(filters);
    const safeCfFilters = useMemo(() => safeCfObject(cfFilters), [cfFilters]);
    const safeLocationFilter = useMemo(() => safeSelection(locationFilter), [locationFilter]);
    const safeCategory = category == null ? null : (cleanCategory(category) || { key: categoryKey, subcategories: [] });
    const safeListings = cleanListings(listings);
    const safeLoading = loading === true;
    const safeLoadError = loadError === true;
    const safeTotal = safeInt(total);
    const safePage = Math.min(safeInt(page, 10000) || 1, 10000);
    const safeNextCursor = safeCursor(nextCursor);
    const safeHasMore = hasMore === true;
    const safeLoadingMore = loadingMore === true;
    const safeShowFilters = showFilters === true;
    const safeLandingState = landing === false ? false : safeLanding(landing);
    const safeUserLoc = useMemo(() => { try { if (!isObj(userLoc)) return null; const lat = userLoc.lat, lng = userLoc.lng; return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 ? { lat, lng } : null; } catch (_) { return null; } }, [userLoc]);

    // Cache geolocation once so nearest/farthest sort works
    useEffect(() => {
        try {
            if (navigator?.geolocation && (safeFilters.sort === "nearest" || safeFilters.sort === "farthest")) {
                navigator.geolocation.getCurrentPosition(
                    (pos) => { try { const lat = pos?.coords?.latitude, lng = pos?.coords?.longitude; setUserLoc(typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 ? { lat, lng } : null); } catch (_) { setUserLoc(null); } },
                    () => setUserLoc(null),
                    { timeout: 4000 }
                );
            }
        } catch (_) {}
    }, [safeFilters.sort]);

    // Preselect location from ?location_id= or legacy ?city= name.
    const preselectedRef = useRef(false);
    useEffect(() => {
        if (!effectiveCountry || preselectedRef.current) return;
        preselectedRef.current = true;
        const preselect = Promise.resolve().then(() => initialLocationId
            ? rawFetchSelectionById(initialLocationId, effectiveCountry, lang)
            : initialCityName
                ? rawResolveLegacySelection(country || effectiveCountry, initialCityName, "", lang)
                : {});
        preselect.then((selection) => {
            const safeSel = safeSelection(selection);
            if (Object.keys(safeSel).length) setLocationFilter(safeSel);
        }).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [effectiveCountry]);

    // Post-737 audit: external navigation adoption. Filters were
    // seeded from the URL once at mount, so switching category
    // (same route component) carried the previous category's
    // subcategory/cf/location into the new one, and back/forward
    // changed the URL without changing the results.
    const adoptedUrlRef = useRef(null);
    useEffect(() => {
        const current = searchParams.toString();
        const key = `${categoryKey}?${current}`;
        if (adoptedUrlRef.current === null) { adoptedUrlRef.current = key; return; }
        if (adoptedUrlRef.current === key) return;
        adoptedUrlRef.current = key;
        if (current === lastWrittenUrlRef.current) return;
        setFilters({
            subcategory: safeKey(param("sub")),
            city: safeStr(param("city"), 100),
            min_price: strictPrice(param("min")),
            max_price: strictPrice(param("max")),
            sort: safeSort(param("sort") || "newest"),
            days: safeDays(param("days")),
        });
        setCfFilters(cfFromSearchParams(searchParams));
        setCatQuery("");
        const locId = safeId(param("location_id")) || "";
        const cityName = safeStr(param("city"), 100);
        if (!locId && !cityName) { setLocationFilter({}); return; }
        if (!effectiveCountry) return;
        let cancelled = false;
        Promise.resolve().then(() => locId
            ? rawFetchSelectionById(locId, effectiveCountry, lang)
            : rawResolveLegacySelection(country || effectiveCountry, cityName, "", lang))
            .then((selection) => {
                if (cancelled) return;
                const safeSel = safeSelection(selection);
                setLocationFilter(Object.keys(safeSel).length ? safeSel : {});
            }).catch(() => { if (!cancelled) setLocationFilter({}); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [categoryKey, searchParams.toString()]);

    const prevCategoryCountryRef = useRef("");
    useEffect(() => {
        if (!effectiveCountry) return;
        const prev = prevCategoryCountryRef.current;
        prevCategoryCountryRef.current = effectiveCountry;
        if (prev && prev !== effectiveCountry) setLocationFilter({});
    }, [effectiveCountry]);

    useEffect(() => {
        if (!categoryKey) { setCategory({ key: "", subcategories: [] }); return; }
        let cancelled = false;
        api.get("/meta/categories", { params: lang ? { lang } : {} }).then(({ data }) => {
            if (cancelled) return;
            const cats = cleanList(Array.isArray(data) ? data : data?.items, cleanCategory, 200);
            setCategory(cats.find((c) => c.key === categoryKey) || { key: categoryKey, subcategories: [] });
        }).catch(() => { if (!cancelled) setCategory({ key: categoryKey, subcategories: [] }); });
        return () => { cancelled = true; };
    }, [categoryKey, lang, country]); // dialect labels follow country

    useEffect(() => {
        let cancelled = false;
        setLanding(null);
        if (!categoryKey) { setLanding(false); return; }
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
                    view: "card",
                };
                if (effectiveCountry) params.country_code = effectiveCountry;
                if (safeFilters.subcategory) params.subcategory = safeFilters.subcategory;
                const leaf = selectionLeaf(safeLocationFilter);
                if (leaf?.id) params.location_id = leaf.id;
                else if (safeFilters.city) params.city = safeFilters.city;
                const minPrice = strictPrice(safeFilters.min_price);
                const maxPrice = strictPrice(safeFilters.max_price);
                // Browse contract is minor units; inputs are major.
                // Country-aware exponent (KWD/BHD/OMR x1000) and an
                // inverted range swaps instead of matching nothing.
                const loMajor = minPrice && maxPrice
                    ? Math.min(Number(minPrice), Number(maxPrice)) : Number(minPrice || 0);
                const hiMajor = minPrice && maxPrice
                    ? Math.max(Number(minPrice), Number(maxPrice)) : Number(maxPrice || 0);
                if (minPrice) {
                    const loMinor = rawMajorToMinor(loMajor, effectiveCountry) ?? Math.round(loMajor * 100);
                    if (loMinor != null) params.min_price = loMinor;
                }
                if (maxPrice) {
                    const hiMinor = rawMajorToMinor(hiMajor, effectiveCountry) ?? Math.round(hiMajor * 100);
                    if (hiMinor != null) params.max_price = hiMinor;
                }
                params.sort = safeFilters.sort;
                if (safeFilters.days) params.days = safeFilters.days;
                Object.assign(params, cfParams(safeCfFilters));
                if ((safeFilters.sort === "nearest" || safeFilters.sort === "farthest") && safeUserLoc) {
                    params.lat = safeUserLoc.lat;
                    params.lng = safeUserLoc.lng;
                }
                return params;
    }, [categoryKey, effectiveCountry, safeFilters.subcategory, safeFilters.city, safeFilters.min_price, safeFilters.max_price, safeFilters.sort, safeFilters.days, safeCfFilters, safeLocationFilter, safeUserLoc]);

    useEffect(() => {
        const load = async () => {
            setLoading(true);
            setLoadError(false);
            setPage(1);
            setNextCursor(null);
            setHasMore(false);
            feedGenRef.current += 1;
            const gen = feedGenRef.current;
            if (!categoryKey) { setListings([]); setTotal(0); setLoadError(true); setLoading(false); return; }
            try {
                const { data } = await api.get("/listings", { params: listingParams() });
                if (gen !== feedGenRef.current) return;
                const first = safeListingPage(data);
                setListings(first.items);
                setNextCursor(first.nextCursor);
                setHasMore(first.hasMore);
                let rawTotal = 0;
                try { rawTotal = isObj(data) ? safeInt(data.total) : 0; } catch (_) { rawTotal = 0; }
                setTotal(rawTotal || first.items.length);
            } catch (_) {
                // A failed fetch is not an empty category: surface it with a
                // retry instead of silently rendering "no listings".
                setLoadError(true);
            } finally { setLoading(false); }
        };
        load();
    }, [categoryKey, user, filters, cfFilters, locationFilter, userLoc, effectiveCountry, reloadTick, listingParams]);

    const loadMore = async () => {
        if (safeLoadingMore || safeLoading || !safeHasMore || loadMoreRef.current || !categoryKey) return;
        loadMoreRef.current = true;
        setLoadingMore(true);
        const gen = feedGenRef.current;
        const usedCursor = safeNextCursor;
        try {
            const params = { ...listingParams(),
                ...nextListingPageParams({ cursor: usedCursor, page: safePage, sort: safeFilters.sort }) };
            const { data } = await api.get("/listings", { params });
            if (gen !== feedGenRef.current) return;
            const next = safeListingPage(data, { loaded: safeListings.length });
            setListings((prev) => appendUniqueById(prev, next.items));
            setPage(Math.min(safePage + 1, 10000));
            setNextCursor(next.nextCursor);
            setHasMore(next.hasMore);
        } catch (_) {
            // Keep rows + hasMore for retry; a rejected cursor drops
            // to the offset fallback instead of looping on it.
            if (usedCursor) setNextCursor(null);
            setLoadError(true);
        } finally { setLoadingMore(false); loadMoreRef.current = false; }
    };

    useEffect(() => {
        if (!loadMoreSentinelRef.current || !safeHasMore || typeof IntersectionObserver !== "function") return undefined;
        const io = new IntersectionObserver(
            (entries) => { try { if (Array.isArray(entries) && entries[0] && entries[0].isIntersecting === true) loadMore(); } catch (_) {} },
            { rootMargin: "600px" });
        io.observe(loadMoreSentinelRef.current);
        return () => io.disconnect();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [safeHasMore, safeLoadingMore, safeListings.length]);

    const syncUrl = (nextFilters, nextCf, nextLocation) => {
        const clean = sanitizeFilters(nextFilters);
        const params = {};
        if (clean.subcategory) params.sub = clean.subcategory;
        const minPrice = strictPrice(clean.min_price);
        const maxPrice = strictPrice(clean.max_price);
        if (minPrice) params.min = minPrice;
        if (maxPrice) params.max = maxPrice;
        params.sort = clean.sort;
        if (clean.days) params.days = clean.days;
        const leaf = selectionLeaf(nextLocation);
        if (leaf?.id) params.location_id = leaf.id;
        else if (clean.city) params.city = clean.city;
        if (pinnedCountry) params.country_code = pinnedCountry;
        Object.assign(params, cfParams(nextCf));
        setSearchParams(params);
    };

    const updateFilter = (k, v) => {
        if (!["subcategory", "city", "min_price", "max_price", "sort", "days"].includes(k)) return;
        let value = "";
        if (k === "subcategory") value = safeKey(v);
        else if (k === "city") value = safeStr(v, 100);
        else if (k === "sort") value = safeSort(v);
        else if (k === "days") value = safeDays(v);
        else value = typeof v === "string" ? safeStr(v, 32) : strictPrice(v);
        const newF = { ...safeFilters, [k]: value };
        setFilters(newF);
        const nextCf = k === "subcategory"
            ? safeCfObject(pruneCfForCategory(safeCategory, value, safeCfFilters))
            : safeCfFilters;
        if (k === "subcategory") setCfFilters(nextCf);
        syncUrl(newF, nextCf, safeLocationFilter);
    };

    const updateCfFilters = (next) => {
        const clean = safeCfObject(next);
        setCfFilters(clean);
        syncUrl(safeFilters, clean, safeLocationFilter);
    };

    const updateLocationFilter = (next) => {
        const clean = safeSelection(next);
        setLocationFilter(clean);
        syncUrl(safeFilters, safeCfFilters, clean);
    };

    if (!safeCategory) return (
        <div className="max-w-7xl mx-auto px-[14px] sm:px-6 py-4" data-testid="category-loading-skeleton" role="status" aria-busy="true" aria-label={t("loading")}>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                {Array.from({ length: 10 }).map((_, i) => <ListingCardSkeleton key={i} />)}
            </div>
        </div>
    );

    const categoryName = pickName(safeCategory);
    const seoCity = safeStr(selectionNames(safeLocationFilter).city || safeFilters.city, 100);
    // Filtered views are app state, not canonical content: canonical
    // stays the unfiltered hub and the page is noindex, matching the
    // bot hub (which ignores filter params). Unfiltered indexability
    // is the endpoint gate verdict, fail-closed while loading/down.
    const isFiltered = Boolean(safeFilters.subcategory || safeFilters.city
        || strictPrice(safeFilters.min_price) || strictPrice(safeFilters.max_price) || safeFilters.days
        || selectionLeaf(safeLocationFilter)?.id
        || Object.keys(safeCfFilters).length);
    const hubCanonical = (safeLandingState && safeLandingState.canonicalPath)
        || `/category/${encodeURIComponent(categoryKey)}${effectiveCountry ? `?country_code=${encodeURIComponent(effectiveCountry)}` : ""}`;
    const hubIndexable = Boolean(safeLandingState && safeLandingState.gate.indexable
        && !isFiltered && !safeLoading && !safeLoadError);
    const hubAlternates = hubIndexable && safeLandingState.alternates.length
        ? safeLandingState.alternates
        : [{ lang: "x-default", path: hubCanonical }];
    const heading = safeStr((lang === "ar" && safeLandingState && safeLandingState.labels.heading && !isFiltered)
        ? safeLandingState.labels.heading : categoryName, 300);
    const fmt = (n) => safeInt(n).toLocaleString(lang === "ar" ? "ar-EG" : "en-US");
    const linkCls = "inline-flex items-center rounded-full bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-xs sm:text-sm font-arabic font-bold text-[var(--text)] hover:border-[var(--primary)] hover:text-[var(--primary-text)] transition-colors";
    const siblingSection = (title, links) => { const cleanLinks = cleanLinks(links); const cleanTitle = safeStr(title, 300); return cleanLinks.length > 0 && (
        <nav aria-label={cleanTitle} className="mt-6">
            <h2 className="font-arabic font-black text-base sm:text-lg text-[var(--text)] mb-2">{cleanTitle}</h2>
            <div className="flex flex-wrap gap-2">
                {cleanLinks.slice(0, 60).map((l) => (
                    <Link key={l.href} to={l.href} className={linkCls}>{l.label}</Link>
                ))}
            </div>
        </nav>
    ); };
    return (
        <>
        <PageSEO
            title={heading}
            description={(lang === "ar" && safeLandingState && safeLandingState.capsuleTextAr && !isFiltered)
                ? safeLandingState.capsuleTextAr
                : `${categoryName}${seoCity ? ` ${tr("في")} ${seoCity}` : ""}: ${tr("أحدث الإعلانات والعروض على شاري.")}`}
            keywords={[categoryName, seoCity, effectiveCountry, tr("إعلانات"), tr("بيع"), tr("شراء")].filter(Boolean).join(", ")}
            path={hubCanonical}
            lang={lang}
            noindex={!hubIndexable}
            alternates={hubAlternates}
        />
        <div className="max-w-7xl mx-auto px-[14px] sm:px-6 py-4 sm:py-6 pb-6">
            {/* flex-wrap + shrink-0/nowrap actions: the old single
                nowrap row squeezed map/filter/follow buttons into
                distorted ovals with wrapped text on narrow screens. */}
            <div className="flex flex-wrap items-center gap-2 mb-4 sm:mb-6">
                <Link to="/" aria-label={tr("رجوع")} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:text-[var(--primary-text)]"><ChevronLeft className="w-5 h-5 ltr:rotate-180" /></Link>
                <div className="min-w-0 flex-1 basis-40">
                    <h1 className="truncate font-heading font-bold text-[26px] text-[var(--text)]">{heading}</h1>
                    <p className="text-xs sm:text-sm text-[var(--text-muted)] font-arabic-body">{fmt(isFiltered ? safeTotal : (safeLandingState ? safeLandingState.count : safeTotal))} {tr("إعلان حالي")}</p>
                </div>
                <FollowTargetButton kind="category" target={safeFilters.subcategory || categoryKey} />
                {selectionLeaf(safeLocationFilter)?.id && (
                    <FollowTargetButton kind="location"
                        target={selectionLeaf(safeLocationFilter).id}
                        label={tr("متابعة هذه المدينة")} />
                )}
                <Link data-testid="category-map-link" to={`/map?category=${encodeURIComponent(categoryKey)}${safeFilters.subcategory ? `&sub=${encodeURIComponent(safeFilters.subcategory)}` : ""}`} className="ms-auto min-h-11 shrink-0 whitespace-nowrap flex items-center gap-1.5 bg-[var(--surface)] text-[var(--text)] px-4 rounded-full text-[14px] font-bold border border-[var(--border)] font-arabic">{tr("عرض على الخريطة")}</Link>
                <button type="button" data-testid="toggle-filters" aria-haspopup="dialog" aria-expanded={safeShowFilters} onClick={() => setShowFilters(true)} className="min-h-11 shrink-0 whitespace-nowrap flex items-center gap-1.5 bg-[var(--primary)] text-[var(--on-primary)] px-4 rounded-full text-[14px] font-bold font-arabic">
                    <Filter className="w-4 h-4" /> {tr("فلترة")}
                </button>
            </div>

            {/* Sticky in-category search: submits to the full search
                journey with this category (and subcategory) preselected. */}
            <form data-testid="category-search-form" className="sticky z-30 mb-3 flex items-center gap-2" style={{ top: "calc(var(--safe-top) + 72px)" }}
                  onSubmit={(e) => { e.preventDefault(); const q = safeStr(catQuery, 200).trim(); navigate(`/search?category=${encodeURIComponent(categoryKey)}${safeFilters.subcategory ? `&sub=${encodeURIComponent(safeFilters.subcategory)}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`); }}>
                <label className="flex-1 flex items-center gap-2 min-h-[52px] bg-[var(--surface)] rounded-full px-4 border-2 border-[var(--border-strong)] focus-within:border-[var(--primary-strong)] shadow-sm">
                    <SearchIcon className="w-5 h-5 text-[var(--text-muted)] shrink-0" />
                    <input data-testid="category-search-input" value={catQuery} onChange={(e) => setCatQuery(safeStr(e.target.value, 200))} placeholder={t("search_placeholder")} aria-label={t("search_placeholder")} className="flex-1 min-w-0 bg-transparent outline-none text-[16px] text-[var(--text)] font-arabic-body" />
                </label>
                <span className="inline-flex rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 shadow-sm" role="group" aria-label={tr("عرض شبكة")}>
                    <button type="button" data-testid="view-grid-btn" aria-pressed={viewMode === "grid"} aria-label={tr("عرض شبكة")} onClick={() => setViewMode("grid")} className={`min-w-11 min-h-11 rounded-full inline-flex items-center justify-center ${viewMode === "grid" ? "bg-[var(--primary)] text-[var(--on-primary)]" : "text-[var(--text-muted)]"}`}><LayoutGrid className="w-5 h-5" /></button>
                    <button type="button" data-testid="view-list-btn" aria-pressed={viewMode === "list"} aria-label={tr("عرض قائمة")} onClick={() => setViewMode("list")} className={`min-w-11 min-h-11 rounded-full inline-flex items-center justify-center ${viewMode === "list" ? "bg-[var(--primary)] text-[var(--on-primary)]" : "text-[var(--text-muted)]"}`}><List className="w-5 h-5" /></button>
                </span>
            </form>

            {/* Subcategories chips */}
            <div data-testid="category-subcategory-chips" className="flex snap-x gap-2 overflow-x-auto no-scrollbar mb-4 pb-2 pe-8">
                <button type="button" data-testid="sub-all" onClick={() => updateFilter("subcategory", "")} className={`shrink-0 snap-start whitespace-nowrap min-h-11 inline-flex items-center gap-1.5 px-4 rounded-full text-[14px] font-arabic font-bold border ${!safeFilters.subcategory ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>{tr("الكل")}</button>
                {safeCategory.subcategories.filter((s) => pickName(s) !== tr("الكل")).map((s) => (
                    <button type="button" key={s.key} data-testid={`sub-${s.key}`} onClick={() => updateFilter("subcategory", s.key)} className={`shrink-0 snap-start whitespace-nowrap min-h-11 inline-flex items-center gap-1.5 px-4 rounded-full text-[14px] font-arabic font-bold border ${safeFilters.subcategory === s.key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>
                        <PremiumCategoryIcon categoryKey={categoryKey} subcategoryKey={s.key} size={16} className="text-[var(--primary-text)]" />
                        <span>{pickName(s)}</span>
                    </button>
                ))}
            </div>

            <BottomSheet open={safeShowFilters} onClose={() => setShowFilters(false)} title={tr("الفلاتر")} snapPoints={[0.92]} initialSnap={0}
                footer={(
                    <button type="button" data-testid="filters-apply-btn" onClick={() => setShowFilters(false)} className="min-h-12 w-full whitespace-nowrap px-5 rounded-full bg-[var(--primary)] text-[var(--on-primary)] font-arabic font-bold text-sm">{tr("تطبيق الفلاتر")}</button>
                )}>
                <div data-testid="category-filter-panel" className="space-y-3">
                <TaxonomyFilters category={safeCategory} subcategory={safeFilters.subcategory} value={safeCfFilters} onChange={updateCfFilters} tr={tr} lang={lang} collapsed={false} />
                <div className="grid grid-cols-2 gap-3 font-arabic-body">
                    <input aria-label={tr("السعر من")} data-testid="filter-min-price" type="number" inputMode="numeric" placeholder={tr("السعر من")} value={safeFilters.min_price} onChange={(e) => updateFilter("min_price", e?.target?.value)} className="min-h-12 bg-[var(--surface)] rounded-full px-4 text-sm border-2 border-[var(--border-strong)] text-[var(--text)] outline-none focus:border-[var(--primary-strong)]" />
                    <input aria-label={tr("السعر إلى")} data-testid="filter-max-price" type="number" inputMode="numeric" placeholder={tr("السعر إلى")} value={safeFilters.max_price} onChange={(e) => updateFilter("max_price", e?.target?.value)} className="min-h-12 bg-[var(--surface)] rounded-full px-4 text-sm border-2 border-[var(--border-strong)] text-[var(--text)] outline-none focus:border-[var(--primary-strong)]" />
                    <select aria-label={tr("ترتيب النتائج")} data-testid="filter-sort" value={safeFilters.sort} onChange={(e) => updateFilter("sort", e?.target?.value)} className="min-h-12 bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none">
                        <option value="newest">{tr("الأحدث")}</option>
                        <option value="oldest">{tr("الأقدم")}</option>
                        <option value="price_asc">{tr("السعر: من الأقل")}</option>
                        <option value="price_desc">{tr("السعر: من الأعلى")}</option>
                        <option value="popular">{tr("الأكثر مشاهدة")}</option>
                        <option value="fastest_response">{tr("الأسرع ردًا")}</option>
                        <option value="nearest">{tr("الأقرب")}</option>
                        <option value="farthest">{tr("الأبعد")}</option>
                    </select>
                    <select aria-label={tr("الفترة")} data-testid="filter-days" value={safeFilters.days} onChange={(e) => updateFilter("days", e?.target?.value)} className="min-h-12 bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none">
                        <option value="">{tr("كل الوقت")}</option>
                        <option value="1">{tr("آخر يوم")}</option>
                        <option value="7">{tr("آخر أسبوع")}</option>
                        <option value="30">{tr("آخر شهر")}</option>
                    </select>
                    <div className="col-span-2 sm:col-span-5">
                        {effectiveCountry ? <LocationPicker country={effectiveCountry} value={safeLocationFilter} onChange={updateLocationFilter} /> : null}
                        {Object.keys(safeLocationFilter).length > 0 && (
                            <div className="flex items-center gap-2 flex-wrap mt-2">
                                <span data-testid="category-location-chip" className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)]/10 border border-[var(--primary)]/30 px-3 py-1 text-[12px] font-arabic font-bold text-[var(--text)]">
                                    {selectionPathLabel(safeLocationFilter, lang)}
                                </span>
                                <button type="button" data-testid="clear-category-location" onClick={() => updateLocationFilter({})} className="inline-flex min-h-11 items-center px-2 text-[13px] font-arabic font-bold text-[var(--danger)] hover:underline">
                                    {tr("مسح فلتر الموقع")}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
                </div>
            </BottomSheet>

            {safeLoadError && safeListings.length > 0 && (
                <div data-testid="category-load-error" className="mb-4 rounded-2xl border border-[var(--danger)]/30 bg-[var(--danger)]/10 p-3 text-sm text-[var(--danger)] font-arabic-body flex items-center justify-between gap-3">
                    <span>{tr("تعذر تحميل البيانات")}</span>
                    <button type="button" data-testid="category-retry" onClick={() => setReloadTick((t) => (safeInt(t, 1000000) % 1000000) + 1)} className="inline-flex min-h-11 shrink-0 items-center px-2 font-bold underline">{tr("إعادة المحاولة")}</button>
                </div>
            )}

            {safeLoading ? (
                <div data-testid="category-loading-skeleton" role="status" aria-busy="true" aria-label={t("loading")} className={viewMode === "list" ? "grid grid-cols-1 gap-3" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3"}>
                    {Array.from({ length: 10 }).map((_, i) => <ListingCardSkeleton key={i} />)}
                </div>
            ) : safeLoadError && safeListings.length === 0 ? (
                <div data-testid="category-load-error">
                    <ErrorState title={tr("تعذر تحميل البيانات")} retryLabel={tr("إعادة المحاولة")} onRetry={() => setReloadTick((t) => (safeInt(t, 1000000) % 1000000) + 1)} />
                </div>
            ) : safeListings.length === 0 ? (
                <div data-testid="category-empty" className="bg-[var(--surface)] rounded-[20px] border border-[var(--border)]">
                    <EmptyState icon="inbox" title={tr("لا توجد إعلانات في هذه الفئة بعد")} actionLabel={tr("أضف إعلانك")} onAction={() => navigate("/post")} />
                </div>
            ) : (
                <>
                <div data-testid="category-results" className={viewMode === "list" ? "grid grid-cols-1 lg:grid-cols-2 gap-3" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4"}>
                    {safeListings.map((l, i) => (
                        <ListingCard key={l.id} listing={l} compact eager={i < 4} layout={viewMode} />
                    ))}
                </div>
                {safeHasMore && (
                    <div className="mt-6 text-center" ref={loadMoreSentinelRef}>
                        <button type="button" data-testid="category-load-more" onClick={loadMore} disabled={safeLoadingMore}
                            className="min-h-11 bg-[var(--surface)] border border-[var(--border)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm text-[var(--text)] hover:border-[var(--primary)] disabled:opacity-50">
                            {tr("عرض المزيد")}
                        </button>
                    </div>
                )}
                </>
            )}
            {!isFiltered && safeLandingState && (
                <section aria-label={tr("حقائق السوق الحالية")} data-testid="hub-capsule"
                    className="mt-4 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-3 sm:p-4 flex flex-wrap gap-x-6 gap-y-2 font-arabic-body text-sm text-[var(--text)]">
                    <span><strong className="font-arabic font-black">{fmt(safeLandingState.count)}</strong> {categoryKey === "jobs" ? tr("وظيفة حالية") : tr("إعلان حالي")}</span>
                    {safeLandingState.priceMedian != null && (
                        <span>{safeLandingState.statsKind === "salary" ? tr("الراتب الوسيط") : tr("السعر الوسيط")}: <strong className="font-arabic font-black">{fmt(safeLandingState.priceMedian)}</strong>{safeLandingState.currency ? ` ${safeLandingState.currency}` : ""}{safeLandingState.statsKind === "salary" ? ` ${tr("شهرياً")}` : ""}</span>
                    )}
                    {safeLandingState.priceMin != null && safeLandingState.priceMax != null && safeLandingState.priceMin !== safeLandingState.priceMax && (
                        <span>{safeLandingState.statsKind === "salary" ? tr("نطاق الراتب") : tr("نطاق الأسعار")}: {fmt(safeLandingState.priceMin)} – {fmt(safeLandingState.priceMax)}{safeLandingState.currency ? ` ${safeLandingState.currency}` : ""}</span>
                    )}
                    {lang === "ar" && safeLandingState.capsuleTextAr && (
                        <p className="w-full text-[var(--text-muted)]">{safeLandingState.capsuleTextAr}</p>
                    )}
                </section>
            )}
            {!isFiltered && safeLandingState && siblingSection(
                tr("{name} في مدن أخرى").replace("{name}", heading),
                safeLandingState.siblings.cities)}
            {!isFiltered && safeLandingState && siblingSection(
                tr("موديلات شائعة"), safeLandingState.siblings.models)}
            {!isFiltered && safeLandingState && siblingSection(
                tr("قطاعات وظائف أخرى"), safeLandingState.siblings.sectors)}
        </div>
        </>
    );
}
