// HomeScreen — full visual parity with web /app/frontend/src/pages/HomePage.js
import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { View, Text, ScrollView, TouchableOpacity, FlatList, Image, StyleSheet, RefreshControl, ActivityIndicator, StatusBar, useWindowDimensions } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useNavigation } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Plus, Sparkles, ChevronDown, Search as SearchIcon, Flame, Gavel, Film, Plane, MapPin, MapPinned, Bot, Globe, Moon, Sun, Camera } from "lucide-react-native";
import { Modal, Alert } from "react-native";
import * as ImagePicker from "expo-image-picker";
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
import { resolveCategoryIcon } from "../categoryIcons";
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
function iconOf(key) {
  try {
    const Icon = resolveCategoryIcon(key);
    return typeof Icon === "function" || (Icon && typeof Icon === "object") ? Icon : Sparkles;
  } catch (_) { return Sparkles; }
}

const CARD_GAP = 10;
export default function HomeScreen() {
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
          page: 1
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
      const response = await api.get("/listings", { params: pageParams });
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
  const safeCategories = rowsOf(categories);
  const renderItem = useCallback((arg) => <View style={{
    width: CARD_W
  }}>
            <ListingCard listing={plainCopyOf(field(arg, "item"))} />
        </View>, [CARD_W]);
  const keyExtractor = useCallback((item, index) => idOf(field(item, "id")) || `listing-${index}`, []);
  const visibleCats = showAllCats ? safeCategories : safeCategories.slice(0, 8);
  const Header = useMemo(() => <View>
            <TopBar nav={nav} insets={insets} t={t} />
            <Hero nav={nav} />
            <QuickActions nav={nav} />
            <CategoriesStrip cats={visibleCats} nav={nav} lang={lang} expanded={showAllCats} onToggle={() => setShowAllCats(s => !s)} total={safeCategories.length} />
            <HomeDiscovery />
            <View style={styles.sectionHead}>
                <View>
                    <Text style={styles.sectionTitle}>{t("قريب منك")}</Text>
                    <Text style={styles.sectionSub}>{t("إعلانات في مدينتك ومدن قريبة")}</Text>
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
      paddingHorizontal: 12,
      marginBottom: CARD_GAP
    }} contentContainerStyle={{
      paddingBottom: 130
    }} ListHeaderComponent={Header} renderItem={renderItem} initialNumToRender={8} maxToRenderPerBatch={8} windowSize={7} removeClippedSubviews ListEmptyComponent={loading ? <SkeletonListingGrid count={8} /> : <View style={styles.empty} testID="home-feed-empty">
                        <Text style={styles.mutedCenter}>{t("لا توجد إعلانات هنا بعد — انشر إعلانك مجانًا وكن أول من يبيع")}</Text>
                        <TouchableOpacity testID="home-empty-post-btn" accessibilityRole="button" accessibilityLabel={t("انشر إعلانك مجانًا")} onPress={() => { const navigate = field(nav, "navigate"); if (typeof navigate === "function") navigate("Post"); }} style={{ marginTop: 14, minHeight: 48, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 999, backgroundColor: safeColors.primary, alignItems: "center", justifyContent: "center" }}>
                            <Text style={{ color: "#fff", fontWeight: "800" }}>{t("انشر إعلانك مجانًا")}</Text>
                        </TouchableOpacity>
                    </View>} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => fetchAll(true)} accessibilityLabel={t("تحديث")} tintColor={safeColors.primary} />} onEndReached={loadMore} onEndReachedThreshold={0.6} ListFooterComponent={loadingMore ? <ActivityIndicator color={safeColors.primary} style={{
      marginVertical: 16
    }} /> : !hasMore && safeListings.length > 0 ? <Text style={[styles.mutedCenter, {
      marginVertical: 16
    }]}>{t("وصلت لنهاية القائمة")}</Text> : null} showsVerticalScrollIndicator={false} />
            {!user && <CTASection nav={nav} />}
        </View>;
}

