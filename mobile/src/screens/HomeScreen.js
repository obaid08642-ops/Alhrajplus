// HomeScreen — full visual parity with web /app/frontend/src/pages/HomePage.js
import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { View, Text, ScrollView, TouchableOpacity, Pressable, FlatList, StyleSheet, RefreshControl, ActivityIndicator, StatusBar, useWindowDimensions, AccessibilityInfo, Animated, AppState } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Plus, ChevronDown, Search as SearchIcon, Flame, Gavel, Film, MapPinned, Megaphone, CarFront, House, Smartphone, Gift } from "lucide-react-native";
import { hapticSelection } from "../haptics";
import api from "../api";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useThemeMode } from "../ThemeContext";
import { colors, radius, shadow } from "../theme";
import ListingCard from "../components/ListingCard";
import NotificationBell from "../components/NotificationBell";
// NOTE: CountrySwitcher is intentionally NOT imported here — owner directive:
// the country selector lives exclusively inside the Settings screen.
import { SkeletonListingGrid } from "../components/Skeleton";
import HomeDiscovery from "../components/HomeDiscovery";
import InterestsOnboarding from "../components/InterestsOnboarding";
import { CategoryIcon, ShaaryMark, PressableScale } from "../components/ui";
import { LISTINGS_PAGE_LIMIT, listingPageState, nextListingPageParams, appendUniqueById } from "../cursorPaging";
import { columnsForWidth, cardWidthFor } from "../responsive";
import { savePublicSnapshot, loadPublicSnapshot, snapshotAgeLabel } from "../publicSnapshot";
import { reportChromeScroll } from "../scrollChrome";
import { tabBarClearanceOf } from "../motionMath";
function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function recordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function plainCopyOf(v) {
  const rec = recordOf(v);
  const out = {};
  let keys = [];
  try { keys = Object.keys(rec).slice(0, 200); } catch (_) { keys = []; }
  for (const key of keys) out[key] = field(rec, key);
  return out;
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function idOf(v) {
  return textOf(v, 200).trim();
}
function rowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const row of v.slice(0, 500)) {
    if (row && typeof row === "object" && !Array.isArray(row)) out.push(plainCopyOf(row));
  }
  return out;
}

// Instant fallback catalog (real taxonomy keys): categories are core
// home navigation and must never vanish while the request is slow or
// failing. Live API rows replace it as soon as they arrive.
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
].map(([key, name_ar, name_en]) => ({ key, name: name_ar, name_ar, name_en }));

function itemsOf(data) {
  const direct = rowsOf(data);
  return direct.length || Array.isArray(data) ? direct : rowsOf(field(data, "items"));
}
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function numberTextOf(v) {
  return finiteOf(v, 0).toLocaleString("en-US");
}
function navigateOf(nav, route, params) {
  try {
    const navigate = field(nav, "navigate");
    if (typeof navigate === "function") navigate(route, params);
  } catch (_) {}
}
function useSafeT() {
  const tRaw = field(safeHookValue(useI18n), "t");
  return useCallback((v) => {
    try {
      const r = typeof tRaw === "function" ? tRaw(v) : v;
      return typeof r === "string" && r ? r.slice(0, 500) : v;
    } catch (_) { return v; }
  }, [tRaw]);
}
function safeUserOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? plainCopyOf(v) : null;
}

const safeColors = plainCopyOf(colors);
const shadowCard = recordOf(field(shadow, "card"));
const shadowSoft = recordOf(field(shadow, "soft"));
function pageStateOf(data, opts) {
  try {
    const state = plainCopyOf(listingPageState(data, opts));
    return {
      items: rowsOf(field(state, "items")),
      nextCursor: textOf(field(state, "nextCursor"), 500) || null,
      hasMore: field(state, "hasMore") === true,
    };
  } catch (_) { return { items: [], nextCursor: null, hasMore: false }; }
}
function appendSafe(prev, next) {
  try {
    const merged = appendUniqueById(rowsOf(prev), rowsOf(next));
    return Array.isArray(merged) ? rowsOf(merged) : rowsOf(prev);
  } catch (_) { return rowsOf(prev); }
}

