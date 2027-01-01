import { useEffect, useState, useRef, useCallback } from "react";
import { showFeedback } from "../feedbackStore";
import { toLatinDigits } from "../latinDigits";
import { View, Text, Image, ScrollView, StyleSheet, TouchableOpacity, Pressable, Linking, Share, FlatList, useWindowDimensions, Modal, TextInput, PanResponder, KeyboardAvoidingView, Platform } from "react-native";
import { Phone, MessageCircle, Bell, BellOff, Share2, ChevronRight, Gavel, Heart, CheckCircle2, MapPin, Reply, Trash2, Flag, MoreHorizontal, Tag, Box, CalendarClock, ShieldAlert, BadgeCheck } from "lucide-react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import api, { formatApiError } from "../api";
import { reportShareOpen } from "../routeParity";
import { firstReasonLabel } from "../recommendationReasons";
import { SITE_URL } from "../siteConfig";
import { theme, colors, font } from "../theme";
import { ErrorState, Skeleton } from "../components/ui";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { checkFavorite, setFavoriteCached } from "../listingFlags";
import { subscribeCompare, toggleCompare } from "../compareStore";
import { featuredState, fill as coinsFill } from "../earnedCoins";
import EarnedCoinsUpgradeModal from "../components/EarnedCoinsUpgradeModal";
import { thumbUrl } from "../imageUrl";
import { useThemeMode } from "../ThemeContext";
import ListingCard, { relativeTime } from "../components/ListingCard";
import ListingMap from "../components/ListingMap";
import { HideListingButtonMobile, MuteButtonMobile } from "../components/HideMuteButtonsMobile";
import AuctionPanelMobile from "../components/AuctionPanelMobile";
import PublicRepliesMobile from "../components/PublicRepliesMobile";
import TradeInPanelMobile from "../components/TradeInPanelMobile";
import ReportDialogMobile from "../components/ReportDialogMobile";
import SellerRatingsMobile from "../components/SellerRatingsMobile";
import PriceDisplay, { priceInfo, priceLabel, canOfferOrAlert } from "../components/PriceDisplay";
import { PriceDropLabelMobile, PriceDropPanelMobile } from "../components/NovelBitsMobile";
import Model3DViewerMobile from "../components/Model3DViewerMobile";
import ListingSpecsMobile, { buildSpecRows } from "../components/ListingSpecsMobile";
import ConditionBlockMobile from "../components/ConditionBlockMobile";
import PriceHistoryPanelMobile from "../components/PriceHistoryPanelMobile";
import DecisionNumbersMobile from "../components/DecisionNumbersMobile";
import { CardStatsLineMobile, GiveawayBadgeMobile } from "../components/CardStatsMobile";
import { MeetupChecklistMobile } from "./FreeGrowthScreens";
import ValuationPanelMobile from "../components/ValuationPanelMobile";
import { SellerResponseTimeLineMobile } from "../components/SellerResponseTimeMobile";
import { ConfirmedAvailableBadgeMobile } from "../components/SellerOpsBitsMobile";
import {
  AdjacentDetailBlocksMobile, AuctionRoomPanelMobile,
  BundleActionMobile, DealConfirmActionMobile, RentalActionMobile,
  ReserveActionMobile,
} from "../components/AdjacentBitsMobile";
import {
  OfferToInterestedActionMobile, PossessionActionMobile,
  TrustDetailBlocksMobile,
} from "../components/TrustSweepBitsMobile";
import { isReserved, modeOf } from "../adjacent";
import {
  DisclosureBlockMobile, IdentifiersBlockMobile,
  PricePercentileBadgeMobile, ViewingProposeModal, TrustMeaningMobile,
} from "../components/TrustBitsMobile";
import { buildQuickFacts, formatQuickFactValue, resolveDetailCategoryKey, DETAIL_QUICK_FACT_LIMIT } from "../listingDetailFacts";
import { CarFileTrustBlockMobile } from "./MyCarsScreen";
import { JobDetailSectionsMobile, ApplyModalMobile, isJobListing, isSeekerListing } from "../components/JobSectionsMobile";
import { trackEvent } from "../analytics";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { guestGate, createPendingAction, PENDING_ACTION_KEY } from "../guestGate";
import SafetyNoticeMobile from "../components/SafetyNoticeMobile";
import { DemoListingBadgeMobile } from "../components/DemoListingBadgeMobile";
import { isDemoListing } from "../demoListing";
// --- watch-0457 hardening helpers (correct-data behaviour preserved) ---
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
const langOf = (v) => (["ar","en","fr","tr","hi","ur","bn","auto"].includes(v) ? v : "ar"); // language whitelist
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
const insetsOf = (v) => { const r = recOf(v); return {
  top: clampOf(r.top, 0, 200), bottom: clampOf(r.bottom, 0, 200),
  left: clampOf(r.left, 0, 200), right: clampOf(r.right, 0, 200) }; };
const safeParse = (v, fallback) => { // corrupt storage: fallback, never throw
  try { const r = JSON.parse(textOf(v, 2000000) || "null"); return r ?? fallback; }
  catch { return fallback; }
};
const detailOf = (e) => { try { return formatApiError(e); } catch (_) { return ""; } }; // S10: translated, never raw English detail
const detailRecOf = (e) => recOf(recOf(recOf(recOf(e).response).data).detail);
const statusOf = (e) => countOf(recOf(recOf(e).response).status);
const urlOf = (v) => { // scheme whitelist: unknown never opened raw
  const u = textOf(v, 2048).trim();
  return /^(https?:\/\/|tel:|mailto:)/i.test(u) ? u : "";
};
const safeOpen = (linking, v) => {
  const u = urlOf(v); if (!u) return Promise.resolve(false);
  try { return Promise.resolve(linking?.openURL?.(u)).then(() => true).catch(() => false); }
  catch { return Promise.resolve(false); }
};
// double-tap guard: same action key inside the window is dropped
const lastTapAt = new Map();
const tapGuard = (key, ms = 600) => {
  const now = Date.now();
  if (now - (lastTapAt.get(key) || 0) < ms) return false;
  lastTapAt.set(key, now); return true;
};
let lastNavAt = 0; let lastNavKey = "";
const goNav = (navigation, route, params) => { // route whitelist + double-tap nav guard
  if (!NAV_ROUTES.includes(route)) return;
  const now = Date.now(); const k = route + JSON.stringify(recOf(params));
  if (k === lastNavKey && now - lastNavAt < 600) return;
  lastNavKey = k; lastNavAt = now;
  try { navigation?.navigate?.(route, params); } catch {}
};

const NAV_ROUTES = ["Main", "Login", "Chat", "Post", "StaticPage", "SellerProfile", "Viewings", "Coins", "Compare", "ListingDetail"];
const safeRadius = { sm: 6, md: 10, lg: 14, xl: 20, full: 999, ...recOf(recOf(theme).radius) };