// ====================== TopBar ======================
function TopBar(props) {
  const nav = field(props, "nav");
  const insets = plainCopyOf(field(props, "insets"));
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useSafeT();
  const lang = textOf(field(i18n, "lang"), 20);
  const setLangRaw = field(i18n, "setLang");
  const supported = (Array.isArray(field(i18n, "supported")) ? field(i18n, "supported") : [])
    .map((code) => textOf(code, 20)).filter(Boolean).slice(0, 50);
  const theme = plainCopyOf(safeHookValue(useThemeMode));
  const isDark = field(theme, "isDark") === true;
  const toggleDarkMode = field(theme, "toggle");
  const [langOpen, setLangOpen] = useState(false);
  const [imgSearchBusy, setImgSearchBusy] = useState(false);
  const aliveRef = useRef(true);
  const imgBusyRef = useRef(false);
  const toggleRef = useRef(0);
  const navRef = useRef(0);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const go = (route, params) => {
    const now = Date.now();
    if (now - navRef.current < 600) return; // double-tap nav guard
    navRef.current = now;
    navigateOf(nav, route, params);
  };
  const toggleDark = async () => {
    const now = Date.now();
    if (now - toggleRef.current < 600) return; // double-tap toggle guard
    toggleRef.current = now;
    try { if (typeof toggleDarkMode === "function") await toggleDarkMode(); } catch (_) {}
  };
  // Image-search: pick or capture an image → send base64 to /ai/image-search →
  // navigate to Search with the returned Arabic query. Mirrors web TopBar.
  const startImageSearch = useCallback(async () => {
    if (imgBusyRef.current) return; // double-tap image-search guard
    try {
      Alert.alert(
        t("بحث بالصورة"),
        t("اختر مصدر الصورة"),
        [
          {
            text: t("الكاميرا"),
            onPress: async () => {
              try {
              const perm = plainCopyOf(await ImagePicker.requestCameraPermissionsAsync());
              if (field(perm, "granted") !== true) { Alert.alert(t("تنبيه"), t("يلزم إذن الكاميرا")); return; }
              const res = await ImagePicker.launchCameraAsync({
                mediaTypes: ImagePicker.MediaTypeOptions.Images,
                quality: 0.7,
                base64: true,
              });
              await processImageSearch(res);
              } catch (_) {}
            },
          },
          {
            text: t("المعرض"),
            onPress: async () => {
              try {
              const res = await ImagePicker.launchImageLibraryAsync({
                mediaTypes: ImagePicker.MediaTypeOptions.Images,
                quality: 0.7,
                base64: true,
              });
              await processImageSearch(res);
              } catch (_) {}
            },
          },
          { text: t("إلغاء"), style: "cancel" },
        ],
        { cancelable: true }
      );
    } catch (_) {}
    async function processImageSearch(res) {
      const result = plainCopyOf(res);
      const assets = Array.isArray(field(result, "assets")) ? field(result, "assets") : [];
      if (field(result, "canceled") === true || !assets.length) return;
      const asset = plainCopyOf(assets[0]);
      const b64 = textOf(field(asset, "base64"), 12000000);
      if (!b64) { Alert.alert(t("خطأ"), t("تعذر قراءة الصورة")); return; }
      if (imgBusyRef.current) return;
      imgBusyRef.current = true;
      if (aliveRef.current) setImgSearchBusy(true);
      try {
        const response = await api.post("/ai/image-search", { image_base64: b64 });
        const q = textOf(field(field(response, "data"), "query"), 500).trim();
        if (!q) { Alert.alert(t("تنبيه"), t("لم نتمكن من فهم الصورة. حاول بصورة أوضح.")); return; }
        navigateOf(nav, "Search", { q });
      } catch (e) {
        Alert.alert(t("خطأ"), t("خطأ في البحث بالصورة"));
      } finally {
        imgBusyRef.current = false;
        if (aliveRef.current) setImgSearchBusy(false);
      }
    }
  }, [nav, t]);
  const LANG_LABELS = {
    auto: "تلقائي حسب الجهاز", ar: "العربية 🇸🇦", en: "English 🇬🇧", hi: "हिन्दी 🇮🇳",
    ur: "اردو 🇵🇰", bn: "বাংলা 🇧🇩", fr: "Français 🇫🇷"
  };
  return <View style={{ paddingTop: Math.max(0, finiteOf(field(insets, "top"), 0)) + 4 }}>
            <LinearGradient
                colors={isDark ? ["#0F1B3A", "#152244"] : [safeColors.primary, safeColors.primaryHover]}
                start={{ x: 0, y: 0 }}
                end={{ x: 0, y: 1 }}
                style={StyleSheet.absoluteFillObject}
            />
            <View style={styles.brandRow}>
                <Text style={styles.brandTitle}>{t("شاري")}</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    {/* Dark mode toggle — switches the global ThemeContext live. */}
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={isDark ? t("الوضع الفاتح") : t("الوضع الداكن")} accessibilityState={{ selected: isDark }} onPress={toggleDark} style={styles.headerIconBtn} testID="home-dark-toggle" hitSlop={6}>
                        {isDark ? <Sun size={16} color="#fff" strokeWidth={2.4} /> : <Moon size={16} color="#fff" strokeWidth={2.4} />}
                    </TouchableOpacity>
                    {/* Language switcher pill */}
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("اللغة")} accessibilityState={{ expanded: langOpen }} onPress={() => setLangOpen(true)} style={styles.headerIconBtn} testID="home-lang-btn" hitSlop={6}>
                        <Globe size={16} color="#fff" strokeWidth={2.4} />
                    </TouchableOpacity>
                    <NotificationBell />
                </View>
            </View>
            <View style={styles.topBar}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("ابحث... (AI)")} onPress={() => go("Search")} style={styles.searchBox} testID="home-search-box">
                <SearchIcon size={16} color={safeColors.primaryHover} />
                <Text style={styles.searchPh} numberOfLines={1}>{t("ابحث... (AI)")}</Text>
                {/* Image search — parity with web /api/ai/image-search */}
                <TouchableOpacity
                  onPress={(e) => { try { const stop = field(e, "stopPropagation"); if (typeof stop === "function") stop.call(e); } catch (_) {} startImageSearch(); }}
                  hitSlop={8}
                  disabled={imgSearchBusy}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: imgSearchBusy, busy: imgSearchBusy }}
                  testID="home-image-search-btn"
                  accessibilityLabel={t("بحث بالصورة")}
                  style={{ paddingHorizontal: 4 }}
                >
                  {imgSearchBusy
                    ? <ActivityIndicator size="small" color={safeColors.primaryHover} />
                    : <Camera size={16} color={safeColors.primaryHover} strokeWidth={2.4} />}
                </TouchableOpacity>
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("مساعد ذكاء اصطناعي")} onPress={() => go("AIAssistant")} style={styles.aiPill} testID="home-ai-assistant">
                <Bot size={16} color={safeColors.primaryHover} strokeWidth={2.5} />
            </TouchableOpacity>
            </View>
            {/* Language modal */}
            <Modal visible={langOpen} transparent animationType="fade" onRequestClose={() => setLangOpen(false)}>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} activeOpacity={1} onPress={() => setLangOpen(false)} style={styles.langSheetBg}>
                    <View style={styles.langSheet}>
                        <Text style={styles.langSheetTitle}>{t("اختر اللغة")}</Text>
                        {supported.map(code => (
                            <TouchableOpacity key={code} accessibilityRole="button" accessibilityLabel={textOf(field(LANG_LABELS, code), 100) || code} accessibilityState={{ selected: code === lang }} onPress={() => { try { if (typeof setLangRaw === "function") setLangRaw(code); } catch (_) {} setLangOpen(false); }} style={[styles.langRow, code === lang && styles.langRowActive]} testID={`home-lang-opt-${code}`}>
                                <Text style={[styles.langRowText, code === lang && { color: safeColors.primary, fontWeight: "900" }]}>{textOf(field(LANG_LABELS, code), 100) || code}</Text>
                            </TouchableOpacity>
                        ))}
                    </View>
                </TouchableOpacity>
            </Modal>
        </View>;
}