const CARD_GAP = 10;
export default function HomeScreen() { const { palette } = useThemeMode();
  const rawWidth = finiteOf(field(safeHookValue(useWindowDimensions), "width"), 390);
  const SCREEN_W = Math.min(4000, Math.max(240, rawWidth > 0 ? rawWidth : 390));
  let COLUMNS = 2;
  try { COLUMNS = Math.min(6, Math.max(1, Math.floor(finiteOf(columnsForWidth(SCREEN_W), 2)))); } catch (_) {}
  let CARD_W = Math.max(80, (SCREEN_W - 24 - CARD_GAP) / COLUMNS);
  try {
    const w = finiteOf(cardWidthFor(SCREEN_W, COLUMNS, { gap: CARD_GAP }), 0);
    if (w > 0) CARD_W = Math.min(SCREEN_W, w);
  } catch (_) {}
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useSafeT();
  const lang = textOf(field(i18n, "lang"), 20) || "ar";
  const nav = safeHookValue(useNavigation);
  const insets = plainCopyOf(safeHookValue(useSafeAreaInsets));
  const user = safeUserOf(field(safeHookValue(useAuth), "user"));
  const theme = plainCopyOf(safeHookValue(useThemeMode));
  const isDark = field(theme, "isDark") === true;
  const safePalette = plainCopyOf(field(theme, "palette"));
  const countryCtx = plainCopyOf(safeHookValue(useCountry));
  const dataVersion = finiteOf(field(countryCtx, "dataVersion"), 0);
  const countryCode = textOf(field(countryCtx, "country"), 2).toUpperCase();
  const aliveRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const fetchRef = useRef(false);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const [categories, setCategories] = useState([]);
  // Categories used to vanish silently on any fetch failure (catch
  // swallowed, strip returned null) — owner saw a home with no
  // categories and no way to retry. Track loading/error explicitly.
  const [catsLoading, setCatsLoading] = useState(true);
  const [catsError, setCatsError] = useState(false);
  const [feedError, setFeedError] = useState(false);
  // Offline public snapshot age (ms) while saved cards are shown;
  // null = live data. The label keeps staleness honest.
  const [snapshotAge, setSnapshotAge] = useState(null);
  const [listings, setListings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showAllCats, setShowAllCats] = useState(false);
  const [discoveryReady, setDiscoveryReady] = useState(false);
  const [page, setPage] = useState(1);
  // Keyset cursor from the last /listings page (next_cursor); null
  // means load-more falls back to offset ?page= (see cursorPaging).
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const inflightRef = useRef(false);
  const fetchCategories = useCallback((current) => {
    const alive = typeof current === "function" ? current : () => aliveRef.current;
    if (aliveRef.current) { setCatsLoading(true); }
    api.get("/meta/categories", {
      params: {
        lang,
        view: "summary"
      }
    }).then((response) => {
      if (!alive()) return;
      const items = itemsOf(field(response, "data"));
      setCategories(items);
      setCatsError(items.length === 0);
    }).catch(() => { if (alive()) setCatsError(true); })
      .finally(() => { if (alive()) setCatsLoading(false); });
  }, [lang]);
  const fetchAll = useCallback(async (reset = false) => {
    if (fetchRef.current) return; // double-tap fetch guard
    fetchRef.current = true;
    const seq = ++fetchSeqRef.current;
    const current = () => aliveRef.current && fetchSeqRef.current === seq;
    if (reset) {
      if (aliveRef.current) { setRefreshing(true); setPage(1); setNextCursor(null); setHasMore(true); }
    } else if (aliveRef.current) setLoading(true);
    // Categories fill in whenever they arrive; the listings feed must
    // not wait behind them (the full categories payload measured
    // 713,830 bytes / 2.7 s warm on 2026-12-16, and a categories
    // failure previously discarded a successful feed entirely).
    fetchCategories(current);
    try {
      const lists = await api.get("/listings", {
        params: {
          limit: LISTINGS_PAGE_LIMIT,
          page: 1,
          view: "card"
        }
      });
      const first = pageStateOf(field(lists, "data"));
      if (current()) {
        setListings(first.items);
        setPage(1);
        setNextCursor(first.nextCursor);
        setHasMore(first.hasMore);
        setSnapshotAge(null);
        if (first.items.length) {
          savePublicSnapshot({ country: countryCode, surface: "home", params: {}, items: first.items }).catch(() => {});
        }
      }
      if (current()) setFeedError(false);
    } catch (_) {
      // Offline: last successful first page for THIS country, with
      // an age label — never another country's cards, never silent.
      const snap = await loadPublicSnapshot({ country: countryCode, surface: "home", params: {} }).catch(() => null);
      if (current() && snap && snap.items.length) {
        setListings(rowsOf(snap.items));
        setSnapshotAge(snap.age_ms);
        setHasMore(false);
        setFeedError(false);
      } else if (current()) {
        // Was swallowed: a network failure rendered the "be the first
        // to post" empty state, indistinguishable from an empty market.
        setFeedError(true);
      }
    } finally {
      fetchRef.current = false;
      if (current()) { setLoading(false); setRefreshing(false); }
    }
  }, [lang, fetchCategories, countryCode]);
  useEffect(() => {
    fetchAll();
  }, [fetchAll, dataVersion]);
  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore || inflightRef.current) return; // double-tap loadMore guard
    inflightRef.current = true;
    const seq = fetchSeqRef.current;
    const current = () => aliveRef.current && fetchSeqRef.current === seq;
    if (aliveRef.current) setLoadingMore(true);
    // Cursor (keyset) when the last page issued one; offset ?page=
    // fallback otherwise (older backend / cursor rejected below).
    const usedCursor = nextCursor;
    try {
      let pageParams = { page: Math.max(1, Math.floor(finiteOf(page, 1))), sort: "newest" };
      try { pageParams = plainCopyOf(nextListingPageParams({ cursor: usedCursor, page: pageParams.page, sort: "newest" })); } catch (_) {}
      const response = await api.get("/listings", { params: { ...pageParams, view: "card" } });
      const next = pageStateOf(field(response, "data"), {
        loaded: rowsOf(listings).length
      });
      if (current()) {
        setListings(prev => appendSafe(prev, next.items));
        setPage(p => Math.min(100000, Math.max(1, Math.floor(finiteOf(p, 1))) + 1));
        setNextCursor(next.nextCursor);
        setHasMore(next.hasMore);
      }
    } catch (_) {
      // A rejected cursor (422) drops to the offset fallback for one
      // retry; an offset failure ends the feed as before (FlatList
      // onEndReached would otherwise refire in a loop).
      if (current()) { if (usedCursor) setNextCursor(null); else setHasMore(false); }
    } finally {
      if (aliveRef.current) setLoadingMore(false);
      inflightRef.current = false;
    }
  }, [page, nextCursor, listings, hasMore, loadingMore]);
  const safeListings = rowsOf(listings);
  // Flight booking is removed from the home surface only (brief).
  const liveCategories = rowsOf(categories)
    .filter((c) => !["flights", "flight", "travel_tickets"].includes(idOf(field(c, "key"))));
  const renderItem = useCallback((arg) => <View style={{
    width: CARD_W
  }}>
            <ListingCard listing={plainCopyOf(field(arg, "item"))} index={field(arg, "index")} />
        </View>, [CARD_W]);
  const keyExtractor = useCallback((item, index) => idOf(field(item, "id")) || `listing-${index}`, []);
  const visibleCats = showAllCats ? liveCategories : liveCategories.slice(0, 8);
  const Header = useMemo(() => <View>
            <TopBar nav={nav} insets={insets} t={t} />
            <HomeCarousel nav={nav} />
            <CategoriesStrip cats={visibleCats} nav={nav} lang={lang} expanded={showAllCats} onToggle={() => setShowAllCats(s => !s)} total={liveCategories.length || FALLBACK_CATEGORIES.length} loading={catsLoading} error={catsError} onRetry={() => fetchCategories()} />
            <HomeChips nav={nav} />
            <InterestsOnboarding />
            <HomeDiscovery deferred={!discoveryReady} />
            {snapshotAge !== null && <Text testID="home-snapshot-age" style={[styles.sectionSub, { color: safePalette.textMuted, paddingHorizontal: 14 }]}>{snapshotAgeLabel(snapshotAge, t)}</Text>}
            <View style={styles.sectionHead}>
                <View>
                    <Text style={[styles.sectionTitle, { color: safePalette.text }]}>{t("قريب منك")}</Text>
                    <Text style={[styles.sectionSub, { color: safePalette.textMuted }]}>{t("إعلانات في مدينتك ومدن قريبة")}</Text>
                </View>
            </View>
        </View>, [nav, insets, visibleCats, liveCategories.length, showAllCats, lang, t, catsLoading, catsError, fetchCategories, discoveryReady]);
  return <View style={{
    flex: 1,
    backgroundColor: safePalette.bg
  }}>
            <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor={safePalette.bg} />
            <FlatList key={`cols-${COLUMNS}`} data={safeListings} keyExtractor={keyExtractor} numColumns={COLUMNS} columnWrapperStyle={{
      gap: CARD_GAP,
      paddingHorizontal: 14,
      marginBottom: CARD_GAP
    }} contentContainerStyle={{
      paddingBottom: tabBarClearanceOf(insets.bottom)
    }} ListHeaderComponent={Header} renderItem={renderItem} initialNumToRender={8} maxToRenderPerBatch={8} windowSize={7} removeClippedSubviews ListEmptyComponent={loading ? <SkeletonListingGrid count={8} /> : feedError ? <View style={[styles.empty, { backgroundColor: safePalette.surface, borderColor: safePalette.border }]} testID="home-feed-error">
                        <Text style={[styles.emptyTitle, { color: safePalette.text }]}>{t("تعذر تحميل الإعلانات")}</Text>
                        <Pressable testID="home-feed-retry" accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} onPress={() => fetchAll(true)} style={{ marginTop: 14, minHeight: 48, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 999, backgroundColor: safePalette.lime, alignItems: "center", justifyContent: "center" }}>
                            <Text style={{ color: safePalette.onLime, fontWeight: "700" }}>{t("إعادة المحاولة")}</Text>
                        </Pressable>
                    </View> : <View style={[styles.empty, { backgroundColor: safePalette.surface, borderColor: safePalette.border }]} testID="home-feed-empty">
                        <Text style={[styles.emptyTitle, { color: safePalette.text }]}>{t("كن أول من يعلن في مدينتك")}</Text>
                        <TouchableOpacity testID="home-empty-post-btn" accessibilityRole="button" accessibilityLabel={t("أضف إعلانك")} onPress={() => { const navigate = field(nav, "navigate"); if (typeof navigate === "function") navigate("Post"); }} style={{ marginTop: 14, minHeight: 48, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 999, backgroundColor: safePalette.lime, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 4 }}>
                            <Plus size={18} color={safePalette.onLime} strokeWidth={3} />
                            <Text style={{ color: safePalette.onLime, fontWeight: "700" }}>{t("أضف إعلانك")}</Text>
                        </TouchableOpacity>
                    </View>} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setDiscoveryReady(true); fetchAll(true); }} accessibilityLabel={t("تحديث")} tintColor={palette.primary} />} onEndReached={loadMore} onEndReachedThreshold={0.6} ListFooterComponent={loadingMore ? <ActivityIndicator color={palette.primary} style={{
      marginVertical: 16
    }} /> : !hasMore && safeListings.length > 0 ? <Text style={[styles.mutedCenter, {
      marginVertical: 16, color: safePalette.textMuted
    }]}>{t("وصلت لنهاية القائمة")}</Text> : !user && !loading ? <CTASection nav={nav} /> : null} showsVerticalScrollIndicator={false} onScroll={(e) => { const y = e?.nativeEvent?.contentOffset?.y; if (typeof y === "number" && y > 120) setDiscoveryReady(true); reportChromeScroll(y); }} scrollEventThrottle={64} />
        </View>;
}

