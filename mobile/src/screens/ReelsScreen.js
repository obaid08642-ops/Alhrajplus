import { useEffect, useState, useRef, useCallback, useLayoutEffect } from "react";
import { SITE_URL } from "../siteConfig";
import { View, Text, FlatList, StyleSheet, useWindowDimensions, Image, TouchableOpacity, ActivityIndicator, Share, Alert, StatusBar, PanResponder } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { VideoView, useVideoPlayer } from "expo-video";
import { Volume2, VolumeX, Play, Film, Heart, Share2, MapPin, X } from "lucide-react-native";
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
// Reel size follows the CURRENT window (rotation/fold/split).
// Full-screen reels — bottom nav is hidden while this screen is focused, so
// each reel takes the whole device height (TikTok / YT-Shorts behaviour).

// Reels-style vertical feed of listings with REAL video playback (expo-video).
// Each reel auto-plays when visible, pauses when scrolled away.
export default function ReelsScreen() {
  const { height: REEL_H, width: SCREEN_W } = useWindowDimensions();
  const {
    t
  } = useI18n();
  const nav = useNavigation();
  const { user } = useAuth();
  const { country } = useCountry();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [muted, setMuted] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const feedGenRef = useRef(0);
  const countryRef = useRef("");
  countryRef.current = country || "";

  // Tab bar is hidden permanently via `Tab.Screen options` in App.js — no
  // need for runtime focus-effect hacks here. Reels screen is full-immersive.
  const loadItems = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
        // STRICT country isolation: use CountryContext as the source of truth;
        // AsyncStorage fallback keeps cold start compatible with older builds.
        const cc = country || (await AsyncStorage.getItem("hp_country").catch(() => null)) || "";
        const baseParams = {
          limit: LISTINGS_PAGE_LIMIT, // backend hard-caps /listings at 20
          sort: "newest"
        };
        if (cc) baseParams.country_code = cc;
        // Final sweep A: declared short-videos lead the feed.
        feedGenRef.current += 1;
        let shortItems = [];
        try {
          const { data } = await api.get("/listings/short-videos", {
            params: { limit: LISTINGS_PAGE_LIMIT, ...(cc ? { country_code: cc } : {}) }
          });
          const first = listingPageState(data);
          shortItems = first.items.filter(i => (i.videos?.length || 0) > 0);
          setNextCursor(first.nextCursor);
        } catch (_) { setNextCursor(null); }
        // Prefer real stories (subcategory=story).
        let storyItems = [];
        try {
          const {
            data
          } = await api.get("/listings", {
            params: {
              ...baseParams,
              subcategory: "story"
            }
          });
          storyItems = (data.items || []).map(i => ({ ...i, videos: Array.isArray(i.videos) && i.videos.length ? i.videos : [i.video_url || i.video].filter(Boolean) })).filter(i => i.videos.length > 0);
        } catch (_) {}
        let withVideos = [];
        try {
          const {
            data
          } = await api.get("/listings", {
            params: baseParams
          });
          withVideos = (data.items || []).map(i => ({ ...i, videos: Array.isArray(i.videos) && i.videos.length ? i.videos : [i.video_url || i.video].filter(Boolean) })).filter(i => i.videos.length > 0 && i.subcategory !== "story");
        } catch (_) {}
        let imageOnly = [];
        try {
          const {
            data
          } = await api.get("/listings", {
            params: {
              ...baseParams,
              limit: 20
            }
          });
          imageOnly = (data.items || []).filter(i => (i.videos?.length || 0) === 0 && (i.images?.length || 0) >= 1);
        } catch (_) {}
        const seen = new Set();
        const merged = [];
        for (const arr of [shortItems, storyItems, withVideos, imageOnly]) {
          for (const it of arr) {
            if (!seen.has(it.id)) {
              seen.add(it.id);
              merged.push(it);
            }
          }
        }
        setItems(merged);
      } catch (_) {
        setItems([]);
        setLoadError(t("تعذر تحميل الفيديوهات"));
      } finally {
        setLoading(false);
      }
  }, [country, t]);

  useEffect(() => { loadItems(); }, [loadItems]);
  const loadMoreReels = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    const gen = feedGenRef.current;
    try {
      const cc = countryRef.current;
      const { data } = await api.get("/listings/short-videos", {
        params: { limit: LISTINGS_PAGE_LIMIT, cursor: nextCursor, ...(cc ? { country_code: cc } : {}) }
      });
      if (gen !== feedGenRef.current) return;
      const next = listingPageState(data);
      const fresh = next.items.filter(i => (i.videos?.length || 0) > 0);
      setItems(prev => appendUniqueById(prev, fresh));
      setNextCursor(next.nextCursor);
    } catch (_) {
      if (gen === feedGenRef.current) setNextCursor(null);
    } finally { setLoadingMore(false); }
  }, [nextCursor, loadingMore]);
  const onViewable = useCallback(({
    viewableItems
  }) => {
    if (viewableItems.length > 0) {
      setActiveIndex(viewableItems[0].index ?? 0);
    }
  }, []);
  const viewConfig = useRef({
    itemVisiblePercentThreshold: 70
  }).current;
  // Horizontal-swipe-to-exit gesture (YouTube Shorts / FB Reels style).
  // CRITICAL: useRef must be called BEFORE any conditional early return
  // (loading / empty state) otherwise hook count changes between renders.
  const exitPan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 24 && Math.abs(g.dy) < 16,
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) > 70 && Math.abs(g.dy) < 50) {
        try {
          if (nav.canGoBack?.()) nav.goBack();
          else nav.navigate("HomeTab");
        } catch (_) {}
      }
    },
  })).current;
  if (loading) {
    return <View style={styles.center} testID="reels-screen"><ActivityIndicator color="#fff" /></View>;
  }
  if (loadError) {
    return <View style={styles.center} testID="reels-screen">
                <Film size={48} color="rgba(255,255,255,0.6)" />
                <Text style={styles.emptyText}>{loadError}</Text>
                <TouchableOpacity onPress={loadItems} style={styles.postCta} testID="reels-retry-btn">
                    <Text style={styles.postCtaText}>{t("إعادة المحاولة")}</Text>
                </TouchableOpacity>
            </View>;
  }
  if (items.length === 0) {
    return <View style={styles.center} testID="reels-screen">
                <Film size={48} color="rgba(255,255,255,0.6)" />
                <Text style={styles.emptyText}>{t("لا توجد قصص بعد")}</Text>
                <TouchableOpacity onPress={() => nav.navigate("Post")} style={styles.postCta} testID="reels-empty-post-btn">
                    <Text style={styles.postCtaText}>{t("انشر أول ستوري")}</Text>
                </TouchableOpacity>
            </View>;
  }

  return <View style={styles.wrap} testID="reels-screen" {...exitPan.panHandlers}>
            <StatusBar barStyle="light-content" backgroundColor="#000" />
            {/* Floating exit button — top-right, mirrors YT-Shorts × */}
            <TouchableOpacity
              onPress={() => { try { nav.canGoBack?.() ? nav.goBack() : nav.navigate("HomeTab"); } catch (_) {} }}
              style={styles.exitBtn}
              hitSlop={10}
              testID="reels-exit-btn"
              accessibilityLabel={t("خروج")}
            >
              <X size={22} color="#fff" strokeWidth={3} />
            </TouchableOpacity>
            <FlatList
              data={items}
              keyExtractor={x => x.id}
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
              renderItem={({
                item,
                index
              }) => <ReelItem item={item} height={REEL_H} width={SCREEN_W} active={index === activeIndex} muted={muted} onToggleMute={() => setMuted(m => !m)} onOpen={() => nav.navigate("ListingDetail", {
                id: item.id
              })} user={user} />}
            />
        </View>;
}
function ReelItem({
  height,
  width,
  item,
  active,
  muted,
  onToggleMute,
  onOpen,
  user
}) {
  const { t } = useI18n();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  // When the Reels screen is unfocused (user switched tab / pressed X /
  // navigated to ListingDetail) we MUST pause every active player. Owner
  // mandate: video should NEVER keep playing after leaving Reels.
  const isFocused = useIsFocused();
  const [liked, setLiked] = useState(false);
  const [likes, setLikes] = useState(item.favorites || 0);
  // User-controlled pause via tap-on-video (separate from auto-pause when reel
  // scrolls off-screen). Default = playing.
  const [userPaused, setUserPaused] = useState(false);
  const videoUrl = item.videos?.[0];
  const player = useVideoPlayer(videoUrl || null, p => {
    if (!p) return;
    p.loop = true;
    p.muted = false;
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
  const onTapVideo = () => {
    if (!videoUrl) {
      // No video → keep legacy behaviour (image card opens listing).
      onOpen?.();
      return;
    }
    setUserPaused(p => !p);
  };

  const onLike = async () => {
    if (!user) { nav.navigate("Login"); return; }
    // Phase 9: POST /favorites is a toggle — trust the server's
    // favorited flag (web Reels pattern) instead of assuming local
    // state, so an already-favorited reel never inverts.
    try {
      const { data } = await api.post(`/favorites/${item.id}`);
      const now = !!data?.favorited;
      setLikes(n => Math.max(0, n + (now === liked ? 0 : now ? 1 : -1)));
      setLiked(now);
      setFavoriteCached(user.id, item.id, now);
    } catch (_) {}
  };
  const onShare = async () => {
    try {
      const url = `${SITE_URL}/listing/${item.id}`;
      await Share.share({ message: `${item.title}\n${url}`, url });
    } catch (_) {}
  };

  return <TouchableOpacity activeOpacity={0.95} onPress={onTapVideo} style={[styles.reel, { width, height }]} testID={`reel-${item.id}`}>
            {videoUrl ? <VideoView player={player} style={styles.media} contentFit="cover" nativeControls={false} allowsFullscreen={false} allowsPictureInPicture={false} /> : item.images?.[0] ? <Image source={{
      uri: item.images[0]
    }} style={styles.media} resizeMode="cover" /> : <View style={[styles.media, {
      backgroundColor: "#111"
    }]} />}

            <View style={[styles.overlay, { paddingTop: Math.max(insets.top, 16) + 8, paddingBottom: Math.max(insets.bottom, 12) + 12 }]} pointerEvents="box-none">
                <View style={styles.topBar}>
                    <Text style={styles.brandText}>الحراج <Text style={styles.brandAccent}>{t("بلس")}</Text></Text>
                </View>
                {/* Mute toggle — moved DOWN per owner directive. Sits below
                    the top bar so it never overlaps the safe-area notch
                    or the brand text. */}
                {videoUrl && <TouchableOpacity accessibilityRole="button" accessibilityLabel={muted ? t("إلغاء الكتم") : t("كتم الصوت")} onPress={onToggleMute} hitSlop={12} style={styles.muteBtn} testID={`reel-mute-${item.id}`}>
                    {muted ? <VolumeX size={18} color="#fff" /> : <Volume2 size={18} color="#fff" />}
                </TouchableOpacity>}

                {videoUrl && (!active || userPaused) && <View style={styles.playOverlay} pointerEvents="none">
                        <Play size={48} color="#fff" fill="#fff" />
                    </View>}

                {/* Side action rail — like / share / price-tag / location (mirrors web). */}
                <View style={styles.sideRail} pointerEvents="box-none">
                    <TouchableOpacity onPress={onLike} style={styles.sideBtn} testID={`reel-like-${item.id}`}>
                        <Heart size={26} color={liked ? "#EF4444" : "#fff"} fill={liked ? "#EF4444" : "transparent"} strokeWidth={2.4} />
                        <Text style={styles.sideTxt}>{likes}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={onShare} style={styles.sideBtn} testID={`reel-share-${item.id}`}>
                        <Share2 size={24} color="#fff" strokeWidth={2.4} />
                        <Text style={styles.sideTxt}>{t("شارك")}</Text>
                    </TouchableOpacity>
                    {item.price ? <View style={[styles.sideBtn, styles.pricePill]}>
                        <Text style={styles.priceChip}>{Number(item.price).toLocaleString()}</Text>
                        <Text style={styles.sideTxt}>{item.currency || t("ر.س")}</Text>
                    </View> : null}
                    {item.city ? <View style={styles.sideBtn}>
                        <MapPin size={22} color="#fff" strokeWidth={2.4} />
                        <Text style={styles.sideTxtSmall} numberOfLines={1}>{item.city}</Text>
                    </View> : null}
                </View>

                <View style={styles.bottomBar}>
                    <Text style={styles.title} numberOfLines={2}>{item.title}</Text>
                    <PriceDisplay listing={item} color="#fff" />
                    {item.city ? <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}><MapPin size={13} color="#fff" /><Text style={styles.meta}>{item.city}</Text></View> : null}
                    {/* Twin CTA row — Open Ad + Contact Seller — fills the bottom whitespace
                        the owner highlighted in their screenshot. */}
                    <View style={styles.ctaRow}>
                        <TouchableOpacity style={[styles.cta, styles.ctaPrimary]} onPress={onOpen} testID={`reel-open-${item.id}`}>
                            <Text style={styles.ctaText}>{t("عرض الإعلان")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[styles.cta, styles.ctaContact]}
                            onPress={() => {
                                if (!user) { nav.navigate("Login"); return; }
                                if (!item.seller?.id) return;
                                nav.navigate("Chat", {
                                    to: item.seller.id,
                                    listing_id: item.id,
                                    seller_id: item.seller.id,
                                    seller_name: item.seller.name,
                                    listing: item,
                                });
                            }}
                            testID={`reel-contact-${item.id}`}
                        >
                            <Text style={styles.ctaText}>{t("تواصل مع البائع")}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </View>
        </TouchableOpacity>;
}
const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: "#000"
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
    backgroundColor: "#EF4444",
    borderWidth: 2,
    borderColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 8,
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#000",
    gap: 14
  },
  emptyIcon: {
    fontSize: 56
  },
  emptyText: {
    color: "#fff",
    fontSize: 14
  },
  postCta: {
    backgroundColor: theme.colors.primary,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 999
  },
  postCtaText: {
    color: "#fff",
    fontWeight: "900",
    fontSize: 13
  },
  reel: {
    width: "100%",
    height: "100%",
    backgroundColor: "#000",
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
    color: "#fff",
    fontWeight: "900",
    fontSize: 20,
    textShadowColor: "rgba(0,0,0,0.7)",
    textShadowRadius: 6
  },
  brandAccent: {
    color: theme.colors.primary
  },
  muteBtn: {
    position: "absolute",
    top: 110,
    end: 16,
    width: 38,
    height: 38,
    borderRadius: 999,
    backgroundColor: "rgba(0,0,0,0.45)",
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
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
    textShadowColor: "rgba(0,0,0,0.9)",
    textShadowRadius: 4,
    textAlign: "center"
  },
  sideTxtSmall: {
    color: "#fff",
    fontSize: 10,
    fontWeight: "700",
    maxWidth: 56,
    textAlign: "center"
  },
  pricePill: {
    backgroundColor: "rgba(95,182,224,0.92)",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 14,
    width: 64
  },
  priceChip: {
    color: "#fff",
    fontWeight: "900",
    fontSize: 12,
    textAlign: "center"
  },
  title: {
    color: "#fff",
    fontWeight: "900",
    fontSize: 17,
    lineHeight: 23,
    textAlign: "right",
    textShadowColor: "rgba(0,0,0,0.9)",
    textShadowRadius: 8
  },
  price: {
    color: theme.colors.primary,
    fontWeight: "900",
    fontSize: 22,
    lineHeight: 28,
    textAlign: "right",
    textShadowColor: "rgba(0,0,0,0.9)",
    textShadowRadius: 6
  },
  currency: {
    fontSize: 14
  },
  meta: {
    color: "rgba(255,255,255,0.92)",
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right"
  },
  cta: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 20,
    alignItems: "center",
    shadowColor: "#89CFF0",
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
    backgroundColor: theme.colors.primary
  },
  ctaContact: {
    backgroundColor: theme.colors.accent
  },
  ctaText: {
    color: "#fff",
    fontWeight: "900",
    fontSize: 14
  }
});
