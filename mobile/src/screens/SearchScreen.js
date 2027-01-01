// SearchScreen — advanced search with generated taxonomy filters (1G).
// Mirrors web /app/frontend/src/pages/SearchPage.js + filter bar from listings.
import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { showFeedback } from "../feedbackStore";
import { View, Text, TextInput, FlatList, TouchableOpacity, Pressable, StyleSheet, ActivityIndicator, ScrollView, Modal, StatusBar, useWindowDimensions, RefreshControl, KeyboardAvoidingView, Platform, I18nManager } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Search, X, ChevronLeft, ChevronRight, SlidersHorizontal, Check, MapPin, Bookmark, LayoutGrid, List } from "lucide-react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { EmptyState, ErrorState, ListingCardSkeleton } from "../components/ui";
import Animated from "react-native-reanimated";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import { colors, radius, shadow, font, state as stateTokens } from "../theme";
import ListingCard from "../components/ListingCard";
import HighlightedText from "../highlight";
import LocationPicker, { selectionIds, selectionPathLabel, leafNode } from "../components/LocationPicker";
import TaxonomyFiltersMobile, { cfParams, activeFilterCount as cfActiveCount } from "../components/TaxonomyFiltersMobile";
import { categoriesFromPayload } from "../filterFields";
import { LIQUID_MOTION, hexWithAlpha } from "../motionMath";
import { LISTINGS_PAGE_LIMIT, listingPageState, nextListingPageParams, appendUniqueById } from "../cursorPaging";
import { columnsForWidth, cardWidthFor } from "../responsive";
import { zeroResultActionsMobile } from "../searchRecovery";
import { toLatinDigits } from "../latinDigits";
import { majorToMinor } from "../currency";
import { cleanFacets, conditionLabelAr, facetCategoryTarget, CONDITION_VALUES } from "../searchFacets";
import { reportGuestSearchEvent } from "../routeParity";
import { createPendingAction, PENDING_ACTION_KEY } from "../guestGate";
import { savePublicSnapshot, loadPublicSnapshot, snapshotAgeLabel } from "../publicSnapshot";
// --- watch-0442 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const pctOf = (v) => Math.round(clampOf(v, 0, 100));
const moneyOf = (v) => { const n = Number(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1000000000000) : null; };
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const encId = (v) => encodeURIComponent(idOf(v));
const langOf = (v) => (["ar","en","fr","tr","hi","ur","bn","auto"].includes(v) ? v : "ar");
const dateTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(row[key]);
    if (!k || seen.has(k)) continue; seen.add(k);
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const stringsOf = (v, cap = 128) => { // deduped capped string list
  const seen = new Set(); const out = [];
  for (const x of arrOf(v)) { const s = textOf(x, cap).trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); } if (out.length >= 100) break; }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" ? r : textOf(s, 500); } catch { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const labelOf = (map, key, fallback = "") => // whitelist: unknown never rendered raw
  (Object.prototype.hasOwnProperty.call(recOf(map), key) ? textOf(map[key], 200) : fallback);
const paletteOf = (p) => ({ ...recOf(colors), ...recOf(p) });
// double-tap / in-flight action guard, keyed per action
const inflightKeys = new Set();
const onceAsync = async (key, fn) => {
  if (!key || inflightKeys.has(key)) return undefined;
  inflightKeys.add(key);
  try { return await fn(); } finally { inflightKeys.delete(key); }
};
let lastNavAt = 0; let lastNavKey = "";
const goNav = (navigation, route, params) => { // route whitelist + double-tap nav guard
  if (!NAV_ROUTES.includes(route)) return;
  const now = Date.now(); const k = route + JSON.stringify(recOf(params));
  if (k === lastNavKey && now - lastNavAt < 600) return;
  lastNavKey = k; lastNavAt = now;
  try { navigation?.navigate?.(route, params); } catch {}
};

const NAV_ROUTES = ["ListingDetail", "BuyRequests", "Login"];

// Identity tokens only (batch 3): palette comes from ThemeContext
// (light/dark); no legacy hex fallbacks anywhere on this screen.

const safeRadius = { lg: 16, ...recOf(radius) };