// ====================== TopBar ======================
// Brief header: brand mark + name + sign-in (or the bell when
// signed in), full-width search below. Language and dark mode live
// in account/settings, not here.
function TopBar(props) {
  const nav = field(props, "nav");
  const insets = plainCopyOf(field(props, "insets"));
  const t = useSafeT();
  const user = safeUserOf(field(safeHookValue(useAuth), "user"));
  const palette = plainCopyOf(field(plainCopyOf(safeHookValue(useThemeMode)), "palette"));
  const navRef = useRef(0);
  const go = (route, params) => {
    const now = Date.now();
    if (now - navRef.current < 600) return;
    navRef.current = now;
    navigateOf(nav, route, params);
  };
  // Static placeholder (owner report 2027-01-01): rotating hints
  // read as flicker/pulse. One stable label, web parity.
  const searchPlaceholder = t("ابحث عن أي شيء...");
  return <View style={{ paddingTop: Math.max(0, finiteOf(field(insets, "top"), 0)) + 4, backgroundColor: palette.bg }}>
            <View style={styles.brandRow}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <ShaaryMark size={36} />
                    <View>
                        <Text style={[styles.brandTitle, { color: palette.text }]}>{t("شاري")}</Text>
                        <Text style={[styles.brandSlogan, { color: palette.text }]} numberOfLines={1}>{t("بنقرب البايع بالشاري")}</Text>
                        <Text style={[styles.brandSloganSub, { color: palette.textMuted }]} numberOfLines={1}>{t("عندنا هتلاقي")}</Text>
                    </View>
                </View>
                {user ? <NotificationBell /> : (
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("دخول")} onPress={() => go("Login")} style={[styles.loginBtn, { backgroundColor: palette.primary }]} testID="home-login-btn">
                        <Text style={[styles.loginBtnText, { color: palette.onPrimary }]}>{t("دخول")}</Text>
                    </TouchableOpacity>
                )}
            </View>
            <View style={styles.topBar}>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("بحث")} onPress={() => go("Search")} style={[styles.searchBox, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="home-search-box">
                    <SearchIcon size={18} color={palette.textMuted} />
                    <Text style={[styles.searchPh, { color: palette.textMuted }]} numberOfLines={1} testID="home-search-placeholder">{searchPlaceholder || t("ابحث...")}</Text>
                </TouchableOpacity>
            </View>
        </View>;
}

// ====================== Carousel ======================
// Always multi-slide (competitor touch, 2026-12-31): post / cars /
// real estate / phones / free render unconditionally so the hero
// never collapses to one card; deals/auctions join only when those
// surfaces actually have content. Artwork is original icon + shape
// composition (rings, dashes, dots) — no external images. 4s
// auto-advance driven by the segmented progress bar under the card
// (the distinctive touch: the active segment fills in real time,
// freezes on touch / in background, and is static under reduced
// motion). Swipe and segment taps jump; manual moves tick a
// selection haptic (user off-switch respected via ../haptics).
const CAROUSEL_INTERVAL_MS = 4000;
function SlideArt(props) {
  const kind = textOf(field(props, "kind"), 30);
  const fg = textOf(field(props, "fg"), 30);
  const bg = textOf(field(props, "bg"), 30);
  const Icon = field(props, "Icon");
  const ring = (size, offset) => ({
    position: "absolute", width: size, height: size, borderRadius: 999,
    borderWidth: 2, borderColor: fg, opacity: 0.28,
    top: offset, end: offset,
  });
  const dot = (size, top, end, opacity) => ({
    position: "absolute", width: size, height: size, borderRadius: 999,
    backgroundColor: fg, opacity, top, end,
  });
  return <View pointerEvents="none" accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants" style={styles.slideArt}>
            <View style={ring(150, -52)} />
            <View style={ring(104, -30)} />
            {kind === "cars" ? (
              <View style={styles.roadDashes}>
                {[0, 1, 2, 3].map((i) => (
                  <View key={i} style={[styles.roadDash, { backgroundColor: fg }]} />
                ))}
              </View>
            ) : kind === "realestate" ? (
              <>
                <View style={[styles.roofBar, { backgroundColor: fg, transform: [{ rotate: "-32deg" }] }]} />
                <View style={[styles.roofBar, styles.roofBarEnd, { backgroundColor: fg, transform: [{ rotate: "32deg" }] }]} />
              </>
            ) : kind === "free" ? (
              <>
                <View style={dot(9, 6, 84, 0.55)} />
                <View style={dot(6, 34, 104, 0.4)} />
                <View style={dot(7, 96, 92, 0.45)} />
                <View style={dot(5, 118, 58, 0.35)} />
              </>
            ) : (
              <>
                <View style={dot(8, 10, 88, 0.5)} />
                <View style={dot(6, 108, 96, 0.4)} />
              </>
            )}
            <View style={[styles.slideIconBadge, { backgroundColor: fg }]}>
                {Icon ? <Icon size={44} color={bg} strokeWidth={1.9} /> : null}
            </View>
        </View>;
}
function HomeCarousel(props) {
  const nav = field(props, "nav");
  const t = useSafeT();
  const palette = plainCopyOf(field(plainCopyOf(safeHookValue(useThemeMode)), "palette"));
  const rawWidth = finiteOf(field(safeHookValue(useWindowDimensions), "width"), 390);
  const width = Math.max(240, rawWidth > 0 ? rawWidth : 390) - 28;
  const [hasDeals, setHasDeals] = useState(false);
  const [hasAuctions, setHasAuctions] = useState(false);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [appActive, setAppActive] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const scrollRef = useRef(null);
  const navRef = useRef(0);
  const progress = useRef(new Animated.Value(0)).current;
  const progressValueRef = useRef(0);
  const go = (route, params) => {
    const now = Date.now();
    if (now - navRef.current < 600) return;
    navRef.current = now;
    navigateOf(nav, route, params);
  };
  useEffect(() => {
    let cancelled = false;
    const countOf = (data) => {
      const rows = Array.isArray(data) ? data
        : (data && Array.isArray(data.items) ? data.items : []);
      return rows.length;
    };
    api.get("/deals/today", { params: { limit: 1 } })
      .then((r) => { if (!cancelled) setHasDeals(countOf(field(r, "data")) > 0); })
      .catch(() => {});
    api.get("/auctions/active", { params: { limit: 1 } })
      .then((r) => { if (!cancelled) setHasAuctions(countOf(field(r, "data")) > 0); })
      .catch(() => {});
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => { if (!cancelled) setReducedMotion(v === true); })
      .catch(() => {});
    let motionSub = null;
    try {
      motionSub = AccessibilityInfo.addEventListener(
        "reduceMotionChanged", (v) => setReducedMotion(v === true));
    } catch (_) {}
    let appSub = null;
    try {
      appSub = AppState.addEventListener("change",
        (state) => setAppActive(state === "active"));
    } catch (_) {}
    return () => {
      cancelled = true;
      try { motionSub?.remove?.(); } catch (_) {}
      try { appSub?.remove?.(); } catch (_) {}
    };
  }, []);
  useEffect(() => {
    const id = progress.addListener(({ value }) => {
      progressValueRef.current = Math.min(1, Math.max(0, finiteOf(value, 0)));
    });
    return () => { try { progress.removeListener(id); } catch (_) {} };
  }, [progress]);
  const slides = [
    { key: "post", route: "Post", params: undefined, Icon: Megaphone,
      title: t("أضف إعلانك"), subtitle: t("صوّر منتجك وانشره في دقائق — مجاناً دائماً"),
      cta: t("أنشر مجاناً"), bg: palette.lime, fg: palette.onLime, testID: "home-carousel-post" },
    { key: "cars", route: "CategoryListings", params: { categoryKey: "cars", name: t("سيارات") }, Icon: CarFront,
      title: t("سيارات"), subtitle: t("سيارات جديدة ومستعملة من بائعين حولك"),
      cta: t("عرض الكل"), bg: palette.primary, fg: palette.onPrimary, testID: "home-carousel-cars" },
    { key: "realestate", route: "CategoryListings", params: { categoryKey: "realestate", name: t("عقارات") }, Icon: House,
      title: t("عقارات"), subtitle: t("شقق وفلل وأراضٍ للبيع والإيجار"),
      cta: t("عرض الكل"), bg: palette.secondary, fg: palette.secondaryFg, testID: "home-carousel-realestate" },
    { key: "phones", route: "CategoryListings", params: { categoryKey: "phones", name: t("هواتف") }, Icon: Smartphone,
      title: t("هواتف"), subtitle: t("أحدث الهواتف والمستعملة بأسعار منافسة"),
      cta: t("عرض الكل"), bg: palette.successBg, fg: palette.text, testID: "home-carousel-phones" },
    { key: "free", route: "FreeSection", params: undefined, Icon: Gift,
      title: t("مجاني"), subtitle: t("أغراض تُهدى وتُعاد إلى الحياة بدل رميها"),
      cta: t("عرض الكل"), bg: palette.warningBg, fg: palette.text, testID: "home-carousel-free" },
    ...(hasDeals ? [{ key: "deals", route: "Deals", params: undefined, Icon: Flame,
      title: t("صفقات اليوم"), subtitle: t("عروض مخفّضة تُجدَّد كل يوم"),
      cta: t("عرض الكل"), bg: palette.primaryStrong, fg: palette.onMedia, testID: "home-carousel-deals" }] : []),
    ...(hasAuctions ? [{ key: "auctions", route: "Auctions", params: undefined, Icon: Gavel,
      title: t("المزادات"), subtitle: t("زايد واربح بأفضل سعر قبل انتهاء الوقت"),
      cta: t("عرض الكل"), bg: palette.secondary, fg: palette.secondaryFg, testID: "home-carousel-auctions" }] : []),
  ];
  const safeIndex = slides.length ? Math.min(index, slides.length - 1) : 0;
  const jumpTo = useCallback((i, manual) => {
    const target = Math.max(0, Math.min(slides.length - 1, i));
    progress.setValue(0);
    progressValueRef.current = 0;
    setIndex(target);
    try { scrollRef.current?.scrollTo({ x: target * width, animated: !reducedMotion }); } catch (_) {}
    if (manual) { try { hapticSelection(); } catch (_) {} }
  }, [slides.length, width, reducedMotion, progress]);
  // Auto-advance is driven by the progress animation itself, so the
  // segment fill and the slide change can never drift apart. Touch
  // pause / backgrounding freezes the fill; resuming continues from
  // the frozen value. Reduced motion: no animation, no advance.
  useEffect(() => {
    if (paused || !appActive || reducedMotion || slides.length < 2) {
      try { progress.stopAnimation(); } catch (_) {}
      return undefined;
    }
    const from = progressValueRef.current >= 1 ? 0 : progressValueRef.current;
    if (from === 0) progress.setValue(0);
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: Math.max(200, CAROUSEL_INTERVAL_MS * (1 - from)),
      useNativeDriver: false,
    });
    anim.start(({ finished }) => {
      if (!finished) return;
      progress.setValue(0);
      progressValueRef.current = 0;
      const next = (safeIndex + 1) % slides.length;
      setIndex(next);
      try { scrollRef.current?.scrollTo({ x: next * width, animated: true }); } catch (_) {}
    });
    return () => { try { anim.stop(); } catch (_) {} };
  }, [paused, appActive, reducedMotion, slides.length, safeIndex, width, progress]);
  return <View style={{ paddingHorizontal: 14, marginTop: 6 }} testID="home-carousel">
            <ScrollView
                ref={scrollRef}
                horizontal
                pagingEnabled
                showsHorizontalScrollIndicator={false}
                onTouchStart={() => setPaused(true)}
                onTouchEnd={() => setPaused(false)}
                onScrollBeginDrag={() => setPaused(true)}
                onMomentumScrollEnd={(e) => {
                    setPaused(false);
                    const x = finiteOf(field(field(e, "nativeEvent"), "contentOffset")?.x, 0);
                    const settled = Math.max(0, Math.min(slides.length - 1, Math.round(Math.abs(x) / width)));
                    if (settled !== safeIndex) {
                        progress.setValue(0);
                        progressValueRef.current = 0;
                        setIndex(settled);
                        try { hapticSelection(); } catch (_) {}
                    }
                }}
                style={{ borderRadius: 22 }}
            >
                {slides.map((s) => (
                    <TouchableOpacity key={s.key} accessibilityRole="button"
                        accessibilityLabel={`${s.title} — ${s.subtitle}`}
                        onPress={() => go(s.route, s.params)} activeOpacity={0.9} testID={s.testID}
                        style={[styles.carouselCard, { width, backgroundColor: s.bg }]}>
                        <SlideArt kind={s.key} Icon={s.Icon} fg={s.fg} bg={s.bg} />
                        <View style={styles.carouselTextCol}>
                            <Text style={[styles.carouselTitle, { color: s.fg }]} numberOfLines={1}>{s.title}</Text>
                            <Text style={[styles.carouselSubtitle, { color: s.fg }]} numberOfLines={2}>{s.subtitle}</Text>
                            <View style={[styles.carouselCta, { borderColor: s.fg }]}>
                                {s.key === "post" ? <Plus size={16} color={s.fg} strokeWidth={3} /> : null}
                                <Text style={[styles.carouselCtaText, { color: s.fg }]}>{s.cta}</Text>
                            </View>
                        </View>
                    </TouchableOpacity>
                ))}
            </ScrollView>
            <View style={styles.segmentsRow} testID="home-carousel-segments">
                {slides.map((s, i) => (
                    <TouchableOpacity key={s.key} accessibilityRole="button"
                        accessibilityLabel={`${t("الشريحة")} ${i + 1}`}
                        accessibilityState={{ selected: i === safeIndex }}
                        testID={`home-carousel-segment-${s.key}`}
                        onPress={() => jumpTo(i, true)}
                        style={styles.segmentBtn}>
                        <View style={[styles.segmentTrack, { backgroundColor: palette.borderStrong }]}>
                            {i < safeIndex ? (
                                <View style={[styles.segmentFill, { width: "100%", backgroundColor: palette.primaryStrong }]} />
                            ) : i === safeIndex ? (
                                reducedMotion ? (
                                    <View style={[styles.segmentFill, { width: "100%", backgroundColor: palette.primaryStrong }]} />
                                ) : (
                                    <Animated.View style={[styles.segmentFill, {
                                        backgroundColor: palette.primaryStrong,
                                        width: progress.interpolate({
                                            inputRange: [0, 1],
                                            outputRange: ["0%", "100%"],
                                        }),
                                    }]} />
                                )
                            ) : null}
                        </View>
                    </TouchableOpacity>
                ))}
            </View>
        </View>;
}