export default function ListingDetailScreen({
  route,
  navigation
}) {
  const i18n = recOf(useI18n()); const t = tOf(i18n.t); const lang = langOf(i18n.lang);
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const styles = makeStyles(palette);
  const id = idOf(recOf(recOf(route).params).id); // missing-id: no action
  // Shared-link landing parity with web ?share=: count the open
  // once per mount (server dedupes per visitor too).
  const shareParam = idOf(recOf(recOf(route).params).share);
  useEffect(() => { if (shareParam) reportShareOpen(api, shareParam); },
    [shareParam]);
  const user = recOf(useAuth()).user || null;
  const insets = insetsOf(useSafeAreaInsets());

  // Tell the parent tab navigator to hide the floating tab bar so it never
  // overlaps the sticky bottom CTA on this screen. Restored on blur.
  const _hideTabBarOnFocus = useCallback(() => {
    const parent = navigation.getParent?.();
    const grandparent = parent?.getParent?.();
    parent?.setOptions?.({ tabBarStyle: { display: "none" } });
    grandparent?.setOptions?.({ tabBarStyle: { display: "none" } });
    return () => {
      parent?.setOptions?.({ tabBarStyle: undefined });
      grandparent?.setOptions?.({ tabBarStyle: undefined });
    };
  }, [navigation]);
  useFocusEffect(_hideTabBarOnFocus);

  const [listing, setListing] = useState(null);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [similar, setSimilar] = useState([]);
  const [compareIds, setCompareIds] = useState([]);
  useEffect(() => subscribeCompare(setCompareIds), []);
  const [neighbors, setNeighbors] = useState(null);
  const [badge, setBadge] = useState(null);
  const [activeImg, setActiveImg] = useState(0);
  const [zoomImg, setZoomImg] = useState(null);
  const [show3D, setShow3D] = useState(false);
  const [following, setFollowing] = useState(false);
  const [watching, setWatching] = useState(false);
  const [priceAlertOpen, setPriceAlertOpen] = useState(false);
  const [showApply, setShowApply] = useState(false);
  const [priceAlertVal, setPriceAlertVal] = useState("");
  const [fav, setFav] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [numberShown, setNumberShown] = useState(false);
  // Seller number obtained ONLY from the authenticated, audited
  // reveal-contact endpoint -- never from the detail payload.
  const [revealedPhone, setRevealedPhone] = useState("");
  const [revealBusy, setRevealBusy] = useState(false);
  const [offerOpen, setOfferOpen] = useState(false);
  const [showViewing, setShowViewing] = useState(false);
  const [offerVal, setOfferVal] = useState("");
  const [offerMessage, setOfferMessage] = useState("");
  const [offerBusy, setOfferBusy] = useState(false);
  const [comments, setComments] = useState([]);
  const [commentsTotal, setCommentsTotal] = useState(null);
  const [commentsBusy, setCommentsBusy] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [commentClientId, setCommentClientId] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [replyTo, setReplyTo] = useState(null);
  const [commentError, setCommentError] = useState("");
  const [reportDialog, setReportDialog] = useState(null);
  const [categories, setCategories] = useState([]);
  const [sellerResponseTime, setSellerResponseTime] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const loadedIdRef = useRef(null);
  const [reloadKey, setReloadKey] = useState(0);
  const carouselRef = useRef(null);
  const scrollRef = useRef(null);
  const auctionPanelY = useRef(0);
  const viewedListingId = useRef(null);
  const [commentsY, setCommentsY] = useState(null);
  const [questionsY, setQuestionsY] = useState(null);
  const SCREEN_W = clampOf(recOf(useWindowDimensions()).width, 0, 10000);
  // Post-738 parity (web #737): navigate("ListingDetail", {id})
  // from a similar card reuses THIS screen instance with new
  // params, so per-listing state leaked across listings -- a
  // comment/offer/report draft typed on listing A sat ready to
  // post on listing B, and A's fav/follow/phone state showed on B.
  // Reset everything listing-scoped when the id actually changes
  // (not on language change or resume-after-login, same id).
  useEffect(() => {
    if (loadedIdRef.current === id) return;
    const first = loadedIdRef.current === null;
    loadedIdRef.current = id;
    setRevealedPhone(""); setNumberShown(false); setRevealBusy(false);
    if (first) return;
    setListing(null); setSimilar([]); setNeighbors(null); setBadge(null);
    setActiveImg(0); setZoomImg(null); setShow3D(false);
    setFollowing(false); setWatching(false); setFav(false);
    setPriceAlertOpen(false); setPriceAlertVal("");
    setShowApply(false); setMoreOpen(false);
    setOfferOpen(false); setOfferVal(""); setOfferMessage("");
    setShowViewing(false); setShowUpgrade(false);
    setComments([]); setCommentsTotal(null); setCommentText("");
    setCommentClientId(""); setReplyTo(null); setCommentError("");
    setReportDialog(null); setSellerResponseTime(null);
    setLoadError(false); setNotFound(false);
    setCommentsY(null); setQuestionsY(null);
    try { scrollRef.current?.scrollTo({ y: 0, animated: false }); } catch (_) {}
  }, [id]);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        // The primary listing renders as soon as it arrives. Similar
        // listings and the price badge are auxiliary panels: awaiting
        // them in one Promise.all kept the whole detail screen (and its
        // back button) behind the slowest auxiliary request, up to the
        // 20-second API timeout per leg.
        const l = await api.get(`/listings/${encId(id)}`, { params: { lang } });
        if (!alive) return;
        setLoadError(false); setNotFound(false);
        setListing(recOf(l.data));
        // Language changes reload only the localized copy; they are not new
        // listing views and must not inflate analytics or view counters.
        const firstLocalizedLoad = viewedListingId.current !== l.data.id;
        if (firstLocalizedLoad) {
          viewedListingId.current = l.data.id;
          trackEvent("listing_view", { listing_id: l.data.id, category: l.data.category, country_code: l.data.country_code });
        }
        api.get(`/listings/${encId(id)}/similar`, { params: { country_code: l.data.country_code } }).then(({ data }) => { if (alive) setSimilar(rowsOf(Array.isArray(data) ? data : recOf(data).items)); }).catch(() => { if (alive) setSimilar([]); });
        api.get(`/ai/price-badge/${encId(id)}`).then(({ data }) => { if (alive) setBadge(recOf(data)); }).catch(() => { if (alive) setBadge(null); });
        api.get(`/listings/${encId(id)}/comments`, { params: { limit: 50, offset: 0 } }).then(({ data }) => { if (!alive) return; setComments(rowsOf(Array.isArray(data) ? data : recOf(data).items)); setCommentsTotal(Number.isInteger(recOf(data).total) ? recOf(data).total : null); }).catch(() => { if (alive) setCommentError(t("تعذر تحميل التعليقات")); });
        // Fire-and-forget only on the first load; switching language must not
        // generate an additional recent-view event.
        if (firstLocalizedLoad) api.post(`/listings/${encId(id)}/view`).catch(() => {});
      } catch (e) {
        if (!alive) return;
        // Stay on screen with a retry instead of alert-and-goBack: the
        // user keeps context and can retry or leave via the back button.
        // A 404 (deleted listing, e.g. from a notification) is not a
        // transient failure: say so instead of offering endless retry.
        if (e?.response?.status === 404) setNotFound(true);
        setLoadError(true);
      }
    })();
    return () => { alive = false; };
  }, [id, lang, reloadKey]);

  useEffect(() => {
    if (!listing?.id) return;
    let active = true;
    // Taxonomy definition localized + dialect-scoped to the listing's
    // own country, for the spec table (1H).
    api.get("/meta/categories", { params: { lang, country_code: listing.country_code } })
      .then(({ data }) => { if (active) setCategories(rowsOf(data, "key")); })
      .catch(() => { if (active) setCategories([]); });
    api.get(`/listings/${encId(listing.id)}/neighbors`, { params: { country_code: listing.country_code } })
      .then(({ data }) => { if (active) setNeighbors(recOf(data)); })
      .catch(() => { if (active) setNeighbors(null); });
    return () => { active = false; };
  }, [listing?.id, listing?.country_code, lang]);



  useEffect(() => {
    if (recOf(recOf(route).params)?.focus !== "questions" || questionsY == null || !listing) return;
    const timer = setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, questionsY - 24), animated: true }), 120);
    return () => clearTimeout(timer);
  }, [recOf(recOf(route).params)?.focus, questionsY, listing]);

  useEffect(() => {
    if (recOf(recOf(route).params)?.focus !== "comments" || commentsY == null || !listing) return;
    const timer = setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, commentsY - 24), animated: true }), 120);
    return () => clearTimeout(timer);
  }, [recOf(recOf(route).params)?.focus, commentsY, listing]);

  // Load follow + watch status once we know who the seller is.
  useEffect(() => {
    if (!user || !listing?.seller?.id) return;
    const sellerId = listing.seller.id;
    api.get(`/sellers/${encId(sellerId)}/follow-status`).then(({
      data
    }) => setFollowing(!!data?.following)).catch(() => {});
    api.get("/price-alerts").then(({
      data
    }) => {
      setWatching((Array.isArray(data) ? data : []).some(w => w.listing_id === id));
    }).catch(() => {});
  }, [user, listing?.seller?.id, id]);
  useEffect(() => {
    if (!user || !listing?.id) return;
    // Shared batched/cached check (listingFlags): opening detail
    // right after the card checked costs no extra request, and
    // the toggle below keeps the card cache in sync.
    checkFavorite(user.id, listing.id).then((value) => setFav(value));
  }, [user, listing?.id]);

  // Seller response time (batch 2): median first-reply bucket from
  // real chat history; null bucket below the sample gate hides.
  useEffect(() => {
    const sellerId = listing?.seller?.id || listing?.user_id;
    if (!sellerId) return undefined;
    let active = true;
    api.get(`/sellers/${encId(sellerId)}/response-time`)
      .then(({ data }) => { if (active) setSellerResponseTime(data); })
      .catch(() => { if (active) setSellerResponseTime(null); });
    return () => { active = false; };
  }, [listing?.seller?.id, listing?.user_id]);
  // Hooks must run before any conditional return: this useRef used to sit
  // below the `if (!listing)` return (near the main render), so the
  // render that received the listing called one more hook than the
  // loading render and React threw "Rendered more hooks than during the
  // previous render", replacing the whole app with the root
  // ErrorBoundary — listing-back-btn never appeared (flows 03/29/31/
  // 33/34). The responder is created once, so it reads neighbours via a
  // ref; closing over the state directly froze the first-render null
  // and swipe navigation could never fire.
  const neighborsRef = useRef(null);
  neighborsRef.current = neighbors;
  const listingSwipeResponder = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 24 && Math.abs(g.dx) > Math.abs(g.dy) * 1.35,
    onPanResponderRelease: (_, g) => {
      const nb = neighborsRef.current;
      if (Math.abs(g.dx) < 72 || !nb) return;
      const target = g.dx < 0 ? nb.next : nb.previous;
      if (target?.id) navigation.replace("ListingDetail", { id: target.slug || target.id, from: "swipe" });
    },
  })).current;
  // Resume-after-login (S10), hooks BEFORE the `if (!listing)`
  // returns (S27: they sat below them, so the loading->loaded
  // render changed hook count). revealNumber/openChat are defined
  // below the guard (they dereference listing), so the effect
  // calls them through resumeActionRef, assigned each loaded render: the guest's exact action replays once
  // — reveal shows the number, comment scrolls to the composer,
  // contact opens the seller chat. Guarded by a ref so a re-render
  // or focus change never replays it.
  const resumeDoneRef = useRef("");
  const resumeActionRef = useRef(null);
  const [resumeIntent, setResumeIntent] = useState("");
  useEffect(() => {
    const resume = recOf(recOf(route).params)?.resume;
    if (!user || !listing || typeof resume !== "string") return;
    const key = `${listing.id}:${resume}`;
    if (resumeDoneRef.current === key) return;
    if (resume === "reveal_number") {
      resumeDoneRef.current = key;
      resumeActionRef.current?.revealNumber?.();
    } else if (resume === "comment") {
      if (commentsY == null) return;
      resumeDoneRef.current = key;
      const timer = setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, commentsY - 24), animated: true }), 150);
      return () => clearTimeout(timer);
    } else if (resume === "contact") {
      resumeDoneRef.current = key;
      resumeActionRef.current?.openChat?.();
    } else if (["reserve", "bundle", "rental", "deal_confirm"].includes(resume)) {
      resumeDoneRef.current = key;
      setResumeIntent(resume);
    } else if (["offer", "report", "favorite", "follow",
      "viewing", "watch", "bid", "apply"].includes(resume)) {
      resumeDoneRef.current = key;
      resumeActionRef.current?.[resume]?.();
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, listing?.id, commentsY, recOf(recOf(route).params)?.resume]);

  // Back button renders in loading/error states too: a slow or failed
  // load must never trap the user on a screen with no way out.
  const backButton = <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("العودة")}
    onPress={() => navigation.canGoBack() ? navigation.goBack() : goNav(navigation, "Main")}
    style={[styles.backBtn, { top: 10 }]}
    testID="listing-back-btn"
    hitSlop={8}
    activeOpacity={0.85}
  >
    <ChevronRight size={24} color={palette.onMedia} strokeWidth={2.6} />
  </TouchableOpacity>;
  if (!listing && loadError) return <View style={{ flex: 1, backgroundColor: palette.bg, justifyContent: "center" }} testID="listing-detail-error">{backButton}<ErrorState title={notFound ? t("الإعلان غير موجود") : t("تعذر تحميل الإعلان")} retryLabel={t("إعادة المحاولة")} testID="listing-detail-retry" onRetry={() => { setLoadError(false); setNotFound(false); setReloadKey(k => k + 1); }} /></View>;
  if (!listing) return <View style={{ flex: 1, backgroundColor: palette.bg }} testID="listing-detail-loading-skeleton">{backButton}<View testID="listing-detail-loading"><Skeleton variant="card" /><View style={{ paddingHorizontal: 14, gap: 10 }}><Skeleton variant="text" lines={3} /><Skeleton variant="list" lines={2} /></View></View></View>;
  const isOwner = user && user.id === listing.user_id;
  // Sample listing (is_demo=1): labeled sample, never for sale —
  // phone/offer/bid stay visible but disabled with explicit text
  // and their handlers refuse before any network/nav. Messaging
  // the sample account stays allowed (owner decision 2027-01-01).
  const isDemo = isDemoListing(listing);

  // Phase 2 safety: ensure phone_full is a dial-coded international number
  // even for legacy DB rows that still have e.g. "SA501234567" instead of
  // "+966501234567". This guarantees tel: + wa.me links never include "SA".
  const _DIAL = {
    SA: "+966", AE: "+971", KW: "+965", QA: "+974", BH: "+973", OM: "+968",
    EG: "+20", JO: "+962", LB: "+961", IQ: "+964", SY: "+963", YE: "+967",
    PS: "+970", MA: "+212", DZ: "+213", TN: "+216", LY: "+218", SD: "+249",
    TR: "+90", PK: "+92", IN: "+91", BD: "+880", ID: "+62", MY: "+60",
    US: "+1", GB: "+44", FR: "+33",
  };
  const _payloadPhone = listing.show_phone !== false
    ? (listing.contact_phone || listing.seller?.phone_full || "") : "";
  const _normalizedPhone = (() => {
    // Non-owner: payload number (if a legacy API still sends one) is
    // existence-only and is discarded; only the reveal response (or
    // the owner's own number) may be dialled/shown.
    const raw = (revealedPhone || (isOwner ? _payloadPhone : "") || "").trim();
    if (!raw) return "";
    if (raw.startsWith("+")) return raw;
    // Strip leading ISO code if present (e.g. "SA501234567" → "501234567")
    const m = raw.match(/^([A-Z]{2})(.+)$/);
    if (m && _DIAL[m[1]]) return `${_DIAL[m[1]]}${m[2].replace(/^0+/, "")}`;
    // Bare digits → assume seller's country.
    const cc = (listing.seller?.country_code || listing.country_code || "SA").toUpperCase();
    return `${_DIAL[cc] || "+966"}${raw.replace(/^0+/, "")}`;
  })();
  const shareAd = async () => {
    try {
      // S17 canonical share URL: /{cc}/listings/{slug} from the
      // server share-pack (country + slug). A bare /listing/ link
      // resolves country by IP and 404s abroad.
      const shareCc = String(listing.country_code || "").toLowerCase();
      let url = shareCc && listing.id
        ? `${SITE_URL}/${shareCc}/listing/${listing.id}`
        : `${SITE_URL}/listing/${listing.id}`;
      try {
        const { data } = await api.get(`/listings/${encId(id)}/share-pack`, { params: listing.country_code ? { country_code: listing.country_code } : {} });
        const packUrl = recOf(data).canonical_url || recOf(data).url;
        if (typeof packUrl === "string" && packUrl.startsWith(SITE_URL)) url = packUrl;
      } catch (_) {}
      try {
        const client_share_id = globalThis.crypto?.randomUUID?.() || `share_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const { data } = await api.post(`/listings/${encId(id)}/shares`, { client_share_id, channel: "native" });
        const shared = recOf(data).canonical_url || recOf(data).url;
        if (typeof shared === "string" && shared.startsWith(SITE_URL) && /\/[a-z]{2}\/listing\//.test(shared)) url = shared;
      } catch (_) {}
      await Share.share({
        title: listing.title,
        message: `${isDemo ? `${t("عيّنة للعرض — ليست للبيع")}\n` : ""}${listing.title}\n${priceLabel(listing, t)}\n${url}`,
        url
      });
    } catch (_) {}
  };
  const toggleFav = async () => {
    if (!tapGuard("listing-fav")) return; // double-tap guard
    if (!user) {
      const pending = createPendingAction("favorite", { listingId: id, sellerId: listing?.seller?.id });
      if (pending) AsyncStorage.setItem(PENDING_ACTION_KEY, JSON.stringify(pending)).catch(() => {});
      goNav(navigation, "Login", { returnTo: "ListingDetail", returnParams: { id, resume: "favorite" } });
      return;
    }
    const previous = fav;
    setFav(!previous);
    try {
      const { data } = await api.post(`/favorites/${encId(listing.id)}/toggle`);
      const now = recOf(data).favorited === true;
      setFav(now);
      setFavoriteCached(user.id, listing.id, now);
    } catch (_) { setFav(previous); }
  };
  const refreshComments = async () => {
    try { const { data } = await api.get(`/listings/${encId(id)}/comments`, { params: { limit: 50, offset: 0 } }); setComments(rowsOf(Array.isArray(data) ? data : recOf(data).items)); setCommentsTotal(Number.isInteger(recOf(data).total) ? recOf(data).total : null); setCommentError(""); }
    catch (e) { setCommentError(detailOf(e) || t("تعذر تحميل التعليقات")); }
  };
  // S17 pagination: every comment stays reachable via limit/offset
  // + server total; nothing is cut at the first page.
  const loadMoreComments = async () => {
    if (commentsBusy) return;
    setCommentsBusy(true);
    try {
      const { data } = await api.get(`/listings/${encId(id)}/comments`, { params: { limit: 50, offset: comments.length } });
      const page = rowsOf(Array.isArray(data) ? data : recOf(data).items);
      setComments(items => {
        const seen = new Set(rowsOf(items).map(c => c.id));
        return [...rowsOf(items), ...page.filter(c => !seen.has(c.id))];
      });
      if (Number.isInteger(recOf(data).total)) setCommentsTotal(recOf(data).total);
    } catch (e) { setCommentError(detailOf(e) || t("تعذر تحميل التعليقات")); }
    finally { setCommentsBusy(false); }
  };
  const submitComment = async () => {
    if (commentBusy || !tapGuard("listing-comment")) return; // double-tap guard
    if (!user) {
      const pending = createPendingAction("comment", { listingId: id, sellerId: listing?.seller?.id });
      if (pending) AsyncStorage.setItem(PENDING_ACTION_KEY, JSON.stringify(pending)).catch(() => {});
      goNav(navigation, "Login", { returnTo: "ListingDetail", returnParams: { id, resume: "comment" } });
      return;
    }
    const text = commentText.trim();
    if (!text) return;
    setCommentBusy(true); setCommentError("");
    const client_comment_id = commentClientId || globalThis.crypto?.randomUUID?.() || `mobile-comment-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    if (!commentClientId) setCommentClientId(client_comment_id);
    try {
      const { data } = await api.post(`/listings/${encId(id)}/comments`, { text, parent_id: replyTo?.id || null, client_comment_id });
      setComments(items => [data, ...items.filter(item => item.id !== data.id)]);
      setCommentsTotal(n => (Number.isInteger(n) ? n + 1 : n));
      setCommentText(""); setCommentClientId(""); setReplyTo(null);
    } catch (e) {
      // A timeout may occur after Mongo accepted the request. Reconcile by the
      // stable client key before surfacing a false failure to the author.
      try {
        const { data } = await api.get(`/listings/${encId(id)}/comments`, { params: { limit: 50, offset: 0 } });
        const items = Array.isArray(data) ? data : (data?.items || []);
        if (Number.isInteger(recOf(data).total)) setCommentsTotal(recOf(data).total);
        const accepted = items.find(item => item?.client_comment_id === client_comment_id);
        if (accepted) {
          setComments(items);
          setCommentText(""); setCommentClientId(""); setReplyTo(null);
          return;
        }
      } catch (_) {}
      setCommentError(detailOf(e) || t("تعذر نشر التعليق"));
    } finally { setCommentBusy(false); }
  };
  const deleteComment = comment => showFeedback(t("حذف التعليق"), t("هل تريد حذف تعليقك؟"), [{ text: t("إلغاء"), style: "cancel" }, { text: t("حذف"), style: "destructive", onPress: async () => { try { await api.delete(`/listing-comments/${encId(comment.id)}`); await refreshComments(); } catch (e) { setCommentError(detailOf(e) || t("تعذر حذف التعليق")); } } }]);
  const reportComment = comment => setReportDialog({ kind: "comment", id: comment.id, preview: comment.text || "" });
  const submitReport = async (reason, details) => {
    const target = reportDialog;
    if (!target) throw new Error("report_target_missing");
    try {
      if (target.kind === "comment") {
        await api.post(`/listing-comments/${encId(target.id)}/report`, { reason, details });
      } else {
        await api.post("/reports", {
          target_type: "listing", target_id: id, reason, details,
        });
      }
      showFeedback(t("تم"), t("تم استلام بلاغك"));
    } catch (e) {
      if (target.kind === "comment") setCommentError(detailOf(e) || t("تعذر إرسال البلاغ"));
      showFeedback(t("خطأ"), t("تعذر إرسال البلاغ"));
      throw e;
    }
  };
  const republish = async () => {
    try {
      const {
        data
      } = await api.post(`/listings/${encId(id)}/republish`);
      showFeedback(t("تم"), textOf(recOf(data).message, 500) || t("تم التجديد"));
    } catch (e) {
      showFeedback(t("خطأ"), detailOf(e) || t("تعذر التجديد"));
    }
  };
  const markSold = () => {
    showFeedback(t("تأكيد"), t("هل تم بيع المنتج؟"), [{
      text: t("إلغاء"),
      style: "cancel"
    }, {
      text: t("نعم، تم البيع"),
      onPress: async () => {
        try {
          await api.post(`/listings/${encId(id)}/mark-sold`);
          showFeedback(t("تم"), t("شكراً لك! نتمنى لك بيعاً موفقاً دائماً"));
          navigation.goBack();
        } catch (e) {
          showFeedback(t("خطأ"), t("تعذر التحديث"));
        }
      }
    }]);
  };
  const togglePauseResume = async () => {
    try {
      const url = listing.status === "paused" ? `/listings/${encId(id)}/resume` : `/listings/${encId(id)}/pause`;
      await api.post(url);
      setListing(l => ({
        ...l,
        status: l.status === "paused" ? "active" : "paused"
      }));
    } catch (e) {
      showFeedback(t("خطأ"), detailOf(e) || t("تعذر التحديث"));
    }
  };
  const toggleFollowSeller = async () => {
    if (!user) {
      const pending = createPendingAction("follow", { listingId: id, sellerId: listing?.seller?.id });
      if (pending) AsyncStorage.setItem(PENDING_ACTION_KEY, JSON.stringify(pending)).catch(() => {});
      goNav(navigation, "Login", { returnTo: "ListingDetail", returnParams: { id, resume: "follow" } });
      return;
    }
    const sellerId = listing?.seller?.id;
    if (!sellerId) return;
    try {
      const {
        data
      } = await api.post(`/sellers/${encId(sellerId)}/follow`);
      setFollowing(!!data?.following);
    } catch (e) {
      showFeedback(t("خطأ"), detailOf(e) || t("تعذر التحديث"));
    }
  };
  const submitOffer = async () => {
    if (isDemo) { setOfferOpen(false); return; } // sample: no offers, ever
    if (offerBusy || !tapGuard("listing-offer")) return; // double-tap guard
    const amount = moneyOf(offerVal) ?? 0;
    if (!amount || amount <= 0) {
      showFeedback(t("خطأ"), t("أدخل سعراً صحيحاً"));
      return;
    }
    // S18 amount warnings: above asking / far below asking needs an
    // explicit confirm; the server enforces the same rule.
    const asking = moneyOf(listing?.price) ?? 0;
    const confirmFlags = {};
    const warning = asking > 0 && amount > asking
      ? "above" : asking > 0 && amount * 4 < asking ? "below" : "";
    if (warning) {
      const confirmed = await new Promise((resolve) => {
        showFeedback(t("قدم عرض سعر"),
          warning === "above"
            ? t("عرضك أعلى من سعر الطلب. هل تريد إرساله رغم ذلك؟")
            : t("عرضك أقل بكثير من سعر الطلب وقد يرفضه البائع. هل تريد إرساله؟"),
          [{ text: t("إلغاء"), style: "cancel", onPress: () => resolve(false) },
           { text: t("إرسال العرض"), onPress: () => resolve(true) }],
          { cancelable: true, onDismiss: () => resolve(false) });
      });
      if (!confirmed) return;
      if (warning === "above") confirmFlags.confirm_above_asking = true;
      else confirmFlags.confirm_far_below_asking = true;
    }
    setOfferBusy(true);
    try {
      await api.post(`/listings/${encId(id)}/offers`, {
        amount,
        message: String(offerMessage || "").slice(0, 1000),
        client_offer_id: `mobile-offer-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        ...confirmFlags,
      });
      setOfferOpen(false);
      setOfferVal("");
      setOfferMessage("");
      showFeedback(t("تم"), t("تم إرسال عرضك للبائع بنجاح"));
    } catch (e) {
      showFeedback(t("خطأ"), detailOf(e) || t("تعذر إرسال العرض"));
    } finally { setOfferBusy(false); }
  };
  const submitWatchPrice = async () => {
    const target = moneyOf(priceAlertVal) ?? 0;
    if (!target || target <= 0) {
      showFeedback(t("خطأ"), t("أدخل سعراً صحيحاً"));
      return;
    }
    try {
      await api.post(`/price-alerts/${encId(id)}`, {
        target_price: target
      });
      setWatching(true);
      setPriceAlertOpen(false);
      setPriceAlertVal("");
      showFeedback(t("تم"), t("تم تفعيل التنبيه"));
    } catch (e) {
      showFeedback(t("خطأ"), detailOf(e) || t("تعذر التفعيل"));
    }
  };
  const removeWatch = async () => {
    try {
      await api.delete(`/price-alerts/${encId(id)}`);
      setWatching(false);
      showFeedback(t("تم"), t("تم إلغاء التنبيه"));
    } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الطلب.")); }
  };
  const openInMaps = () => {
    if (!listing.lat || !listing.lng) {
      showFeedback(t("غير متاح"), t("لا توجد إحداثيات لهذا الإعلان"));
      return;
    }
    safeOpen(Linking, `https://www.google.com/maps/dir/?api=1&destination=${listing.lat},${listing.lng}`).catch(() => {});
  };
  const isAuction = listing && (listing.listing_format === "auction" || listing.category === "auctions" || !!listing.auction_meta || !!listing.is_auction || !!listing.custom_fields?.is_auction);
  const cf = listing.custom_fields || {};
  const info = priceInfo(listing);
  const place = [listing.city, listing.district].filter(Boolean).join(" - ");
  const publishedRel = relativeTime(listing.created_at, lang);
  const expiresRaw = listing.expires_at || cf.end_date || null;
  const expiresDate = expiresRaw && !Number.isNaN(new Date(expiresRaw).getTime())
    ? new Date(expiresRaw).toLocaleDateString() : null;
  const catDef = categories.find(c => c.key === resolveDetailCategoryKey(listing.category));
  const typeBadge = listing.category === "jobs"
    ? (cf.post_type === "seeker" ? t("باحث عن عمل") : t("عرض وظيفة"))
    : listing.category === "services"
    ? (cf.post_type === "request" ? t("طلب خدمة") : t("تقديم خدمة"))
    : isAuction ? t("مزاد")
    : info.kind === "free" ? t("مجاني")
    : cf.deal_type === "rent" ? t("للإيجار")
    : cf.deal_type === "sale" ? t("للبيع")
    : (catDef?.name || catDef?.name_ar || "");
  // Quick facts: richer per-type strip (curated keys + primary fill,
  // cap 8) from the shared detail-template builder — same selection
  // as web; missing values hidden, never placeholder-filled.
  const specRows = buildSpecRows(catDef, listing.subcategory, cf, lang);
  const quickFacts = (() => {
    const hasCityRow = specRows.some(r => r.key === "city");
    const facts = buildQuickFacts(listing.category, specRows,
      listing.city && !hasCityRow
        ? DETAIL_QUICK_FACT_LIMIT - 1 : DETAIL_QUICK_FACT_LIMIT);
    if (listing.city && !facts.some(f => f.key === "city")) {
      facts.push({ key: "city", label: t("المدينة"), value: listing.district ? `${listing.city} - ${listing.district}` : listing.city });
    }
    return facts;
  })();
  const sellerHeading = isSeekerListing(listing)
    ? t("معلومات الباحث عن عمل")
    : isJobListing(listing) ? t("معلومات جهة التوظيف") : t("معلومات البائع");
  const showPhone = !isDemo && listing.show_phone !== false && !isOwner && (
    listing.seller?.has_phone === true
    || listing.seller?.phone_reveal_available === true
    || !!_payloadPhone || !!revealedPhone);
  // Guest gate (plan phase 1): publish/contact/comment/reveal need
  // an account; stash the pending action so login resumes here
  // instead of dropping the intent (guestGate.js, #397).
  const gateGuest = (action, extra = {}) => {
    const amount = typeof extra?.amount === "string"
      && /^\d{1,13}(\.\d{1,2})?$/.test(extra.amount) ? extra.amount : "";
    const context = { listingId: listing?.id || id, sellerId: listing?.seller?.id,
      ...(amount ? { amount } : {}) };
    const gate = guestGate(action, user, context);
    if (!gate.requiresAuth) return false;
    const pending = createPendingAction(action, context);
    if (pending) AsyncStorage.setItem(PENDING_ACTION_KEY, JSON.stringify(pending)).catch(() => {});
    goNav(navigation, "Login", {
      returnTo: "ListingDetail",
      returnParams: { id, resume: action, ...(amount ? { amount } : {}) },
    });
    return true;
  };
  const revealNumber = async () => {
    if (isDemo) return ""; // sample: no phone to reveal
    if (gateGuest("reveal_number")) return "";
    if (_normalizedPhone) { setNumberShown(true); return _normalizedPhone; }
    if (revealBusy) return "";
    setRevealBusy(true);
    try {
      const { data } = await api.post(
        `/listings/${encId(listing.id)}/reveal-contact`, null,
        { params: { country_code: listing.country_code } });
      const num = typeof data?.phone === "string" ? data.phone : "";
      if (!num) throw new Error("contact_unavailable");
      setRevealedPhone(num);
      setNumberShown(true);
      return num;
    } catch (e) {
      showFeedback(t("خطأ"), detailOf(e) || t("تعذر التحديث"));
      return "";
    } finally { setRevealBusy(false); }
  };
  const _dialable = (num) => {
    const raw = String(num || "").trim();
    if (raw.startsWith("+")) return raw;
    const m = raw.match(/^([A-Z]{2})(.+)$/);
    if (m && _DIAL[m[1]]) return `${_DIAL[m[1]]}${m[2].replace(/^0+/, "")}`;
    const cc = (listing.seller?.country_code || listing.country_code || "SA").toUpperCase();
    return `${_DIAL[cc] || "+966"}${raw.replace(/^0+/, "")}`;
  };
  const call = async () => {
    const num = await revealNumber();
    if (num) safeOpen(Linking, `tel:${_dialable(num)}`).catch(() => {});
  };
  const wa = async () => {
    const num = await revealNumber();
    if (num) safeOpen(Linking, `https://wa.me/${_dialable(num).replace("+", "")}?text=${encodeURIComponent(`${t("مرحباً بخصوص:")} ${listing.title}`)}`).catch(() => {});
  };
  const openChat = () => {
    if (gateGuest("contact")) return;
    trackEvent("chat_started", { listing_id: listing.id, category: listing.category, country_code: listing.country_code });
    goNav(navigation, "Chat", {
      to: listing.seller.id, listing_id: listing.id, seller_id: listing.seller.id,
      seller_name: listing.seller.name, listing,
    });
  };
  const reportListing = () => setReportDialog({ kind: "listing" });
  resumeActionRef.current = { revealNumber, openChat,
    offer: () => { if (!isDemo) setOfferOpen(true); },
    report: () => reportListing(),
    // Guest intents that used to land back on the listing with no
    // replay: reopen the exact control the guest tapped. Watch
    // resumes into the price-alert sheet with the guest's target
    // prefilled (never silently created): they confirm it.
    watch: () => {
      if (watching) return;
      const saved = recOf(recOf(route).params)?.amount;
      setPriceAlertVal(typeof saved === "string" && /^\d{1,13}(\.\d{1,2})?$/.test(saved)
        ? saved : String(Math.round((listing.price || 0) * 0.9)));
      setPriceAlertOpen(true);
    },
    bid: () => {
      const scroll = () => scrollRef.current?.scrollTo(
        { y: Math.max(0, auctionPanelY.current - 16), animated: true });
      scroll();
      // Panel layout may land after the resume effect; retry once.
      setTimeout(scroll, 350);
    },
    apply: () => { if (isJobListing(listing)) setShowApply(true); },
    viewing: () => { if (!isJobListing(listing)) setShowViewing(true); },
    favorite: async () => { try { const { data } = await api.get(`/favorites/${encId(listing.id)}/check`); if (recOf(data).favorited === true) { setFav(true); return; } } catch (_) {} toggleFav(); },
    follow: async () => { const sid = listing?.seller?.id; if (!sid) return; try { const { data } = await api.get(`/sellers/${encId(sid)}/follow-status`); if (recOf(data).following === true) { setFollowing(true); return; } } catch (_) {} toggleFollowSeller(); },
  };

  return <View style={[styles.wrap, { backgroundColor: palette.bg }]} {...listingSwipeResponder.panHandlers}>
        <ReportDialogMobile visible={!!reportDialog}
          contextPreview={reportDialog?.preview || listing.title || ""}
          title={reportDialog?.kind === "comment" ? t("إبلاغ عن تعليق") : t("الإبلاغ عن الإعلان")}
          initialReason={reportDialog?.kind === "comment" ? "offensive" : "scam"}
          onClose={() => setReportDialog(null)} onSubmit={submitReport} />
        {/* Floating back button — top-end (RTL: right). High-contrast pill so
            it works against any image background. Same element as the
            loading/error states (defined above the conditional returns). */}
        {backButton}
        <ScrollView ref={scrollRef} style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: isAuction ? 120 : 90 }}>
            <View style={styles.imageWrap}>
                {listing.images?.length ? <FlatList ref={carouselRef} data={stringsOf(listing.images, 2048)} horizontal pagingEnabled showsHorizontalScrollIndicator={false} keyExtractor={(_, i) => `img-${i}`} getItemLayout={(_, i) => ({
        length: SCREEN_W,
        offset: SCREEN_W * i,
        index: i
      })} onMomentumScrollEnd={e => {
        const idx = Math.round(e.nativeEvent.contentOffset.x / SCREEN_W);
        setActiveImg(idx);
      }} renderItem={({
        item
      }) => <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تكبير الصورة")} activeOpacity={0.9} onPress={() => setZoomImg(item)}>
                                <Image source={{
          uri: item
        }} style={[styles.mainImage, {
          width: SCREEN_W
        }]} resizeMode="cover" />
                            </TouchableOpacity>} testID="mobile-image-carousel" /> : <View style={[styles.mainImage, styles.ph]} testID="listing-text-cover"><Text style={styles.phLabel}>{typeBadge}</Text><Text style={styles.phTitle} numberOfLines={3}>{listing.title}</Text>{place ? <Text style={styles.phText}>{place}</Text> : null}</View>}
                {listing.images?.length > 0 && <View testID="listing-image-counter" pointerEvents="none" style={{ position: "absolute", bottom: 10, insetInlineEnd: 12, backgroundColor: palette.mediaOverlay, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 }}><Text style={{ color: palette.onMedia, fontSize: 12, fontWeight: "700" }}>{Math.min(activeImg + 1, listing.images.length)} / {listing.images.length}</Text></View>}
                {listing.images?.length > 1 && <View style={styles.dotsRow} pointerEvents="none">
                        {listing.images.map((_, i) => <View key={i} style={[styles.dot, i === activeImg && styles.dotActive]} />)}
                    </View>}
                {listing.custom_fields?.model_3d_url && <TouchableOpacity onPress={() => setShow3D(true)} style={[styles.model3dBtn, { top: 54, backgroundColor: palette.primary }]} testID="mobile-open-3d-btn" activeOpacity={0.85} accessibilityRole="button">
                        <Box size={16} color={palette.onPrimary} /><Text style={styles.model3dText}>3D</Text>
                    </TouchableOpacity>}
            </View>

            {listing.images?.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.thumbs} contentContainerStyle={{
      paddingHorizontal: 10
    }}>
                    {listing.images.map((img, i) => <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: activeImg === i }} accessibilityLabel={`${t("صورة الإعلان")} ${i + 1}`} key={i} onPress={() => {
        setActiveImg(i);
        carouselRef.current?.scrollToIndex?.({
          index: i,
          animated: true
        });
      }} style={[styles.thumb, activeImg === i && styles.thumbActive]}>
                            <Image source={{
          uri: img
        }} style={styles.thumbImg} />
                        </TouchableOpacity>)}
                </ScrollView>}

            {isOwner && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.ownerBar} testID="owner-bar">
                    <TouchableOpacity onPress={() => goNav(navigation, "Post", {
        editId: id
      })} style={[styles.smallBtn, {
        backgroundColor: palette.primary
      }]} testID="owner-edit-btn" accessibilityRole="button">
                        <Text style={styles.smallBtnText}>{t("تعديل")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={togglePauseResume} style={[styles.smallBtn, {
        backgroundColor: listing.status === "paused" ? palette.success : palette.warning
      }]} testID="owner-pause-resume-btn" accessibilityRole="button">
                        <Text style={[styles.smallBtnText, { color: listing.status === "paused" ? palette.onSuccess : palette.onWarning }]}>{listing.status === "paused" ? t("استئناف") : t("إيقاف مؤقت")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={republish} style={[styles.smallBtn, {
        backgroundColor: palette.success
      }]} testID="owner-republish-btn" accessibilityRole="button">
                        <Text style={[styles.smallBtnText, { color: palette.onSuccess }]}>{t("تجديد")}</Text>
                    </TouchableOpacity>
                    {!isJobListing(listing) && <TouchableOpacity onPress={markSold} style={[styles.smallBtn, {
        backgroundColor: palette.accent
      }]} testID="owner-sold-btn" accessibilityRole="button">
                        <Text style={[styles.smallBtnText, {
          color: palette.secondary
        }]}>{t("تم البيع")}</Text>
                    </TouchableOpacity>}
                    {listing.status === "active" && <TouchableOpacity onPress={() => setShowUpgrade(true)} style={[styles.smallBtn, { backgroundColor: palette.brandBlack }]} testID="owner-upgrade-btn" accessibilityRole="button" accessibilityLabel={t("ترقية الإعلان بالعملات المكتسبة")}>
                        <Text style={[styles.smallBtnText, { color: palette.onMedia }]}>{featuredState(listing).featured ? t("إعلان مميز بالعملات المكتسبة") : t("ترقية الإعلان بالعملات المكتسبة")}</Text>
                    </TouchableOpacity>}
                    <TouchableOpacity onPress={async () => {
        const archived = listing.status === "archived" || listing.is_archived === true;
        showFeedback(t("تأكيد"), archived ? t("استعادة الإعلان من الأرشيف؟ قد يعود للمراجعة قبل الظهور.") : t("أرشفة الإعلان؟ سيختفي من القوائم ويمكنك استعادته أي وقت."), [{
          text: t("إلغاء"), style: "cancel"
        }, {
          text: archived ? t("استعادة") : t("أرشفة"),
          onPress: async () => {
            try {
              await api.post(`/listings/${encId(id)}/${archived ? "restore" : "archive"}`);
              showFeedback(t("تم"), archived ? t("تمت استعادة الإعلان") : t("تمت أرشفة الإعلان"));
              setReloadKey(k => k + 1);
            } catch (e) { showFeedback(t("خطأ"), t("تعذر تنفيذ الإجراء")); }
          }
        }]);
      }} style={[styles.smallBtn, {
        backgroundColor: palette.textMuted
      }]} testID="owner-archive-btn" accessibilityRole="button">
                        <Text style={[styles.smallBtnText, { color: palette.surface }]}>{listing.status === "archived" || listing.is_archived === true ? t("استعادة من الأرشيف") : t("أرشفة")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={async () => {
        showFeedback(t("تأكيد"), t("نسخ الإعلان كإعلان جديد؟ سيمر النسخ بالمراجعة قبل النشر."), [{
          text: t("إلغاء"), style: "cancel"
        }, {
          text: t("نسخ الإعلان"),
          onPress: async () => {
            try {
              const { data } = await api.post(`/listings/${encId(id)}/copy`);
              const copyId = recOf(data).id || recOf(recOf(data).listing).id;
              showFeedback(t("تم"), t("تم نسخ الإعلان وهو قيد المراجعة"));
              if (copyId) goNav(navigation, "ListingDetail", { id: copyId });
            } catch (e) { showFeedback(t("خطأ"), t("تعذر نسخ الإعلان")); }
          }
        }]);
      }} style={[styles.smallBtn, {
        backgroundColor: palette.textMuted
      }]} testID="owner-copy-btn" accessibilityRole="button">
                        <Text style={[styles.smallBtnText, { color: palette.surface }]}>{t("نسخ الإعلان")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => {
        // S17 three explicit choices; cancel sends NOTHING.
        showFeedback(t("ماذا تريد أن تفعل بهذا الإعلان؟"), t("الحذف قابل للاستعادة خلال 30 يوماً من إعلاناتي."), [{
          text: t("إلغاء"),
          style: "cancel"
        }, {
          text: t("تم البيع"),
          onPress: async () => {
            try {
              await api.post(`/listings/${encId(id)}/mark-sold`);
              showFeedback(t("تم"), t("شكراً لك! نتمنى لك بيعاً موفقاً دائماً"));
              navigation.goBack();
            } catch (e) {
              showFeedback(t("خطأ"), t("تعذر التحديث"));
            }
          }
        }, {
          text: t("حذف الإعلان"),
          style: "destructive",
          onPress: async () => {
            try {
              const { data } = await api.delete(`/listings/${encId(id)}`);
              const until = typeof recOf(data).restore_until === "number"
                ? new Date(recOf(data).restore_until).toLocaleDateString() : "";
              showFeedback(t("تم الحذف"), until ? `${t("قابل للاستعادة حتى")} ${until}` : "");
              navigation.goBack();
            } catch (e) {
              showFeedback(t("خطأ"), t("تعذر الحذف"));
            }
          }
        }]);
      }} style={[styles.smallBtn, {
        backgroundColor: palette.danger
      }]} testID="owner-delete-btn" accessibilityRole="button">
                        <Text style={[styles.smallBtnText, { color: palette.onDanger }]}>{t("حذف")}</Text>
                    </TouchableOpacity>
                </ScrollView>}

            <View style={styles.body}>
                {isDemo && <View testID="listing-demo-banner" style={{ borderWidth: 1, borderColor: palette.warning, backgroundColor: palette.warningBg, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 12 }}>
                        <DemoListingBadgeMobile listing={listing} large />
                        <Text style={{ color: palette.text, fontSize: 14, lineHeight: 20, fontWeight: "700" }}>{t("هذا إعلان عيّنة للعرض فقط وليس للبيع، لذلك الهاتف والعروض والمزايدة غير متاحة.")}</Text>
                        {!isOwner && <TouchableOpacity onPress={() => goNav(navigation, "Post")} style={{ alignSelf: "flex-start", marginTop: 10, backgroundColor: palette.primary, borderRadius: 999, paddingHorizontal: 16, minHeight: 44, justifyContent: "center" }} testID="listing-demo-post-cta" accessibilityRole="button">
                                <Text style={{ color: palette.onPrimary, fontSize: 14, fontWeight: "900" }}>{t("انشر إعلانك مجانًا")}</Text>
                            </TouchableOpacity>}
                    </View>}
                {listing.status === "paused" && <View style={styles.pausedBanner} testID="listing-paused-banner">
                        <Text style={styles.pausedBannerText}>{t("هذا الإعلان موقوف مؤقتاً")}</Text>
                    </View>}
                {listing.status === "sold" && <View style={styles.soldBanner} testID="listing-sold-banner">
                        <Text style={styles.pausedBannerText}>{t("تم البيع")}</Text>
                    </View>}
                {(listing.status === "expired" || (listing.expires_at && new Date(listing.expires_at).getTime() <= Date.now())) && <View style={styles.soldBanner} testID="listing-expired-banner">
                        <Text style={styles.pausedBannerText}>{t("إعلان منتهٍ")}</Text>
                    </View>}
                {!!typeBadge && <View style={styles.typeBadge} testID="listing-type-badge"><Text style={styles.typeBadgeText}>{typeBadge}</Text></View>}
                <View style={styles.priceRow}>
                    <PriceDisplay listing={listing} size="detail" />
                    <PriceDropLabelMobile listing={listing} />
                </View>
                <View style={styles.titleRow}>
                    <Text style={[styles.title, { flex: 1 }]}>{listing.title}</Text>
                    <TouchableOpacity onPress={toggleFav} style={styles.favBtnDetail} hitSlop={8} testID="mobile-fav-btn" accessibilityLabel={t("حفظ في المفضلة")} accessibilityRole="button">
                        <Heart size={22} color={fav ? palette.notify : palette.textMuted} fill={fav ? palette.notify : "transparent"} strokeWidth={2.4} />
                    </TouchableOpacity>
                </View>
                {!!(place || publishedRel) && <View style={styles.metaRow}>
                        <MapPin size={16} color={palette.textMuted} />
                        <Text style={styles.metaText}>{[place, publishedRel].filter(Boolean).join(" · ")}</Text>
                    </View>}
                {featuredState(listing).featured && <View testID="listing-featured-badge" style={{ alignSelf: "flex-start", backgroundColor: palette.brandBlack, borderRadius: 999, paddingHorizontal: 12, minHeight: 26, justifyContent: "center", paddingVertical: 4, marginBottom: 8 }}><Text style={{ color: palette.onMedia, fontSize: 12, fontWeight: "700" }}>{featuredState(listing).until ? coinsFill(t("مميز حتى {date}"), { date: new Date(featuredState(listing).until).toLocaleString() }) : t("إعلان مميز بالعملات المكتسبة")}</Text></View>}
                <EarnedCoinsUpgradeModal listing={listing} visible={showUpgrade} onClose={() => setShowUpgrade(false)}
                    onOpenCoins={() => { setShowUpgrade(false); goNav(navigation, "Coins"); }}
                    onDone={(result) => setListing((cur) => cur ? { ...cur, is_featured: true, featured_until: result.featuredUntil || cur.featured_until } : cur)} />
                {isOwner && listing.status === "active" && String(listing.category || "").toLowerCase() !== "jobs" && <PriceDropPanelMobile listing={listing} />}
                {!!listing.price_percentile && <PricePercentileBadgeMobile block={listing.price_percentile} onPress={() => goNav(navigation, "StaticPage", { slug: "safety" })} />}
                {canOfferOrAlert(listing) && <ValuationPanelMobile listingId={listing.id} currency={info.currency} />}
                {badge?.badge && canOfferOrAlert(listing) && <View style={[styles.badge, {
        borderColor: palette.primary
      }]}>
                        <ShieldAlert size={26} color={palette.primaryStrong} />
                        <View style={{
          flex: 1
        }}>
                            <Text style={styles.badgeLabel}>{badge.label}</Text>
                            <Text style={styles.badgeSub}>{badge.sub}</Text>
                        </View>
                    </View>}
                {quickFacts.length > 0 && <View style={styles.factsGrid} testID="listing-quick-facts">
                        {quickFacts.map(f => <View key={f.key} style={styles.factCell}>
                                <Text style={styles.factLabel}>{f.label}</Text>
                                <Text style={styles.factValue}>{formatQuickFactValue(f, lang)}</Text>
                            </View>)}
                    </View>}
                <ConfirmedAvailableBadgeMobile listing={listing} />
                <GiveawayBadgeMobile listing={listing} /><CardStatsLineMobile listing={listing} /><DecisionNumbersMobile numbers={listing.decision_numbers} currency={info.currency} countryCode={listing.country_code} />
                <MeetupChecklistMobile listing={listing} />
                <Text style={styles.sectionTitle}>{sellerHeading}</Text>
                <TouchableOpacity onPress={() => listing.seller?.id && goNav(navigation, "SellerProfile", {
        sellerId: listing.seller.id
      })} style={styles.sellerCard} testID="mobile-seller-card" accessibilityRole="button">
                    {listing.seller?.avatar_url ? <Image source={{ uri: thumbUrl(listing.seller.avatar_url, 200) }} style={styles.avatar} /> : <View style={styles.avatar}><Text style={styles.avatarText}>{listing.seller?.name?.[0] || "U"}</Text></View>}
                    <View style={{
          flex: 1
        }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}><Text style={styles.sellerName}>{listing.seller?.name}</Text>{listing.seller?.verified && <BadgeCheck size={20} color={palette.primaryStrong} />}</View>
                        {listing.seller?.seller_trust?.badge === true && <><Text testID={`trust-badge-${listing.seller.seller_trust.tier}`} style={{ color: palette.success, fontSize: 12, fontWeight: "700", marginTop: 2 }}>{t({ trusted: "بائع موثوق", established: "بائع راسخ", contact_verified: "تواصل موثّق" }[listing.seller.seller_trust.tier] || "")}</Text><TrustMeaningMobile trust={listing.seller.seller_trust} /></>}
                        {(listing.seller_type || listing.seller?.seller_type) && <Text testID={`seller-type-${listing.seller_type || listing.seller?.seller_type}`} style={{ color: palette.warning, fontSize: 12, fontWeight: "700", marginTop: 2 }}>{t((listing.seller_type || listing.seller?.seller_type) === "trader" ? "تاجر" : "فرد")}</Text>}
                        <Text style={styles.sellerCity}>{[cf.company_name && cf.company_name !== listing.seller?.name ? cf.company_name : null, place].filter(Boolean).join(" · ")}</Text>
                        {!!listing.seller?.created_at && <Text style={styles.sellerCity}>{`${t("انضم في")} ${dateTextOf(listing.seller?.created_at)}`}</Text>}
                        <SellerResponseTimeLineMobile data={sellerResponseTime} />
                    </View>
                    {!isOwner && listing.seller?.id && <TouchableOpacity onPress={toggleFollowSeller} style={[styles.followBtn, following && styles.followBtnActive]} testID="mobile-follow-seller-btn" accessibilityRole="button">
                            <Text style={[styles.followBtnText, following && {
            color: palette.text
          }]}>
                                {following ? t("متابَع") : t("متابعة")}
                            </Text>
                        </TouchableOpacity>}
                    <Text style={{
          color: palette.primaryText,
          fontSize: 18,
          marginStart: 4
        }}>›</Text>
                </TouchableOpacity>

                {!isOwner && listing.seller?.id && <View style={styles.contactRow}>
                       <TouchableOpacity onPress={openChat} style={styles.contactPrimary} testID="mobile-contact-seller-btn" activeOpacity={0.88} accessibilityRole="button">
                            <MessageCircle size={20} color={palette.onPrimary} strokeWidth={2.6} />
                            <Text style={styles.contactSellerText}>{isSeekerListing(listing) ? t("تواصل") : isJobListing(listing) ? t("تواصل مع جهة التوظيف") : listing.category === "services" ? t("تواصل") : t("تواصل مع البائع")}</Text>
                        </TouchableOpacity>
                        {isDemo && <TouchableOpacity disabled style={[styles.contactIconBtn, { backgroundColor: palette.surfaceElevated, opacity: 0.75 }]} testID="mobile-call-demo-disabled" accessibilityLabel={t("الهاتف غير متاح لإعلان العيّنة")} accessibilityRole="button" accessibilityState={{ disabled: true }}>
                                <Phone size={20} color={palette.textMuted} />
                            </TouchableOpacity>}
                        {showPhone && <TouchableOpacity onPress={call} style={[styles.contactIconBtn, { backgroundColor: palette.success }]} testID="mobile-call-btn" accessibilityLabel={t("اتصال مباشر")} accessibilityRole="button">
                                <Phone size={20} color={palette.onSuccess} />
                            </TouchableOpacity>}
                        {showPhone && <TouchableOpacity onPress={wa} style={[styles.contactIconBtn, { backgroundColor: palette.success }]} testID="mobile-wa-btn" accessibilityLabel={t("واتساب")} accessibilityRole="button">
                                <MessageCircle size={20} color={palette.onSuccess} />
                            </TouchableOpacity>}
                        <TouchableOpacity onPress={() => setMoreOpen(v => !v)} style={styles.contactMoreBtn} testID="mobile-more-btn" accessibilityLabel={t("المزيد")} accessibilityRole="button">
                            <MoreHorizontal size={20} color={palette.primary} />
                        </TouchableOpacity>
                    </View>}
                {!isOwner && isDemo && <TouchableOpacity disabled style={[styles.moreBtn, { opacity: 0.75 }]} testID="mobile-show-number-demo-disabled" accessibilityRole="button" accessibilityState={{ disabled: true }} accessibilityLabel={t("الهاتف غير متاح لإعلان العيّنة")}>
                        <Phone size={16} color={palette.textMuted} />
                        <Text style={[styles.moreBtnText, { color: palette.textMuted }]}>{t("الهاتف غير متاح لإعلان العيّنة")}</Text>
                    </TouchableOpacity>}
                {!isOwner && showPhone && <TouchableOpacity onPress={() => revealNumber()} disabled={revealBusy} style={styles.moreBtn} testID="mobile-show-number-btn" accessibilityRole="button">
                        <Phone size={16} color={palette.primary} />
                        <Text style={styles.moreBtnText}>{numberShown && _normalizedPhone ? _normalizedPhone : t("إظهار الرقم")}</Text>
                    </TouchableOpacity>}
                {!isOwner && showPhone && <View testID="mobile-payment-safety-warning" style={{ borderWidth: 1, borderColor: palette.warning, backgroundColor: palette.primaryTintBg, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 8, marginTop: 8 }}>
                        <Text style={{ color: palette.warning, fontSize: 14, lineHeight: 18, fontWeight: "700" }}>{t("تنبيه أمان: شاري بيع مباشر فقط — لا تدفع عربونًا ولا تفتح روابط دفع أو أكواد QR يرسلها البائع، وقابل البائع وافحص السلعة قبل أي دفع.")}</Text>
                    </View>}
                {moreOpen && <View style={styles.moreRow}>
                        <TouchableOpacity onPress={shareAd} style={styles.moreBtn} testID="mobile-share-btn" accessibilityRole="button">
                            <Share2 size={16} color={palette.primary} /><Text style={styles.moreBtnText}>{t("مشاركة الإعلان")}</Text>
                        </TouchableOpacity>
                        {!isOwner && isDemo && modeOf(listing) === "standard" && <TouchableOpacity disabled style={[styles.moreBtn, { opacity: 0.75 }]} testID="mobile-make-offer-demo-disabled" accessibilityRole="button" accessibilityState={{ disabled: true }} accessibilityLabel={t("العرض غير متاح لإعلان العيّنة")}>
                                <Tag size={16} color={palette.textMuted} />
                                <Text style={[styles.moreBtnText, { color: palette.textMuted }]}>{t("العرض غير متاح لإعلان العيّنة")}</Text>
                            </TouchableOpacity>}
                        {!isOwner && !isDemo && canOfferOrAlert(listing) && modeOf(listing) === "standard" && !isReserved(listing) && <TouchableOpacity onPress={() => { if (!gateGuest("offer")) setOfferOpen(true); }} style={styles.moreBtn} testID="mobile-make-offer" accessibilityRole="button">
                                <Tag size={16} color={palette.primary} />
                                <Text style={styles.moreBtnText}>{t("قدم عرض سعر")}</Text>
                            </TouchableOpacity>}
                        {!isOwner && canOfferOrAlert(listing) && <TouchableOpacity onPress={() => {
        if (!user) { gateGuest("watch", { amount: String(Math.round((listing.price || 0) * 0.9)) }); return; }
        if (watching) { removeWatch(); return; }
        setPriceAlertVal(String(Math.round((listing.price || 0) * 0.9)));
        setPriceAlertOpen(true);
      }} style={styles.moreBtn} testID="mobile-price-alert" accessibilityRole="button">
                                {watching ? <BellOff size={16} color={palette.primary} /> : <Bell size={16} color={palette.primary} />}
                                <Text style={styles.moreBtnText}>{watching ? t("إلغاء التنبيه") : t("نبّهني عند انخفاض السعر")}</Text>
                            </TouchableOpacity>}
                        {!isOwner && <HideListingButtonMobile listing={listing} variant="detail" />}
                        {!isOwner && <MuteButtonMobile scope="listing" targetId={listing.id} label={t("كتم إشعارات هذا الإعلان")} unlabel={t("إلغاء كتم إشعارات هذا الإعلان")} />}
                        {!isOwner && listing.seller?.id && <MuteButtonMobile scope="seller" targetId={listing.seller.id} label={t("كتم إشعارات هذا البائع")} unlabel={t("إلغاء كتم إشعارات هذا البائع")} />}
                        {!isOwner && !isJobListing(listing) && <TouchableOpacity onPress={() => { if (!gateGuest("viewing")) setShowViewing(true); }} style={styles.moreBtn} testID="mobile-propose-viewing-btn" accessibilityRole="button">
                                <CalendarClock size={16} color={palette.primary} /><Text style={styles.moreBtnText}>{t("اقترح موعد معاينة")}</Text>
                            </TouchableOpacity>}
                        <SafetyNoticeMobile testID="mobile-detail-safety-notice" />
                        <TouchableOpacity onPress={() => goNav(navigation, "StaticPage", { slug: "safety" })} style={styles.moreBtn} testID="mobile-detail-safety-link" accessibilityRole="button">
                                <ShieldAlert size={16} color={palette.primary} /><Text style={styles.moreBtnText}>{t("مركز السلامة")}</Text>
                            </TouchableOpacity>
                        {!isOwner && <TouchableOpacity onPress={() => { if (!gateGuest("report")) reportListing(); }} style={styles.moreBtn} testID="mobile-report-btn" accessibilityRole="button">
                                <Flag size={16} color={palette.danger} /><Text style={[styles.moreBtnText, { color: palette.danger }]}>{t("الإبلاغ")}</Text>
                            </TouchableOpacity>}
                    </View>}
                {isAuction && <AuctionPanelMobile
                    listing={listing}
                    user={user}
                    isOwner={isOwner}
                    initialAmount={typeof recOf(recOf(route).params)?.amount === "string" ? recOf(recOf(route).params).amount : ""}
                    onLogin={(amount, action) => gateGuest(action || "bid", { amount })}
                    onOpenConversation={(convo) => goNav(navigation, "Chat", { convo, listing_id: id })}
                    onLayout={(e) => { auctionPanelY.current = e.nativeEvent.layout.y; }}
                />}
                {!!listing.description?.trim() && <>
                        <Text style={styles.sectionTitle}>{t("الوصف")}</Text>
                        <Text style={styles.desc}>{listing.description}</Text>
                    </>}
                {isJobListing(listing) && <JobDetailSectionsMobile
                    listing={listing}
                    category={catDef}
                    navigation={navigation}
                    onApply={() => { if (!gateGuest("apply")) setShowApply(true); }}
                />}
                {!isJobListing(listing) && <PriceHistoryPanelMobile listingId={listing.id} />}
                {!!listing.car_file && <CarFileTrustBlockMobile carFile={listing.car_file} />}
                <ConditionBlockMobile block={listing.condition_block} countryCode={listing.country_code} specRows={specRows} />
                {isAuction && <AuctionRoomPanelMobile listing={listing} user={user} isOwner={isOwner} navigation={navigation} />}
                <AdjacentDetailBlocksMobile listing={listing} />
                <TrustDetailBlocksMobile listing={listing} />
                {isOwner && (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                    <PossessionActionMobile listing={listing} />
                    <OfferToInterestedActionMobile listing={listing} />
                  </View>
                )}
                {!isOwner && modeOf(listing) === "standard" && !isAuction && listing.status === "active" && !isReserved(listing) && !isJobListing(listing) && (
                    <ReserveActionMobile listing={listing} user={user} navigation={navigation} autoOpen={resumeIntent === "reserve"} onLogin={() => gateGuest("reserve")} />
                )}
                {!isOwner && modeOf(listing) === "standard" && listing.status === "active" && (
                    <BundleActionMobile listing={listing} user={user} navigation={navigation} autoOpen={resumeIntent === "bundle"} onLogin={() => gateGuest("bundle")} />
                )}
                {!isOwner && modeOf(listing) === "rental" && listing.status === "active" && (
                    <RentalActionMobile listing={listing} user={user} navigation={navigation} autoOpen={resumeIntent === "rental"} onLogin={() => gateGuest("rental")} />
                )}
                {modeOf(listing) === "standard" && ["active", "paused", "sold"].includes(listing.status) && (
                    <DealConfirmActionMobile listing={listing} user={user} isOwner={isOwner} navigation={navigation} autoOpen={resumeIntent === "deal_confirm"} onLogin={() => gateGuest("deal_confirm")} />
                )}
                <DisclosureBlockMobile disclosure={listing.disclosure} />
                <IdentifiersBlockMobile identifiers={listing.identifiers} />
                <ListingSpecsMobile
                    category={catDef}
                    subcategory={listing.subcategory}
                    customFields={listing.custom_fields}
                    lang={lang}
                    title={t("المواصفات")}
                    countryCode={listing.country_code}
                />
                {(!!place || (listing.lat && listing.lng)) && <Text style={styles.sectionTitle}>{t("الموقع")}</Text>}
                {!!place && <Text style={styles.locationText}>{place}</Text>}
                <Text style={styles.metaText}>{[publishedRel ? `${t("نُشر")} ${publishedRel}` : null, expiresDate ? `${t("ينتهي في")} ${expiresDate}` : null].filter(Boolean).join(" · ")}</Text>
                {listing.lat && listing.lng && <ListingMap lat={listing.lat} lng={listing.lng} category={listing.category} countryCode={listing.country_code} testID="mobile-listing-map" />}
                {listing.lat && listing.lng && <TouchableOpacity onPress={openInMaps} style={styles.openMapsBtn} testID="mobile-open-in-maps" accessibilityRole="button">
                        <MapPin size={18} color={palette.primary} /><Text style={styles.openMapsText}>{t("افتح في خرائط Google")}</Text>
                    </TouchableOpacity>}
                <TouchableOpacity testID="mobile-compare-toggle" accessibilityRole="button"
                    accessibilityState={{ selected: compareIds.includes(String(listing.id)) }}
                    onPress={async () => {
                        const r = await toggleCompare(listing.id);
                        if (!r.ok) showFeedback(t("المقارنة"), t("يمكنك مقارنة 4 إعلانات كحد أقصى"));
                    }}
                    style={styles.openMapsBtn}>
                    <Text style={styles.openMapsText}>{compareIds.includes(String(listing.id)) ? t("في المقارنة — إزالة") : t("أضف للمقارنة")} ({compareIds.length}/4)</Text>
                </TouchableOpacity>
                {compareIds.length >= 2 && (
                    <TouchableOpacity testID="mobile-compare-open" accessibilityRole="button"
                        onPress={() => goNav(navigation, "Compare", { ids: compareIds.join(","), country_code: listing.country_code })}
                        style={styles.openMapsBtn}>
                        <Text style={styles.openMapsText}>{t("عرض المقارنة")} ({compareIds.length})</Text>
                    </TouchableOpacity>
                )}
                {similar.length > 0 && <>
                        <Text style={styles.sectionTitle}>{t("إعلانات مشابهة")}</Text>
                        <Text style={styles.metaText}>{t("الأقرب إليك أولاً")}</Text>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                            {rowsOf(similar).slice(0, 8).map((item, itemIndex) => {
                                const reason = firstReasonLabel(item, t, "similar_reasons");
                                const km = typeof item.distance_km === "number" && item.distance_km >= 0
                                    ? ` · ${item.distance_km} ${t("كم")}` : "";
                                return <View key={item.id} style={{
            width: 160,
            marginEnd: 8
          }}>
                                    <ListingCard listing={item} index={itemIndex} />
                                    {(reason || km) ? <Text testID="similar-reason" style={styles.metaText}>{reason}{km}</Text> : null}
                                </View>;
                            })}
                        </ScrollView>
                    </>}
                {!isOwner && listing.category === "cars" && listing.status === "active" && <TradeInPanelMobile listing={listing} user={user} onLogin={() => goNav(navigation, "Login", { returnTo: "ListingDetail", returnParams: { id } })} />}
                <PublicRepliesMobile listing={listing} navigation={navigation} focusQuestionId={recOf(recOf(route).params)?.questionId} onLayout={(e) => setQuestionsY(e.nativeEvent.layout.y)} />
                <SellerRatingsMobile listing={listing} navigation={navigation} />
                <Text style={styles.sectionTitle} onLayout={(e) => setCommentsY(e.nativeEvent.layout.y)}>{t("التعليقات")}{(Number.isInteger(commentsTotal) ? commentsTotal : comments.length) ? ` (${Number.isInteger(commentsTotal) ? commentsTotal : comments.length})` : ""}</Text>
                {user ? <>{replyTo && <View style={styles.replyBanner}><Text numberOfLines={1} style={styles.replyBannerText}>{t("رد على")}: {replyTo.author?.name || t("مستخدم")}</Text><TouchableOpacity onPress={() => setReplyTo(null)} accessibilityRole="button"><Text style={styles.replyCancel}>{t("إلغاء")}</Text></TouchableOpacity></View>}<View style={styles.commentComposer}><TextInput value={commentText} onChangeText={(v) => setCommentText(textOf(v, 2000))} maxLength={1000} placeholder={replyTo ? t("اكتب ردك...") : t("اكتب تعليقًا عامًا...")} accessibilityLabel={replyTo ? t("اكتب ردك...") : t("اكتب تعليقًا عامًا...")} placeholderTextColor={palette.textMuted} style={styles.commentInput} multiline /><TouchableOpacity onPress={submitComment} disabled={commentBusy || !commentText.trim()} style={[styles.commentSubmit, (commentBusy || !commentText.trim()) && { opacity: 0.5 }]} testID="mobile-comment-submit" accessibilityRole="button"><Text style={styles.commentSubmitText}>{commentBusy ? t("جارٍ النشر...") : t("نشر")}</Text></TouchableOpacity></View>{commentError ? <View style={styles.commentError} accessibilityLiveRegion="polite"><Text style={styles.commentErrorText}>{commentError}</Text><TouchableOpacity onPress={submitComment} disabled={commentBusy || !commentText.trim()} accessibilityRole="button"><Text style={styles.commentRetry}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View> : null}</> : <TouchableOpacity onPress={() => gateGuest("comment")} style={styles.commentLogin} testID="mobile-comment-login-btn" accessibilityRole="button"><Text style={styles.commentLoginText}>{t("سجل الدخول لكتابة تعليق")}</Text></TouchableOpacity>}
                {comments.length === 0 ? <Text style={styles.emptyComments}>{t("لا توجد تعليقات بعد")}</Text> : rowsOf(comments).map(comment => { const parent = comment.parent_id ? rowsOf(comments).find(c => c.id === comment.parent_id) : null; return <View key={comment.id} style={[comment.parent_id ? styles.commentReply : styles.commentCard, recOf(recOf(route).params)?.commentId === comment.id && styles.commentFocused]}>{comment.parent_id ? <Text style={styles.commentDate}>{t("رد على")} {parent?.author?.name || t("تعليق سابق")}</Text> : null}<View style={styles.commentMeta}><Text style={styles.commentAuthor}>{comment.author?.name || t("مستخدم")}</Text>{comment.author?.verified && <CheckCircle2 size={16} color={palette.primary} />}<Text style={styles.commentDate}>{dateTextOf(comment.created_at)}</Text></View><Text style={styles.commentBody}>{comment.text}</Text>{user && <View style={styles.commentActions}><TouchableOpacity onPress={() => setReplyTo(comment)} style={styles.commentAction} accessibilityRole="button"><Reply size={16} color={palette.primary} /><Text style={styles.commentActionText}>{t("رد")}</Text></TouchableOpacity>{user.id === comment.user_id ? <TouchableOpacity onPress={() => deleteComment(comment)} style={styles.commentAction} accessibilityRole="button"><Trash2 size={16} color={palette.danger} /><Text style={[styles.commentActionText, { color: palette.danger }]}>{t("حذف")}</Text></TouchableOpacity> : <TouchableOpacity onPress={() => reportComment(comment)} style={styles.commentAction} accessibilityRole="button"><Flag size={16} color={palette.textMuted} /><Text style={styles.commentActionText}>{t("إبلاغ")}</Text></TouchableOpacity>}</View>}</View>; })}
                {Number.isInteger(commentsTotal) && comments.length < commentsTotal && <TouchableOpacity onPress={loadMoreComments} disabled={commentsBusy} style={styles.moreBtn} testID="comments-load-more" accessibilityRole="button"><Text style={styles.moreBtnText}>{commentsBusy ? t("جارٍ التحميل...") : `${t("تحميل المزيد من التعليقات")} (${comments.length}/${commentsTotal})`}</Text></TouchableOpacity>}
            </View>

            <ViewingProposeModal visible={showViewing} listing={listing}
                countryCode={listing.country_code}
                onClose={() => setShowViewing(false)}
                onDone={() => goNav(navigation, "Viewings")} />
            <Modal visible={priceAlertOpen} transparent animationType="fade" onRequestClose={() => setPriceAlertOpen(false)}>
                <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.priceModalBg}>
                    <Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={() => setPriceAlertOpen(false)} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                    <View style={styles.priceModalSheet}>
                        <Text style={styles.priceModalTitle}>{t("تنبيه انخفاض السعر")}</Text>
                        <Text style={styles.priceModalSub}>{priceLabel(listing, t)}</Text>
                        <View style={styles.priceModalInputWrap}>
                            <TextInput value={priceAlertVal} onChangeText={v => setPriceAlertVal(toLatinDigits(String(v || "")).replace(/[^0-9.]/g, ""))} keyboardType="numeric" style={styles.priceModalInput} testID="mobile-price-alert-input" maxLength={2000} autoFocus returnKeyType="go" onSubmitEditing={submitWatchPrice} accessibilityLabel={t("تنبيه انخفاض السعر")} />
                            <Text style={styles.priceModalCurrency}>{listing.currency || t("ر.س")}</Text>
                        </View>
                        <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
                            <TouchableOpacity onPress={() => setPriceAlertOpen(false)} style={[styles.priceModalBtn, styles.priceModalBtnCancel]} accessibilityRole="button">
                                <Text style={styles.priceModalBtnTextCancel}>{t("إلغاء")}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity onPress={submitWatchPrice} style={[styles.priceModalBtn, styles.priceModalBtnOk]} testID="mobile-price-alert-confirm" accessibilityRole="button">
                                <Text style={styles.priceModalBtnTextOk}>{t("تأكيد")}</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </KeyboardAvoidingView>
            </Modal>

            <Modal visible={offerOpen} transparent animationType="fade" onRequestClose={() => setOfferOpen(false)}>
                <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.priceModalBg}>
                    <Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={() => setOfferOpen(false)} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                    <View style={styles.priceModalSheet}>
                        <Text style={styles.priceModalTitle}>{t("قدم عرض سعر")}</Text>
                        <Text style={styles.priceModalSub}>{priceLabel(listing, t)}</Text>
                        <View style={styles.priceModalInputWrap}>
                            <TextInput value={offerVal} onChangeText={v => setOfferVal(toLatinDigits(String(v || "")).replace(/[^0-9.]/g, ""))} keyboardType="numeric" style={styles.priceModalInput} testID="mobile-offer-input" maxLength={2000} autoFocus returnKeyType="next" accessibilityLabel={t("قدم عرض سعر")} />
                            <Text style={styles.priceModalCurrency}>{listing.currency || t("ر.س")}</Text>
                        </View>
                        <TextInput placeholderTextColor={palette.textMuted} value={offerMessage} onChangeText={v => setOfferMessage(String(v || "").slice(0, 1000))} multiline maxLength={1000} placeholder={t("رسالة اختيارية")} accessibilityLabel={t("رسالة اختيارية")} testID="mobile-offer-message" style={[styles.priceModalInput, { marginTop: 10, minHeight: 64, textAlignVertical: "top" }]} />
                        <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
                            <TouchableOpacity onPress={() => setOfferOpen(false)} style={[styles.priceModalBtn, styles.priceModalBtnCancel]} accessibilityRole="button">
                                <Text style={styles.priceModalBtnTextCancel}>{t("إلغاء")}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity onPress={submitOffer} disabled={offerBusy} style={[styles.priceModalBtn, styles.priceModalBtnOk]} testID="mobile-offer-confirm" accessibilityRole="button">
                                <Text style={styles.priceModalBtnTextOk}>{t("إرسال العرض")}</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </KeyboardAvoidingView>
            </Modal>

            <Modal visible={!!zoomImg} transparent animationType="fade" onRequestClose={() => setZoomImg(null)}>
                <TouchableOpacity activeOpacity={1} onPress={() => setZoomImg(null)} style={styles.zoomBg} accessibilityRole="button">
                    {zoomImg && <Image source={{
          uri: zoomImg
        }} style={styles.zoomImg} resizeMode="contain" />}
                    <TouchableOpacity onPress={() => setZoomImg(null)} style={styles.zoomClose} accessibilityRole="button">
                        <Text style={styles.zoomCloseText}>×</Text>
                    </TouchableOpacity>
                </TouchableOpacity>
            </Modal>

            {isJobListing(listing) && <ApplyModalMobile listing={listing} visible={showApply} onClose={() => setShowApply(false)} navigation={navigation} />}
            <Modal visible={show3D} transparent animationType="slide" onRequestClose={() => setShow3D(false)}>
                <Model3DViewerMobile url={listing.custom_fields?.model_3d_url} onClose={() => setShow3D(false)} />
            </Modal>
        </ScrollView>

        {/* Sticky bottom CTA — replaces the floating tab bar on this screen.
            For auctions: a single primary "مزايدة" button.
            For regular listings: full-width "تواصل مع البائع" only for
            non-owners (owner-mode hides this since they have the owner bar). */}
        {!isOwner && (isAuction || listing.seller?.id) && (
          <View style={[styles.stickyCta, styles.stickyRow, { paddingBottom: Math.max(insets.bottom, 10) }]}>
            <TouchableOpacity onPress={toggleFav} style={styles.stickyIconBtn} testID="listing-sticky-fav-btn" accessibilityLabel={t("حفظ في المفضلة")} accessibilityRole="button">
              <Heart size={22} color={fav ? palette.notify : palette.textMuted} fill={fav ? palette.notify : "transparent"} strokeWidth={2.4} />
            </TouchableOpacity>
            {!isAuction && isDemo && (
              <TouchableOpacity disabled style={[styles.stickyIconBtn, { backgroundColor: palette.surfaceElevated, opacity: 0.75 }]} testID="listing-sticky-call-demo-disabled" accessibilityLabel={t("الهاتف غير متاح لإعلان العيّنة")} accessibilityRole="button" accessibilityState={{ disabled: true }}>
                <Phone size={21} color={palette.textMuted} />
              </TouchableOpacity>
            )}
            {!isAuction && showPhone && (
              <TouchableOpacity onPress={call} style={[styles.stickyIconBtn, { backgroundColor: palette.success }]} testID="listing-sticky-call-btn" accessibilityLabel={t("اتصال مباشر")} accessibilityRole="button">
                <Phone size={21} color={palette.onSuccess} />
              </TouchableOpacity>
            )}
            {!isAuction && showPhone && (
              <TouchableOpacity onPress={wa} style={[styles.stickyIconBtn, { backgroundColor: palette.success }]} testID="listing-sticky-wa-btn" accessibilityLabel={t("واتساب")} accessibilityRole="button">
                <MessageCircle size={21} color={palette.onSuccess} />
              </TouchableOpacity>
            )}
            {isDemo && isAuction ? (
              <TouchableOpacity
                disabled
                style={[styles.stickyBtnContact, { flex: 1, backgroundColor: palette.surfaceElevated, opacity: 0.85 }]}
                testID="listing-sticky-bid-demo-disabled"
                accessibilityRole="button" accessibilityState={{ disabled: true }}
                accessibilityLabel={t("المزايدة غير متاحة لإعلان العيّنة")}>
                <Gavel size={22} color={palette.textMuted} strokeWidth={2.4} />
                <Text style={[styles.stickyBtnText, { color: palette.textMuted }]}>{t("المزايدة غير متاحة لإعلان العيّنة")}</Text>
              </TouchableOpacity>
            ) : isJobListing(listing) && !isSeekerListing(listing) ? (
              <TouchableOpacity
                onPress={() => { if (!gateGuest("apply")) setShowApply(true); }}
                style={[styles.stickyBtnContact, { flex: 1 }]}
                testID="listing-sticky-apply-btn"
                activeOpacity={0.88} accessibilityRole="button">
                <MessageCircle size={22} color={palette.onPrimary} strokeWidth={2.4} />
                <Text style={styles.stickyBtnText}>{t("قدّم الآن")}</Text>
              </TouchableOpacity>
            ) : isAuction ? (
              <TouchableOpacity
                onPress={() => {
                  scrollRef.current?.scrollTo({ y: Math.max(0, auctionPanelY.current - 16), animated: true });
                }}
                style={[styles.stickyBtnAuction, { flex: 1 }]}
                testID="listing-sticky-bid-btn"
                activeOpacity={0.88} accessibilityRole="button">
                <Gavel size={22} color={palette.onLime} strokeWidth={2.4} />
                <Text style={styles.stickyBtnText}>{t("مزايدة الآن")}</Text>
              </TouchableOpacity>
            ) : (
              listing.seller?.id && (
                <TouchableOpacity onPress={openChat} style={[styles.stickyBtnContact, { flex: 1 }]} testID="listing-sticky-contact-btn" activeOpacity={0.88} accessibilityRole="button">
                  <MessageCircle size={22} color={palette.onPrimary} strokeWidth={2.4} />
                  <Text style={styles.stickyBtnText}>{isSeekerListing(listing) ? t("تواصل") : isJobListing(listing) ? t("تواصل مع جهة التوظيف") : listing.category === "services" ? t("تواصل") : t("تواصل مع البائع")}</Text>
                </TouchableOpacity>
              )
            )}
          </View>
        )}
      </View>;
}
const makeStyles = (palette) => StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: palette.bg
  },
  // Floating back button — high-contrast pill on top of the hero image.
  backBtn: {
    position: "absolute",
    insetInlineEnd: 12,
    zIndex: 60,
    width: 40,
    height: 40,
    borderRadius: 999,
    backgroundColor: palette.mediaOverlay,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: palette.brandBlack,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.30,
    shadowRadius: 8,
    elevation: 8
  },
  // Sticky bottom CTA strip — covers the full width above the home indicator.
  stickyCta: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: palette.surface,
    paddingHorizontal: 14,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: palette.border,
    shadowColor: palette.brandBlack,
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.10,
    shadowRadius: 12,
    elevation: 14
  },
  stickyBtnAuction: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: palette.lime,
    minHeight: 52,
    borderRadius: 999,
    shadowColor: palette.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.30,
    shadowRadius: 10,
    elevation: 6
  },
  stickyBtnContact: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: palette.primary,
    minHeight: 52,
    borderRadius: 999,
    shadowColor: palette.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.30,
    shadowRadius: 10,
    elevation: 6
  },
  stickyBtnText: {
    color: palette.onPrimary,
    fontWeight: "900",
    fontSize: 16
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center"
  },
  imageWrap: {
    aspectRatio: 4 / 3,
    backgroundColor: palette.surfaceElevated,
    position: "relative"
  },
  mainImage: {
    width: "100%",
    height: "100%"
  },
  ph: {
    justifyContent: "center",
    alignItems: "center",
    padding: 20
  },
  phText: {
    color: palette.textMuted
  },
  dotsRow: {
    position: "absolute",
    bottom: 10,
    left: 0,
    right: 0,
    flexDirection: "row",
    justifyContent: "center",
    gap: 6
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: palette.onMediaSoft, opacity: 0.55
  },
  dotActive: {
    backgroundColor: palette.primary,
    width: 18
  },
  thumbs: {
    maxHeight: 80,
    marginTop: 8
  },
  thumb: {
    width: 64,
    height: 64,
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 2,
    borderColor: "transparent",
    marginHorizontal: 4
  },
  thumbActive: {
    borderColor: palette.primary
  },
  thumbImg: {
    width: "100%",
    height: "100%"
  },
  ownerBar: {
    padding: 10,
    gap: 8
  },
  smallBtn: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: safeRadius.full
  },
  smallBtnText: {
    color: palette.onPrimary,
    fontWeight: "900",
    fontSize: 12
  },
  body: {
    paddingHorizontal: 14,
    paddingVertical: 16
  },
  // Permanent "Contact Seller" CTA — primary blue, prominent, with soft shadow.
  contactSellerBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: palette.primary,
    paddingVertical: 14,
    borderRadius: 20,
    marginTop: 14,
    shadowColor: palette.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 6
  },
  contactSellerText: {
    color: palette.onPrimary,
    fontWeight: "900",
    fontSize: 16
  },
  title: {
    fontSize: 26,
    fontFamily: font.headingFamily,
    fontWeight: "700",
    color: palette.text,
    textAlign: "auto"
  },
  engagementRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 12,
    marginBottom: 4
  },
  engagementBtn: { minHeight: 44, justifyContent: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: palette.surfaceElevated,
    borderRadius: 14,
    paddingHorizontal: 11,
    paddingVertical: 8
  },
  engagementBtnActive: { backgroundColor: palette.primaryTintBg },
  engagementText: { color: palette.textMuted, fontWeight: "700", fontSize: 12 },
  commentComposer: { flexDirection: "row", alignItems: "flex-end", gap: 8, marginBottom: 12 },
  commentInput: { flex: 1, minHeight: 48, maxHeight: 110, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: palette.surfaceElevated, color: palette.text, textAlign: "auto" },
  commentSubmit: { backgroundColor: palette.primary, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12 },
  commentSubmitText: { color: palette.primaryFg, fontWeight: "700", fontSize: 12 },
  commentLogin: { backgroundColor: palette.surfaceElevated, borderRadius: 14, padding: 12, alignItems: "center", marginBottom: 12 },
  commentLoginText: { color: palette.primaryText, fontWeight: "700", fontSize: 14 },
  emptyComments: { color: palette.textMuted, fontSize: 14, marginBottom: 14, textAlign: "auto" },
  commentCard: { backgroundColor: palette.surfaceElevated, borderRadius: 14, padding: 12, marginBottom: 8 },
  commentMeta: { flexDirection: "row", alignItems: "center", gap: 5, marginBottom: 5 },
  commentAuthor: { color: palette.text, fontWeight: "700", fontSize: 12 },
  commentDate: { color: palette.textMuted, fontSize: 12, marginStart: "auto" },
  commentBody: { color: palette.text, fontSize: 14, lineHeight: 20, textAlign: "auto" },
  replyBanner: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, marginBottom: 8, backgroundColor: palette.primaryTintBg },
  replyBannerText: { color: palette.text, fontSize: 12, flex: 1, textAlign: "auto" },
  replyCancel: { color: palette.primaryText, fontWeight: "700", fontSize: 12 },
  commentError: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, borderRadius: 10, padding: 9, marginBottom: 10, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.danger },
  commentErrorText: { color: palette.danger, fontSize: 12, flex: 1, textAlign: "auto" },
  commentRetry: { color: palette.danger, fontWeight: "700", fontSize: 12 },
  commentActions: { flexDirection: "row", gap: 14, marginTop: 9, justifyContent: "flex-start" },
  commentAction: { flexDirection: "row", alignItems: "center", gap: 4 },
  commentActionText: { color: palette.primaryText, fontWeight: "700", fontSize: 12 },
  commentReply: { marginTop: 8, marginStart: 14, paddingStart: 10, paddingTop: 9, borderStartWidth: 2, borderStartColor: palette.primary, backgroundColor: palette.surface, borderRadius: 10 },
  commentFocused: { borderWidth: 2, borderColor: palette.primary },
  typeBadge: {
    alignSelf: "flex-start",
    backgroundColor: palette.surfaceElevated,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginBottom: 8
  },
  typeBadgeText: { fontSize: 12, fontWeight: "700", color: palette.primaryText },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  favBtnDetail: {
    width: 38, height: 38, borderRadius: 999, alignItems: "center", justifyContent: "center",
    backgroundColor: palette.surfaceElevated
  },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6 },
  metaText: { fontSize: 12, color: palette.textMuted, fontWeight: "600" },
  factsGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 14 },
  factCell: {
    flexGrow: 1, flexBasis: "30%", backgroundColor: palette.surfaceElevated,
    borderRadius: 14, paddingHorizontal: 10, paddingVertical: 8
  },
  factLabel: { fontSize: 12, color: palette.textMuted, fontWeight: "700" },
  factValue: { fontSize: 14, color: palette.text, fontWeight: "700", marginTop: 2 },
  locationText: { fontSize: 14, color: palette.text, fontWeight: "700", marginBottom: 4 },
  soldBanner: {
    backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.success, borderRadius: 20, padding: 12, marginBottom: 12,
    alignItems: "center"
  },
  contactRow: { flexDirection: "row", alignItems: "stretch", gap: 8, marginTop: 14 },
  contactPrimary: {
    flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    backgroundColor: palette.primary, paddingVertical: 14, borderRadius: 20
  },
  contactIconBtn: {
    width: 50, borderRadius: 20, alignItems: "center", justifyContent: "center"
  },
  contactMoreBtn: {
    width: 50, borderRadius: 20, alignItems: "center", justifyContent: "center",
    backgroundColor: palette.surfaceElevated
  },
  moreRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  moreBtn: { minHeight: 44, justifyContent: "center",
    flexDirection: "row", alignItems: "center", gap: 6,
    backgroundColor: palette.surfaceElevated, borderRadius: 999,
    paddingHorizontal: 12, paddingVertical: 9
  },
  moreBtnText: { fontSize: 12, fontWeight: "700", color: palette.text },
  phLabel: { fontSize: 16, fontWeight: "700", color: palette.primaryText, marginBottom: 6 },
  phTitle: {
    fontSize: 18, fontWeight: "900", color: palette.text, textAlign: "center",
    paddingHorizontal: 24, marginBottom: 6
  },
  stickyRow: { flexDirection: "row", alignItems: "stretch", gap: 8 },
  stickyIconBtn: {
    width: 50, borderRadius: 20, alignItems: "center", justifyContent: "center",
    backgroundColor: palette.surfaceElevated
  },
  priceRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 8
  },
  price: {
    fontSize: 26,
    fontWeight: "900",
    color: palette.primaryText
  },
  currency: {
    fontSize: 14,
    color: palette.textMuted
  },
  priceMuted: {
    fontSize: 16,
    color: palette.textMuted
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: safeRadius.lg,
    borderWidth: 1,
    marginTop: 10,
    backgroundColor: palette.primaryTintBg
  },
  badgeIcon: {
    fontSize: 26
  },
  badgeLabel: {
    fontWeight: "900",
    fontSize: 14,
    color: palette.text,
    textAlign: "auto"
  },
  badgeSub: {
    fontSize: 12,
    color: palette.textMuted,
    textAlign: "auto"
  },
  sectionTitle: {
    marginTop: 18,
    marginBottom: 8,
    fontSize: 16,
    fontWeight: "800",
    color: palette.text,
    textAlign: "auto"
  },
  desc: {
    color: palette.text,
    fontSize: 14,
    lineHeight: 22,
    textAlign: "auto"
  },
  sellerCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: palette.surface,
    padding: 12,
    borderRadius: safeRadius.lg,
    borderWidth: 1,
    borderColor: palette.border
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: palette.primary,
    justifyContent: "center",
    alignItems: "center"
  },
  avatarText: {
    color: palette.primaryFg,
    fontWeight: "900",
    fontSize: 16
  },
  sellerName: {
    fontWeight: "800",
    color: palette.text,
    textAlign: "auto"
  },
  sellerCity: {
    color: palette.textMuted,
    fontSize: 12,
    textAlign: "auto"
  },
  cta: {
    padding: 14,
    borderRadius: safeRadius.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 8
  },
  ctaText: {
    color: palette.onMedia,
    fontWeight: "900",
    fontSize: 14
  },
  shareBtn: {
    marginTop: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 12,
    borderRadius: safeRadius.md,
    backgroundColor: palette.surfaceElevated,
    borderWidth: 1,
    borderColor: palette.border
  },
  shareIcon: {
    fontSize: 16,
    color: palette.primaryText,
    fontWeight: "900"
  },
  shareText: {
    color: palette.text,
    fontWeight: "800",
    fontSize: 14
  },
  reportBtn: {
    marginTop: 8,
    padding: 10,
    borderRadius: safeRadius.md,
    borderWidth: 1,
    borderColor: palette.danger,
    alignItems: "center",
    backgroundColor: palette.surface
  },
  reportText: {
    color: palette.danger,
    fontWeight: "800",
    fontSize: 14
  },
  priceAlertBtn: {
    marginTop: 8,
    padding: 12,
    borderRadius: safeRadius.md,
    borderWidth: 1,
    borderColor: palette.primary,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: palette.primaryTintBg
  },
  priceAlertText: {
    color: palette.primaryText,
    fontWeight: "800",
    fontSize: 14
  },
  zoomBg: {
    flex: 1,
    backgroundColor: palette.brandBlack,
    justifyContent: "center",
    alignItems: "center"
  },
  zoomImg: {
    width: "100%",
    height: "80%"
  },
  zoomClose: {
    position: "absolute",
    top: 44,
    right: 18,
    width: 44,
    height: 44,
    borderRadius: 20,
    backgroundColor: palette.mediaOverlay,
    justifyContent: "center",
    alignItems: "center"
  },
  zoomCloseText: {
    color: palette.onMedia,
    fontSize: 26,
    fontWeight: "900",
    lineHeight: 28
  },
  model3dBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    position: "absolute",
    top: 54,
    right: 12,
    backgroundColor: palette.primary,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: safeRadius.full,
    shadowColor: palette.brandBlack,
    shadowOpacity: 0.25,
    shadowRadius: 6,
    shadowOffset: {
      width: 0,
      height: 2
    },
    elevation: 4
  },
  model3dText: {
    color: palette.onMedia,
    fontWeight: "900",
    fontSize: 12
  },
  pausedBanner: {
    backgroundColor: palette.primaryTintBg,
    borderColor: palette.warning,
    borderWidth: 1,
    padding: 10,
    borderRadius: safeRadius.md,
    marginBottom: 12,
    alignItems: "center"
  },
  pausedBannerText: {
    color: palette.warning,
    fontWeight: "900",
    fontSize: 14
  },
  followBtn: { minHeight: 44, justifyContent: "center",
    backgroundColor: palette.primary,
    borderRadius: safeRadius.full,
    paddingHorizontal: 12,
    paddingVertical: 6
  },
  followBtnActive: {
    backgroundColor: palette.surfaceElevated,
    borderWidth: 1,
    borderColor: palette.border
  },
  followBtnText: {
    color: palette.onPrimary,
    fontWeight: "900",
    fontSize: 12
  },
  priceAlertBtnActive: {
    backgroundColor: palette.warning,
    borderColor: palette.warning
  },
  openMapsBtn: {
    marginTop: 8,
    padding: 12,
    borderRadius: safeRadius.md,
    borderWidth: 1,
    borderColor: palette.primary,
    alignItems: "center",
    backgroundColor: palette.surface
  },
  openMapsText: {
    color: palette.primaryText,
    fontWeight: "800",
    fontSize: 14
  },
  priceModalBg: {
    flex: 1,
    backgroundColor: palette.mediaOverlay,
    justifyContent: "center",
    paddingHorizontal: 24
  },
  priceModalSheet: {
    backgroundColor: palette.surface,
    borderRadius: 18,
    padding: 18
  },
  priceModalTitle: {
    fontSize: 16,
    fontWeight: "900",
    color: palette.text,
    textAlign: "auto"
  },
  priceModalSub: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: 4,
    marginBottom: 12,
    textAlign: "auto"
  },
  priceModalInputWrap: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: palette.surfaceElevated,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.border,
    paddingHorizontal: 12
  },
  priceModalInput: {
    flex: 1,
    fontSize: 18,
    fontWeight: "900",
    color: palette.text,
    paddingVertical: 12
  },
  priceModalCurrency: {
    fontSize: 12,
    fontWeight: "800",
    color: palette.primaryText
  },
  priceModalBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 16,
    alignItems: "center"
  },
  priceModalBtnCancel: {
    backgroundColor: palette.surfaceElevated,
    borderWidth: 1,
    borderColor: palette.border
  },
  priceModalBtnOk: {
    backgroundColor: palette.primary
  },
  priceModalBtnTextCancel: {
    color: palette.text,
    fontWeight: "800",
    fontSize: 14
  },
  priceModalBtnTextOk: {
    color: palette.onPrimary,
    fontWeight: "900",
    fontSize: 14
  }
});