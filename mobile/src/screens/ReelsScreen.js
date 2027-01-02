import { useEffect, useState, useRef, useCallback, useLayoutEffect } from "react";
import { showFeedback } from "../feedbackStore";
import { SITE_URL } from "../siteConfig";
import { View, Text, FlatList, ScrollView, StyleSheet, useWindowDimensions, Image, TouchableOpacity, ActivityIndicator, Share, StatusBar, PanResponder } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { VideoView, useVideoPlayer } from "expo-video";
import { Volume2, VolumeX, Play, Film, Heart, Share2, MapPin, X, Flag, Ban, Eye, ArrowLeft, Plus } from "lucide-react-native";
import api from "../api";
import { theme } from "../theme";
import { useNavigation, useFocusEffect, useIsFocused } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import PriceDisplay from "../components/PriceDisplay";
import { LISTINGS_PAGE_LIMIT, listingPageState, appendUniqueById } from "../cursorPaging";
import { setFavoriteCached } from "../listingFlags";
import { cleanReels, isTimeoutError, reelReportPayload, REEL_REPORT_REASONS } from "../reelsMap";
import { REPORT_REASON_LABELS } from "../reportReasons";
import ReportDialogMobile from "../components/ReportDialogMobile";
import CaptionOverlay from "../components/CaptionOverlay";
import { colors } from "../theme";
import { useThemeMode } from "../ThemeContext";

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
  const s = textOf(v, 200).trim();
  return s || "";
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
  // /meta/categories returns a bare list on direct backend; the
  // edge wraps {items}. Accept both (web parity).
  return rowsOf(Array.isArray(data) ? data : field(data, "items"));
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

const themeColors = recordOf(field(theme, "colors"));
const colorOf = (key, fallback) => {
  const value = field(themeColors, key);
  return typeof value === "string" && value ? value : fallback;
};
const primaryColor = colorOf("primary", colors.primary);
const accentColor = colorOf("accent", colors.primary);
function reelRowsOf(data, withVideosOnly) {
  const rows = cleanReels(itemsOf(data));
  return withVideosOnly ? rows.filter((i) => i.videos.length > 0) : rows;
}
function pageItemsOf(data) {
  try {
    const state = recordOf(listingPageState(data));
    return { items: rowsOf(field(state, "items")), nextCursor: field(state, "nextCursor") ?? null };
  } catch (_) { return { items: [], nextCursor: null }; }
}
function navigateOf(nav, route, params) {
  try {
    const navigate = field(nav, "navigate");
    if (typeof navigate === "function") navigate(route, params);
  } catch (_) {}
}

// Reel size follows the CURRENT window (rotation/fold/split).
// Full-screen reels — bottom nav is hidden while this screen is focused, so
// each reel takes the whole device height (TikTok / YT-Shorts behaviour).