// ====================== Hero ======================
function Hero(props) {
  const nav = field(props, "nav");
  const t = useSafeT();
  const navRef = useRef(0);
  const go = (route) => {
    const now = Date.now();
    if (now - navRef.current < 600) return; // double-tap nav guard
    navRef.current = now;
    navigateOf(nav, route);
  };
  
  return <View style={{
    paddingHorizontal: 12,
    marginTop: 6
  }}>
            <View style={[styles.heroWrap, shadowCard]}>
                <LinearGradient colors={["#0F1A35", "#1A2952", "#0F1A35"]} start={{
        x: 1,
        y: 0
      }} end={{
        x: 0,
        y: 1
      }} style={StyleSheet.absoluteFillObject} />
                {/* glow blobs */}
                <View style={[styles.glowBlob, {
        top: -40,
        right: -40,
        backgroundColor: "rgba(137,207,240,0.25)"
      }]} />
                <View style={[styles.glowBlob, {
        bottom: -40,
        left: -40,
        backgroundColor: "rgba(255,209,102,0.12)"
      }]} />

                <View style={styles.heroInner}>
                    <View style={styles.aiBadge}>
                        <Sparkles size={11} color={safeColors.primary} />
                        <Text style={styles.aiBadgeText}>{t("مدعوم بالذكاء الاصطناعي")}</Text>
                    </View>
                    <Text style={styles.heroTitle}>
                        {t("بيع، اشترِ، استأجر،")} {" "}
                        <Text style={{
            color: safeColors.primary
          }}>{t("وظّف")}</Text>
                    </Text>
                    <Text style={styles.heroSubtitle}>{t("أكبر سوق رقمي للخليج العربي — كل شيء في مكان واحد")}</Text>
                    <View style={{
          flexDirection: "row",
          gap: 8,
          marginTop: 14
        }}>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("أنشر مجاناً")} onPress={() => go("Post")} style={styles.heroPrimaryBtn}>
                            <Plus size={15} color="#fff" strokeWidth={3} />
                            <Text style={styles.heroPrimaryText}>{t("أنشر مجاناً")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("خريطة قريبة")} onPress={() => go("Map")} style={styles.heroSecondaryBtn}>
                            <MapPinned size={15} color={safeColors.primary} strokeWidth={2.5} />
                            <Text style={styles.heroSecondaryText}>{t("خريطة قريبة")}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </View>
        </View>;
}

