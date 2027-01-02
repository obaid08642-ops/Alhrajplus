// AuctionsScreen — mirrors web /app/frontend/src/pages/AuctionsPage.js
import { useEffect, useState, useCallback, useRef } from "react";
import { showFeedback } from "../feedbackStore";
import { toLatinDigits } from "../latinDigits";
import { bidSummary, confirmWith, auctionPollMs } from "../bidGuard";
import { View, Text, ScrollView, TouchableOpacity, Pressable, ActivityIndicator, RefreshControl, StyleSheet, Modal, TextInput, FlatList, Image, KeyboardAvoidingView, Platform, AppState } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import { Gavel, Clock, TrendingUp, Users, X, Sparkles, Plus, WifiOff, BadgeCheck } from "lucide-react-native";
import api, { formatApiError } from "../api";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import { colors, radius, shadow } from "../theme";
import { useI18n } from "../I18nContext";
import { thumbUrl } from "../imageUrl";
import { useAuctionLive } from "../useAuctionLive";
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
// GET /auctions/{listingId}/bids -> { auction, bids: [...] } (legacy: bare array).
function bidsOf(data) {
  if (Array.isArray(data)) return rowsOf(data);
  const rows = rowsOf(field(data, "bids"));
  return rows.length ? rows : itemsOf(data);
}
function auctionStateOf(data) {
  const auction = field(data, "auction");
  if (auction && typeof auction === "object" && !Array.isArray(auction)) return plainCopyOf(auction);
  const nested = field(data, "auction_state");
  return nested && typeof nested === "object" && !Array.isArray(nested) ? plainCopyOf(nested) : {};
}
// Contract: integer minor units, major aliases kept. Factor is the
// LISTING market's ISO exponent: KWD/BHD/OMR x1000, rest x100.
function minorFactorOf(listing) {
  for (const k of ["country_code", "currency_code", "currency"]) {
    const code = typeof field(listing, k) === "string"
      ? field(listing, k).trim().toUpperCase() : "";
    if (["KW", "BH", "OM", "KWD", "BHD", "OMR"].includes(code)) return 1000;
    if (["SA", "AE", "QA", "EG", "SAR", "AED", "QAR", "EGP"].includes(code)) return 100;
  }
  return 100;
}
function majorOfMinor(v, factor = 100) {
  const n = typeof v === "number" ? v
    : (typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
  return Number.isSafeInteger(n) && n >= 0 && n <= 1e15
    ? n / (factor === 1000 ? 1000 : 100) : null;
}
function majorOf(...vals) {
  for (const v of vals) {
    const n = typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN;
    if (Number.isFinite(n) && n >= 0 && n <= 1e12) return n;
  }
  return null;
}
let clientBidSeq = 0;
function clientBidIdOf() {
  clientBidSeq = (clientBidSeq + 1) % 1e9;
  return `bid-${Date.now().toString(36)}-${clientBidSeq.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
function listingIdOf(listing) {
  return idOf(field(listing, "listing_id")) || idOf(field(listing, "id"));
}
function endValueOf(listing) {
  const state = auctionStateOf(listing);
  const customFields = plainCopyOf(field(listing, "custom_fields"));
  for (const v of [field(state, "auction_end_at"), field(state, "ends_at"),
    field(listing, "auction_end_at"), field(listing, "ends_at"),
    field(customFields, "end_time")]) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 100);
  }
  return "";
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
function errorTextOf(err, fallback) {
  try {
    const detail = field(field(field(err, "response"), "data"), "detail");
    const formatted = typeof formatApiError === "function" ? formatApiError(detail) : textOf(detail);
    return textOf(formatted) || fallback;
  } catch (_) { return fallback; }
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
function thumbOf(v) {
  const uri = textOf(v, 2000);
  if (!uri) return "";
  try { return textOf(thumbUrl(uri, 800), 2000) || uri; } catch (_) { return uri; }
}

export default function AuctionsScreen(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const route = plainCopyOf(field(props, "route"));
  const t = useSafeT();
  const safePalette = plainCopyOf(field(safeHookValue(useThemeMode), "palette"));
  const nav = safeHookValue(useNavigation);
  const user = safeUserOf(field(safeHookValue(useAuth), "user"));
  const aliveRef = useRef(true);
  const loadSeqRef = useRef(0);
  const loadRef = useRef(false);
  const createRef = useRef(0);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const [items, setItems] = useState([]);
  // Post-738 parity: auctions past the first 30 were unreachable
  // (web fixed in #737; mobile kept the fixed first page).
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [active, setActive] = useState(null);
  // Auto-open the bid sheet when navigated here with `openBidFor` param
  // (used by the sticky CTA on the listing detail screen).
  const openBidFor = idOf(field(plainCopyOf(field(route, "params")), "openBidFor"));
  const load = useCallback(async () => {
    if (loadRef.current) { if (aliveRef.current) setRefreshing(false); return; } // double-tap load guard
    loadRef.current = true;
    const seq = ++loadSeqRef.current;
    const current = () => aliveRef.current && loadSeqRef.current === seq;
    if (aliveRef.current) setLoadError("");
    try {
      const response = await api.get("/auctions/active", { params: { limit: 30, offset: 0 } });
      if (current()) { const rows = itemsOf(field(response, "data")); setItems(rows); setHasMore(rows.length >= 30); }
    } catch (_) {
      if (current()) { setItems([]); setLoadError(t("تعذر تحميل المزادات. حاول مرة أخرى.")); }
    } finally {
      loadRef.current = false;
      if (current()) { setLoading(false); setRefreshing(false); }
    }
  }, [t]);
  useEffect(() => {
    load();
  }, [load]);
  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const response = await api.get("/auctions/active",
        { params: { limit: 30, offset: items.length } });
      if (!aliveRef.current) return;
      const rows = itemsOf(field(response, "data"));
      setItems((prev) => [...prev,
        ...rows.filter((n) => !prev.some((x) => listingIdOf(x) === listingIdOf(n)))]);
      setHasMore(rows.length >= 30);
    } catch (_) {
      if (aliveRef.current) setLoadError(t("تعذر تحميل المزادات. حاول مرة أخرى."));
    } finally { if (aliveRef.current) setLoadingMore(false); }
  }, [hasMore, items.length, loadingMore, t]);
  // When the list is populated AND a target listing was requested, open its
  // bid sheet automatically. Useful for deep-links from the listing CTA.
  const openBidConsumedRef = useRef(null);
  useEffect(() => {
    // Consumed once (closing then refreshing/load-more must not
    // reopen), and an auction past the first page is fetched by
    // id instead of silently opening nothing. Scheduled auctions
    // do not open a bid sheet that can only 422.
    if (!openBidFor || loading) return;
    if (openBidConsumedRef.current === openBidFor) return;
    const statusOf = (it) => textOf(field(it, "status")
      || field(auctionStateOf(it), "status"), 32);
    const match = items.find(it => listingIdOf(it) === openBidFor
      || idOf(field(it, "id")) === openBidFor);
    if (match) {
      openBidConsumedRef.current = openBidFor;
      if (statusOf(match) !== "scheduled") setActive(match);
      return;
    }
    if (items.length === 0 && loadError) return;
    openBidConsumedRef.current = openBidFor;
    let cancelled = false;
    api.get("/auctions/active", { params: { listing_id: openBidFor, limit: 1 } })
      .then((response) => {
        if (cancelled || !aliveRef.current) return;
        const rows = itemsOf(field(response, "data"));
        const row = rows.find(it => listingIdOf(it) === openBidFor
          || idOf(field(it, "id")) === openBidFor);
        if (row && statusOf(row) !== "scheduled") setActive(row);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [openBidFor, items, loading, loadError]);
  return <ScrollView testID="auctions-screen" style={{
    flex: 1,
    backgroundColor: safePalette.bg
  }} contentContainerStyle={{
    padding: 12,
    paddingBottom: 130
  }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => {
    setRefreshing(true);
    load();
  }} tintColor={palette.primary} />}>
            {/* Hero */}
            <View style={[styles.hero, shadowCard]}>
                <View style={[StyleSheet.absoluteFillObject, { backgroundColor: palette.primaryTintBg }]} />
                <View style={styles.heroRow}>
                    <View style={styles.heroIconBox}><Gavel size={26} color={palette.secondary} /></View>
                    <View style={{
          flex: 1
        }}>
                        <Text style={styles.heroTitle}>{t("المزادات الحية")}</Text>
                        <Text style={styles.heroSub}>{t("سيارات نادرة • عقارات مميزة • مقتنيات تراثية")}</Text>
                    </View>
                </View>
                <View style={styles.chipsRow}>
                    <View style={styles.chip}><Sparkles size={16} color={palette.accent} /><Text style={styles.chipText}>{t("مزايدة فورية")}</Text></View>
                    <View style={styles.chip}><Users size={16} color={palette.primary} /><Text style={styles.chipText}>{t("مزادات دولتك")}</Text></View>
                </View>
            </View>

            {/* Header */}
            <View style={styles.listHead}>
                <View style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6
      }}>
                    <TrendingUp size={16} color={palette.primary} />
                    <Text style={styles.listTitle}>{t("المزادات النشطة")} <Text style={styles.muted}>({items.length})</Text></Text>
                </View>
                <TouchableOpacity testID="auctions-create" accessibilityRole="button" accessibilityLabel={t("أنشئ مزاد")} onPress={() => { const now = Date.now(); if (now - createRef.current < 600) return; createRef.current = now; navigateOf(nav, "Post"); }} style={styles.createBtn}>
                    <Plus size={16} color={palette.onPrimary} strokeWidth={2.8} /><Text style={styles.createBtnText}>{t("أنشئ مزاد")}</Text>
                </TouchableOpacity>
            </View>

            {loading ? <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel={t("جاري التحميل...")} color={safePalette.primary} style={{
      marginTop: 30
    }} /> : loadError ? <View style={styles.empty}><WifiOff size={40} color={safePalette.danger || palette.danger} /><Text accessibilityLiveRegion="polite" style={styles.emptyText}>{loadError}</Text><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} accessibilityState={{ disabled: loading, busy: loading }} disabled={loading} onPress={load} style={styles.createBtn}><Text style={styles.createBtnText}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View> : items.length === 0 ? <View style={styles.empty}>
                    <Gavel size={40} color={palette.textMuted} />
                    <Text style={styles.emptyText}>{t("لا توجد مزادات نشطة الآن")}</Text>
                </View> : items.map((l, index) => <AuctionCard key={listingIdOf(l) || idOf(field(l, "auction_id")) || `auction-${index}`} listing={l} onBid={() => { if (listingIdOf(l)) setActive(l); }} />)}

            {hasMore && items.length > 0 && <TouchableOpacity testID="auctions-load-more" accessibilityRole="button" accessibilityLabel={t("عرض المزيد")} accessibilityState={{ disabled: loadingMore, busy: loadingMore }} disabled={loadingMore} onPress={loadMore} style={[styles.createBtn, { alignSelf: "center", marginTop: 6, paddingHorizontal: 22, paddingVertical: 12 }]}><Text style={styles.createBtnText}>{loadingMore ? t("جاري التحميل...") : t("عرض المزيد")}</Text></TouchableOpacity>}
            {active && <BidModal user={user} listing={active} onClose={() => setActive(null)} onPlaced={() => {
      setActive(null);
      load();
    }} />}
        </ScrollView>;
}
function AuctionCard(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const listing = plainCopyOf(field(props, "listing"));
  const minorFactor = minorFactorOf(listing);
  const onBidRaw = field(props, "onBid");
  const t = useSafeT();
  const nav = safeHookValue(useNavigation);
  const openRef = useRef(0);
  const bidRef = useRef(0);
  const top = plainCopyOf(field(listing, "top_bid"));
  const state = auctionStateOf(listing);
  const bidCount = Math.max(0, Math.floor(finiteOf(
    field(listing, "bid_count") ?? field(state, "bid_count"), 0)));
  const startPrice = majorOfMinor(field(listing, "start_price_minor"), minorFactor)
    ?? majorOfMinor(field(state, "start_price_minor"), minorFactor)
    ?? majorOf(field(state, "starting_bid")) ?? 0;
  const rawCurrent = majorOfMinor(field(listing, "current_price_minor"), minorFactor)
    ?? majorOfMinor(field(state, "current_price_minor"), minorFactor)
    ?? majorOf(field(state, "current_bid"),
      majorOfMinor(field(top, "amount_minor"), minorFactor), field(top, "amount"),
      field(listing, "price"));
  // current_price_minor equals the start price before any bid.
  const hasTop = bidCount > 0 || !!idOf(field(top, "id"))
    || (rawCurrent != null && startPrice > 0 && rawCurrent > startPrice);
  const currentPrice = Math.max(0, hasTop && rawCurrent != null ? rawCurrent
    : startPrice > 0 ? startPrice : rawCurrent ?? 0);
  const listingId = listingIdOf(listing);
  const scheduled = textOf(field(listing, "status")
    || field(state, "status"), 32) === "scheduled";
  const rawImages = field(listing, "images");
  const imageUri = thumbOf(Array.isArray(rawImages) ? rawImages[0] : "");
  const title = textOf(field(listing, "title"), 300);
  const city = textOf(field(listing, "city"), 200);
  const currency = textOf(field(listing, "currency_code"), 50)
    || textOf(field(state, "currency_code"), 50)
    || textOf(field(listing, "currency"), 50) || t("ر.س");
  return <View style={[styles.card, shadowCard]}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={title || t("المزادات الحية")} accessibilityState={{ disabled: !listingId }} disabled={!listingId} onPress={() => { const now = Date.now(); if (now - openRef.current < 600 || !listingId) return; openRef.current = now; navigateOf(nav, "ListingDetail", { id: listingId }); }} activeOpacity={0.9}>
                <View style={styles.cardImgBox}>
                    {imageUri ? <Image accessibilityLabel={title} source={{
          uri: imageUri
        }} style={{
          width: "100%",
          height: "100%"
        }} /> : <View style={{
          flex: 1,
          backgroundColor: palette.surfaceElevated
        }} />}
                    <View style={styles.liveBadge}>
                        <View style={styles.liveDot} />
                        <Text style={styles.liveText}>{scheduled ? t("يبدأ قريبًا") : t("مباشر")}</Text>
                    </View>
                    <View style={styles.bidsBadge}>
                        <Clock size={16} color={palette.onMedia} />
                        <Text style={styles.bidsText}>{numberTextOf(bidCount)} {t("مزايدة")}</Text>
                    </View>
                </View>
            </TouchableOpacity>
            <View style={{
      padding: 12
    }}>
                <Text style={styles.cardTitle} numberOfLines={1}>{title}</Text>
                <Text style={styles.cardCity} numberOfLines={1}>{city}</Text>
                <AuctionCountdown iso={endValueOf(listing)} />
                <View style={styles.cardFoot}>
                    <View>
                        <Text style={styles.cardLabel}>{hasTop ? t("أعلى مزايدة") : t("السعر الابتدائي")}</Text>
                        <Text style={styles.cardPrice}>{numberTextOf(currentPrice)} <Text style={styles.cardCurrency}>{currency}</Text></Text>
                    </View>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={scheduled ? t("يبدأ قريبًا") : t("زايد الآن")} accessibilityState={{ disabled: !listingId || scheduled }} disabled={!listingId || scheduled} onPress={() => { const now = Date.now(); if (now - bidRef.current < 600 || !listingId) return; bidRef.current = now; try { if (typeof onBidRaw === "function") onBidRaw(); } catch (_) {} }} style={styles.bidBtn}>
                        <Gavel size={16} color={palette.onPrimary} />
                        <Text style={styles.bidBtnText}>{scheduled ? t("يبدأ قريبًا") : t("زايد الآن")}</Text>
                    </TouchableOpacity>
                </View>
            </View>
        </View>;
}
function AuctionCountdown(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const rawIso = field(props, "iso");
  // ends_at is epoch ms (number); auction_end_at is ISO (string).
  const iso = typeof rawIso === "number" && Number.isFinite(rawIso) && rawIso > 0
    ? rawIso : textOf(rawIso, 100).trim();
  const t = useSafeT();
  const remainingOf = () => {
    const end = typeof iso === "number" ? iso
      : /^\d{12,}$/.test(iso) ? Number(iso)
      : iso ? new Date(iso).getTime() : NaN;
    return Number.isFinite(end) ? Math.max(0, Math.min(end - Date.now(), 86400000 * 3650)) : 0;
  };
  const [remaining, setRemaining] = useState(remainingOf);
  useEffect(() => {
    if (!iso) return undefined;
    const tick = () => setRemaining(remainingOf());
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [iso]);
  if (!iso) return null;
  const seconds = Math.floor(remaining / 1000);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  return <Text accessibilityLiveRegion="polite" style={[styles.countdown, !remaining && styles.countdownEnded]}>{remaining ? `${t("متبقي")} ${days} ${t("ي")} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}` : t("انتهى المزاد — محفوظ في ملفك")}</Text>;
}

function BidModal(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const user = safeUserOf(field(props, "user"));
  const listing = plainCopyOf(field(props, "listing"));
  const minorFactor = minorFactorOf(listing);
  const onCloseRaw = field(props, "onClose");
  const onPlacedRaw = field(props, "onPlaced");
  const onClose = () => { try { if (typeof onCloseRaw === "function") onCloseRaw(); } catch (_) {} };
  const onPlaced = () => { try { if (typeof onPlacedRaw === "function") onPlacedRaw(); } catch (_) {} };
  const listingId = listingIdOf(listing);
  const t = useSafeT();
  const insets = plainCopyOf(safeHookValue(useSafeAreaInsets));
  const nav = safeHookValue(useNavigation);
  const aliveRef = useRef(true);
  const busyRef = useRef(false);
  const closeRef = useRef(0);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const [bids, setBids] = useState([]);
  const [auctionState, setAuctionState] = useState(() => auctionStateOf(listing));
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  // AuctionDO socket (web parity): connected = event-driven refresh
  // + 30s safety poll; socket down/guest keeps the 4s fallback.
  const live = useAuctionLive(listingId, !!user);
  useEffect(() => {
    if (!listingId) { setBids([]); return undefined; } // empty-id: no fetch
    let alive = true;
    let seq = 0;
    let timer = null;
    let failures = 0;
    let skipTicks = 0;
    const loadBids = () => {
      // No 4s poll while backgrounded (AuctionPanelMobile parity).
      if (AppState.currentState !== "active") return;
      // Failure backoff: a down/rate-limited bids endpoint is
      // retried at most every 32s instead of every 4s tick.
      if (skipTicks > 0) { skipTicks -= 1; return; }
      const mine = ++seq;
      api.get(`/auctions/${encodeURIComponent(listingId)}/bids`, { retry: false }).then((response) => {
        failures = 0;
        if (!alive || mine !== seq) return;
        const data = field(response, "data");
        setBids(bidsOf(data));
        const nextState = auctionStateOf(data);
        if (Object.keys(nextState).length) setAuctionState(nextState);
        // Ended/sold/cancelled: stop polling a finished auction
        // for as long as the modal stays open.
        const status = String(field(nextState, "status") || "").toLowerCase();
        if (field(nextState, "ended") === true
          || ["ended", "sold", "cancelled", "canceled"].includes(status)) {
          if (timer) { clearInterval(timer); timer = null; }
        }
      }).catch(() => {
        failures += 1;
        skipTicks = Math.min(2 ** failures, 8);
      });
    };
    loadBids();
    timer = setInterval(loadBids, auctionPollMs(live.connected, endValueOf(listing)));
    return () => { alive = false; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listingId, live.connected, live.lastEventAt]);
  // Highest first: by server sequence when present, else server order.
  const sortedBids = bids.some((b) => Number.isSafeInteger(field(b, "seq")))
    ? [...bids].sort((a, b) => finiteOf(field(b, "seq"), -1) - finiteOf(field(a, "seq"), -1))
    : bids;
  const top = plainCopyOf(sortedBids[0]);
  const state = plainCopyOf(auctionState);
  const bidCount = Math.max(sortedBids.length, Math.max(0, Math.floor(finiteOf(
    field(state, "bid_count") ?? field(listing, "bid_count"), 0))));
  const hasTop = bidCount > 0;
  // Min increment: canonical minor field first, then major aliases,
  // then the legacy custom_fields/auction_meta locations.
  const customFields = plainCopyOf(field(listing, "custom_fields"));
  const auctionMeta = plainCopyOf(field(listing, "auction_meta"));
  const rawIncrement = majorOfMinor(field(state, "min_increment_minor"), minorFactor)
    ?? majorOfMinor(field(listing, "min_increment_minor"), minorFactor)
    ?? majorOf(field(state, "min_increment"), field(listing, "min_increment"),
      field(customFields, "min_increment"), field(customFields, "bid_increment"),
      field(auctionMeta, "min_increment"), field(auctionMeta, "bid_increment"),
      field(listing, "bid_increment")) ?? 0;
  const minIncrement = rawIncrement > 0 ? Math.min(rawIncrement, 1000000000) : 1;
  const startAmount = majorOfMinor(field(state, "start_price_minor"), minorFactor)
    ?? majorOfMinor(field(listing, "start_price_minor"), minorFactor)
    ?? majorOf(field(state, "starting_bid")) ?? 0;
  const rawCurrent = majorOfMinor(field(state, "current_price_minor"), minorFactor)
    ?? majorOfMinor(field(listing, "current_price_minor"), minorFactor)
    ?? majorOf(field(state, "current_bid"),
      majorOfMinor(field(top, "amount_minor"), minorFactor), field(top, "amount"),
      field(listing, "price"));
  // current_price_minor equals the start price before any bid.
  const currentAmount = Math.max(0, hasTop && rawCurrent != null ? rawCurrent
    : startAmount > 0 ? startAmount : rawCurrent ?? 0);
  const title = textOf(field(listing, "title"), 300);
  const currency = textOf(field(listing, "currency_code"), 50)
    || textOf(field(state, "currency_code"), 50)
    || textOf(field(listing, "currency"), 50) || t("ر.س");
  const minRequired = currentAmount + minIncrement;
  // Prefill the minimum valid bid: confirming is one tap, editing
  // is optional (never a disabled CTA waiting for typing).
  useEffect(() => {
    setAmount((prev) => (prev ? prev : String(minRequired)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const submit = async () => {
    if (busyRef.current) return; // double-tap submit guard
    if (!listingId) { showFeedback(t("تنبيه"), t("تعذر إيداع المزايدة")); return; }
    if (!user) {
      onClose();
      navigateOf(nav, "Login");
      return;
    }
    const amountText = toLatinDigits(textOf(amount, 30)).trim();
    const val = /^\d+(\.\d+)?$/.test(amountText) ? Number(amountText) : NaN;
    const amountMinor = Number.isFinite(val) ? Math.round(val * minorFactor) : NaN;
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0
      || val > 1000000000000 || amountMinor < Math.round(minRequired * minorFactor)) {
      showFeedback(t("تنبيه"), `${t("الحد الأدنى للمزايدة")}: ${numberTextOf(minRequired)} (${t("زيادة لا تقل عن")} ${numberTextOf(minIncrement)})`);
      return;
    }
    // P4: summary confirmation + >=10x extra-zero guard.
    const summary = bidSummary({ amount: val, current: currentAmount, starting: startAmount, minRequired });
    const summaryText = `${t("المزايدة على")} ${title}\n`
      + `${t("مبلغ المزايدة")}: ${numberTextOf(val)} ${currency}\n`
      + `${hasTop ? t("أعلى مزايدة") : t("السعر الابتدائي")}: ${numberTextOf(currentAmount)} ${currency}`;
    if (!await confirmWith(showFeedback, t, t("أكد المزايدة"), summaryText, t("أكد المزايدة"))) return;
    if (summary.tenfold && !await confirmWith(showFeedback, t, t("تنبيه"),
      `${t("تنبيه: مبلغك عشرة أضعاف السعر الحالي أو أكثر — تحقق من صفر زائد")}\n${t("مبلغ المزايدة")}: ${numberTextOf(val)} ${currency}`,
      t("أكد المزايدة"))) return;
    busyRef.current = true;
    if (aliveRef.current) setBusy(true);
    try {
      await api.post(`/auctions/${encodeURIComponent(listingId)}/bid`, {
        amount_minor: amountMinor,
        client_bid_id: clientBidIdOf(),
      });
      onPlaced();
    } catch (e) {
      showFeedback(t("تنبيه"), errorTextOf(e, t("تعذر إيداع المزايدة")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  return <Modal animationType="slide" transparent visible onRequestClose={onClose}>
            <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.modalBg}>
                <Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={onClose} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                <View style={[styles.modalSheet, {
        paddingBottom: Math.max(finiteOf(field(insets, "bottom"), 0), 16)
      }]}>
                    <View style={styles.modalHead}>
                        <View style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            flex: 1
          }}>
                            <Gavel size={20} color={palette.primary} />
                            <Text style={styles.modalTitle} numberOfLines={1}>{t("المزايدة على")} {title}</Text>
                        </View>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={() => { const now = Date.now(); if (now - closeRef.current < 600) return; closeRef.current = now; onClose(); }} style={styles.closeBtn}><X size={18} color={palette.textMuted} /></TouchableOpacity>
                    </View>
                    <View style={{
          padding: 14,
          gap: 12
        }}>
                        <AuctionCountdown iso={endValueOf({ ...listing, auction_state: state })} />
                    <View style={styles.topBidBox}>
                            <View>
                                <Text style={styles.cardLabel}>{hasTop ? t("أعلى مزايدة") : t("السعر الابتدائي")}</Text>
                                <Text style={styles.modalPrice}>{numberTextOf(currentAmount)} <Text style={styles.cardCurrency}>{currency}</Text></Text>
                            </View>
                            <View style={{
              alignItems: "flex-end"
            }}>
                                <Text style={styles.cardLabel}>{t("عدد المزايدات")}</Text>
                                <Text style={styles.modalBidsCount}>{numberTextOf(bidCount)}</Text>
                            </View>
                        </View>
                        <Text style={styles.label}>{t("مبلغ المزايدة")} <Text style={styles.muted}>({t("الحد الأدنى")}: {numberTextOf(minRequired)})</Text></Text>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                            {[minRequired, minRequired + minIncrement,
                              Math.ceil(minRequired * 1.1)].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
                              <TouchableOpacity key={v} accessibilityRole="button"
                                  accessibilityState={{ selected: Number(amount) === v }}
                                  accessibilityLabel={numberTextOf(v)}
                                  onPress={() => setAmount(String(v))}
                                  testID={`bid-quick-${v}`}
                                  style={{ minHeight: 48, paddingHorizontal: 14, borderRadius: 999, justifyContent: "center",
                                    borderWidth: 1, borderColor: Number(amount) === v ? palette.primary : palette.border,
                                    backgroundColor: Number(amount) === v ? palette.primaryTintBg : palette.surface }}>
                                  <Text style={{ fontWeight: "800", color: palette.text }}>{numberTextOf(v)}</Text>
                              </TouchableOpacity>
                            ))}
                        </View>
                        <TextInput accessibilityLabel={t("مبلغ المزايدة")} value={amount} onChangeText={(v) => setAmount(toLatinDigits(textOf(v, 30)))} keyboardType="numeric" placeholder={String(minRequired)} placeholderTextColor={palette.textMuted} style={styles.bidInput} returnKeyType="go" onSubmitEditing={submit} />
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("أكد المزايدة")} accessibilityState={{ disabled: busy || !amount.trim(), busy }} onPress={submit} disabled={busy || !amount.trim()} style={[styles.submitBtn, (busy || !amount) && {
            opacity: 0.5
          }]}>
                            {busy ? <ActivityIndicator color={palette.onPrimary} /> : <><Gavel size={16} color={palette.onPrimary} /><Text style={styles.submitBtnText}>{t("أكد المزايدة")}</Text></>}
                        </TouchableOpacity>
                        {sortedBids.length > 0 && <View style={{
            marginTop: 6
          }}>
                                <Text style={styles.label}>{t("تاريخ المزايدات")}</Text>
                                <FlatList data={sortedBids} keyExtractor={(b, index) => idOf(field(b, "id")) || (Number.isSafeInteger(field(b, "seq")) ? `seq-${field(b, "seq")}` : `bid-${index}`)} style={{
              maxHeight: 180,
              marginTop: 6
            }} renderItem={({
              item,
              index
            }) => <View style={[styles.bidRow, index === 0 && styles.bidRowTop]}>
                                            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}><Text style={styles.bidName}>{textOf(field(plainCopyOf(item), "bidder_name"), 200) || t("مستخدم")}</Text>{!!field(plainCopyOf(item), "verified") && <BadgeCheck size={16} color={safeColors.primary} />}{index === 0 && <Text style={{
                  color: safeColors.primaryText, fontWeight: "800"
                }}>{t("(الأعلى)")}</Text>}</View>
                                            <Text style={styles.bidAmount}>{numberTextOf(majorOfMinor(field(plainCopyOf(item), "amount_minor"), minorFactor) ?? field(plainCopyOf(item), "amount"))}</Text>
                                        </View>} />
                            </View>}
                    </View>
                </View>
            </KeyboardAvoidingView>
        </Modal>;
}
const makeStyles_styles = (palette) => StyleSheet.create({
  hero: {
    borderRadius: 24,
    borderWidth: 1,
    borderColor: palette.primaryTintBg,
    overflow: "hidden",
    padding: 16,
    marginBottom: 14
  },
  heroRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12
  },
  heroIconBox: {
    width: 54,
    height: 54,
    borderRadius: 16,
    backgroundColor: palette.accent,
    alignItems: "center",
    justifyContent: "center"
  },
  heroTitle: {
    fontSize: 20,
    fontWeight: "900",
    color: palette.text
  },
  heroSub: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: 2
  },
  chipsRow: {
    flexDirection: "row",
    gap: 6,
    marginTop: 12,
    flexWrap: "wrap"
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: palette.surface,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: palette.border
  },
  chipText: {
    fontSize: 12,
    fontWeight: "700",
    color: palette.text
  },
  listHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10
  },
  listTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: palette.text
  },
  muted: {
    color: palette.textMuted,
    fontWeight: "500",
    fontSize: 12
  },
  createBtn: { minHeight: 44, justifyContent: "center",
    backgroundColor: palette.primary,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 7
  },
  createBtnText: {
    color: palette.onPrimary,
    fontSize: 12,
    fontWeight: "700"
  },
  empty: {
    backgroundColor: palette.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.border,
    padding: 30,
    alignItems: "center",
    gap: 10
  },
  emptyText: {
    color: palette.textMuted,
    fontSize: 12
  },
  card: {
    backgroundColor: palette.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.border,
    overflow: "hidden",
    marginBottom: 12
  },
  cardImgBox: {
    aspectRatio: 5 / 3,
    backgroundColor: palette.surfaceElevated,
    position: "relative"
  },
  liveBadge: {
    position: "absolute",
    top: 8,
    start: 8,
    backgroundColor: palette.notify,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 4
  },
  liveDot: {
    width: 5,
    height: 5,
    borderRadius: 999,
    backgroundColor: palette.onNotify
  },
  liveText: {
    color: palette.onNotify,
    fontSize: 12,
    fontWeight: "700"
  },
  bidsBadge: {
    position: "absolute",
    top: 8,
    end: 8,
    backgroundColor: palette.mediaOverlay,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 4
  },
  bidsText: {
    color: palette.onMedia,
    fontSize: 12,
    fontWeight: "700"
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: palette.text
  },
  cardCity: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: 2
  },
  countdown: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: 4,
    marginBottom: 6,
    textAlign: "left"
  },
  countdownEnded: {
    color: palette.danger,
    fontWeight: "800"
  },
  cardFoot: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderColor: palette.border
  },
  cardLabel: {
    fontSize: 12,
    color: palette.textMuted
  },
  cardPrice: {
    fontSize: 18,
    fontWeight: "900",
    color: palette.primaryText
  },
  cardCurrency: {
    fontSize: 12,
    color: palette.textMuted,
    fontWeight: "600"
  },
  bidBtn: { minHeight: 44, justifyContent: "center",
    backgroundColor: palette.primary,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 5
  },
  bidBtnText: {
    color: palette.onPrimary,
    fontWeight: "700",
    fontSize: 12
  },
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
    padding: 14,
    borderBottomWidth: 1,
    borderColor: palette.border,
    gap: 8
  },
  modalTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: palette.text
  },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: palette.surfaceElevated,
    alignItems: "center",
    justifyContent: "center"
  },
  topBidBox: {
    backgroundColor: palette.surfaceElevated,
    borderRadius: 18,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  modalPrice: {
    fontSize: 26,
    fontWeight: "900",
    color: palette.primaryText,
    marginTop: 2
  },
  modalBidsCount: {
    fontSize: 20,
    fontWeight: "900",
    color: palette.text
  },
  label: {
    fontSize: 12,
    fontWeight: "700",
    color: palette.text
  },
  bidInput: {
    backgroundColor: palette.surfaceElevated,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    fontWeight: "700",
    color: palette.text,
    borderWidth: 1,
    borderColor: palette.border
  },
  submitBtn: {
    backgroundColor: palette.primary,
    borderRadius: 18,
    paddingVertical: 12,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 6
  },
  submitBtnText: {
    color: palette.onPrimary,
    fontSize: 14,
    fontWeight: "700"
  },
  bidRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 10,
    marginBottom: 4,
    borderRadius: 16,
    backgroundColor: palette.surfaceElevated
  },
  bidRowTop: {
    backgroundColor: palette.primaryTintBg,
    borderWidth: 1,
    borderColor: palette.primaryTintBg
  },
  bidName: {
    fontSize: 14,
    color: palette.text
  },
  bidAmount: {
    fontSize: 14,
    fontWeight: "700",
    color: palette.text
  }
});