// ====================== Chips ======================
function HomeChips(props) {
  const nav = field(props, "nav");
  const t = useSafeT();
  const palette = plainCopyOf(field(plainCopyOf(safeHookValue(useThemeMode)), "palette"));
  const navRef = useRef(0);
  const go = (route) => {
    const now = Date.now();
    if (now - navRef.current < 600) return;
    navRef.current = now;
    navigateOf(nav, route);
  };
  const items = [
    { to: "Deals", Icon: Flame, label: t("صفقات اليوم") },
    { to: "Auctions", Icon: Gavel, label: t("مزادات") },
    { to: "ReelsTab", Icon: Film, label: t("قصص") },
    { to: "Map", Icon: MapPinned, label: t("الخريطة") },
  ];
  return <ScrollView horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsRow} testID="home-chips">
            {items.map((it) => (
                <TouchableOpacity key={it.to} accessibilityRole="button" accessibilityLabel={it.label}
                    onPress={() => go(it.to)} activeOpacity={0.85} testID={`home-quick-${it.to}`}
                    style={[styles.chip, { backgroundColor: palette.surface, borderColor: palette.border, shadowColor: palette.brandBlack, shadowOpacity: 0.07, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2 }]}>
                    <it.Icon size={18} color={palette.primaryStrong} strokeWidth={2.2} />
                    <Text style={[styles.chipLabel, { color: palette.text }]}>{it.label}</Text>
                </TouchableOpacity>
            ))}
        </ScrollView>;
}