// ====================== Quick Actions ======================
function QuickActions(props) {
  const nav = field(props, "nav");
  const t = useSafeT();
  const navRef = useRef(0);
  const go = (route) => {
    const now = Date.now();
    if (now - navRef.current < 600) return; // double-tap nav guard
    navRef.current = now;
    navigateOf(nav, route);
  };
  
  const items = [{
    to: "Deals",
    Icon: Flame,
    color: "#EF4444",
    label: t("صفقات"),
    bg: ["#D1FAE5", "#FEE2E2"]
  }, {
    to: "Auctions",
    Icon: Gavel,
    color: "#F59E0B",
    label: t("مزادات"),
    bg: ["#FEF3C7", "#FEF9C3"]
  }, {
    to: "ReelsTab",
    Icon: Film,
    color: "#EC4899",
    label: t("قصص"),
    bg: ["#FCE7F3", "#FDF2F8"]
  }, {
    to: "Flights",
    Icon: Plane,
    color: "#0EA5E9",
    label: t("طيران"),
    bg: ["#DBEAFE", "#F0F9FF"]
  }, {
    to: "Map",
    Icon: MapPin,
    color: "#10B981",
    label: t("خريطة"),
    bg: ["#D1FAE5", "#ECFDF5"]
  }];
  return <View style={styles.quickWrap}>
            {items.map(it => <TouchableOpacity key={it.to} accessibilityRole="button" accessibilityLabel={it.label} onPress={() => go(it.to)} style={styles.quickItem} activeOpacity={0.85} testID={`home-quick-${it.to}`}>
                    <LinearGradient colors={it.bg} style={StyleSheet.absoluteFillObject} start={{
        x: 0,
        y: 0
      }} end={{
        x: 1,
        y: 1
      }} />
                    <it.Icon size={22} color={it.color} strokeWidth={2.4} />
                    <Text style={styles.quickLabel}>{it.label}</Text>
                </TouchableOpacity>)}
        </View>;
}