// Reels-style vertical feed of listings with REAL video playback (expo-video).
// Each reel auto-plays when visible, pauses when scrolled away.
export default function ReelsScreen() { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const dims = safeHookValue(useWindowDimensions);
  const REEL_H = Math.max(1, finiteOf(field(dims, "height"), 640));
  const SCREEN_W = Math.max(1, finiteOf(field(dims, "width"), 360));
  const tRaw = field(safeHookValue(useI18n), "t");
  const t = useCallback((v) => { try { const r = typeof tRaw === "function" ? tRaw(v) : v; return typeof r === "string" && r ? r.slice(0, 500) : v; } catch (_) { return v; } }, [tRaw]);
  const nav = safeHookValue(useNavigation);
  const rawUser = field(safeHookValue(useAuth), "user");
  const user = rawUser && typeof rawUser === "object" && !Array.isArray(rawUser) ? plainCopyOf(rawUser) : null;
  const country = textOf(field(safeHookValue(useCountry), "country"), 20);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [muted, setMuted] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);
  const [categoryId, setCategoryId] = useState("");
  const [cityId, setCityId] = useState("");
  const [categories, setCategories] = useState([]);
  const [cities, setCities] = useState([]);
  const [viewCounts, setViewCounts] = useState({});
  const viewedRef = useRef(new Set());
  const [loadingMore, setLoadingMore] = useState(false);
  const feedGenRef = useRef(0);
  const countryRef = useRef("");
  countryRef.current = country || "";
  const aliveRef = useRef(true);
  const loadSeqRef = useRef(0);
  const loadKeyRef = useRef(null);
  const loadMoreRef = useRef(false);
  const exitRef = useRef(0);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  // Tab bar is hidden permanently via `Tab.Screen options` in App.js — no
  // need for runtime focus-effect hacks here. Reels screen is full-immersive.
  useEffect(() => {
    let alive = true;
    const cc = country || "";
    api.get("/meta/categories", { params: cc ? { country_code: cc, view: "summary" } : { view: "summary" } })
      .then(({ data }) => {
        if (!alive) return;
        const rows = itemsOf(data);
        // Drop the DB "all" row: chipRow prepends its own
        // كل الفئات chip, so keeping it duplicated the label and
        // selecting it filtered by the all-row id (empty feed).
        setCategories(rows.filter((c) => idOf(field(c, "id"))
          && textOf(field(c, "key"), 64) !== "all").slice(0, 50)
          .map((c) => ({ id: idOf(field(c, "id")), name: textOf(field(c, "name_ar") || field(c, "name"), 60) })));
      }).catch(() => { if (alive) setCategories([]); });
    api.get("/locations/children", { params: { ...(cc ? { country: cc } : {}), level: "adm2", limit: 200 } })
      .then(({ data }) => {
        if (!alive) return;
        const rows = itemsOf(data);
        setCities(rows.filter((c) => idOf(field(c, "id"))).slice(0, 100)
          .map((c) => ({ id: idOf(field(c, "id")), name: textOf(field(c, "name_ar") || field(c, "name"), 60) })));
      }).catch(() => { if (alive) setCities([]); });
    return () => { alive = false; };
  }, [country]);

  const loadItems = useCallback(async () => {
    const loadKey = `${country || ""}|${categoryId}|${cityId}`;
    if (loadKeyRef.current === loadKey) return;
    loadKeyRef.current = loadKey;
    const seq = ++loadSeqRef.current;
    const current = () => aliveRef.current && loadSeqRef.current === seq;
    if (aliveRef.current) { setLoading(true); setLoadError(""); }
    try {
        const cc = country || textOf(await AsyncStorage.getItem("hp_country").catch(() => null), 20) || "";
        feedGenRef.current += 1;
        const params = { limit: LISTINGS_PAGE_LIMIT };
        if (cc) params.country_code = cc;
        if (categoryId) params.category_id = categoryId;
        if (cityId) params.city_id = cityId;
        const response = await api.get("/listings/short-videos", { params, timeout: 15000 });
        const first = pageItemsOf(field(response, "data"));
        if (current()) {
          setItems(cleanReels(first.items));
          setNextCursor(first.nextCursor);
          setActiveIndex(0);
        }
      } catch (err) {
        if (current()) {
          setItems([]);
          setLoadError(isTimeoutError(err)
            ? t("انتهت مهلة تحميل الفيديوهات، تحقق من الاتصال وحاول مجددًا")
            : t("تعذر تحميل الفيديوهات"));
        }
      } finally {
        if (loadKeyRef.current === loadKey) loadKeyRef.current = null;
        if (current()) setLoading(false);
      }
  }, [country, categoryId, cityId, t]);

  useEffect(() => { loadItems(); }, [loadItems]);
  const loadMoreReels = useCallback(async () => {
    if (!nextCursor || loadingMore || loadMoreRef.current) return;
    loadMoreRef.current = true;
    if (aliveRef.current) setLoadingMore(true);
    const gen = feedGenRef.current;
    const current = () => aliveRef.current && gen === feedGenRef.current;
    try {
      const cc = countryRef.current;
      const params = { limit: LISTINGS_PAGE_LIMIT, cursor: nextCursor, ...(cc ? { country_code: cc } : {}) };
      if (categoryId) params.category_id = categoryId;
      if (cityId) params.city_id = cityId;
      const response = await api.get("/listings/short-videos", { params, timeout: 15000 });
      if (!current()) return;
      const next = pageItemsOf(field(response, "data"));
      const fresh = cleanReels(next.items);
      setItems(prev => { try { const merged = appendUniqueById(Array.isArray(prev) ? prev : [], fresh); return Array.isArray(merged) ? merged : prev; } catch (_) { return prev; } });
      setNextCursor(next.nextCursor);
    } catch (_) {
      if (current()) setNextCursor(null);
    } finally {
      loadMoreRef.current = false;
      if (aliveRef.current) setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, categoryId, cityId]);
  const onViewable = useCallback((event) => {
    const viewableItems = field(event, "viewableItems");
    if (Array.isArray(viewableItems) && viewableItems.length > 0) {
      const index = finiteOf(field(viewableItems[0], "index"), 0);
      setActiveIndex(Math.max(0, Math.min(10000, Math.floor(index))));
    }
  }, []);
  const viewConfig = useRef({
    itemVisiblePercentThreshold: 70
  }).current;
  useEffect(() => {
    const reel = items[activeIndex];
    const id = idOf(field(reel, "id"));
    if (!id || viewedRef.current.has(id)) return undefined;
    // Dwell gate (web parity): a reel scrolled past in <1.5s is
    // not a view and spends no POST/D1 write.
    const dwell = setTimeout(() => {
    if (viewedRef.current.has(id)) return;
    viewedRef.current.add(id);
    (async () => {
      let deviceId = "";
      try {
        deviceId = textOf(await AsyncStorage.getItem("shaary_reel_device"), 128);
        if (!/^[A-Za-z0-9_-]{8,128}$/.test(deviceId)) {
          deviceId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
          await AsyncStorage.setItem("shaary_reel_device", deviceId);
        }
      } catch (_) {}
      try {
        const cc = countryRef.current;
        const { data } = await api.post(
          `/listings/${encodeURIComponent(id)}/reel-view`,
          { device_id: deviceId || undefined },
          { params: cc ? { country_code: cc } : {}, timeout: 10000 });
        const count = field(data, "reel_view_count");
        if (typeof count === "number" && Number.isFinite(count) && aliveRef.current) {
          setViewCounts((v) => ({ ...v, [id]: count }));
        }
      } catch (_) {}
    })();
    }, 1500);
    return () => clearTimeout(dwell);
  }, [activeIndex, items]);

  // Horizontal-swipe-to-exit gesture (YouTube Shorts / FB Reels style).
  // CRITICAL: useRef must be called BEFORE any conditional early return
  // (loading / empty state) otherwise hook count changes between renders.
  const exitOnce = useCallback(() => {
    const now = Date.now();
    if (now - exitRef.current < 600) return; // double-tap exit guard
    exitRef.current = now;
    try {
      const canGoBack = field(nav, "canGoBack");
      const goBack = field(nav, "goBack");
      if (typeof canGoBack === "function" && canGoBack() && typeof goBack === "function") goBack();
      else navigateOf(nav, "HomeTab");
    } catch (_) {}
  }, [nav]);
  const exitPan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(finiteOf(field(g, "dx"))) > 24 && Math.abs(finiteOf(field(g, "dy"))) < 16,
    onPanResponderRelease: (_, g) => {
      if (Math.abs(finiteOf(field(g, "dx"))) > 70 && Math.abs(finiteOf(field(g, "dy"))) < 50) exitOnce();
    },
  })).current;
  const chipRow = (rows, value, setter, allLabel, testPrefix) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow} contentContainerStyle={styles.chipRowContent}>
      {[{ id: "", name: allLabel }, ...rows].map((c) => (
        <TouchableOpacity key={c.id || "all"} testID={`${testPrefix}-${c.id || "all"}`}
          onPress={() => setter(c.id)} accessibilityRole="button" accessibilityLabel={c.name}
          accessibilityState={{ selected: value === c.id }}
          style={[styles.chip, value === c.id && styles.chipActive]}>
          <Text style={[styles.chipText, value === c.id && styles.chipTextActive]}>{c.name}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
  const filters = (
    <View style={styles.filters} testID="reels-filters">
      {chipRow(categories, categoryId, setCategoryId, t("كل الفئات"), "reels-category")}
      {chipRow(cities, cityId, setCityId, t("كل المدن"), "reels-city")}
    </View>
  );

  // Non-viewer states keep viewer chrome (back + title + upload)
  // in a balanced card: never trapped, never a huge empty void.
  const goPost = () => { const now = Date.now(); if (now - exitRef.current < 600) return; exitRef.current = now; navigateOf(nav, "Post"); };
  const stateShell = (body) => (
    <View style={styles.stateWrap} testID="reels-screen">
      <StatusBar barStyle="light-content" backgroundColor={palette.brandBlack} />
      <View style={styles.stateHeader}>
        <TouchableOpacity onPress={exitOnce} style={styles.stateBackBtn} hitSlop={8} testID="reels-back-btn" accessibilityRole="button" accessibilityLabel={t("رجوع")}>
          <ArrowLeft size={22} color={palette.onMedia} />
        </TouchableOpacity>
        <Text style={styles.stateTitle}>{t("قصص")}</Text>
        <TouchableOpacity onPress={goPost} style={styles.stateUploadBtn} testID="reels-upload-btn" accessibilityRole="button" accessibilityLabel={t("ارفع ستوري")}>
          <Plus size={16} color={palette.onMedia} strokeWidth={2.8} />
          <Text style={styles.stateUploadText}>{t("ارفع ستوري")}</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.stateBody}><View style={styles.stateCard}>{body}</View></View>
    </View>
  );
  if (loading) {
    return stateShell(<View accessibilityRole="progressbar" accessibilityLabel={t("جاري التحميل…")} style={styles.stateInner}>
                <Film size={48} color={palette.onMedia} />
                <ActivityIndicator color={palette.onMedia} />
                <Text style={styles.emptyText}>{t("جاري تحميل الفيديوهات...")}</Text>
            </View>);
  }
  if (loadError) {
    return stateShell(<View style={styles.stateInner}>
                <Film size={48} color={palette.onMedia} />
                <Text style={styles.emptyText}>{loadError}</Text>
                <TouchableOpacity onPress={loadItems} disabled={loading} accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} accessibilityState={{ disabled: loading, busy: loading }} style={styles.postCta} testID="reels-retry-btn">
                    <Text style={styles.postCtaText}>{t("إعادة المحاولة")}</Text>
                </TouchableOpacity>
            </View>);
  }
  if (items.length === 0) {
    return stateShell(<View style={styles.stateInner}>
                <Film size={48} color={palette.onMedia} />
                <Text style={styles.emptyTitle}>{t("لا توجد قصص فيديو بعد")}</Text>
                <Text style={styles.emptyText}>{(categoryId || cityId) ? t("لا توجد فيديوهات مطابقة لهذه الفلاتر") : t("كن أول من ينشر إعلانًا بفيديو قصير")}</Text>
                {filters}
                <TouchableOpacity onPress={goPost} accessibilityRole="button" accessibilityLabel={t("انشر أول ستوري")} style={styles.postCta} testID="reels-empty-post-btn">
                    <Text style={styles.postCtaText}>{t("انشر أول ستوري")}</Text>
                </TouchableOpacity>
            </View>);
  }

  return <View style={styles.wrap} testID="reels-screen" {...exitPan.panHandlers}>
            <StatusBar barStyle="light-content" backgroundColor={palette.brandBlack} />
            {/* Floating exit button — top-right, mirrors YT-Shorts × */}
            <TouchableOpacity
              onPress={exitOnce}
              style={styles.exitBtn}
              hitSlop={10}
              testID="reels-exit-btn"
              accessibilityRole="button"
              accessibilityLabel={t("خروج")}
            >
              <X size={24} color={palette.onMedia} strokeWidth={3} />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => navigateOf(nav, "Post")}
              style={styles.viewerUploadBtn}
              testID="reels-upload-btn"
              accessibilityRole="button"
              accessibilityLabel={t("ارفع ستوري")}
            >
              <Plus size={16} color={palette.onMedia} strokeWidth={2.8} />
              <Text style={styles.stateUploadText}>{t("ارفع ستوري")}</Text>
            </TouchableOpacity>
            <View style={styles.filtersOverlay}>{filters}</View>
            <FlatList
              data={items}
              keyExtractor={(x, index) => idOf(field(x, "id")) || `reel-${index}`}
              pagingEnabled
              initialNumToRender={2}
              maxToRenderPerBatch={2}
              windowSize={3}
              showsVerticalScrollIndicator={false}
              snapToInterval={REEL_H}
              snapToAlignment="start"
              decelerationRate="fast"
              disableIntervalMomentum
              bounces={false}
              onEndReached={loadMoreReels}
              onEndReachedThreshold={2}
              onViewableItemsChanged={onViewable}
              viewabilityConfig={viewConfig}
              getItemLayout={(_, index) => ({
                length: REEL_H,
                offset: REEL_H * index,
                index
              })}
              renderItem={({ item, index }) => <ReelItem item={item} height={REEL_H} width={SCREEN_W} active={index === activeIndex} muted={muted} onToggleMute={() => setMuted(m => !m)} onOpen={() => navigateOf(nav, "ListingDetail", { id: idOf(field(item, "id")) })} user={user} viewCount={viewCounts[idOf(field(item, "id"))]} onBlock={(sellerId) => setItems((prev) => prev.filter((r) => (idOf(field(r, "seller_id")) || idOf(field(r, "user_id"))) !== sellerId))} />}
            />
        </View>;
}
function ReelItem(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const height = Math.max(1, finiteOf(field(props, "height"), 640));
  const width = Math.max(1, finiteOf(field(props, "width"), 360));
  const item = plainCopyOf(field(props, "item"));
  const active = field(props, "active") === true;
  const muted = field(props, "muted") === true;
  const onToggleMute = field(props, "onToggleMute");
  const onOpen = field(props, "onOpen");
  const rawUser = field(props, "user");
  const user = rawUser && typeof rawUser === "object" && !Array.isArray(rawUser) ? plainCopyOf(rawUser) : null;
  const itemId = idOf(field(item, "id"));
  const itemSlug = textOf(field(item, "slug"), 200);
  const itemCc = textOf(field(item, "country_code"), 2).toLowerCase();
  const title = textOf(field(item, "title"), 300);
  const city = textOf(field(item, "city"), 100);
  const currency = textOf(field(item, "currency"), 20);
  const price = finiteOf(field(item, "price"), 0);
  const seller = plainCopyOf(field(item, "seller"));
  const sellerId = idOf(field(seller, "id")) || idOf(field(item, "seller_id")) || idOf(field(item, "user_id"));
  const onBlock = field(props, "onBlock");
  const viewCountProp = field(props, "viewCount");
  const [reportOpen, setReportOpen] = useState(false);
  const [reportDialogReason, setReportDialogReason] = useState(null);
  const tRaw = field(safeHookValue(useI18n), "t");
  const t = useCallback((v) => { try { const r = typeof tRaw === "function" ? tRaw(v) : v; return typeof r === "string" && r ? r.slice(0, 500) : v; } catch (_) { return v; } }, [tRaw]);
  const nav = safeHookValue(useNavigation);
  const insets = recordOf(safeHookValue(useSafeAreaInsets));
  const insetTop = Math.max(0, finiteOf(field(insets, "top"), 0));
  const insetBottom = Math.max(0, finiteOf(field(insets, "bottom"), 0));
  const likeRef = useRef(false);
  const shareRef = useRef(false);
  const openRef = useRef(0);
  const aliveItemRef = useRef(true);
  const [likeBusy, setLikeBusy] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  useEffect(() => {
    aliveItemRef.current = true;
    return () => { aliveItemRef.current = false; };
  }, []);
  // When the Reels screen is unfocused (user switched tab / pressed X /
  // navigated to ListingDetail) we MUST pause every active player. Owner
  // mandate: video should NEVER keep playing after leaving Reels.
  const isFocused = useIsFocused();
  const [liked, setLiked] = useState(false);
  const [likes, setLikes] = useState(Math.max(0, Math.floor(finiteOf(field(item, "favorites"), 0))));
  // User-controlled pause via tap-on-video (separate from auto-pause when reel
  // scrolls off-screen). Default = playing.
  const [userPaused, setUserPaused] = useState(false);
  const rawVideos = field(item, "videos");
  const videoUrl = Array.isArray(rawVideos) ? textOf(rawVideos[0], 2000) : "";
  const rawImages = field(item, "images");
  const imageUrl = textOf(field(item, "poster_url"), 2000) ||
    (Array.isArray(rawImages) ? textOf(rawImages[0], 2000) : "");
  const viewCount = typeof viewCountProp === "number" && Number.isFinite(viewCountProp)
    ? viewCountProp : Math.max(0, Math.floor(finiteOf(field(item, "reel_view_count"), 0)));
  const player = useVideoPlayer(videoUrl || null, p => {
    if (!p) return;
    try { p.loop = true; p.muted = false; } catch (_) {}
  });
  useEffect(() => {
    if (!player || !videoUrl) return;
    try {
      player.muted = muted;
    } catch (_) {}
    // PAUSE if any of: screen unfocused, reel not active, user paused.
    if (isFocused && active && !userPaused) {
      try {
        player.play();
      } catch (_) {}
    } else {
      try {
        player.pause();
      } catch (_) {}
    }
  }, [active, muted, player, videoUrl, userPaused, isFocused]);

  // Hard-stop when component unmounts (e.g. list re-renders or screen
  // teardown) — release the player so audio stops immediately.
  useEffect(() => {
    return () => {
      try { player?.pause?.(); } catch (_) {}
    };
  }, [player]);

  // Tap on the video area → toggle play/pause (NOT navigate to listing).
  // Listing detail is reachable via the explicit "فتح الإعلان" CTA below.
  const openOnce = () => {
    if (!itemId || typeof onOpen !== "function") return;
    const now = Date.now();
    if (now - openRef.current < 600) return; // double-tap open guard
    openRef.current = now;
    try { onOpen(); } catch (_) {}
  };
  const onTapVideo = () => {
    if (!videoUrl) {
      openOnce();
      return;
    }
    setUserPaused(p => !p);
  };

  const onLike = async () => {
    if (likeRef.current) return; // double-tap favourite race guard
    if (!user) { navigateOf(nav, "Login", { returnTo: "ListingDetail", returnParams: { id: itemId } }); return; }
    if (!itemId) return;
    likeRef.current = true;
    if (aliveItemRef.current) setLikeBusy(true);
    // S17: one favorites law on every surface -- the toggle
    // endpoint. Trust the server's favorited flag instead of
    // assuming local state, so an already-favorited reel unfavorites.
    try {
      const response = await api.post(`/favorites/${encodeURIComponent(itemId)}/toggle`);
      const now = field(field(response, "data"), "favorited") === true;
      if (aliveItemRef.current) {
        setLikes(n => Math.max(0, finiteOf(n, 0) + (now === liked ? 0 : now ? 1 : -1)));
        setLiked(now);
      }
      try { setFavoriteCached(field(user, "id"), itemId, now); } catch (_) {}
    } catch (_) {} finally {
      likeRef.current = false;
      if (aliveItemRef.current) setLikeBusy(false);
    }
  };
  const onShare = async () => {
    if (shareRef.current || !itemId) return; // double-tap share guard
    shareRef.current = true;
    if (aliveItemRef.current) setShareBusy(true);
    try {
      const base = textOf(SITE_URL, 500).replace(/\/+$/, "");
      // S17 canonical country/slug share URL.
      let url = itemCc && itemSlug
        ? `${base}/${itemCc}/listing/${encodeURIComponent(itemSlug)}`
        : `${base}/listing/${encodeURIComponent(itemId)}`;
      try {
        const { data } = await api.get(`/listings/${encodeURIComponent(itemId)}/share-pack`, { params: itemCc ? { country_code: itemCc.toUpperCase() } : {} });
        const packUrl = data && (data.canonical_url || data.url);
        if (typeof packUrl === "string" && packUrl.startsWith(base)) url = packUrl;
      } catch (_) {}
      await Share.share({ message: `${title}\n${url}`, url });
    } catch (_) {} finally {
      shareRef.current = false;
      if (aliveItemRef.current) setShareBusy(false);
    }
  };

  // U-017: reason menu only opens the confirm dialog; cancel = 0 requests.
  const onReport = async (reason, details) => {
    const payload = reelReportPayload(itemId, reason);
    if (!payload) throw new Error("reel_report_payload_missing");
    await api.post("/reports", { ...payload, details });
    setReportDialogReason(null);
    showFeedback(t("تم إرسال البلاغ"));
  };
  const onBlockSeller = async () => {
    if (!sellerId) return;
    if (!user) { navigateOf(nav, "Login", { returnTo: "Main", returnParams: { screen: "ReelsTab" } }); return; }
    try {
      await api.post(`/blocks/${encodeURIComponent(sellerId)}`);
      showFeedback(t("تم حظر البائع"));
      if (typeof onBlock === "function") onBlock(sellerId);
    } catch (_) { showFeedback(t("تعذر حظر البائع")); }
  };

  return <TouchableOpacity activeOpacity={0.95} onPress={onTapVideo} style={[styles.reel, { width, height }]} testID={`reel-${itemId}`} accessibilityRole="button" accessibilityLabel={title || t("إعلان")} accessibilityState={{ disabled: !videoUrl && !itemId, selected: userPaused }}>
            {imageUrl ? <Image source={{ uri: imageUrl }} style={[styles.media, styles.poster]} resizeMode="cover" /> : null}
            {videoUrl ? <VideoView player={player} style={styles.media} contentFit="cover" nativeControls={false} allowsFullscreen={false} allowsPictureInPicture={false} /> : null}
            {videoUrl ? <CaptionOverlay player={player} captionsUrl={textOf(field(item, "captions_url"), 2048)} testID={`reel-captions-${itemId}`} /> : !imageUrl ? <View style={[styles.media, {
      backgroundColor: palette.brandBlack
    }]} /> : null}

            <View style={[styles.overlay, { paddingTop: Math.max(insetTop, 16) + 8, paddingBottom: Math.max(insetBottom, 12) + 12 }]} pointerEvents="box-none">
                <View style={styles.topBar}>
                    <Text style={styles.brandText}>{t("شاري")} <Text style={styles.brandAccent}>.net</Text></Text>
                </View>
                {/* Mute toggle — moved DOWN per owner directive. Sits below
                    the top bar so it never overlaps the safe-area notch
                    or the brand text. */}
                {videoUrl && <TouchableOpacity accessibilityRole="button" accessibilityLabel={muted ? t("إلغاء الكتم") : t("كتم الصوت")} onPress={() => { try { if (typeof onToggleMute === "function") onToggleMute(); } catch (_) {} }} accessibilityState={{ selected: muted }} hitSlop={12} style={styles.muteBtn} testID={`reel-mute-${itemId}`}>
                    {muted ? <VolumeX size={20} color={palette.onMedia} /> : <Volume2 size={20} color={palette.onMedia} />}
                </TouchableOpacity>}

                {videoUrl && (!active || userPaused) && <View style={styles.playOverlay} pointerEvents="none">
                        <Play size={48} color={palette.onMedia} fill={palette.onMedia} />
                    </View>}

                {/* Side action rail — like / share / price-tag / location (mirrors web). */}
                <View style={styles.sideRail} pointerEvents="box-none">
                    <TouchableOpacity onPress={onLike} disabled={likeBusy || !itemId} accessibilityRole="button" accessibilityLabel={t("إعجاب")} accessibilityState={{ disabled: likeBusy || !itemId, busy: likeBusy, selected: liked }} style={styles.sideBtn} testID={`reel-like-${itemId}`}>
                        <Heart size={26} color={liked ? palette.notify : palette.surface} fill={liked ? palette.notify : "transparent"} strokeWidth={2.4} />
                        <Text style={styles.sideTxt}>{likes}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={onShare} disabled={shareBusy || !itemId} accessibilityRole="button" accessibilityLabel={t("شارك")} accessibilityState={{ disabled: shareBusy || !itemId, busy: shareBusy }} style={styles.sideBtn} testID={`reel-share-${itemId}`}>
                        <Share2 size={26} color={palette.onMedia} strokeWidth={2.4} />
                        <Text style={styles.sideTxt}>{t("شارك")}</Text>
                    </TouchableOpacity>
                    <View style={styles.sideBtn} testID={`reel-views-${itemId}`}>
                        <Eye size={24} color={palette.onMedia} strokeWidth={2.4} />
                        <Text style={styles.sideTxt}>{viewCount}</Text>
                    </View>
                    <TouchableOpacity onPress={() => user ? setReportOpen((v) => !v) : navigateOf(nav, "Login", { returnTo: "Main", returnParams: { screen: "ReelsTab" } })} accessibilityRole="button" accessibilityLabel={t("إبلاغ")} style={styles.sideBtn} testID={`reel-report-${itemId}`}>
                        <Flag size={24} color={palette.onMedia} strokeWidth={2.4} />
                        <Text style={styles.sideTxt}>{t("إبلاغ")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={onBlockSeller} accessibilityRole="button" accessibilityLabel={t("حظر")} style={styles.sideBtn} testID={`reel-block-${itemId}`}>
                        <Ban size={24} color={palette.onMedia} strokeWidth={2.4} />
                        <Text style={styles.sideTxt}>{t("حظر")}</Text>
                    </TouchableOpacity>
                    {reportOpen && (
                      <View style={styles.reportMenu} testID={`reel-report-menu-${itemId}`}>
                        {REEL_REPORT_REASONS.map((reason) => (
                          <TouchableOpacity key={reason} onPress={() => { setReportOpen(false); setReportDialogReason(reason); }}
                            accessibilityRole="button" testID={`reel-report-${itemId}-${reason}`}
                            style={styles.reportItem}>
                            <Text style={styles.reportItemText}>{t(REPORT_REASON_LABELS[reason] || reason)}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    )}
                    <ReportDialogMobile visible={!!reportDialogReason}
                      title={t("الإبلاغ عن الإعلان")}
                      initialReason={reportDialogReason || "scam"}
                      contextPreview={title}
                      onClose={() => setReportDialogReason(null)}
                      onSubmit={onReport} />
                    {price > 0 ? <View style={[styles.sideBtn, styles.pricePill]}>
                        <Text style={styles.priceChip}>{numberTextOf(price)}</Text>
                        <Text style={styles.sideTxt}>{currency || t("ر.س")}</Text>
                    </View> : null}
                    {city ? <View style={styles.sideBtn}>
                        <MapPin size={24} color={palette.onMedia} strokeWidth={2.4} />
                        <Text style={styles.sideTxtSmall} numberOfLines={1}>{city}</Text>
                    </View> : null}
                </View>

                <View style={styles.bottomBar}>
                    <Text style={styles.title} numberOfLines={2}>{title}</Text>
                    <PriceDisplay listing={item} color={palette.onMedia} />
                    {city ? <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}><MapPin size={16} color={palette.onMedia} /><Text style={styles.meta}>{city}</Text></View> : null}
                    {/* Twin CTA row — Open Ad + Contact Seller — fills the bottom whitespace
                        the owner highlighted in their screenshot. */}
                    <View style={styles.ctaRow}>
                        <TouchableOpacity style={[styles.cta, styles.ctaPrimary]} onPress={openOnce} disabled={!itemId} accessibilityRole="button" accessibilityLabel={t("عرض الإعلان")} accessibilityState={{ disabled: !itemId }} testID={`reel-open-${itemId}`}>
                            <Text style={styles.ctaText}>{t("عرض الإعلان")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[styles.cta, styles.ctaContact]}
                            onPress={() => {
                                const now = Date.now();
                                if (now - openRef.current < 600) return;
                                openRef.current = now;
                                if (!user) { navigateOf(nav, "Login", { returnTo: "ListingDetail", returnParams: { id: itemId } }); return; }
                                if (!sellerId || !itemId) return;
                                navigateOf(nav, "Chat", {
                                    to: sellerId,
                                    listing_id: itemId,
                                    seller_id: sellerId,
                                    seller_name: textOf(field(seller, "name"), 200),
                                    listing: item,
                                });
                            }}
                            disabled={!itemId}
                            accessibilityRole="button"
                            accessibilityLabel={t("تواصل مع البائع")}
                            accessibilityState={{ disabled: !itemId }}
                            testID={`reel-contact-${itemId}`}
                        >
                            <Text style={styles.ctaText}>{t("تواصل مع البائع")}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </View>
        </TouchableOpacity>;
}
const makeStyles_styles = (palette) => StyleSheet.create({
  filters: { gap: 6, paddingHorizontal: 12 },
  filtersOverlay: { position: "absolute", top: 96, left: 0, right: 0, zIndex: 40 },
  chipRow: { flexGrow: 0 },
  chipRowContent: { gap: 6, paddingEnd: 12 },
  chip: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14, paddingVertical: 6, borderRadius: 999, backgroundColor: palette.mediaOverlay, borderWidth: 1, borderColor: palette.onMediaSoft },
  chipActive: { backgroundColor: primaryColor, borderColor: primaryColor },
  chipText: { color: palette.onMedia, fontSize: 12, fontWeight: "700" },
  chipTextActive: { color: palette.onMedia },
  poster: { position: "absolute", top: 0, left: 0 },
  reportMenu: { position: "absolute", end: 56, bottom: 0, width: 180, borderRadius: 16, backgroundColor: palette.mediaOverlay, padding: 6, gap: 2 },
  reportItem: { minHeight: 44, justifyContent: "center", paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10 },
  reportItemText: { color: palette.onMedia, fontSize: 12, fontWeight: "700", textAlign: "auto" },
  wrap: {
    flex: 1,
    backgroundColor: palette.brandBlack
  },
  // Top-right exit button — floats above all reels content. Owner directive:
  // must be HIGHLY visible (was semi-transparent black — invisible against
  // dark videos). Now solid app-red ring with white X icon + soft shadow.
  exitBtn: {
    position: "absolute",
    top: 48,
    left: 16,
    zIndex: 50,
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: palette.notify,
    borderWidth: 2,
    borderColor: palette.onMediaSoft,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: palette.brandBlack,
    shadowOpacity: 0.45,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 8,
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: palette.brandBlack,
    gap: 14
  },
  viewerUploadBtn: { position: "absolute", top: 48, end: 16, zIndex: 50, flexDirection: "row", alignItems: "center", gap: 5, minHeight: 44, paddingHorizontal: 14, borderRadius: 999, backgroundColor: primaryColor },
  stateWrap: { flex: 1, backgroundColor: palette.brandBlack, paddingTop: 48, paddingHorizontal: 16, paddingBottom: 24 },
  stateHeader: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 },
  stateBackBtn: { width: 44, height: 44, borderRadius: 999, backgroundColor: palette.mediaOverlay, borderWidth: 1, borderColor: palette.onMediaSoft, alignItems: "center", justifyContent: "center" },
  stateTitle: { flex: 1, color: palette.onMedia, fontSize: 20, fontWeight: "900" },
  stateUploadBtn: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 44, paddingHorizontal: 14, borderRadius: 999, backgroundColor: primaryColor },
  stateUploadText: { color: palette.onMedia, fontSize: 14, fontWeight: "900" },
  stateBody: { flex: 1, justifyContent: "center" },
  stateCard: { borderRadius: 24, borderWidth: 1, borderColor: palette.onMediaSoft, backgroundColor: palette.mediaOverlay, paddingHorizontal: 18, paddingVertical: 28 },
  stateInner: { alignItems: "center", gap: 14 },
  emptyTitle: { color: palette.onMedia, fontSize: 20, fontWeight: "900", textAlign: "center" },
  emptyIcon: {
    fontSize: 56
  },
  emptyText: {
    color: palette.onMedia,
    fontSize: 14,
    textAlign: "center"
  },
  postCta: {
    backgroundColor: primaryColor,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 999
  },
  postCtaText: {
    color: palette.onMedia,
    fontWeight: "900",
    fontSize: 14
  },
  reel: {
    width: "100%",
    height: "100%",
    backgroundColor: palette.brandBlack,
    position: "relative"
  },
  media: {
    width: "100%",
    height: "100%"
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "space-between",
    paddingHorizontal: 16
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  brandText: {
    color: palette.onMedia,
    fontWeight: "900",
    fontSize: 20,
    textShadowColor: palette.mediaOverlay,
    textShadowRadius: 6
  },
  brandAccent: {
    color: primaryColor
  },
  muteBtn: {
    position: "absolute",
    top: 110,
    end: 16,
    width: 38,
    height: 38,
    borderRadius: 999,
    backgroundColor: palette.mediaOverlay,
    alignItems: "center",
    justifyContent: "center"
  },
  playOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center"
  },
  bottomBar: {
    gap: 10,
    paddingEnd: 76, // keep title/price clear of right-side action rail
    paddingBottom: 12
  },
  sideRail: {
    position: "absolute",
    end: 12,
    bottom: 150,
    alignItems: "center",
    gap: 22
  },
  sideBtn: {
    alignItems: "center",
    gap: 5,
    width: 56
  },
  sideTxt: {
    color: palette.onMedia,
    fontSize: 12,
    fontWeight: "800",
    textShadowColor: palette.mediaOverlay,
    textShadowRadius: 4,
    textAlign: "center"
  },
  sideTxtSmall: {
    color: palette.onMedia,
    fontSize: 12,
    fontWeight: "700",
    maxWidth: 56,
    textAlign: "center"
  },
  pricePill: {
    backgroundColor: palette.primaryTintBg,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 14,
    width: 64
  },
  priceChip: {
    color: palette.onMedia,
    fontWeight: "900",
    fontSize: 12,
    textAlign: "center"
  },
  title: {
    color: palette.onMedia,
    fontWeight: "900",
    fontSize: 18,
    lineHeight: 23,
    textAlign: "auto",
    textShadowColor: palette.mediaOverlay,
    textShadowRadius: 8
  },
  price: {
    color: primaryColor,
    fontWeight: "900",
    fontSize: 22,
    lineHeight: 28,
    textAlign: "auto",
    textShadowColor: palette.mediaOverlay,
    textShadowRadius: 6
  },
  currency: {
    fontSize: 14
  },
  meta: {
    color: palette.onMedia,
    fontSize: 12,
    lineHeight: 18,
    textAlign: "auto"
  },
  cta: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 20,
    alignItems: "center",
    shadowColor: palette.primaryTint,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 6
  },
  ctaRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 8,
    marginBottom: 8
  },
  ctaPrimary: {
    backgroundColor: primaryColor
  },
  ctaContact: {
    backgroundColor: accentColor
  },
  ctaText: {
    color: palette.onMedia,
    fontWeight: "900",
    fontSize: 14
  }
});
