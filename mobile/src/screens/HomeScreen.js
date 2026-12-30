// HomeScreen — full visual parity with web /app/frontend/src/pages/HomePage.js
import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { View, Text, ScrollView, TouchableOpacity, FlatList, StyleSheet, RefreshControl, ActivityIndicator, StatusBar, useWindowDimensions, AccessibilityInfo } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Plus, ChevronDown, Search as SearchIcon, Flame, Gavel, Film, MapPinned } from "lucide-react-native";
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
import { CategoryIcon, ShaaryMark } from "../components/ui";
import { LISTINGS_PAGE_LIMIT, listingPageState, nextListingPageParams, appendUniqueById } from "../cursorPaging";
import { columnsForWidth, cardWidthFor } from "../responsive";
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
  const dataVersion = finiteOf(field(safeHookValue(useCountry), "dataVersion"), 0);
  const aliveRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const fetchRef = useRef(false);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const [categories, setCategories] = useState([]);
  const [listings, setListings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showAllCats, setShowAllCats] = useState(false);
  const [page, setPage] = useState(1);
  // Keyset cursor from the last /listings page (next_cursor); null
  // means load-more falls back to offset ?page= (see cursorPaging).
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const inflightRef = useRef(false);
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
    api.get("/meta/categories", {
      params: {
        lang,
        view: "summary"
      }
    }).then((response) => { if (current()) setCategories(itemsOf(field(response, "data"))); }).catch(() => {});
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
      }
    } catch (_) {} finally {
      fetchRef.current = false;
      if (current()) { setLoading(false); setRefreshing(false); }
    }
  }, [lang]);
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
  const safeCategories = rowsOf(categories)
    .filter((c) => !["flights", "flight", "travel_tickets"].includes(idOf(field(c, "key"))));
  const renderItem = useCallback((arg) => <View style={{
    width: CARD_W
  }}>
            <ListingCard listing={plainCopyOf(field(arg, "item"))} />
        </View>, [CARD_W]);
  const keyExtractor = useCallback((item, index) => idOf(field(item, "id")) || `listing-${index}`, []);
  const visibleCats = showAllCats ? safeCategories : safeCategories.slice(0, 8);
  const Header = useMemo(() => <View>
            <TopBar nav={nav} insets={insets} t={t} />
            <HomeCarousel nav={nav} />
            <CategoriesStrip cats={visibleCats} nav={nav} lang={lang} expanded={showAllCats} onToggle={() => setShowAllCats(s => !s)} total={safeCategories.length} />
            <HomeChips nav={nav} />
            <HomeDiscovery />
            <View style={styles.sectionHead}>
                <View>
                    <Text style={[styles.sectionTitle, { color: safePalette.text }]}>{t("قريب منك")}</Text>
                    <Text style={[styles.sectionSub, { color: safePalette.textMuted }]}>{t("إعلانات في مدينتك ومدن قريبة")}</Text>
                </View>
            </View>
        </View>, [nav, insets, visibleCats, safeCategories.length, showAllCats, lang, t]);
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
      paddingBottom: 124
    }} ListHeaderComponent={Header} renderItem={renderItem} initialNumToRender={8} maxToRenderPerBatch={8} windowSize={7} removeClippedSubviews ListEmptyComponent={loading ? <SkeletonListingGrid count={8} /> : <View style={[styles.empty, { backgroundColor: safePalette.surface, borderColor: safePalette.border }]} testID="home-feed-empty">
                        <Text style={[styles.emptyTitle, { color: safePalette.text }]}>{t("كن أول من يعلن في مدينتك")}</Text>
                        <TouchableOpacity testID="home-empty-post-btn" accessibilityRole="button" accessibilityLabel={t("أضف إعلانك")} onPress={() => { const navigate = field(nav, "navigate"); if (typeof navigate === "function") navigate("Post"); }} style={{ marginTop: 14, minHeight: 48, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 999, backgroundColor: safePalette.lime, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 4 }}>
                            <Plus size={16} color={safePalette.onLime} strokeWidth={3} />
                            <Text style={{ color: safePalette.onLime, fontWeight: "700" }}>{t("أضف إعلانك")}</Text>
                        </TouchableOpacity>
                    </View>} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => fetchAll(true)} accessibilityLabel={t("تحديث")} tintColor={palette.primary} />} onEndReached={loadMore} onEndReachedThreshold={0.6} ListFooterComponent={loadingMore ? <ActivityIndicator color={palette.primary} style={{
      marginVertical: 16
    }} /> : !hasMore && safeListings.length > 0 ? <Text style={[styles.mutedCenter, {
      marginVertical: 16, color: safePalette.textMuted
    }]}>{t("وصلت لنهاية القائمة")}</Text> : !user && !loading ? <CTASection nav={nav} /> : null} showsVerticalScrollIndicator={false} />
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
  return <View style={{ paddingTop: Math.max(0, finiteOf(field(insets, "top"), 0)) + 4, backgroundColor: palette.bg }}>
            <View style={styles.brandRow}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <ShaaryMark size={36} />
                    <Text style={[styles.brandTitle, { color: palette.text }]}>{t("شاري")}</Text>
                </View>
                {user ? <NotificationBell /> : (
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("دخول")} onPress={() => go("Login")} style={[styles.loginBtn, { backgroundColor: palette.primary }]} testID="home-login-btn">
                        <Text style={[styles.loginBtnText, { color: palette.onPrimary }]}>{t("دخول")}</Text>
                    </TouchableOpacity>
                )}
            </View>
            <View style={styles.topBar}>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("بحث")} onPress={() => go("Search")} style={[styles.searchBox, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="home-search-box">
                    <SearchIcon size={16} color={palette.textMuted} />
                    <Text style={[styles.searchPh, { color: palette.textMuted }]} numberOfLines={1}>{t("ابحث...")}</Text>
                </TouchableOpacity>
            </View>
        </View>;
}

// ====================== Carousel ======================
// Lime post card always; deals/auctions cards only when those
// surfaces actually have content. 4s auto-advance, swipe, pause on
// touch, reduced-motion respected.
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
  const [reducedMotion, setReducedMotion] = useState(false);
  const scrollRef = useRef(null);
  const navRef = useRef(0);
  const go = (route) => {
    const now = Date.now();
    if (now - navRef.current < 600) return;
    navRef.current = now;
    navigateOf(nav, route);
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
    return () => { cancelled = true; };
  }, []);
  const slides = [
    { key: "post", route: "Post", title: t("أضف إعلانك"), bg: palette.lime, fg: palette.onLime, testID: "home-carousel-post" },
    ...(hasDeals ? [{ key: "deals", route: "Deals", title: t("صفقات اليوم"), bg: palette.primary, fg: palette.onPrimary, testID: "home-carousel-deals" }] : []),
    ...(hasAuctions ? [{ key: "auctions", route: "Auctions", title: t("المزادات"), bg: palette.secondary, fg: palette.secondaryFg, testID: "home-carousel-auctions" }] : []),
  ];
  const safeIndex = slides.length ? Math.min(index, slides.length - 1) : 0;
  useEffect(() => {
    if (paused || reducedMotion || slides.length < 2) return undefined;
    const id = setInterval(() => {
      setIndex((i) => {
        const next = (i + 1) % slides.length;
        try { scrollRef.current?.scrollTo({ x: next * width, animated: true }); } catch (_) {}
        return next;
      });
    }, 4000);
    return () => clearInterval(id);
  }, [paused, reducedMotion, slides.length, width]);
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
                    setIndex(Math.max(0, Math.min(slides.length - 1, Math.round(Math.abs(x) / width))));
                }}
                style={{ borderRadius: 22 }}
            >
                {slides.map((s) => (
                    <TouchableOpacity key={s.key} accessibilityRole="button" accessibilityLabel={s.title}
                        onPress={() => go(s.route)} activeOpacity={0.9} testID={s.testID}
                        style={[styles.carouselCard, { width, backgroundColor: s.bg }]}>
                        <Text style={[styles.carouselTitle, { color: s.fg }]}>{s.title}</Text>
                        <View style={[styles.carouselCta, { borderColor: s.fg }]}>
                            {s.key === "post" ? <Plus size={14} color={s.fg} strokeWidth={3} /> : null}
                            <Text style={[styles.carouselCtaText, { color: s.fg }]}>
                                {s.key === "post" ? t("أنشر مجاناً") : t("عرض الكل")}
                            </Text>
                        </View>
                    </TouchableOpacity>
                ))}
            </ScrollView>
            {slides.length > 1 && (
                <View style={styles.dotsRow} testID="home-carousel-dots">
                    {slides.map((s, i) => (
                        <TouchableOpacity key={s.key} accessibilityRole="button"
                            accessibilityLabel={`${t("الشريحة")} ${i + 1}`}
                            accessibilityState={{ selected: i === safeIndex }}
                            testID={`home-carousel-dot-${s.key}`}
                            onPress={() => {
                                setIndex(i);
                                try { scrollRef.current?.scrollTo({ x: i * width, animated: !reducedMotion }); } catch (_) {}
                            }}
                            style={styles.dotBtn}>
                            <View style={[styles.dot, {
                                width: i === safeIndex ? 20 : 8,
                                backgroundColor: i === safeIndex ? palette.primaryStrong : palette.borderStrong,
                            }]} />
                        </TouchableOpacity>
                    ))}
                </View>
            )}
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
                    style={[styles.chip, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                    <it.Icon size={16} color={palette.primaryStrong} strokeWidth={2.2} />
                    <Text style={[styles.chipLabel, { color: palette.text }]}>{it.label}</Text>
                </TouchableOpacity>
            ))}
        </ScrollView>;
}