// ====================== Categories Strip ======================
function CategoriesStrip(props) {
  const rawCats = rowsOf(field(props, "cats"));
  const nav = field(props, "nav");
  const expanded = field(props, "expanded") === true;
  const onToggleRaw = field(props, "onToggle");
  const total = Math.max(0, Math.floor(finiteOf(field(props, "total"), 0)));
  const t = useSafeT();
  const palette = plainCopyOf(field(plainCopyOf(safeHookValue(useThemeMode)), "palette"));
  const navRef = useRef(0);
  const onToggle = () => { try { if (typeof onToggleRaw === "function") onToggleRaw(); } catch (_) {} };
  const catsLoading = field(props, "loading") === true;
  const catsError = field(props, "error") === true;
  const onRetryRaw = field(props, "onRetry");
  const cats = rawCats.length ? rawCats
    : (!catsLoading && !catsError
      ? (expanded ? FALLBACK_CATEGORIES : FALLBACK_CATEGORIES.slice(0, 8)) : []);
  if (!cats.length) {
    // Two-row skeleton while loading; explicit retry on failure —
    // never a silently missing categories section.
    return <View style={{ paddingHorizontal: 14, marginTop: 16 }} testID={catsLoading ? "home-cats-loading" : "home-cats-error"}>
            <View style={styles.sectionHeadRow}>
                <Text style={[styles.sectionTitle, { color: palette.text }]}>{t("الأقسام")}</Text>
            </View>
            {catsLoading ? <View style={styles.catsGrid} accessibilityLabel={t("جارٍ التحميل...")}>
                {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <View key={i} style={[styles.catItem, { opacity: 0.45 }]}>
                    <View style={{ width: 64, height: 64, borderRadius: 22, backgroundColor: palette.skeleton }} />
                    <View style={{ width: 44, height: 10, borderRadius: 5, backgroundColor: palette.skeleton }} />
                </View>)}
            </View> : <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 }}>
                <Text style={{ flex: 1, color: palette.textMuted, fontSize: 14, fontWeight: "700" }}>{t("تعذر تحميل الأقسام")}</Text>
                <Pressable testID="home-cats-retry" accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} onPress={() => { try { if (typeof onRetryRaw === "function") onRetryRaw(); } catch (_) {} }} style={{ minHeight: 48, paddingHorizontal: 16, borderRadius: 999, backgroundColor: palette.lime, alignItems: "center", justifyContent: "center" }}>
                    <Text style={{ color: palette.onLime, fontWeight: "700", fontSize: 14 }}>{t("إعادة المحاولة")}</Text>
                </Pressable>
            </View>}
        </View>;
  }
  return <View style={{ paddingHorizontal: 14, marginTop: 16 }} testID="home-categories">
            <View style={styles.sectionHeadRow}>
                <Text style={[styles.sectionTitle, { color: palette.text }]}>{t("الأقسام")}</Text>
                {total > 8 && <PressableScale accessibilityRole="button" accessibilityLabel={expanded ? t("عرض أقل") : t("عرض المزيد")} accessibilityState={{ expanded }} onPress={onToggle} style={[styles.toggleBtn, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                        <Text style={[styles.toggleText, { color: palette.primaryText }]}>{expanded ? t("عرض أقل") : t("عرض المزيد")}</Text>
                        <ChevronDown size={16} color={palette.primaryText} style={{
          transform: [{
            rotate: expanded ? "180deg" : "0deg"
          }]
        }} />
                    </PressableScale>}
            </View>
            <View style={styles.catsGrid}>
                {cats.map((c, catIndex) => {
        const catKey = idOf(field(c, "key"));
        const rawName = textOf(field(c, "name"), 200) || textOf(field(c, "name_ar"), 200) || textOf(field(c, "name_en"), 200) || catKey;
        // API names arrive country-dialected; the instant fallback
        // catalog is Gulf-leaning, so Arabic names pass t() for the
        // selected country's words (EG موبايلات, Gulf جوالات). [i18n-allow: dialect example in comment]
        const name = /[\u0600-\u06FF]/.test(rawName) ? t(rawName) : rawName;
        return <PressableScale key={catKey || `cat-${catIndex}`} accessibilityRole="button" accessibilityLabel={name} onPress={() => {
          if (!catKey) return;
          const now = Date.now();
          if (now - navRef.current < 600) return;
          navRef.current = now;
          navigateOf(nav, "CategoryListings", { categoryKey: catKey, name });
        }} style={styles.catItem} testID={`home-cat-${catKey}`}>
                            <CategoryIcon category={catKey} size={64} />
                            <Text style={[styles.catName, { color: palette.text }]} numberOfLines={2}>{name}</Text>
                        </PressableScale>;
      })}
            </View>
        </View>;
}

// ====================== CTA Section (for guests) ======================
function CTASection(props) {
  const nav = field(props, "nav");
  const t = useSafeT();
  const palette = plainCopyOf(field(plainCopyOf(safeHookValue(useThemeMode)), "palette"));
  const navRef = useRef(0);
  return <View style={[styles.ctaWrap, { backgroundColor: palette.secondary }]}>
            <Text style={[styles.ctaTitle, { color: palette.secondaryFg }]}>{t("انضم اليوم — مجاناً تماماً")}</Text>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إنشاء حساب")} onPress={() => {
          const now = Date.now();
          if (now - navRef.current < 600) return;
          navRef.current = now;
          navigateOf(nav, "Register");
        }} style={[styles.ctaBtn, { backgroundColor: palette.primary }]} testID="home-cta-register">
                <Text style={[styles.ctaBtnText, { color: palette.onPrimary }]}>{t("إنشاء حساب")}</Text>
            </TouchableOpacity>
        </View>;
}