// Same FlatList perf defaults already used by Home/Other/More screens —
// defined once at module scope so renders don't re-allocate the object.
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};
const SORT_KEYS = [{
  key: "newest",
  labelKey: "الأحدث"
}, {
  key: "oldest",
  labelKey: "الأقدم"
}, {
  key: "price_asc",
  labelKey: "السعر: الأقل"
}, {
  key: "price_desc",
  labelKey: "السعر: الأعلى"
}, {
  key: "popular",
  labelKey: "الأكثر مشاهدة"
}, {
  key: "fastest_response",
  labelKey: "الأسرع ردًا" /* i18n-data: labelKey resolved via t() at render, like sibling sort options */
}];
export default function SearchScreen({
  navigation,
  route
}) {
  const SCREEN_W = clampOf(recOf(useWindowDimensions()).width, 280, 4000);
  const COLUMNS = Math.round(clampOf((() => { try { return columnsForWidth(SCREEN_W); } catch { return 2; } })(), 1, 6));
  const CARD_W = clampOf((() => { try { return cardWidthFor(SCREEN_W, COLUMNS, { gap: 10 }); } catch { return 160; } })(), 80, 2000);
  const i18n = recOf(useI18n()); const t = tOf(i18n.t); const lang = langOf(i18n.lang);
  const insets = { top: 0, ...recOf(useSafeAreaInsets()) }; insets.top = clampOf(insets.top, 0, 200);
  const themeCtx = recOf(useThemeMode()); const isDark = !!themeCtx.isDark; const palette = paletteOf(themeCtx.palette);
  const s = makeStyles(palette);
  const [viewMode, setViewModeState] = useState("grid");
  useEffect(() => { AsyncStorage.getItem("shaary_view_mode").then((v) => { if (v === "list") setViewModeState("list"); }).catch(() => {}); }, []);
  const setViewMode = (mode) => { setViewModeState(mode); AsyncStorage.setItem("shaary_view_mode", mode).catch(() => {}); };
  // S14: no image/voice promise on mobile — the server has no free
  // provider, so no button may claim the capability.

  const SORT_OPTIONS = SORT_KEYS.map(o => ({
    key: o.key,
    label: t(o.labelKey)
  }));
  const countryCtx = recOf(useCountry()); const country = recOf(countryCtx.current); const dataVersion = countOf(countryCtx.dataVersion);
  const user = recOf(useAuth()).user || null;
  const routeParams = recOf(recOf(route).params); const initialQ = textOf(routeParams.q, 200);
  // Search-alert resume: the guest's exact filters ride back in
  // routeParams.filters (bounded JSON, whitelist fields only below).
  const resumeFilters = (() => {
    const raw = routeParams.filters;
    if (typeof raw !== "string" || raw.length > 4000) return {};
    try { const parsed = JSON.parse(raw); return recOf(parsed); } catch (_) { return {}; }
  })();
  const resumeMoney = (v) => (typeof v === "string"
    && /^\d{1,13}(\.\d{1,2})?$/.test(v) ? v : "");
  const initialCat = idOf(routeParams.category);
  const [q, setQ] = useState(initialQ);
  const [searchFocused, setSearchFocused] = useState(false);
  // Search expand: focusing collapses the filter button so the
  // field takes the full header width; blur restores it. Reduced
  // motion sets the width instantly.
  // Filters entry stays put while typing: collapsing it on focus
  // shifted the whole header (flicker) and hid the entry point.
  const filterAnimStyle = { width: 52 };
  // Static placeholder (owner report 2027-01-01): rotating hints
  // read as flicker/pulse while typing. One stable label.
  const searchPlaceholder = t("ابحث عن أي شيء...");
  const [suggestions, setSuggestions] = useState([]);
  // Web parity: recent search history (TopBar /search/history).
  const [history, setHistory] = useState([]);
  const [trending, setTrending] = useState([]);
  useEffect(() => {
    api.get("/search/trending", { params: { limit: 8 } })
      .then((res) => { const data = recOf(res).data; setTrending(arrOf(Array.isArray(data) ? data : recOf(data).items).slice(0, 20)); }) // alive/sequence race guard via seq refs below
      .catch(() => setTrending([]));
    if (user) {
      api.get("/search/history", { params: { limit: 8 } })
        .then((res) => { const data = recOf(res).data; setHistory(arrOf(Array.isArray(data) ? data : recOf(data).items).slice(0, 20)); })
        .catch(() => setHistory([]));
    }
  }, [user]);
  const removeHistoryItem = async (item) => {
    const id = textOf(recOf(item).id || recOf(item).query || (typeof item === "string" ? item : ""), 200); if (!id) return;
    try { await api.delete("/search/history", { data: { query: id } }); }
    catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); return; }
    setHistory(h => arrOf(h).filter(x => textOf(recOf(x).id || recOf(x).query || (typeof x === "string" ? x : ""), 200) !== id));
  };
  const clearHistory = async () => {
    try { await api.delete("/search/history", { data: { all: true } }); }
    catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); return; }
    setHistory([]);
  };
  const [showSugg, setShowSugg] = useState(false);
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  // Load-more paging: keyset next_cursor for newest/oldest, offset
  // ?page= fallback for other sorts / older backends (cursorPaging).
  const [page, setPage] = useState(1);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMoreInflightRef = useRef(false);
  // Params of the search currently on screen; load-more must page
  // that exact query, not half-typed filter state.
  const lastSearchParamsRef = useRef(null);
  const searchSeqRef = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [snapshotAge, setSnapshotAge] = useState(null);
  const [didYouMean, setDidYouMean] = useState("");
  const [facets, setFacets] = useState(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [categories, setCategories] = useState([]);
  const [catsState, setCatsState] = useState("loading"); // loading|ready|error
  const [catsRetry, setCatsRetry] = useState(0);
  const [filtersState, setFilters] = useState({
    category: initialCat || idOf(resumeFilters.category),
    // S5 city deep link: slug is a location node id (sa-ruh),
    // not a city name — pass it as location_id or the listings
    // city-name filter matches nothing.
    city: textOf(routeParams.city, 120) || textOf(resumeFilters.city, 120),
    location: {},  // canonical-ID cascading selection (2C)
    locationId: idOf(routeParams.slug) || idOf(resumeFilters.locationId) || null,
    locationLabel: textOf(routeParams.slug, 120),
    priceMin: resumeMoney(resumeFilters.priceMin),
    priceMax: resumeMoney(resumeFilters.priceMax),
    subcategory: idOf(resumeFilters.subcategory),
    cf: recOf(resumeFilters.cf),
    sort: SORT_KEYS.some((o) => o.key === resumeFilters.sort) ? resumeFilters.sort : "newest",
    // Slice C trust filters
    sellerType: ["individual", "trader"].includes(resumeFilters.sellerType) ? resumeFilters.sellerType : "",
    verifiedOnly: resumeFilters.verifiedOnly === true,
    phoneVerifiedOnly: resumeFilters.phoneVerifiedOnly === true,
    confirmedDealsOnly: resumeFilters.confirmedDealsOnly === true,
    minTrust: ["contact_verified", "established", "trusted"].includes(resumeFilters.minTrust) ? resumeFilters.minTrust : "",
    hasRealPrice: resumeFilters.hasRealPrice === true,
    photoOnly: resumeFilters.photoOnly === true,
    hasVideo: resumeFilters.hasVideo === true,
    minRating: ["3", "3.5", "4", "4.5"].includes(resumeFilters.minRating) ? resumeFilters.minRating : "",
    condition: CONDITION_VALUES.includes(resumeFilters.condition) ? resumeFilters.condition : ""
  });
  const filters = filtersState;
  const debounceRef = useRef(null);
  const suggSeqRef = useRef(0);
  // Load categories (the taxonomy that drives every spec filter).
  // The payload envelope is { items: [...] }: reading the envelope
  // as the list left search with zero categories and no filters.
  useEffect(() => {
    let alive = true;
    setCatsState((prev) => (prev === "ready" ? prev : "loading"));
    api.get("/meta/categories", {
      params: {
        lang
      }
    }).then((res) => {
      if (!alive) return;
      const items = rowsOf(categoriesFromPayload(recOf(res).data), "key");
      setCategories(items);
      setCatsState(items.length ? "ready" : "error");
    }).catch(() => { if (alive) setCatsState("error"); });
    return () => { alive = false; };
  }, [lang, country?.code, catsRetry]); // dialect labels: refetch on country switch

  // Suggestion fetching (debounced)
  useEffect(() => {
    const seq = ++suggSeqRef.current;
    if (!q || q.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await api.get("/search/suggest", { params: { q: textOf(q, 200), limit: 8 } }); const data = recOf(res).data;
        if (seq === suggSeqRef.current) setSuggestions(arrOf(Array.isArray(data) ? data : recOf(data).items).slice(0, 20));
      } catch (_) { /* keep previous suggestions; no flicker */ }
    }, 220);
    return () => debounceRef.current && clearTimeout(debounceRef.current);
  }, [q]);

  // Build params from current state
  const buildParams = useCallback((filtersOverride) => {
    const filters = recOf(filtersOverride) && Object.keys(recOf(filtersOverride)).length ? recOf(filtersOverride) : filtersState;
    // Backend caps /listings at 20/page; asking for the cap makes a
    // full page recognisable for load-more.
    const p = {
      limit: LISTINGS_PAGE_LIMIT,
      view: "card",
      facets: 1
    };
    if (textOf(q, 200)) p.q = textOf(q, 200);
    if (idOf(filters.category)) p.category = idOf(filters.category);
    if (idOf(filters.locationId)) p.location_id = idOf(filters.locationId);
    else if (textOf(filters.city, 120)) p.city = textOf(filters.city, 120);
    // Browse contract is minor units; inputs are major. KWD/BHD/OMR
    // minor is x1000, not x100 (web parity, post-738 audit).
    let lo = filters.priceMin ? majorToMinor(moneyOf(filters.priceMin), country?.code) : null;
    let hi = filters.priceMax ? majorToMinor(moneyOf(filters.priceMax), country?.code) : null;
    if (lo != null && hi != null && lo > hi) [lo, hi] = [hi, lo];
    if (lo != null) p.min_price = lo;
    if (hi != null) p.max_price = hi;
    if (idOf(filters.category) && idOf(filters.subcategory)) p.subcategory = idOf(filters.subcategory);
    if (idOf(filters.category)) { try { Object.assign(p, recOf(cfParams(recOf(filters.cf)))); } catch {} }
    if (SORT_KEYS.some((o) => o.key === filters.sort) && filters.sort !== "newest") p.sort = filters.sort; // sort whitelist
    if (["individual","trader"].includes(filters.sellerType)) p.seller_type = filters.sellerType;
    if (filters.verifiedOnly) { p.verified_only = true; p.seller_verified_only = true; }
    if (filters.phoneVerifiedOnly) p.phone_verified_only = true;
    if (filters.confirmedDealsOnly) p.confirmed_deals_only = true;
    if (["contact_verified","established","trusted"].includes(filters.minTrust)) p.min_trust = filters.minTrust;
    if (filters.hasRealPrice) p.has_real_price = true;
    if (filters.photoOnly) p.photo_only = true;
    if (filters.hasVideo) p.has_video = true;
    if (["3","3.5","4","4.5"].includes(filters.minRating)) p.min_rating = filters.minRating;
    if (CONDITION_VALUES.includes(filters.condition)) p.condition = filters.condition;
    return p;
  }, [q, filtersState, country?.code]);
  const runSearch = useCallback(async (term, filtersOverride) => {
    const query = textOf(term ?? q, 200);
    setLoading(true);
    setShowSugg(false);
    const seq = ++searchSeqRef.current;
    let p = null;
    try {
      p = buildParams(filtersOverride);
      if (term !== undefined) p.q = term;
      const res = await api.get("/listings", { params: p }); const data = recOf(res).data;
      if (seq !== searchSeqRef.current) return;
      const first = recOf((() => { try { return listingPageState(data); } catch { return {}; } })());
      lastSearchParamsRef.current = p;
      setResults(rowsOf(first.items));
      setSnapshotAge(null);
      if (rowsOf(first.items).length) {
        savePublicSnapshot({ country: country?.code, surface: "search", params: p, items: rowsOf(first.items) }).catch(() => {});
      }
      setSearchError("");
      setDidYouMean(textOf(recOf(data).did_you_mean, 200));
      setFacets(cleanFacets(data));
      setPage(1);
      setNextCursor(textOf(first.nextCursor, 500) || null);
      setHasMore(!!first.hasMore);
      if (query) {
        try {
          await api.post("/search/log", {
            query,
            results: rowsOf(recOf(data).items).length
          });
        } catch (_) {}
        // Also save a re-engageable search event (smart notifications).
        if ((query || "").trim().length >= 2
            && rowsOf(recOf(data).items).length === 0) {
          // Dialect dictionary learning from empty search.
          api.post("/search/empty", {
            term: textOf(query, 200).trim(), result_count: 0,
            category: idOf(filters.category) || undefined,
            city: textOf(filters.city, 120) || undefined,
          }).catch(() => {});
        }
        // Guest signal parity with web /search/event (session
        // search-event below only lands for signed-in users).
        reportGuestSearchEvent(api, query, country?.code);
        if ((query || "").trim().length >= 2) {
          api.post("/users/me/search-event", {
            query: textOf(query, 200).trim(),
            results_count: rowsOf(recOf(data).items).length
          }).catch(() => {});
        }
      }
    } catch (_) {
      // Offline: saved first page for this exact country+query with
      // an age label; otherwise explicit error + retry (S14), never
      // failure rendered as zero results.
      const snap = p ? await loadPublicSnapshot({ country: country?.code, surface: "search", params: p }).catch(() => null) : null;
      if (seq === searchSeqRef.current && snap && snap.items.length) {
        setResults(rowsOf(snap.items));
        setSnapshotAge(snap.age_ms);
        setHasMore(false);
        setSearchError("");
      } else if (seq === searchSeqRef.current) {
        setSearchError(t("تعذر تحميل النتائج. تحقق من الاتصال وحاول مرة أخرى."));
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [q, buildParams, country?.code]);
  const loadMoreResults = useCallback(async () => {
    if (loading || loadingMore || !hasMore || loadMoreInflightRef.current) return;
    const base = lastSearchParamsRef.current;
    if (!base) return;
    loadMoreInflightRef.current = true;
    setLoadingMore(true);
    const seq = searchSeqRef.current;
    const usedCursor = nextCursor;
    try {
      const res = await api.get("/listings", { params: { ...recOf(base),
          ...nextListingPageParams({
            cursor: usedCursor,
            page,
            sort: base.sort
          })
        }
      });
      // A newer search replaced the results mid-flight: drop this page.
      if (seq !== searchSeqRef.current) return;
      const next = recOf((() => { try { return listingPageState(recOf(res).data, { loaded: countOf(results.length) }); } catch { return {}; } })());
      setResults(prev => rowsOf((() => { try { return appendUniqueById(rowsOf(prev), rowsOf(next.items)); } catch { return rowsOf(prev); } })()));
      setPage(p => p + 1);
      setNextCursor(textOf(next.nextCursor, 500) || null);
      setHasMore(!!next.hasMore);
    } catch (_) {
      // A rejected cursor (422) drops to the offset fallback for one
      // retry; an offset failure ends paging (onEndReached refires).
      if (seq === searchSeqRef.current) {
        if (usedCursor) setNextCursor(null);else setHasMore(false);
      }
    } finally {
      setLoadingMore(false);
      loadMoreInflightRef.current = false;
    }
  }, [loading, loadingMore, hasMore, nextCursor, page, results.length]);

  // Initial search if we got a query/category param
  useEffect(() => {
    if (initialQ || initialCat) runSearch(initialQ); /* eslint-disable-next-line */
  }, []);

  // Post-738 parity (web category URL adoption, #737): navigating
  // to Search again with new params (notification /search?q=,
  // home category chip, city link) reuses this mounted screen;
  // params were seeded once at mount, so the new query/category
  // was silently ignored and stale results stayed. Adopt external
  // param changes (signature differs from the last adopted one).
  const adoptedParamsRef = useRef(null);
  const paramsSig = [textOf(routeParams.q, 200), idOf(routeParams.category),
    idOf(routeParams.slug), textOf(routeParams.city, 120)].join("|");
  useEffect(() => {
    if (adoptedParamsRef.current === null) {
      adoptedParamsRef.current = paramsSig; return;
    }
    if (adoptedParamsRef.current === paramsSig) return;
    adoptedParamsRef.current = paramsSig;
    const nextQ = textOf(routeParams.q, 200);
    const nextFilters = {
      ...filtersState,
      category: idOf(routeParams.category),
      subcategory: "",
      cf: {},
      city: textOf(routeParams.city, 120),
      location: {},
      locationId: idOf(routeParams.slug) || null,
      locationLabel: textOf(routeParams.slug, 120),
    };
    setQ(nextQ);
    setFilters(nextFilters);
    runSearch(nextQ, nextFilters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsSig]);

  // Re-run last search whenever the user switches country, so results never
  // leak across regions.
  useEffect(() => {
    if (dataVersion > 0) {
      // Location IDs are country-scoped: reset on country switch.
      setFilters(f => (f.locationId || f.city)
        ? { ...f, location: {}, locationId: null, locationLabel: "", city: "" }
        : f);
    }
    if (q && dataVersion > 0) {
      runSearch(q);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion]);

  // Re-search on ANY filter change, including clearing the last
  // filter (stale filtered results must not survive a clear).
  const prevFiltersKeyRef = useRef(null);
  useEffect(() => {
    const key = JSON.stringify(filters);
    if (prevFiltersKeyRef.current === null) { prevFiltersKeyRef.current = key; return; }
    if (prevFiltersKeyRef.current === key) return;
    prevFiltersKeyRef.current = key;
    runSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters]);
  const activeFiltersCount = useMemo(() => {
    let n = 0;
    if (filters.category) n++;
    if (filters.locationId || filters.city) n++;
    if (filters.priceMin || filters.priceMax) n++;
    n += countOf((() => { try { return cfActiveCount(recOf(filters.cf)); } catch { return 0; } })());
    if (filters.sort !== "newest") n++;
    if (filters.sellerType) n++;
    if (filters.verifiedOnly) n++;
    if (filters.phoneVerifiedOnly) n++;
    if (filters.confirmedDealsOnly) n++;
    if (filters.minTrust) n++;
    if (filters.hasRealPrice) n++;
    if (filters.photoOnly) n++;
    if (filters.hasVideo) n++;
    if (["3","3.5","4","4.5"].includes(filters.minRating)) n++;
    if (CONDITION_VALUES.includes(filters.condition)) n++;
    return n;
  }, [filters]);
  const EMPTY_FILTERS = {
    category: "", city: "", location: {}, locationId: null,
    locationLabel: "", priceMin: "", priceMax: "", subcategory: "",
    cf: {}, sort: "newest", sellerType: "", verifiedOnly: false,
    phoneVerifiedOnly: false, confirmedDealsOnly: false,
    minTrust: "", hasRealPrice: false, photoOnly: false,
    hasVideo: false, minRating: "", condition: ""
  };
  const clearFilters = () => { setFilters(EMPTY_FILTERS); runSearch(q, EMPTY_FILTERS); };
  // Guest search-alert gate: stash the pending action AND carry the
  // exact query+filters in returnParams, so after sign-in this
  // screen reopens on the same search and saves the alert once.
  const gateSearchAlert = () => {
    const context = {
      query: textOf(q, 200).trim(),
      category: idOf(filters.category) || undefined,
      subcategory: idOf(filters.subcategory) || undefined,
      city: textOf(filters.city, 120) || undefined,
      priceMin: resumeMoney(String(filters.priceMin || "")) || undefined,
      priceMax: resumeMoney(String(filters.priceMax || "")) || undefined,
      sort: filters.sort,
    };
    const pending = createPendingAction("search_alert", context);
    if (pending) AsyncStorage.setItem(PENDING_ACTION_KEY, JSON.stringify(pending)).catch(() => {});
    let filtersJson = "";
    try {
      filtersJson = JSON.stringify({
        category: context.category, subcategory: context.subcategory,
        city: context.city, locationId: idOf(filters.locationId) || undefined,
        priceMin: context.priceMin, priceMax: context.priceMax,
        sort: filters.sort, sellerType: filters.sellerType,
        verifiedOnly: !!filters.verifiedOnly,
        phoneVerifiedOnly: !!filters.phoneVerifiedOnly,
        confirmedDealsOnly: !!filters.confirmedDealsOnly,
        minTrust: filters.minTrust, hasRealPrice: !!filters.hasRealPrice,
        photoOnly: !!filters.photoOnly, hasVideo: !!filters.hasVideo,
        minRating: filters.minRating, cf: recOf(filters.cf),
      });
      if (filtersJson.length > 4000) filtersJson = "";
    } catch (_) { filtersJson = ""; }
    goNav(navigation, "Login", {
      returnTo: "Search",
      returnParams: {
        q: context.query, category: context.category, city: context.city,
        resume: "search_alert", filters: filtersJson,
      },
    });
  };
  const saveSearch = () => onceAsync("save-search", async () => {
    const hasFilters = activeFiltersCount > 0;
    if (!q.trim() && !hasFilters) {
      showFeedback(t("تنبيه"), t("اكتب عبارة بحث أولاً"));
      return;
    }
    if (!user) { gateSearchAlert(); return; }
    try {
      const locIds = recOf((() => { try { return selectionIds(recOf(filters.location)); } catch { return {}; } })());
      await api.post("/search/save", {
        q: textOf(q, 200).trim(),
        category: idOf(filters.category) || null,
        subcategory: idOf(filters.subcategory) || null,
        country_code: idOf(country.code) || null,
        region_id: idOf(locIds.region_id) || null,
        city_id: idOf(locIds.city_id) || null,
        district_id: idOf(locIds.district_id) || null,
        location_id: idOf(filters.locationId) || idOf(locIds.location_id) || null,
        city: textOf(locIds.city || filters.city, 120) || null,
        min_price: filters.priceMin ? moneyOf(filters.priceMin) : null,
        max_price: filters.priceMax ? moneyOf(filters.priceMax) : null,
        seller_type: ["individual","trader"].includes(filters.sellerType) ? filters.sellerType : null,
        verified_only: !!filters.verifiedOnly,
        seller_verified_only: !!filters.verifiedOnly,
        phone_verified_only: !!filters.phoneVerifiedOnly,
        confirmed_deals_only: !!filters.confirmedDealsOnly,
        min_trust: ["contact_verified","established","trusted"].includes(filters.minTrust) ? filters.minTrust : null,
        has_real_price: !!filters.hasRealPrice,
        photo_only: !!filters.photoOnly,
        has_video: !!filters.hasVideo,
        min_rating: ["3","3.5","4","4.5"].includes(filters.minRating) ? filters.minRating : null,
        sort: SORT_KEYS.some((o) => o.key === filters.sort) ? filters.sort : "newest",
        custom_fields: idOf(filters.category) ? recOf(filters.cf) : {}
      });
      showFeedback(t("تم حفظ البحث. سننبهك عند ظهور نتائج جديدة."));
    } catch (e) {
      showFeedback(t("خطأ"), t("تعذر الحفظ"));
    }
  });
  // Resumed search alert: signed in + resume param = save exactly
  // once for the restored query/filters (guarded ref, never a loop).
  const resumeAlertDoneRef = useRef(false);
  useEffect(() => {
    if (resumeAlertDoneRef.current || !user) return;
    if (routeParams.resume !== "search_alert") return;
    resumeAlertDoneRef.current = true;
    saveSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);
  return <View style={{
    flex: 1,
    backgroundColor: palette.bg
  }}>
            <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor={palette.bg} />
            {/* Search Header */}
            <View style={[s.header, {
      paddingTop: insets.top + 2
    }]}>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("العودة")} testID="search-back" onPress={() => { try { if (navigation?.canGoBack?.()) navigation.goBack(); else navigation?.reset?.({ index: 0, routes: [{ name: "Main" }] }); } catch {} }} style={s.headBtn}>{I18nManager.isRTL ? <ChevronRight size={26} color={palette.text} /> : <ChevronLeft size={26} color={palette.text} />}</TouchableOpacity>
                <View style={[s.searchPill, searchFocused && { borderColor: palette.primaryStrong }]} testID="search-pill">
                    <Search size={22} color={palette.textMuted} />
                    <TextInput value={q} maxLength={200} accessibilityLabel={t("ابحث عن أي شيء...")} onChangeText={v => {
          setQ(textOf(v, 200));
          setShowSugg(true);
        }} onSubmitEditing={() => runSearch()} onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)} testID="search-input" placeholder={searchPlaceholder || t("ابحث عن أي شيء...")} placeholderTextColor={palette.textMuted} style={s.searchInput} autoFocus={!initialQ} returnKeyType="search" />
                    {q.length > 0 ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("حذف البحث")} onPress={() => {
          setQ("");
          setResults([]);
          setSearchError("");
          setDidYouMean("");
          setNextCursor(null);
          setHasMore(false);
          lastSearchParamsRef.current = null;
          setSuggestions([]);
        }} hitSlop={6}>
                            <X size={18} color={palette.textMuted} />
                        </TouchableOpacity> : null}
                </View>
                <Animated.View style={filterAnimStyle} pointerEvents="auto">
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("الفلاتر")} accessibilityState={{ expanded: filtersOpen }} onPress={() => setFiltersOpen(true)} style={[s.filterBtn, activeFiltersCount > 0 && s.filterBtnActive]} testID="search-filters-btn">
                    <SlidersHorizontal size={22} color={activeFiltersCount > 0 ? palette.onPrimary : palette.text} />
                    {activeFiltersCount > 0 && <View style={s.filterBadge}><Text style={s.filterBadgeText}>{activeFiltersCount}</Text></View>}
                </TouchableOpacity>
                </Animated.View>
            </View>

            {!!searchError && <View accessibilityLiveRegion="polite" testID="search-error" style={{ marginHorizontal: 12, marginTop: 8, padding: 12, borderRadius: 12, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.danger, flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <Text style={{ flex: 1, color: palette.danger, fontSize: 14, textAlign: "right" }}>{searchError}</Text>
                    <TouchableOpacity testID="search-retry-btn" accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} onPress={() => runSearch()} style={{ backgroundColor: palette.danger, borderRadius: 999, paddingHorizontal: 16, minHeight: 48, justifyContent: "center" }}>
                        <Text style={{ color: palette.onDanger, fontWeight: "700", fontSize: 14 }}>{t("إعادة المحاولة")}</Text>
                    </TouchableOpacity>
                </View>}
            {!!didYouMean && results.length > 0 && <TouchableOpacity testID="did-you-mean-btn" accessibilityRole="button" onPress={() => { setQ(didYouMean); runSearch(didYouMean); }} style={{ marginHorizontal: 12, marginTop: 8, padding: 12, borderRadius: 12, backgroundColor: palette.primaryTintBg, borderWidth: 1, borderColor: palette.primaryTint }}>
                    <Text style={{ color: palette.text, fontSize: 14, textAlign: "right" }}>{t("هل تقصد؟")} <Text style={{ fontWeight: "700", textDecorationLine: "underline" }}>{didYouMean}</Text></Text>
                </TouchableOpacity>}

            {/* Active filter chips */}
            {activeFiltersCount > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chipRow}>
                    {filters.category && <Chip label={textOf(recOf(arrOf(categories).find(c => recOf(c).key === filters.category)).name, 120) || t("التصنيف")} onClose={() => setFilters({
        ...filters,
        category: "",
        subcategory: "",
        cf: {}
      })} />}
                    {filters.category && cfActiveCount(filters.cf) > 0 && <Chip label={`${t("الفلاتر")} (${cfActiveCount(filters.cf)})`} onClose={() => setFilters({
        ...filters,
        cf: {}
      })} />}
                    {(filters.locationId || filters.city) && <Chip label={textOf(filters.locationLabel || filters.city, 120)} onClose={() => setFilters({
        ...filters,
        city: "",
        location: {},
        locationId: null,
        locationLabel: ""
      })} />}
                    {(filters.priceMin || filters.priceMax) && <Chip label={`${filters.priceMin || "0"} - ${filters.priceMax || "∞"}`} onClose={() => setFilters({
        ...filters,
        priceMin: "",
        priceMax: ""
      })} />}
                    {filters.sort !== "newest" && <Chip label={textOf(recOf(SORT_OPTIONS.find(o => o.key === filters.sort)).label, 80) || t("الترتيب")} onClose={() => setFilters({
        ...filters,
        sort: "newest"
      })} />}
                    {filters.sellerType ? <Chip label={t(filters.sellerType === "trader" ? "تاجر" : "فرد")} onClose={() => setFilters({ ...filters, sellerType: "" })} /> : null}
                    {filters.verifiedOnly && <Chip label={t("بائع موثّق فقط (ترخيص مُراجَع)")} onClose={() => setFilters({ ...filters, verifiedOnly: false })} />}
                    {filters.phoneVerifiedOnly && <Chip label={t("هاتف موثّق فقط")} onClose={() => setFilters({ ...filters, phoneVerifiedOnly: false })} />}
                    {filters.confirmedDealsOnly && <Chip label={t("لديه صفقة مؤكدة على الأقل")} onClose={() => setFilters({ ...filters, confirmedDealsOnly: false })} />}
                    {["contact_verified","established","trusted"].includes(filters.minTrust) ? <Chip label={t(filters.minTrust === "trusted" ? "بائع موثوق" : filters.minTrust === "established" ? "بائع راسخ" : "تواصل موثّق")} onClose={() => setFilters({ ...filters, minTrust: "" })} /> : null}
                    {filters.hasRealPrice && <Chip label={t("بأسعار حقيقية فقط")} onClose={() => setFilters({ ...filters, hasRealPrice: false })} />}
                    {filters.photoOnly && <Chip label={t("إعلانات بصور فقط")} onClose={() => setFilters({ ...filters, photoOnly: false })} />}
                    {filters.hasVideo && <Chip label={t("إعلانات بفيديو فقط")} onClose={() => setFilters({ ...filters, hasVideo: false })} />}
                    {["3","3.5","4","4.5"].includes(filters.minRating) ? <Chip label={`${t("تقييم البائع")} ${filters.minRating}+`} onClose={() => setFilters({ ...filters, minRating: "" })} /> : null}
                    {CONDITION_VALUES.includes(filters.condition) ? <Chip label={t(conditionLabelAr(filters.condition))} onClose={() => setFilters({ ...filters, condition: "" })} /> : null}
                    <TouchableOpacity onPress={clearFilters} style={s.clearAllBtn}><Text style={s.clearAllText}>{t("مسح الكل")}</Text></TouchableOpacity>
                </ScrollView>}

            {/* Facet counts beside the filters (server ?facets=1) */}
            {facets && (facets.categories.length > 0 || facets.cities.length > 0 || facets.conditions.length > 0) ? (
              <View testID="search-facets" style={{ paddingHorizontal: 12, paddingBottom: 8, gap: 6 }}>
                {facets.categories.length > 0 ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                    <Text style={{ fontSize: 12, fontWeight: "700", color: palette.textMuted }}>{t("الفئات")}</Text>
                    {facets.categories.slice(0, 8).map((facet) => {
                      const selected = facet.slug === filters.category || facet.slug === filters.subcategory;
                      const name = (lang === "ar" ? facet.name_ar : facet.name_en || facet.name_ar) || facet.slug;
                      return (
                        <Pressable key={facet.slug} testID={`facet-category-${facet.slug}`} accessibilityRole="button" accessibilityState={{ selected }}
                          onPress={() => {
                            if (selected) { setFilters({ ...filters, category: "", subcategory: "", cf: {} }); return; }
                            const target = facetCategoryTarget(facet, categories);
                            if (target) setFilters({ ...filters, category: target.category, subcategory: target.subcategory, cf: {} });
                          }}
                          style={({ pressed }) => [s.tag, selected && s.tagActive, pressed && { opacity: stateTokens.pressedOpacity }]}>
                          <Text style={[s.tagText, selected && s.tagTextActive]}>{name} ({facet.count})</Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                ) : null}
                {facets.cities.length > 0 ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                    <Text style={{ fontSize: 12, fontWeight: "700", color: palette.textMuted }}>{t("المدن")}</Text>
                    {facets.cities.slice(0, 8).map((facet) => {
                      const selected = filters.locationId === facet.id;
                      const name = (lang === "ar" ? facet.name_ar : facet.name_en || facet.name_ar) || facet.slug;
                      return (
                        <Pressable key={facet.slug} testID={`facet-city-${facet.slug}`} accessibilityRole="button" accessibilityState={{ selected }}
                          onPress={() => setFilters(selected
                            ? { ...filters, location: {}, locationId: null, locationLabel: "", city: "" }
                            : { ...filters, location: {}, locationId: facet.id, locationLabel: name, city: "" })}
                          style={({ pressed }) => [s.tag, selected && s.tagActive, pressed && { opacity: stateTokens.pressedOpacity }]}>
                          <Text style={[s.tagText, selected && s.tagTextActive]}>{name} ({facet.count})</Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                ) : null}
                {facets.conditions.length > 0 ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                    <Text style={{ fontSize: 12, fontWeight: "700", color: palette.textMuted }}>{t("الحالة")}</Text>
                    {facets.conditions.map((facet) => {
                      const selected = filters.condition === facet.value;
                      return (
                        <Pressable key={facet.value} testID={`facet-condition-${facet.value}`} accessibilityRole="button" accessibilityState={{ selected }}
                          onPress={() => setFilters({ ...filters, condition: selected ? "" : facet.value })}
                          style={({ pressed }) => [s.tag, selected && s.tagActive, pressed && { opacity: stateTokens.pressedOpacity }]}>
                          <Text style={[s.tagText, selected && s.tagTextActive]}>{t(conditionLabelAr(facet.value))} ({facet.count})</Text>
                        </Pressable>
                      );
                    })}
                    {facets.price.min_minor !== null && facets.price.max_minor !== null ? (
                      <Text testID="facet-price-range" style={{ fontSize: 12, color: palette.textMuted }}>
                        {t("نطاق الأسعار")}: {Math.round(facets.price.min_minor / 100)} - {Math.round(facets.price.max_minor / 100)}
                      </Text>
                    ) : null}
                  </ScrollView>
                ) : null}
              </View>
            ) : null}

            {/* Suggestions */}
            {showSugg && suggestions.length > 0 && <View style={s.suggBox}>
                    {suggestions.map((sug, i) => {
        const text = textOf(typeof sug === "string" ? sug : recOf(sug).text || recOf(sug).query, 200); if (!text) return null;
        return <TouchableOpacity key={i} accessibilityRole="button" accessibilityLabel={text} onPress={() => {
          setQ(text);
          runSearch(text);
        }} style={s.suggRow}>
                                <Search size={16} color={palette.textMuted} />
                                <HighlightedText text={text} query={q} style={s.suggText} />
                            </TouchableOpacity>;
      })}
                </View>}

            {!q && trending.length > 0 && <View style={s.suggBox} testID="search-trending">
                    <Text style={[s.suggText, { paddingHorizontal: 12, paddingVertical: 8 }]}>{t("الأكثر بحثاً")}</Text>
                    {trending.map((h, i) => {
        const text = textOf(typeof h === "string" ? h : recOf(h).query || recOf(h).text || recOf(h).term, 200);
        if (!text) return null;
        return <TouchableOpacity key={i} onPress={() => { setQ(text); runSearch(text); }} style={s.suggRow} testID={`search-trending-item-${i}`}>
                                <Search size={16} color={palette.textMuted} />
                                <Text style={s.suggText}>{text}</Text>
                            </TouchableOpacity>;
      })}
                </View>}

            {!q && history.length > 0 && <View style={s.suggBox} testID="search-history">
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 12, paddingVertical: 8 }}>
                        <Text style={s.suggText}>{t("سجل البحث")}</Text>
                        <TouchableOpacity onPress={clearHistory} testID="search-history-clear"><Text style={s.suggText}>{t("مسح الكل")}</Text></TouchableOpacity>
                    </View>
                    {history.map((h, i) => {
        const text = textOf(typeof h === "string" ? h : recOf(h).query || recOf(h).text, 200);
        if (!text) return null;
        return <View key={idOf(recOf(h).id) || text} style={{ flexDirection: "row", alignItems: "center" }}>
                            <TouchableOpacity onPress={() => { setQ(text); runSearch(text); }} style={[s.suggRow, { flex: 1 }]} testID={`search-history-item-${i}`}>
                                <Search size={16} color={palette.textMuted} />
                                <Text style={s.suggText}>{text}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity onPress={() => removeHistoryItem(h)} testID={`search-history-remove-${i}`} accessibilityLabel={t("حذف")} style={{ padding: 10 }}>
                                <Text style={s.suggText}>×</Text>
                            </TouchableOpacity>
                        </View>;
      })}
                </View>}

            {snapshotAge !== null && results.length > 0 && <Text testID="search-snapshot-age" style={{ paddingHorizontal: 14, paddingTop: 8, fontSize: 14, fontWeight: "700", color: palette.textMuted }}>{snapshotAgeLabel(snapshotAge, t)}</Text>}
            {/* Results */}
            {loading && results.length === 0 ? <View testID="search-loading-skeleton" style={{ paddingHorizontal: 14, paddingTop: 12, gap: 12 }}>{[0,1,2].map((i) => <ListingCardSkeleton key={i} />)}</View> : searchError && results.length === 0 ? <View testID="search-error-state"><ErrorState title={searchError} retryLabel={t("إعادة المحاولة")} onRetry={() => runSearch()} /></View> : results.length === 0 && q && !searchError ? <View style={s.empty}>
                    <Search size={48} color={palette.textMuted} style={{
        opacity: 0.5
      }} />
                    <Text style={s.emptyTitle}>{t("لا توجد نتائج")}</Text>
                    <Text style={s.emptySub}>{t("جرّب توسيع البحث أو فعّل تنبيهًا ليصلك جديد الإعلانات المطابقة")}</Text>
                    <View style={s.recoveryRow} testID="zero-result-recovery">
                      {zeroResultActionsMobile({ query: q, activeFilters: activeFiltersCount }).map((action) => {
                        const label = action.id === "clear_filters" ? t("مسح كل الفلاتر")
                          : action.id === "broaden" ? `${t("وسّع البحث")}: ${action.query}`
                          : action.id === "save_alert" ? t("نبّهني عند توفر إعلان مطابق")
                          : action.id === "buy_request" ? t("انشر طلب شراء")
                          : t("تصفح كل الإعلانات");
                        const onPress = () => {
                          if (action.id === "clear_filters") { clearFilters(); }
                          else if (action.id === "broaden") { setQ(action.query); runSearch(action.query); }
                          else if (action.id === "save_alert") { if (user) saveSearch(); else gateSearchAlert(); }
                          else if (action.id === "buy_request") { if (user) goNav(navigation, "BuyRequests", { prefillTitle: action.query }); else goNav(navigation, "Login"); }
                          else { setQ(""); setFilters(EMPTY_FILTERS); runSearch("", EMPTY_FILTERS); }
                        };
                        return <TouchableOpacity key={action.id} onPress={onPress} style={s.recoveryBtn} testID={`recovery-${action.id.replace("_", "-")}`} accessibilityRole="button" accessibilityLabel={label}><Text style={s.recoveryText}>{label}</Text></TouchableOpacity>;
                      })}
                    </View>
                </View> : <FlatList key={`cols-${viewMode === "list" ? 1 : COLUMNS}`} data={results} keyExtractor={it => idOf(recOf(it).id)} numColumns={viewMode === "list" ? 1 : COLUMNS} initialNumToRender={8} maxToRenderPerBatch={8} windowSize={7} removeClippedSubviews columnWrapperStyle={{
      gap: 10,
      paddingHorizontal: 12,
      marginBottom: 10
    }} contentContainerStyle={{
      paddingTop: 8,
      paddingBottom: 130
    }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => {
      setRefreshing(true);
      runSearch();
    }} tintColor={palette.primary} />} renderItem={({ item, index }) => <View style={{
      width: viewMode === "list" ? SCREEN_W - 24 : CARD_W
    }}>
                            <ListingCard listing={item} highlightQuery={q} layout={viewMode} index={index} />
                        </View>} ListHeaderComponent={results.length > 0 ? <View style={s.resultsHeader}>
                            <Text testID="search-results-count" style={s.resultsCount}>{countOf(results.length)}{hasMore ? "+" : ""} {t("نتيجة")}</Text>
                            <View style={{ flexDirection: "row", gap: 6 }}>
                                <TouchableOpacity testID="view-grid-btn" accessibilityRole="button" accessibilityLabel={t("عرض شبكة")} accessibilityState={{ selected: viewMode === "grid" }} onPress={() => setViewMode("grid")} style={[s.headerActionBtn, viewMode === "grid" && s.headerActionPrimary]}><LayoutGrid size={18} color={viewMode === "grid" ? palette.onPrimary : palette.textMuted} /></TouchableOpacity>
                                <TouchableOpacity testID="view-list-btn" accessibilityRole="button" accessibilityLabel={t("عرض قائمة")} accessibilityState={{ selected: viewMode === "list" }} onPress={() => setViewMode("list")} style={[s.headerActionBtn, viewMode === "list" && s.headerActionPrimary]}><List size={18} color={viewMode === "list" ? palette.onPrimary : palette.textMuted} /></TouchableOpacity>
                            </View>
                            <View style={{
        flexDirection: "row",
        gap: 6
      }}>
                                {activeFiltersCount > 0 && <TouchableOpacity onPress={clearFilters} style={s.headerActionBtn} testID="search-clear-filters">
                                        <X size={16} color={palette.text} />
                                        <Text style={s.headerActionText}>{t("مسح الفلاتر")}</Text>
                                    </TouchableOpacity>}
                                <TouchableOpacity onPress={saveSearch} style={[s.headerActionBtn, s.headerActionPrimary]} testID="search-save-btn">
                                    <Bookmark size={16} color={palette.onPrimary} />
                                    <Text style={[s.headerActionText, {
            color: palette.onPrimary
          }]}>{t("حفظ البحث")}</Text>
                                </TouchableOpacity>
                            </View>
                        </View> : null} onEndReached={loadMoreResults} onEndReachedThreshold={0.6} ListFooterComponent={loadingMore ? <ActivityIndicator color={palette.primary} style={{
      marginVertical: 16
    }} /> : hasMore && results.length > 0 ? <TouchableOpacity onPress={loadMoreResults} testID="search-load-more" accessibilityRole="button" accessibilityLabel={t("عرض المزيد")} style={[s.headerActionBtn, s.headerActionPrimary, {
      alignSelf: "center",
      marginVertical: 16,
      paddingHorizontal: 24,
      paddingVertical: 10
    }]}><Text style={[s.headerActionText, {
        color: palette.onPrimary
      }]}>{t("عرض المزيد")}</Text></TouchableOpacity> : null} {...FLAT_PERF} />}

            {/* Filters Modal */}
            <FiltersModal visible={filtersOpen} onClose={() => setFiltersOpen(false)} filters={filters} setFilters={setFilters} categories={categories} catsState={catsState} onRetryCategories={() => setCatsRetry(n => n + 1)} facets={facets} country={country} onApply={(local) => {
      setFiltersOpen(false);
      runSearch(q, local);
    }} onClear={clearFilters} />
        </View>;
}
function Chip(props) { const label = textOf(recOf(props).label, 200); const onClose = fnOf(recOf(props).onClose);
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  return <View style={s.chip}>
            <Text style={s.chipText}>{label}</Text>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إزالة")} onPress={onClose}
                style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}><X size={18} color={palette.primary} /></TouchableOpacity>
        </View>;
}
function FiltersModal(props) { const safeProps = recOf(props); const visible = !!safeProps.visible; const onClose = fnOf(safeProps.onClose); const filters = recOf(safeProps.filters); const setFilters = fnOf(safeProps.setFilters); const categories = rowsOf(safeProps.categories, "key"); const catsState = textOf(safeProps.catsState, 16); const onRetryCategories = fnOf(safeProps.onRetryCategories); const facets = recOf(safeProps.facets); const country = recOf(safeProps.country); const onApply = fnOf(safeProps.onApply); const onClear = fnOf(safeProps.onClear);
  const t = tOf(recOf(useI18n()).t);
  const themeCtx = recOf(useThemeMode()); const palette = paletteOf(themeCtx.palette); const s = makeStyles(palette);
  const insets = recOf(useSafeAreaInsets());
  // Build sort option labels locally — FiltersModal is its own component
  // and doesn't share SORT_OPTIONS from the parent SearchScreen scope.
  const SORT_OPTIONS = SORT_KEYS.map(o => ({ key: o.key, label: t(o.labelKey) }));
  const [local, setLocal] = useState(() => recOf(filters));
  const filterScrollRef = useRef(null);
  const subSectionY = useRef(0);
  // Trust filters are secondary: folded unless one is already on,
  // so category/location/price/specs read first.
  const [trustOpen, setTrustOpen] = useState(false);
  const trustActive = !!(local.sellerType || local.minTrust || local.minRating
    || local.phoneVerifiedOnly || local.verifiedOnly || local.confirmedDealsOnly);
  useEffect(() => {
    if (visible) setLocal(recOf(filters));
  }, [visible, filters]);
  const apply = () => {
    // min>max silently returned zero results; swap instead.
    const lo = Number(local.priceMin); const hi = Number(local.priceMax);
    const next = (local.priceMin && local.priceMax && Number.isFinite(lo) && Number.isFinite(hi) && lo > hi)
      ? { ...local, priceMin: local.priceMax, priceMax: local.priceMin } : local;
    setFilters(next);
    onApply(next);
  };
  return <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
            <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
            <View style={s.modalBg}>
                <Pressable accessibilityRole="button" accessibilityLabel="إغلاق" onPress={onClose} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                <View style={[s.modalSheet, { paddingBottom: Math.max(12, clampOf(insets.bottom, 0, 60)) }]}>
                    <View style={{ alignSelf: "center", width: 44, height: 5, borderRadius: 999, backgroundColor: palette.borderStrong, marginTop: 10 }} />
                    <View style={s.modalHead}>
                        <Text style={s.modalTitle}>{t("الفلاتر")}</Text>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={onClose} style={s.modalCloseX} testID="filters-modal-close"><X size={22} color={palette.text} /></TouchableOpacity>
                    </View>
                    <ScrollView ref={filterScrollRef} style={{
          maxHeight: "75%"
        }} contentContainerStyle={{
          padding: 14
        }} keyboardShouldPersistTaps="handled">
                        {/* Sort */}
                        <Text style={s.sectionLabel}>{t("الترتيب")}</Text>
                        <View style={s.tagsRow}>
                            {SORT_OPTIONS.map(opt => <TouchableOpacity key={opt.key} testID={`filter-sort-${opt.key}`} onPress={() => setLocal({
              ...local,
              sort: opt.key
            })} style={[s.tag, local.sort === opt.key && s.tagActive]}>
                                    <Text style={[s.tagText, local.sort === opt.key && s.tagTextActive]}>{opt.label}</Text>
                                </TouchableOpacity>)}
                        </View>

                        {/* Price range */}
                        <Text style={s.sectionLabel}>{t("نطاق السعر")}</Text>
                        <View style={{
            flexDirection: "row",
            gap: 8
          }}>
                            <TextInput value={textOf(local.priceMin, 20)} maxLength={20} accessibilityLabel={t("من")} onChangeText={v => setLocal({
              ...local,
              priceMin: toLatinDigits(textOf(v, 20)).replace(/[^0-9.]/g, "").slice(0, 20)
            })} placeholder={t("من")} placeholderTextColor={palette.textMuted} keyboardType="numeric" style={s.priceInput} testID="filter-price-min" />
                            <Text style={s.priceDash}>—</Text>
                            <TextInput value={textOf(local.priceMax, 20)} maxLength={20} accessibilityLabel={t("إلى")} onChangeText={v => setLocal({
              ...local,
              priceMax: toLatinDigits(textOf(v, 20)).replace(/[^0-9.]/g, "").slice(0, 20)
            })} placeholder={t("إلى")} placeholderTextColor={palette.textMuted} keyboardType="numeric" style={s.priceInput} testID="filter-price-max" />
                        </View>

                        {/* Slice C trust filters — secondary, folded by default */}
                        <TouchableOpacity testID="filter-trust-toggle" accessibilityRole="button"
                            accessibilityState={{ expanded: trustOpen || trustActive }}
                            onPress={() => setTrustOpen(v => !v)}
                            style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 52 }}>
                            <Text style={[s.sectionLabel, { marginTop: 0 }]}>{t("فلاتر الثقة")}</Text>
                            <Text style={{ color: palette.primary, fontWeight: "800", fontSize: 14 }}>
                                {(trustOpen || trustActive) ? t("إخفاء") : t("إظهار")}
                            </Text>
                        </TouchableOpacity>
                        {(trustOpen || trustActive) && <>
                        <Text testID="trust-filter-meaning" style={{ fontSize: 12, lineHeight: 16, color: palette.textMuted, textAlign: "right" }}>{t("الهاتف الموثّق يعني إثبات ملكية الرقم، والبائع الموثّق يعني ترخيصًا مُراجَعًا لا تحقق هوية، والصفقة المؤكدة أكّدها الطرفان على المنصة — سجل سابق لا ضمان لصفقتك.")}</Text>
                        <Text style={s.sectionLabel}>{t("نوع البائع")}</Text>
                        <View style={s.tagsRow}>
                            {[{ key: "", label: t("كل البائعين") }, { key: "individual", label: t("فرد") }, { key: "trader", label: t("تاجر") }].map(opt => <TouchableOpacity key={opt.key || "all"} testID={`filter-seller-type-${opt.key || "all"}`} onPress={() => setLocal({ ...local, sellerType: opt.key })} style={[s.tag, (local.sellerType || "") === opt.key && s.tagActive]}>
                                    <Text style={[s.tagText, (local.sellerType || "") === opt.key && s.tagTextActive]}>{opt.label}</Text>
                                </TouchableOpacity>)}
                        </View>
                        <Text style={s.sectionLabel}>{t("الحد الأدنى لمستوى الثقة")}</Text>
                        <View style={s.tagsRow}>
                            {[{ key: "", label: t("أي مستوى ثقة") }, { key: "contact_verified", label: t("تواصل موثّق") }, { key: "established", label: t("بائع راسخ") }, { key: "trusted", label: t("بائع موثوق") }].map(opt => <TouchableOpacity key={opt.key || "any"} testID={`filter-min-trust-${opt.key || "any"}`} onPress={() => setLocal({ ...local, minTrust: opt.key })} style={[s.tag, (local.minTrust || "") === opt.key && s.tagActive]}>
                                    <Text style={[s.tagText, (local.minTrust || "") === opt.key && s.tagTextActive]}>{opt.label}</Text>
                                </TouchableOpacity>)}
                        </View>
                        <Text style={s.sectionLabel}>{t("الحد الأدنى لتقييم البائع")}</Text>
                        <View style={s.tagsRow}>
                            {[{ key: "", label: t("أي تقييم") }, { key: "3", label: "3+" }, { key: "3.5", label: "3.5+" }, { key: "4", label: "4+" }, { key: "4.5", label: "4.5+" }].map(opt => <TouchableOpacity key={opt.key || "any"} testID={`filter-min-rating-${opt.key || "any"}`} accessibilityRole="button" accessibilityState={{ selected: (local.minRating || "") === opt.key }} onPress={() => setLocal({ ...local, minRating: opt.key })} style={[s.tag, (local.minRating || "") === opt.key && s.tagActive]}>
                                    <Text style={[s.tagText, (local.minRating || "") === opt.key && s.tagTextActive]}>{opt.label}</Text>
                                </TouchableOpacity>)}
                        </View>
                        <View style={[s.tagsRow, { marginTop: 8 }]}>
                            {[{ key: "phoneVerifiedOnly", label: t("هاتف موثّق فقط") }, { key: "verifiedOnly", label: t("بائع موثّق فقط (ترخيص مُراجَع)") }, { key: "confirmedDealsOnly", label: t("لديه صفقة مؤكدة على الأقل") }, { key: "photoOnly", label: t("إعلانات بصور فقط") }, { key: "hasRealPrice", label: t("بأسعار حقيقية فقط") }, { key: "hasVideo", label: t("إعلانات بفيديو فقط") }].map(opt => <TouchableOpacity key={opt.key} testID={`filter-${opt.key}`} onPress={() => setLocal({ ...local, [opt.key]: !local[opt.key] })} style={[s.tag, local[opt.key] && s.tagActive]}>
                                    <Text style={[s.tagText, local[opt.key] && s.tagTextActive]}>{opt.label}</Text>
                                </TouchableOpacity>)}
                        </View>

                        </>}
                        {/* City — Geonames cascading picker (محافظة → مركز → حي → قرية) */}
                        <Text style={s.sectionLabel}>{t("الموقع")}</Text>
                        <LocationPicker
                            country={idOf(country.code) || "SA"}
                            value={recOf(local.location)}
                            onChange={(next) => {
                                const ids = recOf((() => { try { return selectionIds(recOf(next)); } catch { return {}; } })());
                                setLocal({
                                    ...local,
                                    location: recOf(next),
                                    locationId: idOf(recOf((() => { try { return leafNode(recOf(next)); } catch { return {}; } })()).id) || null,
                                    locationLabel: textOf((() => { try { return selectionPathLabel(recOf(next)); } catch { return ""; } })(), 200),
                                    city: textOf(ids.city, 120),
                                });
                            }}
                        />
                        {(local.locationId || local.city) ? (
                            <TouchableOpacity testID="filter-location-clear" accessibilityRole="button" onPress={() => setLocal({ ...local, location: {}, locationId: null, locationLabel: "", city: "" })} style={{ alignSelf: "flex-start", minHeight: 48, justifyContent: "center" }}>
                                <Text style={{ color: palette.danger, fontSize: 14, fontWeight: "700" }}>{t("مسح فلتر الموقع")}</Text>
                            </TouchableOpacity>
                        ) : null}

                        {/* Condition with facet counts */}
                        <Text style={s.sectionLabel}>{t("الحالة")}</Text>
                        <View style={s.tagsRow}>
                            {[{ key: "", label: t("كل الحالات") }, ...CONDITION_VALUES.map((value) => {
                              const facet = (Array.isArray(facets.conditions) ? facets.conditions : []).find((f) => recOf(f).value === value);
                              return { key: value, label: `${t(conditionLabelAr(value))}${facet ? ` (${recOf(facet).count})` : ""}` };
                            })].map(opt => <Pressable key={opt.key || "all"} testID={`filter-condition-${opt.key || "all"}`} accessibilityRole="button" accessibilityState={{ selected: (local.condition || "") === opt.key }} onPress={() => setLocal({ ...local, condition: opt.key })} style={({ pressed }) => [s.tag, (local.condition || "") === opt.key && s.tagActive, pressed && { opacity: stateTokens.pressedOpacity }]}>
                                    <Text style={[s.tagText, (local.condition || "") === opt.key && s.tagTextActive]}>{opt.label}</Text>
                                </Pressable>)}
                        </View>

                        {/* Category */}
                        <Text style={s.sectionLabel}>{t("التصنيف")}</Text>
                        {catsState === "loading" && categories.length === 0 ? (
                          <View testID="filter-categories-loading" style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 52 }}>
                            <ActivityIndicator color={palette.primary} />
                            <Text style={{ fontSize: 16, color: palette.textMuted }}>{t("جاري التحميل...")}</Text>
                          </View>
                        ) : catsState === "error" && categories.length === 0 ? (
                          <View testID="filter-categories-error" style={{ gap: 8, paddingVertical: 8 }}>
                            <Text accessibilityRole="alert" style={{ fontSize: 16, color: palette.danger }}>{t("تعذر تحميل الفئات")}</Text>
                            <TouchableOpacity testID="filter-categories-retry" accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} onPress={onRetryCategories} style={[s.tag, { alignSelf: "flex-start" }]}>
                              <Text style={[s.tagText, { color: palette.primary }]}>{t("إعادة المحاولة")}</Text>
                            </TouchableOpacity>
                          </View>
                        ) : null}
                        <View style={s.tagsRow}>
                            {categories.filter(c => c.key !== "all").map(c => <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: local.category === c.key }} key={idOf(c.key)} testID={`filter-category-${c.key}`} onPress={() => {
              const nextCategory = local.category === c.key ? "" : c.key;
              setLocal({ ...local, category: nextCategory, subcategory: "", cf: {} });
              // Advance to the subcategory/specs that just appeared.
              if (nextCategory) {
                setTimeout(() => filterScrollRef.current?.scrollTo({
                  y: Math.max(0, subSectionY.current - 8), animated: true,
                }), 150);
              }
            }} style={[s.tag, local.category === c.key && s.tagActive]}>
                                    <Text style={[s.tagText, local.category === c.key && s.tagTextActive]}>{textOf(c.name || c.name_ar, 120)}{(() => { const facet = (Array.isArray(facets.categories) ? facets.categories : []).find((f) => recOf(f).slug === c.key); return facet ? ` (${recOf(facet).count})` : ""; })()}</Text>
                                </TouchableOpacity>)}
                        </View>

                        {/* Subcategory + generated taxonomy filters (1G) */}
                        {local.category ? <View onLayout={e => { subSectionY.current = e.nativeEvent.layout.y; }}>
                            <Text style={s.sectionLabel}>{t("التصنيف الفرعي")}</Text>
                            <View style={s.tagsRow}>
                                {rowsOf(recOf(categories.find(c => c.key === local.category)).subcategories, "key").map(sub => <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: local.subcategory === sub.key }} key={idOf(sub.key)} testID={`filter-subcategory-${sub.key}`} onPress={() => setLocal({
              ...local,
              subcategory: local.subcategory === sub.key ? "" : sub.key,
              cf: {}
            })} style={[s.tag, local.subcategory === sub.key && s.tagActive]}>
                                    <Text style={[s.tagText, local.subcategory === sub.key && s.tagTextActive]}>{textOf(sub.name || sub.name_ar, 120)}</Text>
                                </TouchableOpacity>)}
                            </View>
                            <Text style={s.sectionLabel}>{t("الفلاتر")}</Text>
                            <TaxonomyFiltersMobile
                                category={recOf(categories.find(c => c.key === local.category))}
                                subcategory={local.subcategory}
                                value={recOf(local.cf)}
                                onChange={cf => setLocal({ ...local, cf: recOf(cf) })}
                            />
                        </View> : null}
                    </ScrollView>

                    {/* Footer — liquid-glass bar over the sheet content */}
                    <View style={[s.modalFoot, { backgroundColor: hexWithAlpha(palette.surface, themeCtx.isDark ? LIQUID_MOTION.glassAlphaDark : LIQUID_MOTION.glassAlphaLight) }]}>
                        <TouchableOpacity onPress={() => {
            onClear();
            setLocal({
              category: "",
              city: "",
              location: {},
              locationId: null,
              locationLabel: "",
              priceMin: "",
              priceMax: "",
              subcategory: "",
              cf: {},
              sort: "newest",
              sellerType: "",
              verifiedOnly: false,
              phoneVerifiedOnly: false,
              confirmedDealsOnly: false,
              minTrust: "",
              hasRealPrice: false,
              photoOnly: false,
              hasVideo: false,
              minRating: "",
              condition: ""
            });
          }} style={s.clearBtn} testID="filters-clear-btn">
                            <Text style={s.clearText}>{t("مسح")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={apply} style={s.applyBtn} testID="filters-apply-btn">
                            <Check size={20} color={palette.onPrimary} />
                            <Text style={s.applyText}>{t("تطبيق")}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </View>
            </KeyboardAvoidingView>
        </Modal>;
}
const makeStyles = (palette) => StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingBottom: 10,
    backgroundColor: palette.bg
  },
  aiSearchStatus: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: palette.surfaceCard,
    borderWidth: 1,
    borderColor: palette.border,
  },
  aiSearchStatusText: {
    color: palette.textMuted,
    fontSize: 12,
    fontWeight: "700",
  },
  headBtn: {
    width: 48,
    height: 48,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center"
  },
  searchPill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: palette.surface,
    borderWidth: 2,
    borderColor: palette.borderStrong,
    borderRadius: 999,
    paddingHorizontal: 16,
    minHeight: 52,
    ...shadow.card
  },
  searchInput: {
    flex: 1,
    color: palette.text,
    fontSize: 16,
    paddingVertical: 0,
    textAlign: "right",
    writingDirection: "rtl"
  },
  filterBtn: {
    width: 52,
    height: 52,
    borderRadius: 999,
    backgroundColor: palette.surfaceCard,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    ...shadow.card
  },
  filterBtnActive: {
    backgroundColor: palette.primary
  },
  filterBadge: {
    position: "absolute",
    top: -2,
    end: -2,
    minWidth: 18,
    height: 18,
    borderRadius: 999,
    backgroundColor: palette.notify,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4
  },
  filterBadgeText: {
    fontSize: 12,
    fontWeight: "900",
    color: palette.onNotify
  },
  chipRow: {
    flexDirection: "row",
    gap: 6,
    paddingHorizontal: 12,
    paddingBottom: 8
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    gap: 6,
    backgroundColor: palette.primaryTintBg,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7
  },
  chipText: {
    fontSize: 14,
    fontWeight: "800",
    color: palette.primaryText
  },
  clearAllBtn: { minHeight: 44, justifyContent: "center",
    paddingHorizontal: 10,
    paddingVertical: 5
  },
  clearAllText: {
    fontSize: 14,
    fontWeight: "700",
    color: palette.danger
  },
  suggBox: {
    marginHorizontal: 12,
    backgroundColor: palette.surfaceCard,
    borderRadius: 20,
    overflow: "hidden",
    marginBottom: 10,
    ...shadow.card
  },
  suggRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 13
  },
  suggText: {
    fontSize: 16,
    color: palette.text,
    fontWeight: "600"
  },
  resultsCount: {
    fontSize: 14,
    fontWeight: "800",
    color: palette.textMuted
  },
  resultsHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 6
  },
  headerActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    gap: 4,
    backgroundColor: palette.surface,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 999,
    paddingHorizontal: 14,
    ...shadow.card
  },
  headerActionPrimary: {
    backgroundColor: palette.primary
  },
  headerActionText: {
    fontSize: 14,
    fontWeight: "900",
    color: palette.text
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center"
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 40,
    gap: 10
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: "800",
    color: palette.text
  },
  emptySub: {
    fontSize: 14,
    color: palette.textMuted,
    textAlign: "center"
  },
  recoveryRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 8,
    marginTop: 8
  },
  recoveryBtn: {
    minHeight: 48,
    justifyContent: "center",
    backgroundColor: palette.surfaceCard,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 10,
    ...shadow.card
  },
  recoveryText: {
    fontSize: 14,
    fontWeight: "900",
    color: palette.text
  },
  // Modal
  modalBg: {
    flex: 1,
    backgroundColor: palette.mediaOverlay,
    justifyContent: "flex-end"
  },
  modalSheet: {
    backgroundColor: palette.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    maxHeight: "85%"
  },
  modalHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
    borderBottomWidth: 1,
    borderColor: palette.border
  },
  modalTitle: {
    fontSize: 20,
    fontFamily: font.headingFamily,
    fontWeight: "700",
    color: palette.text
  },
  modalCloseX: {
    width: 48,
    height: 48,
    borderRadius: 999,
    backgroundColor: palette.surfaceElevated,
    alignItems: "center",
    justifyContent: "center"
  },
  sectionLabel: {
    fontSize: 20,
    fontWeight: "800",
    color: palette.text,
    marginTop: 14,
    marginBottom: 8
  },
  tagsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  tag: {
    backgroundColor: palette.surface,
    borderWidth: 1,
    borderColor: palette.border,
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 999
  },
  tagActive: {
    backgroundColor: palette.primary
  },
  tagText: {
    fontSize: 16,
    fontWeight: "700",
    color: palette.text
  },
  tagTextActive: {
    color: palette.onPrimary
  },
  priceInput: {
    flex: 1,
    backgroundColor: palette.surface,
    borderWidth: 2,
    borderColor: palette.borderStrong,
    borderRadius: 999,
    paddingHorizontal: 16,
    minHeight: 52,
    fontSize: 16,
    color: palette.text,
    textAlign: "right"
  },
  priceDash: {
    alignSelf: "center",
    color: palette.textMuted,
    fontSize: 16
  },
  modalFoot: {
    flexDirection: "row",
    gap: 10,
    padding: 14,
    borderTopWidth: 1,
    borderColor: palette.border
  },
  clearBtn: {
    flex: 1,
    backgroundColor: palette.surface,
    borderWidth: 2,
    borderColor: palette.borderStrong,
    borderRadius: 999,
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center"
  },
  clearText: {
    color: palette.textMuted,
    fontWeight: "800",
    fontSize: 16
  },
  applyBtn: {
    flex: 2,
    backgroundColor: palette.primary,
    borderRadius: 999,
    minHeight: 48,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 6
  },
  applyText: {
    color: palette.onPrimary,
    fontWeight: "900",
    fontSize: 16
  }
});