// ====================== Categories Strip ======================
function CategoriesStrip(props) {
  const cats = rowsOf(field(props, "cats"));
  const nav = field(props, "nav");
  const expanded = field(props, "expanded") === true;
  const onToggleRaw = field(props, "onToggle");
  const total = Math.max(0, Math.floor(finiteOf(field(props, "total"), 0)));
  const t = useSafeT();
  const navRef = useRef(0);
  const onToggle = () => { try { if (typeof onToggleRaw === "function") onToggleRaw(); } catch (_) {} };
  
  return <View style={{
    paddingHorizontal: 12,
    marginTop: 16
  }}>
            <View style={styles.sectionHead}>
                <Text style={styles.sectionTitle}>{t("الأقسام")}</Text>
                {total > 8 && <TouchableOpacity accessibilityRole="button" accessibilityLabel={expanded ? t("عرض أقل") : t("عرض الكل")} accessibilityState={{ expanded }} onPress={onToggle} style={styles.toggleBtn}>
                        <Text style={styles.toggleText}>{expanded ? t("عرض أقل") : t("عرض الكل")}</Text>
                        <ChevronDown size={13} color={safeColors.primary} style={{
          transform: [{
            rotate: expanded ? "180deg" : "0deg"
          }]
        }} />
                    </TouchableOpacity>}
            </View>
            <View style={styles.catsGrid}>
                {cats.map((c, catIndex) => {
        const catKey = idOf(field(c, "key"));
        const Icon = iconOf(catKey);
        const name = textOf(field(c, "name"), 200) || textOf(field(c, "name_ar"), 200) || textOf(field(c, "name_en"), 200) || catKey;
        return <TouchableOpacity key={catKey || `cat-${catIndex}`} accessibilityRole="button" accessibilityLabel={name} onPress={() => {
          if (!catKey) return; // missing-id: no navigation
          const now = Date.now();
          if (now - navRef.current < 600) return; // double-tap nav guard
          navRef.current = now;
          navigateOf(nav, "CategoryListings", { categoryKey: catKey, name });
        }} style={styles.catItem} activeOpacity={0.85}>
                            <View style={styles.catIconWrap}>
                                <Icon size={22} color={safeColors.primary} strokeWidth={2.2} />
                            </View>
                            <Text style={styles.catName} numberOfLines={1}>{name}</Text>
                        </TouchableOpacity>;
      })}
            </View>
        </View>;
}

// ====================== CTA Section (for guests) ======================
function CTASection(props) {
  const nav = field(props, "nav");
  const t = useSafeT();
  const navRef = useRef(0);
  
  return <View style={styles.ctaWrap}>
            <LinearGradient colors={["#0F1A35", "#1A2952"]} style={StyleSheet.absoluteFillObject} start={{
      x: 1,
      y: 0
    }} end={{
      x: 0,
      y: 1
    }} />
            <View style={{
      padding: 18
    }}>
                <Text style={styles.ctaTitle}>{t("انضم اليوم — مجاناً تماماً")}</Text>
                <Text style={styles.ctaSub}>{t("سجّل في دقيقة وابدأ البيع والشراء")}</Text>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إنشاء حساب")} onPress={() => {
          const now = Date.now();
          if (now - navRef.current < 600) return; // double-tap nav guard
          navRef.current = now;
          navigateOf(nav, "Register");
        }} style={styles.ctaBtn}>
                    <Text style={styles.ctaBtnText}>{t("إنشاء حساب")}</Text>
                </TouchableOpacity>
            </View>
        </View>;
}