// ====================== Styles ======================
const styles = StyleSheet.create({
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingTop: 4,
    paddingBottom: 6,
    minHeight: 52,
  },
  brandTitle: {
    fontSize: 20,
    fontWeight: "700",
    lineHeight: 22,
  },
  brandSlogan: {
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 14,
  },
  brandSloganSub: {
    fontSize: 12,
    lineHeight: 14,
  },
  loginBtn: {
    minHeight: 48,
    borderRadius: 999,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  loginBtnText: {
    fontSize: 14,
    fontWeight: "700",
  },
  topBar: {
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 14,
    minHeight: 48,
  },
  searchPh: {
    flex: 1,
    fontSize: 16,
  },
  carouselCard: {
    height: 152,
    borderRadius: 22,
    paddingHorizontal: 20,
    justifyContent: "center",
    overflow: "hidden",
  },
  carouselTextCol: {
    maxWidth: "68%",
    gap: 6,
    zIndex: 1,
  },
  carouselTitle: {
    fontSize: 26,
    fontWeight: "700",
  },
  carouselSubtitle: {
    fontSize: 14,
    lineHeight: 18,
    opacity: 0.85,
  },
  carouselCta: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    minHeight: 48,
    justifyContent: "center",
    marginTop: 4,
  },
  carouselCtaText: {
    fontSize: 14,
    fontWeight: "700",
  },
  slideArt: {
    position: "absolute",
    top: 0,
    bottom: 0,
    end: 0,
    width: 150,
    alignItems: "center",
    justifyContent: "center",
  },
  slideIconBadge: {
    width: 84,
    height: 84,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "-6deg" }],
  },
  roadDashes: {
    position: "absolute",
    bottom: 16,
    end: 18,
    flexDirection: "row",
    gap: 8,
  },
  roadDash: {
    width: 18,
    height: 4,
    borderRadius: 999,
    opacity: 0.55,
  },
  roofBar: {
    position: "absolute",
    top: 18,
    end: 62,
    width: 52,
    height: 6,
    borderRadius: 999,
    opacity: 0.5,
  },
  roofBarEnd: {
    end: 18,
  },
  segmentsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingTop: 2,
  },
  segmentBtn: {
    flex: 1,
    minHeight: 48,
    justifyContent: "center",
  },
  segmentTrack: {
    height: 5,
    borderRadius: 999,
    overflow: "hidden",
  },
  segmentFill: {
    height: "100%",
    borderRadius: 999,
  },
  chipsRow: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 2,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    minHeight: 48,
  },
  chipLabel: {
    fontSize: 14,
    fontWeight: "700",
  },
  sectionHead: {
    paddingHorizontal: 14,
    marginTop: 18,
    marginBottom: 8,
  },
  sectionHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: "700",
  },
  sectionSub: {
    fontSize: 14,
    marginTop: 1,
  },
  toggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 48,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderRadius: 999,
    shadowOpacity: 0.08,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  toggleText: {
    fontSize: 14,
    fontWeight: "700",
  },
  catsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    // gap 6 (was 8): 4x23% + 3 gaps overflowed the row below
    // ~328dp wide, breaking the agreed two-rows-of-four grid.
    gap: 6,
  },
  catItem: {
    width: "23%",
    alignItems: "center",
    paddingVertical: 4,
    gap: 5,
    minHeight: 48,
  },
  catName: {
    fontSize: 14,
    lineHeight: 17,
    minHeight: 34,
    fontWeight: "700",
    textAlign: "center",
  },
  empty: {
    padding: 32,
    marginHorizontal: 14,
    alignItems: "center",
    borderRadius: 20,
    borderWidth: 1,
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: "700",
    textAlign: "center",
  },
  mutedCenter: {
    fontSize: 14,
    textAlign: "center",
  },
  ctaWrap: {
    marginHorizontal: 14,
    marginTop: 16,
    borderRadius: 20,
    padding: 18,
  },
  ctaTitle: {
    fontSize: 20,
    fontWeight: "700",
    marginBottom: 10,
  },
  ctaBtn: {
    borderRadius: 999,
    alignSelf: "flex-start",
    paddingHorizontal: 18,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaBtnText: {
    fontWeight: "700",
    fontSize: 14,
  },
});