// ====================== Categories Strip ======================
function CategoriesStrip(props) {
  const cats = rowsOf(field(props, "cats"));
  const nav = field(props, "nav");
  const expanded = field(props, "expanded") === true;
  const onToggleRaw = field(props, "onToggle");
  const total = Math.max(0, Math.floor(finiteOf(field(props, "total"), 0)));
  const t = useSafeT();
  const palette = plainCopyOf(field(plainCopyOf(safeHookValue(useThemeMode)), "palette"));
  const navRef = useRef(0);
  const onToggle = () => { try { if (typeof onToggleRaw === "function") onToggleRaw(); } catch (_) {} };
  if (!cats.length) return null;
  return <View style={{ paddingHorizontal: 14, marginTop: 16 }}>
            <View style={styles.sectionHeadRow}>
                <Text style={[styles.sectionTitle, { color: palette.text }]}>{t("الأقسام")}</Text>
                {total > 8 && <TouchableOpacity accessibilityRole="button" accessibilityLabel={expanded ? t("عرض أقل") : t("عرض الكل")} accessibilityState={{ expanded }} onPress={onToggle} style={styles.toggleBtn}>
                        <Text style={[styles.toggleText, { color: palette.primaryText }]}>{expanded ? t("عرض أقل") : t("عرض الكل")}</Text>
                        <ChevronDown size={13} color={palette.primaryText} style={{
          transform: [{
            rotate: expanded ? "180deg" : "0deg"
          }]
        }} />
                    </TouchableOpacity>}
            </View>
            <View style={styles.catsGrid}>
                {cats.map((c, catIndex) => {
        const catKey = idOf(field(c, "key"));
        const name = textOf(field(c, "name"), 200) || textOf(field(c, "name_ar"), 200) || textOf(field(c, "name_en"), 200) || catKey;
        return <TouchableOpacity key={catKey || `cat-${catIndex}`} accessibilityRole="button" accessibilityLabel={name} onPress={() => {
          if (!catKey) return;
          const now = Date.now();
          if (now - navRef.current < 600) return;
          navRef.current = now;
          navigateOf(nav, "CategoryListings", { categoryKey: catKey, name });
        }} style={styles.catItem} activeOpacity={0.85} testID={`home-cat-${catKey}`}>
                            <CategoryIcon category={catKey} size={64} />
                            <Text style={[styles.catName, { color: palette.text }]} numberOfLines={1}>{name}</Text>
                        </TouchableOpacity>;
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
    fontSize: 19,
    fontWeight: "700",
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
    fontSize: 15,
  },
  carouselCard: {
    height: 148,
    borderRadius: 22,
    paddingHorizontal: 20,
    justifyContent: "center",
    gap: 10,
  },
  carouselTitle: {
    fontSize: 24,
    fontWeight: "700",
  },
  carouselCta: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    minHeight: 44,
    justifyContent: "center",
  },
  carouselCtaText: {
    fontSize: 13,
    fontWeight: "700",
  },
  dotsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  dotBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: {
    height: 8,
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
    fontSize: 13,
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
    fontSize: 19,
    fontWeight: "700",
  },
  sectionSub: {
    fontSize: 13,
    marginTop: 1,
  },
  toggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    minHeight: 48,
    paddingHorizontal: 8,
  },
  toggleText: {
    fontSize: 13,
    fontWeight: "700",
  },
  catsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  catItem: {
    width: "23%",
    alignItems: "center",
    paddingVertical: 4,
    gap: 5,
    minHeight: 48,
  },
  catName: {
    fontSize: 13,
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
    fontSize: 19,
    fontWeight: "700",
    textAlign: "center",
  },
  mutedCenter: {
    fontSize: 13,
    textAlign: "center",
  },
  ctaWrap: {
    marginHorizontal: 14,
    marginTop: 16,
    borderRadius: 20,
    padding: 18,
  },
  ctaTitle: {
    fontSize: 19,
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