// ====================== Styles ======================
const styles = StyleSheet.create({
  // Brand row — Shaary centered top heading per design brief.
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 6
  },
  brandTitle: {
    fontSize: 22,
    fontWeight: "900",
    color: "#FFFFFF",
    letterSpacing: 0.5
  },
  headerIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.28)"
  },
  langSheetBg: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.40)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24
  },
  langSheet: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "#fff",
    borderRadius: 20,
    padding: 16,
    shadowColor: "#89CFF0",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 24,
    elevation: 12
  },
  langSheetTitle: {
    fontSize: 16,
    fontWeight: "900",
    color: safeColors.text,
    textAlign: "center",
    marginBottom: 12
  },
  langRow: {
    paddingVertical: 13,
    paddingHorizontal: 12,
    borderRadius: 14,
    marginVertical: 2
  },
  langRowActive: {
    backgroundColor: "rgba(137,207,240,0.12)"
  },
  langRowText: {
    fontSize: 15,
    color: safeColors.text,
    textAlign: "right",
    fontWeight: "700"
  },
  // TopBar
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 10,
    backgroundColor: "transparent"
  },
  searchBox: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FFFFFF",
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 12,
    ...shadowCard
  },
  searchPh: {
    flex: 1,
    color: safeColors.textMuted,
    fontSize: 12
  },
  aiPill: {
    width: 44,
    height: 44,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF",
    ...shadowSoft,
  },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: 999,
    backgroundColor: safeColors.surface,
    borderWidth: 1,
    borderColor: safeColors.border,
    alignItems: "center",
    justifyContent: "center"
  },
  // Hero
  heroWrap: {
    borderRadius: 24,
    overflow: "hidden",
    backgroundColor: safeColors.secondary,
    position: "relative"
  },
  glowBlob: {
    position: "absolute",
    width: 200,
    height: 200,
    borderRadius: 999,
    opacity: 0.7
  },
  heroInner: {
    paddingHorizontal: 18,
    paddingVertical: 22,
    position: "relative"
  },
  aiBadge: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(137,207,240,0.18)",
    borderColor: "rgba(137,207,240,0.4)",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginBottom: 10
  },
  aiBadgeText: {
    color: safeColors.primary,
    fontSize: 10,
    fontWeight: "800"
  },
  heroTitle: {
    color: "#fff",
    fontSize: 26,
    fontWeight: "900",
    lineHeight: 32,
    marginBottom: 4
  },
  heroSubtitle: {
    color: "rgba(255,255,255,0.7)",
    fontSize: 11.5,
    lineHeight: 16
  },
  heroPrimaryBtn: {
    backgroundColor: safeColors.accent,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 5
  },
  heroPrimaryText: {
    color: safeColors.accentFg,
    fontWeight: "900",
    fontSize: 12
  },
  heroSecondaryBtn: {
    backgroundColor: "rgba(255,255,255,0.12)",
    borderColor: "rgba(255,255,255,0.3)",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 10
  },
  heroSecondaryText: {
    color: "#fff",
    fontWeight: "800",
    fontSize: 12
  },
  // Quick actions
  quickWrap: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 12,
    marginTop: 14
  },
  quickItem: {
    flex: 1,
    aspectRatio: 1,
    borderRadius: 20,
    overflow: "hidden",
    backgroundColor: safeColors.surfaceCard,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    ...shadowCard
  },
  quickLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: safeColors.text,
    textAlign: "center"
  },
  // Section heads
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    marginTop: 18,
    marginBottom: 8
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "900",
    color: safeColors.text
  },
  sectionSub: {
    fontSize: 11,
    color: safeColors.textMuted,
    marginTop: 1
  },
  toggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3
  },
  toggleText: {
    fontSize: 11,
    fontWeight: "800",
    color: safeColors.primary
  },
  // Categories
  catsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  catItem: {
    width: "23%",
    backgroundColor: safeColors.surfaceCard,
    borderRadius: 20,
    alignItems: "center",
    padding: 10,
    gap: 5,
    ...shadowCard
  },
  catIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 18,
    backgroundColor: "rgba(137,207,240,0.15)",
    alignItems: "center",
    justifyContent: "center"
  },
  catName: {
    fontSize: 10.5,
    fontWeight: "700",
    color: safeColors.text,
    textAlign: "center"
  },
  // Empty/loading
  empty: {
    padding: 32,
    marginHorizontal: 12,
    alignItems: "center",
    backgroundColor: safeColors.surfaceCard,
    borderRadius: 20,
    ...shadowCard
  },
  mutedCenter: {
    color: safeColors.textMuted,
    fontSize: 13,
    textAlign: "center"
  },
  // CTA
  ctaWrap: {
    position: "absolute",
    bottom: 110,
    left: 12,
    right: 12,
    borderRadius: 22,
    overflow: "hidden"
  },
  ctaTitle: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "900",
    marginBottom: 4
  },
  ctaSub: {
    color: "rgba(255,255,255,0.75)",
    fontSize: 11,
    marginBottom: 10
  },
  ctaBtn: {
    backgroundColor: safeColors.primary,
    borderRadius: 999,
    alignSelf: "flex-start",
    paddingHorizontal: 18,
    paddingVertical: 8
  },
  ctaBtnText: {
    color: "#fff",
    fontWeight: "800",
    fontSize: 12
  }
});