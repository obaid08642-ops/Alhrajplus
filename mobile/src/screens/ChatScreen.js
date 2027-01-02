// ChatScreen — Premium WhatsApp-grade design with typing/presence/last-seen/read receipts.
// Two views: conversations list  +  chat thread (selected by recOf(recOf(route).params).to or list tap).
import { useEffect, useRef, useState, useCallback, useMemo, useLayoutEffect } from "react";
import { showFeedback } from "../feedbackStore";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useI18n } from "../I18nContext";
import { AppState, View, Text, FlatList, TextInput, TouchableOpacity, Pressable, Image, ActivityIndicator, KeyboardAvoidingView, Platform, StatusBar, StyleSheet, RefreshControl, Modal, Linking, PanResponder, Animated, Share, I18nManager, BackHandler } from "react-native";
import StandaloneFloatingTabBar from "../components/StandaloneFloatingTabBar";
import { tabBarClearanceOf } from "../motionMath";

// FlatList perf defaults — defined once at module scope (same values as
// MoreScreens/OtherScreens FLAT_PERF).
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};
import { SvgXml } from "react-native-svg";
import { CHAT_BG_SVG, CHAT_BG_SVG_DARK } from "../components/chatBgSvg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation, useRoute, useFocusEffect } from "@react-navigation/native";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import { VideoView, useVideoPlayer } from "expo-video";
import * as Location from "expo-location";
import { randomUUID } from "expo-crypto";
// expo-audio v1.1+ removed the top-level `AudioModule`/`AudioRecorder`
// named exports. Use the documented functions + grab the native AudioRecorder
// constructor from the default-export module so the chat voice-record
// feature still works.
import AudioModuleDefault from "expo-audio/build/AudioModule";
import { requestRecordingPermissionsAsync, setAudioModeAsync, RecordingPresets } from "expo-audio";
const AudioRecorder = AudioModuleDefault?.AudioRecorder;
import { Send, Camera, MapPin, Mic, Search, ChevronLeft, ChevronRight, Check, CheckCheck, Image as ImageIcon, Plus, Languages, Phone, Video, MoreVertical, X, Play, Pause, Reply, Forward, Copy, Trash2, Flag, Star, Pencil, Pin, BellOff, Archive, FileText } from "lucide-react-native";
import api, { formatApiError, BACKEND_URL } from "../api";
import {
  CHAT_TEXT_MAX, normalizeConversations, openConversationBody,
  parseOpenConversation, maxSeq, receiptsBody, applyReceipts,
  liveLocationBody, parseLiveShareCreated, parseLiveShare,
} from "../chatContract";
import { SITE_URL, OWN_HOSTS } from "../siteConfig";
import { parseDeepLink, isPublicLinkScreen } from "../deepLink";
import { useCountry } from "../CountryContext";
import CaptionOverlay from "../components/CaptionOverlay";
import { useAuth } from "../AuthContext";
import { useChatSocket } from "../useChatSocket";
import { useThemeMode } from "../ThemeContext";
import { colors, radius, shadow } from "../theme";
import NativeVoiceCall from "../components/NativeVoiceCall";
import { callStartErrorText } from "../calls/callStartError";
import { createScreenQueue, queueStorageKey } from "../chatQueueWiring";
import { guestGate, createPendingAction } from "../guestGate";
import { resizeImageAsset } from "../mediaResize";
import { uploadSignedUri } from "../signedUpload";
import { ButtonProgressBar, Skeleton, ErrorState, useReducedMotion } from "../components/ui";
import { hapticSelection, hapticError } from "../haptics";
import { fetchConnectivity } from "../connectivity";
import { enqueueSyncTask } from "../syncWiring";
import { putMediaBlobFromUri, deleteMediaBlob } from "../mediaBlobStore";
import { makeIdempotencyKey } from "../syncEngine";
import { pickerOptions, validateAsset } from "../mediaCompression";
import PriceDisplay, { priceLabel } from "../components/PriceDisplay";
import { thumbUrl } from "../imageUrl";
import ChatSafetyBannerMobile, { ChatSafetyNoteMobile, ChatBlockedNoticeMobile, parseChatBlocked } from "../components/ChatSafetyBannerMobile";
import SafetyNoticeMobile from "../components/SafetyNoticeMobile";
import ReportDialogMobile from "../components/ReportDialogMobile";
import { blockedByMeOf } from "../reportReasons";
import { ViewingProposeModal } from "../components/TrustBitsMobile";
import {
  endNativeCall,
  ensureNativeCallSystem,
  showIncomingNativeCall,
  subscribeNativeCallEvents,
} from "../calls/nativeCallSystem";

// Audio player module for voice playback
import { useAudioPlayer } from "expo-audio";
import { nextVoiceRate } from "../callQuality";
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
// Server message shape -> bubble shape: kind + media descriptor
// (image/video/audio/document url), payload location/reply quote,
// epoch created_at, conversation_id, client_msg_id, status.
// Legacy fields (image/voice/location/ts) pass through unchanged.
const normalizeMsg = (raw) => {
  const m = recOf(raw);
  if (!idOf(m.id)) return null;
  const media = recOf(m.media);
  const mediaKind = ["image", "video", "audio", "document"].includes(media.kind) ? media.kind : "";
  const rawMediaUrl = mediaKind && typeof media.url === "string" ? media.url : "";
  const mediaUrl = rawMediaUrl.startsWith("/api/chat/media/")
    ? `${String(BACKEND_URL || "").replace(/\/$/, "")}${rawMediaUrl}`
    : urlOf(rawMediaUrl);
  const payload = recOf(m.payload);
  const quote = recOf(payload.reply_quote);
  const epochIso = typeof m.created_at === "number" && m.created_at > 0
    ? new Date(m.created_at).toISOString() : "";
  return {
    ...m,
    convo_id: idOf(m.convo_id) || idOf(m.conversation_id),
    kind: ["text", "image", "video", "audio", "document", "location", "system"].includes(m.kind) ? m.kind : "text",
    media: mediaUrl ? { ...media, kind: mediaKind, url: mediaUrl } : null,
    media_id: idOf(m.media_id) || idOf(media.id) || null,
    image: urlOf(m.image) || (mediaKind === "image" ? mediaUrl : null),
    voice: urlOf(m.voice) || (mediaKind === "audio" ? mediaUrl : null),
    video: urlOf(m.video) || (mediaKind === "video" ? mediaUrl : null),
    document: urlOf(m.document) || (mediaKind === "document" ? mediaUrl : null),
    voice_duration_ms: m.voice_duration_ms || (mediaKind === "audio" ? media.duration_ms : null) || null,
    location: m.location || (m.kind === "location" && payload.lat != null ? payload : null),
    reply_to: m.reply_to || (idOf(quote.id) ? quote : null),
    client_message_id: textOf(m.client_message_id, 128) || textOf(m.client_msg_id, 128),
    ts: m.ts || epochIso || m.created_at,
    created_at: epochIso || m.created_at,
    deleted: m.deleted === true || m.deleted_for_all === true,
    delivered: m.delivered === true || m.status === "delivered" || m.status === "seen",
    read: m.read === true || m.status === "seen",
  };
};
const normalizeMsgs = (list) => rowsOf(arrOf(list).map(normalizeMsg).filter(Boolean));
const sentMsgOf = (data) => normalizeMsg(recOf(data).message || data);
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

const NAV_ROUTES = ["Login", "CallHistory", "ListingDetail"];
const safeShadow = { card: {}, cardLarge: {}, ...recOf(shadow) };

function fmtLastSeen(iso, t) {
  const _ = t || ((s) => s);
  // Owner mandate: if we have NO last_seen, we must NOT pretend the user
  // is online. Show a neutral "غير متاح" instead.
  if (!iso) return _("غير متصل");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return _("غير متصل"); // i18n-allow: _ is the t() alias; invalid date: no display
  const now = new Date();
  const diff = (now - d) / 1000;
  if (diff < 60) return _("آخر ظهور قبل لحظات");
  if (diff < 3600) return `${_("آخر ظهور قبل")} ${Math.floor(diff / 60)} ${_("دقيقة")}`;
  if (diff < 86400) return `${_("آخر ظهور قبل")} ${Math.floor(diff / 3600)} ${_("ساعة")}`;
  if (diff < 604800) return `${_("آخر ظهور قبل")} ${Math.floor(diff / 86400)} ${_("يوم")}`;
  return `${_("آخر ظهور")} ${d.toLocaleDateString()}`;
}
/**
 * Toggle helper — applies the same logic as the backend (one reaction per user
 * per message) so the optimistic UI matches the eventual server state.
 */
function _toggleReactionLocal(prev, emoji, userId) {
  const next = { ...(prev || {}) };
  let sameExisted = false;
  for (const em of Object.keys(next)) {
    const users = (next[em] || []).filter(u => u !== userId);
    if (em === emoji && (next[em] || []).includes(userId)) sameExisted = true;
    if (users.length) next[em] = users; else delete next[em];
  }
  if (!sameExisted) {
    next[emoji] = [...(next[emoji] || []), userId];
  }
  return next;
}

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleTimeString("ar", {
    hour: "2-digit",
    minute: "2-digit"
  });
}

/**
 * Render message text with clickable URLs.
 * Splits on http(s)://... patterns and emits inline <Text onPress> spans.
 * Own-host Shaary links route INSIDE the app via onOpenLink (deep-link
 * parser, country rules included); foreign links open the browser.
 */
function renderLinkedText(text, isMine, palette, onOpenLink) {
  if (!text) return null;
  const URL_RX = /(https?:\/\/[^\s<>"']+)/g;
  const parts = text.split(URL_RX);
  const linkColor = isMine ? palette.onBubbleOwn : palette.primaryText;
  return parts.map((part, i) => {
    if (URL_RX.test(part)) {
      URL_RX.lastIndex = 0;
      return (
        <Text
          key={i}
          accessibilityRole="link"
          onPress={() => { if (!(onOpenLink && onOpenLink(part))) safeOpen(Linking, part).catch(() => {}); }}
          style={{ color: linkColor, textDecorationLine: "underline" }}
        >
          {part}
        </Text>
      );
    }
    URL_RX.lastIndex = 0;
    return part;
  });
}
function fmtDay(iso, t) {
  const tr = t || ((s) => s);
  if (!iso) return "";
  const d = new Date(iso);
  const today = new Date();
  const diff = (today - d) / 86400000;
  if (diff < 1 && d.getDate() === today.getDate()) return tr("اليوم");
  if (diff < 2) return tr("أمس");
  return dateTextOf(iso);
}
export default function ChatScreen() {
  const t = tOf(recOf(useI18n()).t);
  const themeMode = recOf(useThemeMode()); const isDark = themeMode.isDark === true; const palette = paletteOf(themeMode.palette);
const s = makeStyles(palette);
  
  const route = recOf(useRoute());
  const nav = recOf(useNavigation());
  // Mounted twice: ChatTab (bottom bar present) and stack "Chat"
  // (headerShown:false, no bottom bar). The stack list view used to
  // offer NO back button and NO bottom bar — after closing a thread
  // the user was trapped. Stack mode gets both below.
  const isStackChat = textOf(route.name, 80) === "Chat";
  const goBackOrHome = () => {
    try {
      if (typeof nav.canGoBack === "function" && nav.canGoBack()) nav.goBack();
      else if (typeof nav.reset === "function") nav.reset({ index: 0, routes: [{ name: "Main", params: { screen: "ChatTab" } }] });
    } catch (_) {}
  };
    const user = recOf(useAuth()).user || null;
  const chatSocket = useChatSocket();
  const insets = insetsOf(useSafeAreaInsets());
  const initialTo = idOf(recOf(recOf(route).params).to);
  const initialConvo = idOf(recOf(recOf(route).params).convo);
  const deepConvoTriedRef = useRef(new Set());
  const initialListingRec = recOf(recOf(recOf(route).params).listing); const initialListing = idOf(initialListingRec.id) ? initialListingRec : null;
  const initialIncomingCallId = idOf(recOf(recOf(route).params).call_id);
  const initialIncomingCallerName = textOf(recOf(recOf(route).params).caller_name, 120);
  const initialIncomingVideo = recOf(recOf(route).params).video === true;
  const initialAutoAccept = recOf(recOf(route).params).auto_accept === true;
  // When the user navigates from a listing detail "تواصل مع البائع" CTA we
  // already have seller_name/avatar/id in the route params. Use them
  // immediately so the thread opens INSTANTLY without waiting for the
  // `/users/{id}` fetch — which is what caused the blank-screen bug.
  const initialSellerName = textOf(recOf(recOf(route).params).seller_name, 120);
  const initialSellerAvatar = urlOf(recOf(recOf(route).params).seller_avatar);
  const [convos, setConvos] = useState([]);
  // Eagerly seed the active thread from route params on FIRST render so the
  // user goes straight to the conversation when arriving from a listing's
  // "تواصل مع البائع" button. Previously the screen flashed the conversation
  // list for ~1 frame because state was filled from a useEffect AFTER mount.
  const [activeOther, setActiveOther] = useState(() =>
    initialTo ? {
      id: initialTo,
      name: initialSellerName || t("مستخدم"),
      avatar: initialSellerAvatar,
    } : null
  );
  // S11: real cv_ id arrives from POST /chat/conversations below;
  // never invent a userA_userB id (history/WS 404'd on it).
  const [activeConvoId, setActiveConvoId] = useState(null);
  const [activeListing, setActiveListing] = useState(initialListing || null);
  const [loadingConvos, setLoadingConvos] = useState(true);
  const [convosError, setConvosError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [starred, setStarred] = useState(null);
  const toggleStarred = async () => {
    if (!tapGuard("chat-starred")) return; // double-tap guard
    if (starred !== null) { setStarred(null); return; }
    try {
      const { data } = await api.get("/chat/starred");
      setStarred(rowsOf(Array.isArray(data) ? data : recOf(data).items));
    } catch (_) { setStarred([]); }
  };
  // Global search across every own conversation (GET /chat/search):
  // server returns only the caller's own, non-left, non-hidden,
  // non-deleted messages; pages resume via next_cursor.
  const [globalSearch, setGlobalSearch] = useState(null); // {results, nextCursor}
  const runGlobalSearch = async (q, cursor = null) => {
    const query = textOf(q, 200).trim();
    if (query.length < 2) { setGlobalSearch(null); return; }
    try {
      const params = { q: query, limit: 20 };
      if (cursor) { params.before_at = cursor.before_at; params.before_id = cursor.before_id; }
      const { data } = await api.get("/chat/search", { params });
      const page = rowsOf(recOf(data).messages);
      const nc = recOf(recOf(data).next_cursor);
      const nextCursor = nc.before_at && idOf(nc.before_id)
        ? { before_at: nc.before_at, before_id: idOf(nc.before_id) } : null;
      setGlobalSearch(prev => ({
        q: query,
        results: cursor && prev ? rowsOf([...prev.results, ...page]) : page,
        nextCursor,
      }));
    } catch (_) { if (!cursor) setGlobalSearch({ q: query, results: [], nextCursor: null }); }
  };
  useEffect(() => {
    if (!user || search.trim().length < 2) { setGlobalSearch(null); return undefined; }
    const timer = setTimeout(() => runGlobalSearch(search), 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, user]);
  const convosInFlightRef = useRef(false);
  const convosQueuedRef = useRef(null);
  const loadConvos = useCallback(async () => {
    if (!user) { setLoadingConvos(false); return; }
    // Coalesce: the 8s focus poll + focus reload must not stack
    // duplicate concurrent list fetches on a slow network.
    if (convosInFlightRef.current) {
      convosQueuedRef.current = loadConvos;
      return;
    }
    convosInFlightRef.current = true;
    try {
      const {
        data
      } = await api.get("/chat/conversations", { params: showArchived ? { archived: 1 } : {} });
      const list = Array.isArray(data) ? data : (Array.isArray(data?.conversations) ? data.conversations : (Array.isArray(data?.items) ? data.items : []));
      const rows = rowsOf(normalizeConversations(list));
      setConvos(rows);
      setConvosError(false);
      // Notification deep link carries only the conversation id
      // (no peer id): open that exact thread once the list lands.
      if (initialConvo && !initialTo) {
        let found = rows.find(c => c && c.id === initialConvo);
        if (!found && !deepConvoTriedRef.current.has(initialConvo)) {
          // Archived or past the first inbox page: fetch that one
          // thread directly instead of silently opening nothing.
          deepConvoTriedRef.current.add(initialConvo);
          try {
            const one = await api.get("/chat/conversations", { params: { convo: initialConvo } });
            const oneData = recOf(one).data;
            const oneList = Array.isArray(oneData) ? oneData : (Array.isArray(recOf(oneData).conversations) ? recOf(oneData).conversations : []);
            const oneRows = rowsOf(normalizeConversations(oneList));
            found = oneRows.find(c => c && c.id === initialConvo);
            if (found) setConvos(prev => prev.some(c => c && c.id === found.id) ? prev : [found, ...prev]);
          } catch (_) { /* list stays usable */ }
        }
        if (found && found.other_id) {
          setActiveOther({ id: found.other_id, name: found.other_name || t("مستخدم"), avatar: found.other_avatar || null });
          setActiveConvoId(initialConvo);
        }
      }
    } catch (_) {
      setConvosError(true);
    } finally {
      convosInFlightRef.current = false;
      const queued = convosQueuedRef.current;
      convosQueuedRef.current = null;
      setLoadingConvos(false);
      setRefreshing(false);
      if (queued && queued !== loadConvos) queued();
    }
  }, [user, showArchived, initialConvo, initialTo, t]);
  const toggleConvoState = async (convo, patch) => {
    hapticSelection();
    const prevRows = convos;
    const apply = (row) => setConvos(prev => {
      const base = prev.filter(c => c.id !== convo.id);
      const next = !!row.archived === showArchived ? [...base, row] : base;
      return next.sort((a, b) => (b.pinned - a.pinned) || String(b.last_ts || "").localeCompare(String(a.last_ts || "")));
    });
    apply({ ...convo, ...patch }); // optimistic
    try {
      const { data } = await api.put(`/chat/conversations/${encId(convo.id)}/state`, patch);
      apply({ ...convo, pinned: data.pinned, archived: data.archived, muted: data.muted });
    } catch (_) {
      setConvos(prevRows); // rollback
      hapticError();
      showFeedback(t("خطأ"), t("تعذر تحديث المحادثة"));
    }
  };
  const convoLongPress = convo => {
    showFeedback(textOf(recOf(convo).other_name, 120) || t("المستخدم"), "", [
      { text: convo.pinned ? t("إلغاء التثبيت") : t("تثبيت المحادثة"), onPress: () => toggleConvoState(convo, { pinned: !convo.pinned }) },
      { text: convo.muted ? t("إلغاء الكتم") : t("كتم الإشعارات"), onPress: () => toggleConvoState(convo, { muted: !convo.muted }) },
      { text: convo.archived ? t("إلغاء الأرشفة") : t("أرشفة المحادثة"), onPress: () => toggleConvoState(convo, { archived: !convo.archived }) },
      { text: t("إلغاء"), style: "cancel" },
    ]);
  };
  const onConvosFocus = useCallback(() => {
    loadConvos();
    // Inbox socket cannot connect (per-conversation DO), so poll
    // while focused — web parity — instead of a stale/error list
    // that only a manual retry could heal.
    // Backgrounded app issues no polls; foreground refreshes via
    // the badge poller poke + next tick, and focus reloads anyway.
    // 15s (was 8s = 450 req/h focused): push + the 30s badge
    // poller are the instant paths; this list refresh only needs
    // to feel live, at 240 req/h.
    const timer = setInterval(() => {
      if (AppState.currentState === "active") loadConvos();
    }, 15000);
    return () => clearInterval(timer);
  }, [loadConvos]);
  useFocusEffect(onConvosFocus);

  // Keep the inbox live while it is open. The payload is normalized for both
  // current backend (`data`) and legacy mobile (`message`) shapes.
  useEffect(() => {
    if (!user) return undefined;
    const off = chatSocket.subscribe("message", event => {
      const message = normalizeMsg(event?.message || event?.data);
      if (!message?.convo_id) return;
      setConvos(current => {
        const index = current.findIndex(c => c.id === message.convo_id);
        const existing = index >= 0 ? current[index] : { id: message.convo_id, other_id: message.sender_id, other_name: message.sender?.name || t("مستخدم"), unread: 0 };
        const unread = message.sender_id !== user.id && message.convo_id !== activeConvoId ? (existing.unread || 0) + 1 : 0;
        const updated = { ...existing, last_message: message.text || t("[وسائط]"), last_ts: message.ts || message.created_at, unread };
        const rest = index >= 0 ? current.filter((_, i) => i !== index) : current;
        return [updated, ...rest];
      });
    });
    return () => off?.();
  }, [chatSocket.subscribe, user, activeConvoId, t]);

  // Hide the bottom tab bar whenever a 1:1 chat thread is open.
  // `nav` here IS the Tab navigator's screen-options interface (because
  // ChatScreen is mounted as <Tab.Screen name="ChatTab">). Setting
  // `tabBarStyle` directly on `nav` toggles it for the ChatTab route.
  // useLayoutEffect runs BEFORE paint → no flicker on enter/exit.
  useLayoutEffect(() => {
    const inThread = !!(activeOther && activeOther.id);
    nav.setOptions({ tabBarStyle: inThread ? { display: "none" } : undefined });
  }, [activeOther, nav]);
  // Restore when the screen blurs / unmounts (e.g. user swipes the tab
  // away while still inside a thread).
  useEffect(() => {
    return () => { try { nav.setOptions({ tabBarStyle: undefined }); } catch (_) {} };
  }, [nav]);

  // If user navigated with a target user, open that thread INSTANTLY using
  // any data we already have (from route params), then enrich asynchronously.
  useEffect(() => {
    if (!initialTo || !user) return;
    // 1) Sync state to current route params (handles re-navigation with a
    //    different seller after the screen was already mounted, and also
    //    covers the case where `user` arrived AFTER the lazy-init).
    const seed = {
      id: initialTo,
      name: initialSellerName || t("مستخدم"),
      avatar: initialSellerAvatar,
    };
    setActiveOther(prev => (prev && prev.id === initialTo ? prev : seed));
    if (initialListing) setActiveListing(initialListing);
    (async () => {
      try {
        const { data } = await api.post("/chat/conversations",
          openConversationBody({
            receiverId: initialTo,
            listingId: initialListing?.id || recOf(recOf(route).params).listing_id,
          }));
        const opened = parseOpenConversation(data);
        if (!opened) throw new Error("open_conversation_failed");
        {
          setActiveConvoId(opened.conversation_id);
          if (opened.other_name) {
            setActiveOther(prev => prev && prev.id === initialTo
              ? { ...prev, name: prev.name && prev.name !== t("مستخدم") ? prev.name : opened.other_name, avatar: prev.avatar || opened.other_avatar_url }
              : prev);
          }
        }
      } catch (_) {
        // Was swallowed: activeOther stayed set with no convo id, so
        // the list rendered with the tab bar hidden and no back —
        // a dead screen. Surface the error and restore the list.
        showFeedback(t("خطأ"), t("تعذر فتح المحادثة"));
        setActiveOther(prev => (prev && prev.id === initialTo ? null : prev));
      }
    })();
    // 2) Enrich profile in the background. If it fails, the seed values stay.
    (async () => {
      try {
        const { data: u } = await api.get(`/sellers/${encId(initialTo)}`);
        if (u && (u.name || u.avatar_url)) {
          setActiveOther(prev => prev && prev.id === initialTo ? {
            ...prev,
            name: u.name || prev.name,
            avatar: u.avatar_url || prev.avatar,
            verified: u.verified,
          } : prev);
        }
      } catch (_) {}
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTo, user, initialListing]);
  const openThread = (other, knownConvoId) => {
    if (!user || !other?.id) return;
    setActiveOther(other);
    if (knownConvoId) { setActiveConvoId(knownConvoId); return; }
    setActiveConvoId(null);
    (async () => {
      try {
        const { data } = await api.post("/chat/conversations",
          openConversationBody({ receiverId: other.id }));
        const opened = parseOpenConversation(data);
        if (!opened) throw new Error("open_conversation_failed");
        setActiveConvoId(opened.conversation_id);
      } catch (_) {
        showFeedback(t("خطأ"), t("تعذر فتح المحادثة"));
        setActiveOther(prev => (prev && prev.id === other.id ? null : prev));
      }
    })();
  };
  const closeThread = () => {
    setActiveOther(null);
    setActiveConvoId(null);
    setActiveListing(null);
    loadConvos();
  };
  // Android hardware/gesture back inside a thread must return to the
  // inbox (same as the header back), not jump to the first tab /
  // pop the whole stack Chat screen. Only claim back while a thread
  // is open; the list keeps the navigator default.
  const threadOpen = !!(activeConvoId && activeOther);
  useEffect(() => {
    if (!threadOpen) return undefined;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      closeThread();
      return true;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadOpen]);
  const filtered = useMemo(() => {
    if (!search) return convos;
    const q = search.toLowerCase().trim();
    return convos.filter(c => (c.other_name || "").toLowerCase().includes(q) || (c.last_message || "").toLowerCase().includes(q));
  }, [convos, search]);

  // Guest gate — AFTER all hooks so React's hook order stays stable when
  // user logs in/out without remounting the screen. Previously this returned
  // before useCallback/useEffect/useMemo were called, causing the dreaded
  // "rendered fewer hooks than expected" red-screen error on logout.
  if (!user) {
    return <View style={{ flex: 1, backgroundColor: palette.bg }}>
            {isStackChat ? <View style={[s.listHeader, { paddingTop: insets.top + 2 }]}>
                <Pressable accessibilityRole="button" accessibilityLabel={t("العودة")} onPress={goBackOrHome} style={{ minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center" }} hitSlop={8} testID="chat-list-back">
                    {I18nManager.isRTL ? <ChevronRight size={26} color={palette.text} /> : <ChevronLeft size={26} color={palette.text} />}
                </Pressable>
                <Text style={s.listTitle}>{t("الرسائل")}</Text>
            </View> : null}
            <View style={s.guestWrap} testID="chat-guest">
                <View style={s.guestIcon}>
                    <Send size={32} color={palette.primary} />
                </View>
                <Text style={s.guestTitle}>{t("الرسائل")}</Text>
                <Text style={s.guestSub}>{t("سجّل دخولك للتواصل مع البائعين والمشترين")}</Text>
                <TouchableOpacity onPress={() => { const ctx = { listingId: initialListing?.id || recOf(recOf(route).params).listing_id, sellerId: initialTo }; const gate = guestGate("contact", user, ctx); if (gate.requiresAuth) { const pending = createPendingAction("contact", ctx); if (pending) AsyncStorage.setItem("hp_pending_guest_action", JSON.stringify(pending)).catch(() => {}); } goNav(nav, "Login", { returnTo: "Chat", returnParams: { to: initialTo, listing_id: ctx.listingId } }); }} style={s.guestBtn} testID="chat-guest-login-btn" accessibilityRole="button">
                    <Text style={s.guestBtnText}>{t("تسجيل الدخول")}</Text>
                </TouchableOpacity>
            </View>
            {isStackChat ? <StandaloneFloatingTabBar activeKey="ChatTab" /> : null}
        </View>;
  }
  if (activeConvoId && activeOther) {
    return <ChatThread convoId={activeConvoId} other={activeOther} listing={activeListing} socket={chatSocket} incomingCallId={initialIncomingCallId} incomingCallerName={initialIncomingCallerName} incomingVideo={initialIncomingVideo} autoAcceptCall={initialAutoAccept} onBack={closeThread}
      onReadOptimistic={() => { const prev = convos.find(c => c.id === activeConvoId)?.unread || 0; setConvos(cs => cs.map(c => c.id === activeConvoId ? { ...c, unread: 0 } : c)); return prev; }}
      onReadRollback={(prev) => setConvos(cs => cs.map(c => c.id === activeConvoId ? { ...c, unread: prev || 0 } : c))} />;
  }
  return <View style={{
    flex: 1,
    backgroundColor: palette.bg
  }}>
            <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor={palette.bg} />
            <View style={[s.listHeader, {
      paddingTop: insets.top + 2
    }]}>
                {isStackChat ? <Pressable accessibilityRole="button" accessibilityLabel={t("العودة")} onPress={goBackOrHome} style={{ minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center" }} hitSlop={8} testID="chat-list-back">
                    {I18nManager.isRTL ? <ChevronRight size={26} color={palette.text} /> : <ChevronLeft size={26} color={palette.text} />}
                </Pressable> : null}
                <Text style={s.listTitle}>{t("الرسائل")}</Text>
                <Pressable onPress={toggleStarred} style={{ padding: 8, minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center" }} hitSlop={8} testID="chat-starred-toggle" accessibilityLabel={t("الرسائل المميزة")} accessibilityRole="button">
                    <Star size={22} color={starred !== null ? palette.primary : palette.textMuted} />
                </Pressable>
                <TouchableOpacity onPress={() => setShowArchived(v => !v)} style={{ padding: 8, minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center" }} hitSlop={8} testID="chat-archived-toggle" accessibilityLabel={t("المؤرشفة")} accessibilityRole="button">
                    <Archive size={22} color={showArchived ? palette.primary : palette.textMuted} />
                </TouchableOpacity>
                <TouchableOpacity onPress={() => goNav(nav, "CallHistory")} style={{ padding: 8, minWidth: 44, minHeight: 48, alignItems: "center", justifyContent: "center" }} hitSlop={8} testID="chat-call-history-btn" accessibilityLabel={t("سجل المكالمات الصوتية")} accessibilityRole="button">
                    <Phone size={22} color={palette.primary} />
                </TouchableOpacity>
                <View style={s.searchPillBtn}>
                    <Search size={18} color={palette.textMuted} />
                    <TextInput value={search} onChangeText={(v) => setSearch(textOf(v, 2000))} placeholder={t("ابحث عن محادثة...")} accessibilityLabel={t("ابحث عن محادثة...")} placeholderTextColor={palette.textMuted} style={s.searchInput} maxLength={2000} />
                </View>
            </View>
            {globalSearch && search.trim().length >= 2 ? <FlatList data={globalSearch.results} keyExtractor={(m, i) => idOf(recOf(m).id) || `row-${i}`} {...FLAT_PERF} testID="chat-global-search-results" contentContainerStyle={{ paddingBottom: tabBarClearanceOf(insets.bottom) }} ListHeaderComponent={<Text style={{ padding: 14, fontWeight: "700", color: palette.textMuted, fontSize: 12 }}>{t("نتائج البحث")}</Text>} ListEmptyComponent={<Text accessibilityLiveRegion="polite" style={{ padding: 24, textAlign: "center", color: palette.textMuted }}>{t("لا نتائج")}</Text>} ListFooterComponent={globalSearch.nextCursor ? <TouchableOpacity testID="chat-global-search-more" onPress={() => runGlobalSearch(globalSearch.q, globalSearch.nextCursor)} style={{ padding: 14, minHeight: 48, alignItems: "center" }} accessibilityRole="button"><Text style={{ color: palette.primaryText, fontWeight: "700" }}>{t("عرض المزيد")}</Text></TouchableOpacity> : null} renderItem={({ item: m }) => { const c = convos.find(x => x.id === (m.conversation_id || m.convo_id)); const otherId = c ? c.other_id : idOf(m.other_id); const otherName = c ? c.other_name : textOf(m.other_name, 120); return <TouchableOpacity disabled={!otherId} testID={`global-search-msg-${m.id}`} onPress={() => otherId && openThread({ id: otherId, name: otherName, avatar: c ? c.other_avatar : null, verified: c ? c.other_verified : false }, c ? c.id : (m.conversation_id || m.convo_id))} style={{ flexDirection: "row", gap: 8, padding: 14, minHeight: 48, borderBottomWidth: 1, borderBottomColor: palette.border, opacity: otherId ? 1 : 0.6 }} accessibilityRole="button"><Search size={18} color={palette.textMuted} /><View style={{ flex: 1, minWidth: 0 }}><Text numberOfLines={2} style={{ color: palette.text, fontSize: 14 }}>{m.text || t("محادثة")}</Text><Text style={{ color: palette.textMuted, fontSize: 12 }}>{otherName || ""}</Text></View></TouchableOpacity>; }} /> : starred !== null ? <FlatList data={starred} keyExtractor={(m, i) => idOf(recOf(m).id) || `row-${i}`} {...FLAT_PERF} testID="chat-starred-list" contentContainerStyle={{ paddingBottom: tabBarClearanceOf(insets.bottom) }} ListEmptyComponent={<Text accessibilityLiveRegion="polite" style={{ padding: 24, textAlign: "center", color: palette.textMuted }}>{t("لا توجد بيانات بعد")}</Text>} renderItem={({ item: m }) => { const c = convos.find(x => x.id === m.convo_id); return <TouchableOpacity disabled={!c} testID={`starred-msg-${m.id}`} onPress={() => c && openThread({ id: c.other_id, name: c.other_name, avatar: c.other_avatar, verified: c.other_verified }, c.id)} style={{ flexDirection: "row", gap: 8, padding: 14, minHeight: 48, borderBottomWidth: 1, borderBottomColor: palette.border, opacity: c ? 1 : 0.6 }} accessibilityRole="button"><Star size={18} color={palette.warning} fill={palette.warning} /><View style={{ flex: 1, minWidth: 0 }}><Text numberOfLines={2} style={{ color: palette.text, fontSize: 14 }}>{m.text || t("محادثة")}</Text><Text style={{ color: palette.textMuted, fontSize: 12 }}>{c?.other_name || ""} {(m.ts || m.created_at || "").slice(0, 16).replace("T", " ")}</Text></View></TouchableOpacity>; }} /> : loadingConvos && convos.length === 0 ? <View testID="chat-list-skeleton" style={{ padding: 14 }}><Skeleton variant="list" lines={6} /></View>
            : convosError && convos.length === 0 ? <View testID="chat-list-error" style={{ padding: 14 }}>
                <ErrorState title={t("تعذر تحميل المحادثات")} retryLabel={t("إعادة المحاولة")}
                    onRetry={() => { setLoadingConvos(true); loadConvos(); }} />
              </View>
            : filtered.length === 0 ? <View style={s.empty}>
                    <View style={s.emptyIcon}><Send size={32} color={palette.primary} /></View>
                    <Text style={s.emptyTitle}>{search ? t("لا نتائج") : t("لا توجد محادثات بعد")}</Text>
                    <Text style={s.emptySub}>{t("تواصل مع البائعين من صفحة الإعلان")}</Text>
                </View> : <FlatList data={filtered} keyExtractor={(c, i) => idOf(recOf(c).id) || `row-${i}`} {...FLAT_PERF} contentContainerStyle={{
      paddingBottom: tabBarClearanceOf(insets.bottom)
    }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => {
      setRefreshing(true);
      loadConvos();
    }} tintColor={palette.primary} />} renderItem={({
      item
    }) => <ConvoRow convo={item} onLongPress={() => convoLongPress(item)} onPress={() => openThread({
      id: item.other_id,
      name: item.other_name,
      avatar: item.other_avatar,
      verified: item.other_verified
    }, item.id)} />} ItemSeparatorComponent={() => <View style={s.sep} />} />}
            {isStackChat ? <StandaloneFloatingTabBar activeKey="ChatTab" /> : null}
        </View>;
}

// =============== Conversation Row ===============
function ConvoRow({
  convo,
  onPress,
  onLongPress
}) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  const bubbleNav = recOf(useNavigation());
  const { setCountry: setBrowseCountry } = useCountry();
  const openChatLink = (url) => {
    try {
      const parsed = parseDeepLink(url, OWN_HOSTS);
      if (!parsed.ok || typeof bubbleNav.navigate !== "function") return false;
      if (parsed.country && isPublicLinkScreen(parsed.screen)) {
        try { setBrowseCountry(parsed.country, { source: "link" }); } catch (_) {}
      }
      bubbleNav.navigate(parsed.screen, parsed.params);
      return true;
    } catch (_) { return false; }
  };
  
  const unread = convo.unread || 0;
  return <TouchableOpacity onPress={onPress} onLongPress={onLongPress} activeOpacity={0.7} style={s.convoRow} testID={`convo-row-${convo.id}`} accessibilityRole="button">
            <View style={s.avatarWrap}>
                {convo.other_avatar ? <Image source={{
        uri: thumbUrl(convo.other_avatar, 200)
      }} style={s.avatar} /> : <View style={[s.avatarGrad, { backgroundColor: palette.primary }]}>
                        <Text style={s.avatarText}>{(convo.other_name || "?").slice(0, 1)}</Text>
                    </View>}
                {convo.online && <View style={s.onlineDot} />}
            </View>
            <View style={{
      flex: 1,
      minWidth: 0
    }}>
                <View style={s.convoTop}>
                    <Text style={s.convoName} numberOfLines={1}>{convo.other_name || t("مستخدم")}</Text>
                    {convo.pinned ? <Pin size={16} color={palette.primaryText} accessibilityLabel={t("مثبتة")} /> : null}
                    {convo.muted ? <BellOff size={16} color={palette.textMuted} accessibilityLabel={t("مكتومة")} /> : null}
                    <Text style={s.convoTime}>{fmtTime(convo.last_message_at || convo.last_ts)}</Text>
                </View>
                <View style={s.convoBottom}>
                    <Text style={[s.convoMsg, unread > 0 && {
          fontWeight: "800",
          color: palette.text
        }]} numberOfLines={1}>
                        {convo.last_message_type === "image" ? t("صورة") : convo.last_message_type === "voice" ? t("رسالة صوتية") : convo.last_message_type === "location" ? t("الموقع") : convo.last_message || "..."}
                    </Text>
                    {unread > 0 && <View style={s.unreadBadge}>
                            <Text style={s.unreadText}>{unread > 99 ? "99+" : unread}</Text>
                        </View>}
                </View>
            </View>
        </TouchableOpacity>;
}

// =============== Chat Thread (single conversation) ===============
function ChatThread({
  convoId,
  other,
  listing,
  socket,
  incomingCallId,
  incomingCallerName,
  incomingVideo,
  autoAcceptCall,
  onBack,
  onReadOptimistic,
  onReadRollback
}) {
  const i18n = recOf(useI18n()); const t = tOf(i18n.t); const lang = langOf(i18n.lang);
  const themeMode = recOf(useThemeMode()); const isDark = themeMode.isDark === true; const palette = paletteOf(themeMode.palette);
const s = makeStyles(palette);
  const nativeCallLabels = useMemo(() => ({
    appName: "Shaary",
    alertTitle: t("إذن حساب الاتصال"),
    alertDescription: t("يحتاج شاري إذنًا لإظهار وإدارة المكالمات الصوتية الواردة."),
    cancelButton: t("إلغاء"),
    okButton: t("متابعة"),
    channelName: t("المكالمات الصوتية"),
    notificationTitle: t("مكالمة صوتية جارية في شاري"),
  }), [t]);
  
  const user = recOf(useAuth()).user || null;
  const nav = recOf(useNavigation());
  const insets = insetsOf(useSafeAreaInsets());
  // Per-conversation socket (Workers ChatDO rejects a global one);
  // the parent list socket stays unconnected and polling covers it.
  const threadSocket = useChatSocket(convoId);
  const socketRec = recOf(threadSocket); const wsSend = fnOf(socketRec.send); const subscribe = fnOf(socketRec.subscribe); const connected = socketRec.connected === true; const reconnecting = socketRec.reconnecting === true;
  const [messages, setMessages] = useState([]);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // Web parity: in-thread search + per-message translation.
  const [threadSearch, setThreadSearch] = useState({ q: "", results: null });
  const [highlightedMsgId, setHighlightedMsgId] = useState(null);
  const [translations, setTranslations] = useState({});
  const runThreadSearch = async (rawQ) => {
    const q = textOf(rawQ, 200); // input cap
    setThreadSearch({ q, results: null });
    if (!q || q.trim().length < 2 || !convoId) return;
    try {
      const { data } = await api.get(`/chat/conversations/${encId(convoId)}/search`, { params: { q: q.trim() } });
      setThreadSearch({ q: textOf(q, 200), results: rowsOf(recOf(data).messages) });
    } catch (_) { setThreadSearch({ q, results: [] }); }
  };
  const translateMsg = async (m) => {
    if (!m?.text) return;
    if (translations[m.id]) { showFeedback(t("ترجمة"), textOf(translations[m.id], 2000)); return; }
    try {
      const { data } = await api.post("/ai/translate", { text: m.text, target_lang: lang });
      setTranslations(prev => ({ ...prev, [m.id]: data.text }));
      showFeedback(t("ترجمة"), textOf(recOf(data).text, 2000));
    } catch (_) { showFeedback(t("خطأ"), t("تعذرت الترجمة")); }
  };
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [presence, setPresence] = useState({
    online: false,
    last_seen: null
  });
  const [blocked, setBlocked] = useState(false);
  const [otherTyping, setOtherTyping] = useState(false);
  const [otherActivity, setOtherActivity] = useState("typing");
  const [editing, setEditing] = useState(null);
  const [chatBlocked, setChatBlocked] = useState(null); // Task B hard-block verdict + draft
  const [guardian, setGuardian] = useState(null); // Novel3 guardian hold
  const [guardianLeft, setGuardianLeft] = useState(0);
  const [reportDialog, setReportDialog] = useState(null);
  useEffect(() => {
    if (!guardian) return undefined;
    const tick = () => setGuardianLeft(Math.max(0,
      Math.ceil((guardian.holdUntil - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [guardian]);
  const [recording, setRecording] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [voiceCallVisible, setVoiceCallVisible] = useState(false);
  const [callVideo, setCallVideo] = useState(false);
  const [incomingCall, setIncomingCall] = useState(null);
  const [incomingCallAccepted, setIncomingCallAccepted] = useState(false);
  const [outgoingCall, setOutgoingCall] = useState(null);
  const [activeCallSignal, setActiveCallSignal] = useState(null);
  const [nativeCallSignals, setNativeCallSignals] = useState([]);
  // Double-tap call guard: two taps raced two POST /voice/calls
  // (second errored busy over the ringing first, or rang twice).
  const callStartRef = useRef(false);
  const [callStarting, setCallStarting] = useState(false);
  const startCall = async (kind) => {
    if (callStartRef.current || voiceCallVisible) return;
    callStartRef.current = true;
    setCallStarting(true);
    setCallVideo(kind === "video");
    setIncomingCall(null);
    setActiveCallSignal(null);
    setNativeCallSignals([]);
    try {
      const { data } = await api.post("/voice/calls", { receiver_id: other.id, ...(listing?.id ? { listing_id: listing.id } : {}), kind, client_call_id: randomUUID() });
      const realId = recOf(data).call?.id;
      if (!realId) throw new Error("call_start_failed");
      setOutgoingCall({ call_id: realId });
      setVoiceCallVisible(true);
    } catch (err) {
      showFeedback(t("خطأ"), t(callStartErrorText(err) || "تعذر بدء المكالمة"));
    } finally {
      callStartRef.current = false;
      setCallStarting(false);
    }
  };
  // S12: system call-UI mute (CallKit/ConnectionService) bridged to
  // NativeVoiceCall; it used to be dropped here so the mic stayed
  // live while the system UI showed muted.
  const [systemMute, setSystemMute] = useState(null);
  const acceptingCallRef = useRef(null);
  const enqueueNativeCallSignal = useCallback((event) => {
    if (!event?.call_id || !event?.type) return;
    const key = `${event.type}:${event.call_id}:${JSON.stringify(event.data || {})}`;
    // Toggle signals repeat identical payloads; never dedupe them.
    const toggle = event.type === "call_mute" || event.type === "call_video_toggle";
    setNativeCallSignals(previous => !toggle && previous.some(item => `${item.type}:${item.call_id}:${JSON.stringify(item.data || {})}` === key) ? previous : [...previous, event].slice(-64));
  }, []);
  const incomingRingtone = useAudioPlayer(require("../../assets/audio/alhrajplus-call-ringtone.mp3"));
  const isSystemCallId = useCallback((value) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value || ""), []);
  // Reply-to state — was missing in last build which caused
  // "Property 'replyTo' doesn't exist" crash at line 805 when the composer
  // tried to render the reply preview.
  const [replyTo, setReplyTo] = useState(null);
  const [showActions, setShowActions] = useState(false);
  const [showViewing, setShowViewing] = useState(false);
  // Long-press action sheet: when set, shows {message, options[]}
  const [longPressMsg, setLongPressMsg] = useState(null);
  // Forward picker: when set to a message object, shows the contact picker modal
  const [forwardSrc, setForwardSrc] = useState(null);
  const [pinnedMsgs, setPinnedMsgs] = useState([]);
  const [pendingImage, setPendingImage] = useState(null); // {asset} preview-before-send
  const [imageCaption, setImageCaption] = useState("");
  useEffect(() => {
    if (!convoId) { setPinnedMsgs([]); return undefined; }
    let cancelled = false;
    api.get(`/chat/conversations/${encId(convoId)}/pinned`)
      .then(({ data }) => { if (!cancelled) setPinnedMsgs(normalizeMsgs(data?.messages)); })
      .catch(() => { if (!cancelled) setPinnedMsgs([]); });
    return () => { cancelled = true; };
  }, [convoId]);
  const togglePin = async (message) => {
    const isPinned = pinnedMsgs.some(x => x.id === message.id);
    try {
      const { data } = await api.post(`/chat/messages/${encId(message.id)}/pin`, { pinned: !isPinned });
      const ids = Array.isArray(data?.pinned_message_ids) ? data.pinned_message_ids : null;
      setPinnedMsgs(prev => {
        const next = data?.pinned ? [message, ...prev.filter(x => x.id !== message.id)]
          : prev.filter(x => x.id !== message.id);
        return ids ? next.filter(x => ids.includes(x.id))
          .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) : next;
      });
    } catch (e) {
      showFeedback(t("خطأ"), statusOf(e) === 409
        ? t("الحد الأقصى 5 رسائل مثبتة") : t("تعذر تثبيت الرسالة"));
    }
  };
  // Lightbox state — when set to an image URL, shows full-screen image modal.
  // Missing useState caused "Property 'lightbox' doesn't exist" crash.
  const [lightbox, setLightbox] = useState(null);
  const listRef = useRef(null);
  const isAtBottomRef = useRef(true);
  const didInitialScrollRef = useRef(false);
  const typingTimerRef = useRef(null);
  const lastTypingSentRef = useRef(0);
  // Fallback outbox key is country+user+convo stamped exactly like
  // the screen queue (plus a suffix so the two stores never mix).
  // The old unscoped `hp_chat_outbox_<convo>` key is never read or
  // written again: its items are unattributable to an account, so
  // draining them under whoever is signed in is a cross-account
  // leak. When country/user is unknown this is null and the
  // fallback fails closed instead of writing an unscoped queue.
  const stampedKey = queueStorageKey(user?.country_code, convoId, user?.id); // account country, not browsing
  const outboxKey = stampedKey ? `${stampedKey}_fallback` : null;

  // Offline queue wiring (chatQueueWiring): country+user+convo scoped
  // AsyncStorage outbox, same client_message_id on retry.
  const screenQueue = useMemo(() => createScreenQueue({
    storage: AsyncStorage,
    countryCode: user?.country_code,
    convoId,
    userId: user?.id,
    isOnline: async () => (await fetchConnectivity()).online !== false,
    send: async (payload) => {
      const { data } = await api.post("/chat/send", {
        ...payload,
        reply_to: payload.reply_to ? { id: payload.reply_to } : null,
      });
      const sent = sentMsgOf(data);
      if (sent) setMessages(prev => prev.map(m => m.client_message_id === payload.client_message_id
        ? { ...sent, pending: false, queued: false, failed: false } : m));
      return true;
    },
  }), [user?.country_code, user?.id, convoId]);

  // Returns true only when the item actually landed in a durable
  // queue — the caller must not show queued:true on a refused or
  // failed enqueue (full queue, storage error, no scoped key).
  const queueForRetry = useCallback(async (item) => {
    if (screenQueue) {
      const queued = await screenQueue.queue.enqueue({
        ...item, reply_to: item.reply_to?.id || null,
      }).catch(() => null);
      if (queued) return true;
    }
    if (!outboxKey) return false; // fail closed: never write an unscoped queue
    try {
      const parsed = safeParse(await AsyncStorage.getItem(outboxKey), []);
      const existing = Array.isArray(parsed)
        ? parsed.filter(x => x && typeof x === "object") : [];
      // S21: never slice(-50) — refuse new instead of dropping oldest.
      const deduped = existing.filter(x => x.client_message_id !== item.client_message_id);
      if (deduped.length >= 50) return false;
      const next = [...deduped, item];
      await AsyncStorage.setItem(outboxKey, JSON.stringify(next));
      return true;
    } catch (_) { return false; }
  }, [outboxKey, screenQueue]);

  // Chat-media offline producer: the sync engine's chat_media
  // executor existed with no producer, so a failed image/video/
  // document/voice/location send was simply lost. On a transient
  // failure (offline, 5xx, 408, 429) the media is stored durably
  // (blob cap in mediaBlobStore) and queued under the SAME
  // client_message_id as the live attempt, so a lost-ack retry can
  // never duplicate. Permanent rejections (blocked/invalid) are
  // never queued. Over-cap media refuses visibly instead of
  // queueing a URI the OS may reclaim.
  const queueChatMedia = useCallback(async (job) => {
    let blobRef = null;
    if (!job.mediaId && job.uri) {
      blobRef = makeIdempotencyKey("blob");
      const stored = await putMediaBlobFromUri(blobRef, job.uri, { type: job.mimeType || "" })
        .catch(() => ({ ok: false, reason: "storage" }));
      if (!stored.ok) return { queued: false, reason: stored.reason || "storage" };
    }
    if (!job.mediaId && !blobRef && !job.location) return { queued: false, reason: "invalid" };
    const r = await enqueueSyncTask({
      kind: "chat_media",
      lane: `chat:${convoId || other.id}`,
      idempotency_key: job.clientMessageId,
      blob_ref: blobRef,
      payload: {
        receiver_id: other.id,
        listing_id: listing?.id || null,
        kind: job.kind,
        text: job.text || "",
        mime_type: job.mimeType || null,
        duration_ms: job.durationMs || null,
        voice_duration_ms: job.kind === "audio" ? (job.durationMs || null) : null,
        location: job.location || null,
        media_id: job.mediaId || null,
        width: job.width || null,
        height: job.height || null,
      },
    }).catch(() => null);
    if (!r || !r.ok) {
      if (blobRef) deleteMediaBlob(blobRef).catch(() => {});
      return { queued: false, reason: (r && r.reason) || "no_session" };
    }
    // Queued bubble so the sender sees the media is saved, not lost.
    setMessages(m => [...m, {
      id: job.clientMessageId,
      client_message_id: job.clientMessageId,
      sender_id: user.id,
      receiver_id: other.id,
      kind: job.kind,
      text: job.text || "",
      image: job.kind === "image" ? job.uri : null,
      voice: job.kind === "audio" ? job.uri : null,
      video: job.kind === "video" ? job.uri : null,
      document: job.kind === "document" ? job.uri : null,
      location: job.location || null,
      voice_duration_ms: job.kind === "audio" ? (job.durationMs || null) : null,
      created_at: new Date().toISOString(),
      reactions: {},
      pending: true,
      queued: true,
    }]);
    return { queued: r.ok === true };
  }, [convoId, other.id, listing?.id, user.id]);
  const mediaSendFailed = useCallback(async (error, job, errorLabel) => {
    const status = error?.response?.status ?? error?.status;
    const transient = !status || status >= 500 || status === 408 || status === 429;
    if (transient) {
      const r = await queueChatMedia(job);
      if (r.queued) {
        showFeedback(t("حُفظ على الجهاز وسيُرسل عند عودة الاتصال"));
        return;
      }
      if (r.reason === "too_large") {
        showFeedback(t("خطأ"), t("الوسائط أكبر من أن تُحفظ للإرسال لاحقًا — حاول مجددًا عند عودة الاتصال"));
        return;
      }
    }
    showFeedback(t("خطأ"), errorLabel);
  }, [queueChatMedia, t]);

  const flushOutbox = useCallback(async () => {
    // Country+user-scoped queue first, then this account's stamped
    // fallback items only (never legacy unscoped items: unattributable).
    if (screenQueue) { try { await screenQueue.flush(); } catch (_) {} }
    if (!outboxKey) return 0;
    let queued = [];
    try {
      const parsed = safeParse(await AsyncStorage.getItem(outboxKey), []);
      queued = Array.isArray(parsed)
        ? parsed.filter(x => x && typeof x === "object") : [];
    } catch (_) { queued = []; }
    if (!queued.length) return 0;
    const remaining = [];
    for (const item of queued) {
      try {
        const { data } = await api.post("/chat/send", {
          receiver_id: item.receiver_id,
          listing_id: item.listing_id || null,
          text: item.text,
          reply_to: item.reply_to || null,
          client_message_id: item.client_message_id,
        });
        const sent = sentMsgOf(data);
        if (sent) setMessages(prev => prev.map(m => m.id === item.client_message_id ? { ...sent, pending: false, failed: false } : m));
      } catch (_) { remaining.push(item); }
    }
    try { await AsyncStorage.setItem(outboxKey, JSON.stringify(remaining)); } catch (_) {}
    return remaining.length;
  }, [outboxKey, screenQueue]);

  const outboxFailRef = useRef(0);
  useEffect(() => {
    // Bounded retry (quota audit post-757): a queued message that
    // keeps failing (offline/429) was re-POSTed every 8s for as
    // long as the thread stayed open. Back off 8s -> 16 -> 32 ->
    // 64s cap; a successful/empty flush resets the ladder. The
    // sync engine + foreground flush remain the other paths.
    let cancelled = false;
    let timer = null;
    const run = async () => {
      const remaining = await flushOutbox();
      if (cancelled) return;
      if (remaining > 0) {
        outboxFailRef.current = Math.min(outboxFailRef.current + 1, 3);
      } else {
        outboxFailRef.current = 0;
      }
      timer = setTimeout(run, 8000 * 2 ** outboxFailRef.current);
    };
    run();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [flushOutbox]);

  // Load history
  const historyInFlightRef = useRef(false);
  const historyQueuedRef = useRef(null);
  const receiptSeqRef = useRef({ convoId: null, seq: 0 });
  const loadHistory = useCallback(async () => {
    if (!convoId) { setLoading(false); return; }
    if (historyInFlightRef.current) {
      // Conversation switch mid-flight: load the new thread next.
      historyQueuedRef.current = loadHistory;
      return;
    }
    historyInFlightRef.current = true;
    try {
      const {
        data
      } = await api.get(`/chat/messages/${encId(convoId)}`);
      const list = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : (Array.isArray(data?.items) ? data.items : []));
      const normalized = normalizeMsgs(list);
      setMessages(prev => {
        const pending = prev.filter(m => m.pending || String(m.id).startsWith("tmp_"));
        const merged = new Map(normalized.map(m => [m.id, m]));
        pending.forEach(m => merged.set(m.id, m));
        return Array.from(merged.values()).sort((a, b) => (a.seq || 0) - (b.seq || 0));
      });
      setHasMoreOlder(data?.has_more === true);
      const seq = Math.max(maxSeq(normalized),
        Number.isSafeInteger(data?.last_seq) ? data.last_seq : 0);
      // Receipts are a WRITE: the disconnected 8s poll used to
      // re-PUT the same read_seq forever. Only send when the tail
      // actually advanced past what we already receipted.
      if (receiptSeqRef.current.convoId !== convoId) {
        receiptSeqRef.current = { convoId, seq: 0 };
      }
      if (seq > receiptSeqRef.current.seq) {
        receiptSeqRef.current = { convoId, seq };
        wsSend({ type: "read", convo_id: convoId, seq });
        const body = receiptsBody(seq);
        const prevUnread = onReadOptimistic?.();
        if (body) api.put(`/chat/conversations/${encId(convoId)}/state`, body)
          .catch(() => {
            receiptSeqRef.current = { convoId, seq: 0 };
            onReadRollback?.(prevUnread);
          });
      }
    } catch (_) {} finally {
      historyInFlightRef.current = false;
      const queued = historyQueuedRef.current;
      historyQueuedRef.current = null;
      setLoading(false);
      if (queued && queued !== loadHistory) queued();
    }
  }, [convoId, wsSend]);
  const loadOlder = useCallback(async () => {
    if (!convoId || loadingOlder || !hasMoreOlder) return;
    const oldestSeq = messages.find(m => m.seq > 0)?.seq;
    if (!oldestSeq) { setHasMoreOlder(false); return; }
    setLoadingOlder(true);
    try {
      const { data } = await api.get(`/chat/messages/${encId(convoId)}`,
        { params: { before_seq: oldestSeq, limit: 50 } });
      const older = normalizeMsgs(data?.messages);
      if (!older.length) setHasMoreOlder(false);
      else setMessages(prev => {
        const merged = new Map([...older, ...prev].map(m => [m.id, m]));
        return Array.from(merged.values()).sort((a, b) => (a.seq || 0) - (b.seq || 0));
      });
      setHasMoreOlder(data?.has_more === true);
    } catch (_) { setHasMoreOlder(false); }
    finally { setLoadingOlder(false); }
  }, [convoId, loadingOlder, hasMoreOlder, messages]);

  // Load presence
  const loadPresence = useCallback(async () => {
    try {
      const {
        data
      } = await api.get(`/chat/presence/${encId(other.id)}`);
      setPresence({
        online: !!data.online,
        last_seen: data.last_seen
      });
    } catch (_) {}
  }, [other.id]);
    useEffect(() => { loadHistory(); loadPresence(); }, [loadHistory, loadPresence]);
  useEffect(() => {
    const beat = () => {
      if (AppState.currentState !== "active") return;
      api.post("/chat/presence", {}).catch(() => {});
    };
    beat();
    // 45s beat inside the 60s server online window (web parity):
    // 80 beats/h instead of 120, each beat = 2 D1 writes.
    const timer = setInterval(beat, 45000);
    return () => clearInterval(timer);
  }, []);
  // Block status for this participant (GET /blocks/{id}/status) so the
  // thread can show the blocked state and offer unblock instead of only
  // ever offering "block".
  useEffect(() => {
    let alive = true;
    api.get(`/blocks/${encId(other.id)}/status`)
      .then(({ data }) => { if (alive) setBlocked(blockedByMeOf(data)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [other.id]);
  const toggleBlock = async () => {
    try {
      if (blocked) {
        await api.delete(`/blocks/${encId(other.id)}`);
        setBlocked(false);
        showFeedback(t("تم إلغاء حظر المستخدم"));
      } else {
        await api.post(`/blocks/${encId(other.id)}`);
        setBlocked(true);
        showFeedback(t("تم حظر المستخدم"));
      }
    } catch (_) {
      showFeedback(t("خطأ"), blocked ? t("تعذر إلغاء الحظر") : t("تعذر الحظر"));
    }
  };

  // REST remains authoritative for messages. Poll only while the real-time
  // channel reconnects so an intermittent socket cannot make chat appear dead.
  useEffect(() => {
    if (connected) return undefined;
    const timer = setInterval(() => {
      if (AppState.currentState === "active") loadHistory();
    }, 8000);
    return () => clearInterval(timer);
  }, [connected, loadHistory]);

  useEffect(() => {
    const shouldRing = !!incomingCall?.call_id && !incomingCallAccepted;
    try {
      if (shouldRing) {
        incomingRingtone.loop = true;
        incomingRingtone.play();
      } else incomingRingtone.pause();
    } catch (_) {}
    return () => { try { incomingRingtone.pause(); } catch (_) {} };
  }, [incomingCall?.call_id, incomingCallAccepted, incomingRingtone]);

  // A notification can open the app after the sender already emitted SDP/ICE.
  // Recover the short-lived authorized queue before asking the user to answer.
  const recoveredIncomingCallRef = useRef(null);
  useEffect(() => {
    if (!incomingCallId || recoveredIncomingCallRef.current === incomingCallId) return undefined;
    recoveredIncomingCallRef.current = incomingCallId;
    let active = true;
    (async () => {
      try {
        // Signals response carries the call row too: one request
        // instead of two on the incoming-call recovery path (the
        // separate GET remains only for an older server).
        const { data } = await api.get(
          `/voice/calls/${encId(incomingCallId)}/signals`);
        let callRow = recOf(data).call || {};
        if (!callRow.state) {
          const { data: callData } = await api.get(
            `/voice/calls/${encId(incomingCallId)}`);
          callRow = recOf(callData).call || {};
        }
        if (!active || callRow.state !== "ringing" || callRow.caller_id !== other.id) return;
        const isVideo = callRow.kind === "video" || incomingVideo === true;
        const recovered = { type: "call_invite", from: callRow.caller_id, convo_id: convoId, call_id: incomingCallId, data: { caller_name: incomingCallerName || other.name || "Shaary", video: isVideo } };
        setCallVideo(isVideo);
        // Answered on the system CallKit/ConnectionService UI
        // before this thread mounted: accept server-side now
        // instead of re-ringing in-app. Failure leaves the
        // normal ringing UI for a manual accept.
        let accepted = false;
        if (autoAcceptCall === true) {
          try {
            await api.post(`/voice/calls/${encId(incomingCallId)}/respond`,
              { action: "accept" });
            accepted = active;
          } catch (_) { accepted = false; }
        }
        if (!active) return;
        setIncomingCallAccepted(accepted);
        setIncomingCall(recovered);
        setActiveCallSignal(recovered);
        setNativeCallSignals((Array.isArray(data?.signals) ? data.signals : [])
          .filter((sig) => sig && sig.from_user_id !== user?.id)
          .map((sig) => ({ type: { offer: "call_offer", answer: "call_answer", ice: "call_ice", hangup: "call_hangup", mute: "call_mute", video_toggle: "call_video_toggle", renegotiate: "call_renegotiate" }[sig.type] || sig.type,
            from: sig.from_user_id, convo_id: convoId, call_id: incomingCallId,
            data: recOf(sig.payload).data || recOf(sig.payload) })));
        if (isSystemCallId(incomingCallId)) {
          try {
            await showIncomingNativeCall({
              callId: incomingCallId,
              callerName: incomingCallerName || other.name || t("مكالمة صوتية"),
              handle: "Shaary",
              payload: { to: callRow.caller_id, convo_id: convoId, call_id: incomingCallId },
              hasVideo: isVideo,
              labels: nativeCallLabels,
            });
          } catch (_) {}
        }
        if (active) setVoiceCallVisible(true);
      } catch (_) {}
    })();
    return () => { active = false; };
  }, [autoAcceptCall, convoId, incomingCallId, incomingCallerName, incomingRingtone, incomingVideo, isSystemCallId, nativeCallLabels, other.id, other.name, t, wsSend]);

  // Capture an incoming call offer while the native call UI is opening.
  useEffect(() => {
    const offInvite = subscribe("call_invite", event => {
      if (event?.convo_id !== convoId || event.from !== other.id || !event.call_id) return;
      setCallVideo(Boolean(event.data?.video));
      setIncomingCallAccepted(false);
      setIncomingCall(event);
      setActiveCallSignal(event);
      setNativeCallSignals([event]);
      (async () => {
        if (isSystemCallId(event.call_id)) {
          try {
            await showIncomingNativeCall({
              callId: event.call_id,
              callerName: event.data?.caller_name || other.name || t("مكالمة صوتية"),
              handle: "Shaary",
              payload: { to: event.from, convo_id: convoId, call_id: event.call_id },
              hasVideo: Boolean(event.data?.video),
              labels: nativeCallLabels,
            });
          } catch (_) {}
        }
        setVoiceCallVisible(true);
      })();
    });
    const offOffer = subscribe("call_offer", event => {
      if (event?.convo_id === convoId && event.from === other.id) {
        setIncomingCallAccepted(false);
        setIncomingCall(event);
        setActiveCallSignal(event);
        enqueueNativeCallSignal(event);
      }
    });
    const offAnswer = subscribe("call_answer", event => {
      if (event?.convo_id === convoId && event.from === other.id) {
        setActiveCallSignal(event);
        enqueueNativeCallSignal(event);
      }
    });
    const offIce = subscribe("call_ice", event => {
      if (event?.convo_id === convoId && event.from === other.id) {
        setActiveCallSignal(event);
        enqueueNativeCallSignal(event);
      }
    });
    const offMute = subscribe("call_mute", event => {
      if (event?.convo_id === convoId && event.from === other.id) enqueueNativeCallSignal(event);
    });
    const offVideoToggle = subscribe("call_video_toggle", event => {
      if (event?.convo_id === convoId && event.from === other.id) enqueueNativeCallSignal(event);
    });
    const offRenegotiate = subscribe("call_renegotiate", event => {
      if (event?.convo_id === convoId && event.from === other.id) enqueueNativeCallSignal(event);
    });
    const offHangup = subscribe("call_hangup", event => {
      if (event?.convo_id === convoId && event.from === other.id) {
        setIncomingCallAccepted(false);
        setIncomingCall(null);
        setActiveCallSignal(event);
        setVoiceCallVisible(false);
      }
    });
    const offReject = subscribe("call_reject", event => {
      if (event?.convo_id === convoId && event.from === other.id && event.call_id === outgoingCall?.call_id) {
        setActiveCallSignal(event);
        setVoiceCallVisible(false);
        setOutgoingCall(null);
        showFeedback(t("المكالمة مرفوضة"), t("قام المستخدم برفض المكالمة"));
      }
    });
    return () => { offInvite?.(); offOffer?.(); offAnswer?.(); offIce?.(); offMute?.(); offVideoToggle?.(); offRenegotiate?.(); offHangup?.(); offReject?.(); };
  }, [convoId, enqueueNativeCallSignal, incomingRingtone, isSystemCallId, nativeCallLabels, other.id, outgoingCall?.call_id, subscribe, t, wsSend]);

  // Bridge CallKit / Android ConnectionService actions back to the secured
  // chat signaling channel. When a platform UI cannot be initialized the
  // existing in-app alert remains the safe fallback.
  // S12 P0: accept on the SERVER (awaited) before the peer starts
  // and answers. Without it the call stayed "ringing", was swept to
  // missed at 45s mid-conversation, signals died, busy dropped, and
  // the callee could not end it server-side. One path for the
  // in-app button and the CallKit/ConnectionService answer.
  const acceptIncomingCall = useCallback(async () => {
    const active = incomingCall;
    if (!active?.call_id || acceptingCallRef.current === active.call_id) return;
    acceptingCallRef.current = active.call_id;
    try { incomingRingtone.pause(); } catch (_) {}
    try {
      await api.post(`/voice/calls/${encId(active.call_id)}/respond`,
        { action: "accept" });
    } catch (_) {
      acceptingCallRef.current = null;
      showFeedback(t("خطأ"), t("تعذر قبول المكالمة"));
      return;
    }
    setIncomingCallAccepted(true);
    setVoiceCallVisible(true);
  }, [incomingCall, incomingRingtone, t]);

  useEffect(() => {
    ensureNativeCallSystem(nativeCallLabels).catch(() => {});
    return subscribeNativeCallEvents(event => {
      const active = incomingCall || outgoingCall;
      if (!active?.call_id || event.callId !== active.call_id) return;
      if (event.type === "answer") {
        acceptIncomingCall();
      } else if (event.type === "mute") {
        setSystemMute({ call_id: active.call_id, muted: event.muted === true, nonce: Date.now() });
      } else if (event.type === "end" || event.type === "reset") {
        // Ringing + unanswered = reject; accepted = hangup (server
        // end by callee). voiceCallVisible alone misclassified an
        // open-but-unanswered incoming call as hangup -> 409.
        const type = incomingCall && !incomingCallAccepted
          ? "call_reject" : "call_hangup";
        wsSend({ type, to: incomingCall?.from || other.id, convo_id: convoId, call_id: active.call_id, data: {} });
        acceptingCallRef.current = null;
        setSystemMute(null);
        setVoiceCallVisible(false);
        setIncomingCallAccepted(false);
        setIncomingCall(null);
        setOutgoingCall(null);
        setActiveCallSignal(null);
        setNativeCallSignals([]);
      }
    });
  }, [acceptIncomingCall, convoId, incomingCall, incomingCallAccepted, nativeCallLabels, other.id, outgoingCall, wsSend]);

  // Subscribe to WS events
  useEffect(() => {
    const unsubMsg = subscribe("message", ev => {
      // Backend sends { type: "message", data: message }. Accept the legacy
      // `message` shape too so older mobile builds can reconnect safely.
      const m = normalizeMsg(ev?.message || ev?.data);
      if (!m || m.convo_id !== convoId) return;
      setMessages(prev => {
        const existingIndex = prev.findIndex(x =>
          (x.client_message_id && m.client_message_id && x.client_message_id === m.client_message_id) ||
          (String(x.id).startsWith("tmp_") && x.sender_id === m.sender_id && x.text === m.text)
        );
        if (existingIndex >= 0) {
          const next = prev.slice();
          next[existingIndex] = { ...m, pending: false, failed: false };
          return next;
        }
        if (prev.some(x => x.id === m.id)) return prev;
        return [...prev, m];
      });
      // Auto-mark as read since we're viewing
      if (m.seq > 0) {
        wsSend({ type: "read", convo_id: convoId, seq: m.seq });
        const body = receiptsBody(m.seq);
        if (body) api.put(`/chat/conversations/${encId(convoId)}/state`, body).catch(() => {});
      }
    });
    const unsubTyping = subscribe("typing", ev => {
      if (ev.from !== other.id || (ev.convo_id && ev.convo_id !== convoId)) return;
      setOtherTyping(!!ev.is_typing);
      setOtherActivity(ev.kind === "recording" ? "recording" : "typing");
      if (ev.is_typing) {
        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = setTimeout(() => setOtherTyping(false), 4000);
      }
    });
    const unsubRead = subscribe("receipts", ev => {
      if (ev.convo_id !== convoId) return;
      setMessages(prev => applyReceipts(prev, ev, user.id));
    });
    const unsubDelivered = () => {};
    const unsubPresence = subscribe("presence", ev => {
      if (ev.user_id === other.id) setPresence({
        online: !!ev.online,
        last_seen: ev.last_seen
      });
    });
    // Reactions WS event — peer added/removed an emoji on one of our messages.
    const unsubReact = subscribe("reaction", ev => {
      if (ev.convo_id !== convoId) return;
      setMessages(prev => prev.map(m => m.id === ev.message_id ? { ...m, reactions: ev.reactions } : m));
    });
    const unsubEdited = subscribe("message_edited", ev => {
      if (ev.convo_id !== convoId || !ev.message_id) return;
      setMessages(prev => prev.map(m => m.id === ev.message_id ? { ...m, text: ev.text, edited_at: ev.edited_at } : m));
    });
    const unsubDeleted = subscribe("message_deleted", ev => {
      if (ev.convo_id !== convoId || !ev.message_id) return;
      setMessages(prev => prev.map(m => m.id === ev.message_id
        ? { ...m, deleted: true, text: null, image: null, voice: null, video: null, document: null, media: null, location: null, reply_to: null, reactions: {} }
        : m));
      setReplyTo(prev => prev?.id === ev.message_id ? null : prev);
    });
    return () => {
      unsubMsg();
      unsubTyping();
      unsubRead();
      unsubDelivered();
      unsubPresence();
      unsubReact();
      unsubEdited();
      unsubDeleted();
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    };
  }, [subscribe, convoId, other.id, user.id, wsSend]);

  // Keep the latest message visible only while the user is already near the
  // bottom. Incoming messages must never pull the user away from older history.
  useEffect(() => {
    if (!isAtBottomRef.current && didInitialScrollRef.current) return;
    const timer = setTimeout(() => listRef.current?.scrollToEnd({ animated: didInitialScrollRef.current }), 80);
    didInitialScrollRef.current = true;
    return () => clearTimeout(timer);
  }, [messages.length, otherTyping]);

  // S11: opening a listing chat NEVER sends in the user's name.
  // Prefill a suggested draft once; zero messages until they send.
  const suggestedDraftRef = useRef(false);
  useEffect(() => {
    if (suggestedDraftRef.current) return;
    if (!listing || !listing.id || !listing.title) return;
    if (loading) return;
    const alreadyMentioned = (messages || []).some(
      m => m.sender_id === user.id && (m.listing_id === listing.id || (m.text && m.text.includes(String(listing.id))))
    );
    suggestedDraftRef.current = true;
    if (alreadyMentioned) return;
    const url = `${SITE_URL}/listing/${listing.slug || listing.id}`;
    const priceLine = ` (${priceLabel(listing, t)})`;
    const text = `${t("مرحباً، أنا مهتم بإعلانك")}: ${listing.title}${priceLine}\n${url}`;
    setInput(prev => (prev ? prev : text.slice(0, CHAT_TEXT_MAX)));
  }, [listing, loading, messages, user.id, t]);
  const sendTyping = is => {
    const now = Date.now();
    if (is && now - lastTypingSentRef.current < 1500) return;
    lastTypingSentRef.current = now;
    wsSend({
      type: "typing",
      to: other.id,
      convo_id: convoId,
      is_typing: is
    });
  };
  // U-121: per-conversation draft survives navigation/app kill.
  const draftKey = user?.id && other?.id ? `hp_chat_draft_${user.id}_${other.id}` : null;
  const draftRestoredRef = useRef(new Set());
  useEffect(() => {
    if (!draftKey || draftRestoredRef.current.has(draftKey)) return;
    draftRestoredRef.current.add(draftKey);
    AsyncStorage.getItem(draftKey).then(saved => {
      if (saved) setInput(prev => (prev ? prev : textOf(saved, 4000)));
    }).catch(() => {});
  }, [draftKey]);
  const persistDraft = value => {
    if (!draftKey) return;
    (value ? AsyncStorage.setItem(draftKey, textOf(value, 4000))
      : AsyncStorage.removeItem(draftKey)).catch(() => {});
  };
  const handleInputChange = rawTxt => {
    const txt = textOf(rawTxt, 4000); // input cap
    setInput(txt);
    persistDraft(txt);
    if (txt.trim()) sendTyping(true);else sendTyping(false);
  };
  const sendText = async (ackText) => {
    if (!tapGuard("chat-send", 500)) return; // double-tap guard
    const text = (ackText ?? input).trim();
    if (!text) return;
    // Novel3 guardian pre-send hold (see web ChatPage).
    if (!ackText && !editing) {
      try {
        const { data } = await api.post("/chat/guardian/check", { text });
        if (data?.risk) {
          setGuardian({ text, patterns: data.patterns || [],
            holdUntil: Date.now() + (data.hold_seconds || 10) * 1000 });
          return;
        }
      } catch (_) { /* advisory only; never trap send */ }
    }
    setInput("");
    persistDraft("");
    sendTyping(false);
    if (editing) {
      const target = editing;
      setEditing(null);
      try {
        const { data } = await api.patch(`/chat/messages/${encId(target.id)}`, { text });
        setMessages(prev => prev.map(m => m.id === target.id ? { ...m, text: data?.message?.text ?? data?.text ?? text, edited_at: data?.message?.edited_at ?? data?.edited_at } : m));
      } catch (e) {
        const blocked = parseChatBlocked(e);
        if (blocked) {
          setInput(text);
          setChatBlocked({ verdict: blocked, draft: text });
        } else {
          showFeedback(t("خطأ"), statusOf(e) === 409 ? t("انتهت مهلة التعديل (15 دقيقة)") : t("تعذر تعديل الرسالة"));
        }
      }
      return;
    }
    const replySnap = replyTo;
    setReplyTo(null);
    // Optimistic send — append immediately, replace with server payload on
    // success, mark failed on error. Owner mandate: sending must feel
    // INSTANT (no 1–3 sec wait).
    const tempId = `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const optimistic = {
      id: tempId,
      sender_id: user.id,
      receiver_id: other.id,
      listing_id: listing?.id || null,
      text,
      reply_to: replySnap ? {
        id: replySnap.id,
        text: replySnap.text,
        sender_id: replySnap.sender_id,
        sender_name: replySnap.sender_id === user.id ? t("أنت") : other.name
      } : null,
      created_at: new Date().toISOString(),
      reactions: {},
      pending: true,
      client_message_id: tempId,
    };
    hapticSelection();
    setMessages(m => [...m, optimistic]);
    try {
      const { data } = await api.post("/chat/send", {
        receiver_id: other.id,
        listing_id: listing?.id || null,
        text,
        reply_to: optimistic.reply_to,
        client_message_id: tempId,
      });
      const sent = sentMsgOf(data);
      setMessages(m => m.map(msg => msg.id === tempId ? (sent ? { ...sent, pending: false } : { ...msg, pending: false, failed: true }) : msg));
      setChatBlocked(null);
    } catch (e) {
      const blocked = parseChatBlocked(e);
      if (blocked) {
        // Never queue a blocked message for retry: draft returns
        // to the input for edit & resend / appeal.
        setMessages(m => m.filter(msg => msg.id !== tempId));
        setInput(text);
        setChatBlocked({ verdict: blocked, draft: text });
        return;
      }
      const retryItem = { client_message_id: tempId, receiver_id: other.id, listing_id: listing?.id || null, text, reply_to: optimistic.reply_to, created_at: optimistic.created_at };
      const queuedForRetry = await queueForRetry(retryItem);
      setMessages(m => m.map(msg => msg.id === tempId ? { ...msg, failed: true, pending: false, queued: queuedForRetry === true } : msg));
    }
  };
  const sendImage = async () => {
    setShowActions(false);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        ...pickerOptions("image"),
        allowsMultipleSelection: false
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      if (!validateAsset(asset, "image").ok) {
        showFeedback(t("خطأ"), t("تعذر إرسال الصورة"));
        return;
      }
      // Preview before send: nothing uploads until the user confirms.
      setImageCaption("");
      setPendingImage(asset);
      return;
    } catch (_) {
      showFeedback(t("خطأ"), t("تعذر إرسال الصورة"));
    }
  };
  // U-121: camera capture in chat (same preview-before-send as library),
  // with a settings exit when the permission is denied.
  const sendCamera = async () => {
    setShowActions(false);
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        showFeedback(t("إذن"), t("نحتاج صلاحية الوسائط"), [
          { text: t("إلغاء"), style: "cancel" },
          { text: t("الإعدادات"), onPress: () => { Linking.openSettings().catch(() => {}); } },
        ]);
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        ...pickerOptions("image"),
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      if (!validateAsset(asset, "image").ok) {
        showFeedback(t("خطأ"), t("تعذر إرسال الصورة"));
        return;
      }
      setImageCaption("");
      setPendingImage(asset);
    } catch (_) {
      showFeedback(t("خطأ"), t("تعذر إرسال الصورة"));
    }
  };
  // Chat video/document: caps mirror workers/src/media.mjs
  // (video 60 MiB + 60 s mp4/webm/mov; document pdf/doc/docx 10 MiB).
  // The server re-validates at upload intent, fail-closed.
  const sendChatMedia = async (kind, asset, mimeType, durationMs) => {
    setUploading(true);
    const clientMessageId = makeIdempotencyKey("chat-media");
    let mediaId = null;
    try {
      const out = await uploadSignedUri({
        api, uri: asset.uri, kind, scope: "chat", mimeType,
        durationMs: durationMs || null,
        width: asset.width || null, height: asset.height || null,
      });
      if (!out.url || !out.media?.id) throw new Error("upload_failed");
      mediaId = out.media.id;
      const { data } = await api.post("/chat/send", {
        receiver_id: other.id,
        listing_id: listing?.id || null,
        client_message_id: clientMessageId,
        kind,
        media_id: mediaId,
        text: "",
      });
      const sent = sentMsgOf(data);
      if (sent) setMessages(m => [...m, sent]);
    } catch (e) {
      await mediaSendFailed(e, {
        clientMessageId, kind, uri: asset.uri, mimeType, durationMs,
        mediaId, width: asset.width || null, height: asset.height || null,
      }, t("فشل الرفع"));
    } finally {
      setUploading(false);
    }
  };
  const sendVideo = async () => {
    setShowActions(false);
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) { showFeedback(t("إذن"), t("نحتاج صلاحية الوسائط")); return; }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Videos,
        ...pickerOptions("video"),
        allowsMultipleSelection: false,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      if (!validateAsset(asset, "video").ok) {
        showFeedback(t("خطأ"), t("فشل الرفع"));
        return;
      }
      const mime = ["video/mp4", "video/webm", "video/quicktime"].includes(asset.mimeType)
        ? asset.mimeType : "video/mp4";
      await sendChatMedia("video", asset, mime,
        asset.duration ? Math.round(asset.duration) : null);
    } catch (_) {
      showFeedback(t("خطأ"), t("فشل الرفع"));
    }
  };
  const sendDocument = async () => {
    setShowActions(false);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/pdf", "application/msword",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      const mime = ["application/pdf", "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]
        .includes(asset.mimeType) ? asset.mimeType : null;
      if (!mime || (asset.size && asset.size > 10 * 1024 * 1024)) {
        showFeedback(t("خطأ"), t("فشل الرفع"));
        return;
      }
      await sendChatMedia("document", asset, mime, null);
    } catch (_) {
      showFeedback(t("خطأ"), t("فشل الرفع"));
    }
  };
  const confirmSendImage = async () => {
    const asset = pendingImage;
    if (!asset) return;
    setPendingImage(null);
    try {
      // S17 EXIF fail-closed (same law as listing photos): if the
      // on-device re-encode is unavailable/fails, block the send
      // instead of uploading the original with EXIF/GPS intact.
      const resized = await resizeImageAsset(asset);
      if (!resized.ok || !resized.main?.uri) {
        showFeedback(t("خطأ"), t("تعذرت معالجة الصورة على الجهاز لحذف بيانات الموقع منها، فتم إيقاف الإرسال حمايةً لخصوصيتك. حدّث التطبيق وحاول مجدداً."));
        return;
      }
      const uploadUri = resized.main.uri;
      const isWebp = true;
      setUploading(true);
      const clientMessageId = makeIdempotencyKey("chat-media");
      let mediaId = null;
      try {
        const out = await uploadSignedUri({
          api, uri: uploadUri, kind: "image", scope: "chat",
          mimeType: isWebp ? "image/webp" : "image/jpeg",
          thumbUri: resized.ok && resized.thumb?.uri ? resized.thumb.uri : null,
          thumbMimeType: "image/webp",
          width: resized.ok && resized.main?.width ? resized.main.width : asset.width,
          height: resized.ok && resized.main?.height ? resized.main.height : asset.height,
          thumbWidth: resized.ok && resized.thumb?.width ? resized.thumb.width : null,
          thumbHeight: resized.ok && resized.thumb?.height ? resized.thumb.height : null,
        });
        if (!out.url || !out.media?.id) throw new Error("upload_failed");
        mediaId = out.media.id;
        const {
          data
        } = await api.post("/chat/send", {
          receiver_id: other.id,
          listing_id: listing?.id || null,
          client_message_id: clientMessageId,
          kind: "image",
          media_id: mediaId,
          text: imageCaption.trim() || ""
        });
        const sent = sentMsgOf(data);
        if (sent) setMessages(m => [...m, sent]);
      } catch (e) {
        // Queue the EXIF-stripped resized file, never the original.
        await mediaSendFailed(e, {
          clientMessageId, kind: "image", uri: uploadUri,
          mimeType: "image/webp", text: imageCaption.trim() || "", mediaId,
          width: resized.main?.width || asset.width || null,
          height: resized.main?.height || asset.height || null,
        }, t("تعذر إرسال الصورة"));
      }
    } catch (_) {
      showFeedback(t("خطأ"), t("تعذر إرسال الصورة"));
    } finally {
      setUploading(false);
    }
  };
  const sendLocation = async () => {
    setShowActions(false);
    // Static pin (/chat/send with location) vs time-limited live share
    // (POST /chat/location-share, 15 minutes, stoppable from the bubble).
    showFeedback(t("مشاركة الموقع"), "", [
      { text: t("إرسال موقعي الحالي"), onPress: () => shareLocation(false) },
      { text: t("مشاركة موقعي الحي"), onPress: () => shareLocation(true) },
      { text: t("إلغاء"), style: "cancel" },
    ]);
  };
  const shareLocation = async (live) => {
    try {
      const {
        status
      } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        showFeedback(t("إذن"), t("نحتاج صلاحية الموقع"));
        return;
      }
      const loc = await Location.getCurrentPositionAsync({});
      const coords = { lat: loc.coords.latitude, lng: loc.coords.longitude };
      if (live) {
        const body = liveLocationBody({
          receiverId: other.id, listingId: listing?.id,
          lat: coords.lat, lng: coords.lng,
          clientMsgId: `live_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        });
        if (!body) throw new Error("bad coords");
        const { data } = await api.post("/chat/location-share", body);
        const created = parseLiveShareCreated(data);
        if (!created) throw new Error("bad share");
        const serverMsg = normalizeMsg(created.message);
        setMessages(m => [...m, serverMsg && serverMsg.location ? serverMsg : {
          id: serverMsg?.id || `live-${created.share_id}`,
          convo_id: created.conversation_id || convoId,
          sender_id: user.id,
          receiver_id: other.id,
          kind: "location",
          seq: serverMsg?.seq || 0,
          text: null,
          location: { ...coords, live_share_id: created.share_id, expires_at: created.expires_at },
          ts: new Date().toISOString(),
        }]);
      } else {
        // Static pin queues offline like other chat media; a live
        // share never does (a stale live share would lie about time).
        const clientMessageId = makeIdempotencyKey("chat-media");
        try {
          const {
            data
          } = await api.post("/chat/send", {
            receiver_id: other.id,
            listing_id: listing?.id || null,
            client_message_id: clientMessageId,
            kind: "location",
            location: coords,
            text: ""
          });
          const sent = sentMsgOf(data);
          if (sent) setMessages(m => [...m, sent]);
        } catch (e) {
          await mediaSendFailed(e, {
            clientMessageId, kind: "location", location: coords,
          }, t("تعذر إرسال الموقع"));
        }
      }
    } catch (_) {
      showFeedback(t("خطأ"), t("تعذر إرسال الموقع"));
    }
  };
  // Ensure playback-friendly audio mode on screen mount so voice notes are
  // audible even when the device is on silent / had previously been in
  // record mode.
  useEffect(() => {
    (async () => {
      try {
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      } catch (_) {}
    })();
  }, []);
  const toggleRecording = async () => {
    try {
      if (recording) {
        const startTs = recording._startedAt || Date.now();
        await recording.stop();
        const uri = recording.uri;
        const duration_ms = Math.max(0, Date.now() - startTs);
        setRecording(null);
        wsSend({ type: "typing", to: other.id, convo_id: convoId, is_typing: false, kind: "recording" });
        // Restore playback-friendly audio mode IMMEDIATELY after stopping.
        // Without this, iOS keeps the session in record mode (earpiece route)
        // and `useAudioPlayer` plays silently → user reports "voice notes
        // don't play back".
        try {
          await setAudioModeAsync({
            allowsRecording: false,
            playsInSilentMode: true,
          });
        } catch (_) {}
        if (!uri) return;
        setUploading(true);
        const clientMessageId = makeIdempotencyKey("chat-media");
        let mediaId = null;
        try {
          const out = await uploadSignedUri({
            api, uri, kind: "audio", scope: "chat",
            mimeType: "audio/mp4", durationMs: duration_ms || null,
          });
          if (!out.url || !out.media?.id) throw new Error("upload_failed");
          mediaId = out.media.id;
          const {
            data
          } = await api.post("/chat/send", {
            receiver_id: other.id,
            listing_id: listing?.id || null,
            client_message_id: clientMessageId,
            kind: "audio",
            media_id: mediaId,
            voice_duration_ms: duration_ms,
            text: ""
          });
          const sent = sentMsgOf(data);
          if (sent) setMessages(m => [...m, sent]);
        } catch (e) {
          await mediaSendFailed(e, {
            clientMessageId, kind: "audio", uri, mimeType: "audio/mp4",
            durationMs: duration_ms, mediaId,
          }, t("تعذر التسجيل"));
        }
        setUploading(false);
      } else {
        const perm = await requestRecordingPermissionsAsync();
        if (!perm.granted) {
          showFeedback(t("إذن"), t("نحتاج صلاحية الميكروفون"));
          return;
        }
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true
        });
        if (!AudioRecorder) { showFeedback(t("خطأ"), t("ميكروفون غير متاح")); return; }
        const rec = new AudioRecorder(RecordingPresets.HIGH_QUALITY);
        await rec.prepareToRecordAsync();
        rec.record();
        // Stamp start time on the recorder so we can compute duration on stop
        // without polling expo-audio's internal status (unreliable on web).
        rec._startedAt = Date.now();
        setRecording(rec);
        wsSend({ type: "typing", to: other.id, convo_id: convoId, is_typing: true, kind: "recording" });
      }
    } catch (_) {
      setRecording(null);
      setUploading(false);
      showFeedback(t("خطأ"), t("تعذر التسجيل"));
    }
  };
  const presenceText = presence.online ? t("متصل الآن") : fmtLastSeen(presence.last_seen, t);
  return <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{
    flex: 1,
    // Batch 4: identity background token (dark-safe).
    backgroundColor: palette.bg
  }} keyboardVerticalOffset={Platform.OS === "ios" ? 0 : 0}>
            {/* Fixed chat background — single absolute layer behind EVERYTHING
                (header, messages, composer). Lifted out of the messages
                container so it can never scroll with the FlatList. */}
            {<View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
              <SvgXml xml={isDark ? CHAT_BG_SVG_DARK : CHAT_BG_SVG} width="100%" height="100%" preserveAspectRatio="xMidYMid slice" />
            </View>}
            {/* Thread header */}
            <View style={[s.threadHeader, {
      paddingTop: insets.top + 2
    }]}>
                <View style={[StyleSheet.absoluteFillObject, { backgroundColor: palette.primary }]} />
                <Pressable accessibilityRole="button" accessibilityLabel={t("العودة")} onPress={onBack} style={s.headBtn} hitSlop={8} testID="chat-thread-back">
                    {I18nManager.isRTL ? <ChevronRight size={26} color={palette.onPrimary} /> : <ChevronLeft size={26} color={palette.onPrimary} />}
                </Pressable>
                <View style={s.threadAvatar}>
                    {other.avatar ? <Image source={{
          uri: thumbUrl(other.avatar, 200)
        }} style={{
          width: 38,
          height: 38,
          borderRadius: 999
        }} /> : <Text style={s.avatarText}>{other.name?.slice(0, 1)}</Text>}
                </View>
                <View style={{
        flex: 1,
        marginStart: 6
      }}>
                    <View style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4
        }}>
                        <Text style={s.threadName} numberOfLines={1}>{other.name}</Text>
                        {other.verified && <View style={s.verifiedDot} />}
                    </View>
                    <Text style={s.threadStatus} numberOfLines={1}>
                        {blocked ? t("هذا المستخدم محظور") : otherTyping ? (otherActivity === "recording" ? t("يسجل رسالة صوتية...") : t("يكتب الآن...")) : presenceText}
                    </Text>
                </View>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("مكالمة صوتية")} accessibilityState={{ disabled: callStarting || voiceCallVisible, busy: callStarting }} disabled={callStarting || voiceCallVisible} onPress={() => startCall("audio")} style={s.headBtn} hitSlop={8} testID="chat-call-btn">
                    <Phone size={22} color={palette.onPrimary} />
                </TouchableOpacity>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("مكالمة فيديو")} accessibilityState={{ disabled: callStarting || voiceCallVisible, busy: callStarting }} disabled={callStarting || voiceCallVisible} onPress={() => startCall("video")} style={s.headBtn} hitSlop={8} testID="chat-video-call-btn">
                    <Video size={22} color={palette.onPrimary} />
                </TouchableOpacity>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("خيارات")} onPress={() => {
        showFeedback(t("خيارات"), `${other.name || t("المستخدم")}`, [{
          text: t("الإبلاغ عن المستخدم"),
          onPress: () => setReportDialog({ kind: "user" })
        }, {
          text: t("خصوصية المحادثة"),
          onPress: async () => {
            try {
              const { data: priv } = await api.get("/chat/privacy");
              const cycle = { everyone: "partners", partners: "nobody", nobody: "everyone" };
              const lastSeenLabel = priv.last_seen === "everyone" ? t("الجميع") : priv.last_seen === "nobody" ? t("لا أحد") : t("جهات محادثاتي فقط");
              showFeedback(t("خصوصية المحادثة"), "", [
                { text: `${t("آخر ظهور")}: ${lastSeenLabel}`, onPress: () => api.put("/chat/privacy", { last_seen: cycle[priv.last_seen] || "partners" }).catch(() => showFeedback(t("خطأ"), t("تعذر حفظ الخصوصية"))) },
                { text: `${t("إظهار حالة الاتصال")}: ${priv.online ? "✓" : "✗"}`, onPress: () => api.put("/chat/privacy", { online: !priv.online }).catch(() => showFeedback(t("خطأ"), t("تعذر حفظ الخصوصية"))) },
                { text: `${t("مؤشرات القراءة")}: ${priv.read_receipts ? "✓" : "✗"}`, onPress: () => api.put("/chat/privacy", { read_receipts: !priv.read_receipts }).catch(() => showFeedback(t("خطأ"), t("تعذر حفظ الخصوصية"))) },
                { text: `${t("مؤشر الكتابة")}: ${priv.typing ? "✓" : "✗"}`, onPress: () => api.put("/chat/privacy", { typing: !priv.typing }).catch(() => showFeedback(t("خطأ"), t("تعذر حفظ الخصوصية"))) },
                { text: t("إلغاء"), style: "cancel" },
              ]);
            } catch (_) { showFeedback(t("خطأ"), t("تعذر حفظ الخصوصية")); }
          }
        }, {
          text: blocked ? t("إلغاء حظر المستخدم") : t("حظر المستخدم"),
          style: blocked ? "default" : "destructive",
          onPress: toggleBlock
        }, {
          text: t("حذف المحادثة لدي"),
          style: "destructive",
          onPress: async () => {
            try {
              await api.delete(`/chat/conversations/${encId(convoId)}`);
              setMessages([]);
              onBack?.();
            } catch (_) {
              showFeedback(t("خطأ"), t("تعذر حذف المحادثة"));
            }
          }
        }, {
          text: t("إلغاء"),
          style: "cancel"
        }]);
      }} style={s.headBtn} hitSlop={8} testID="chat-more-btn">
                    <MoreVertical size={22} color={palette.onPrimary} />
                </TouchableOpacity>
            </View>

            {reconnecting ? <View testID="chat-reconnecting" accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 6, backgroundColor: palette.warningBg }}>
                <ActivityIndicator size="small" color={palette.warning} />
                <Text style={{ color: palette.warning, fontSize: 14, fontWeight: "700" }}>{t("جارٍ إعادة الاتصال")}</Text>
            </View> : null}

            {/* Listing context pill */}
            {listing && <TouchableOpacity onPress={() => listing.id && goNav(nav, "ListingDetail", {
      id: listing.id
    })} activeOpacity={0.85} style={s.listingPill} testID="chat-listing-pill" accessibilityRole="button">
                    {listing.images?.[0] && <Image source={{
        uri: thumbUrl(listing.images[0], 200)
      }} style={s.listingThumb} />}
                    <View style={{
        flex: 1
      }}>
                        <Text style={s.listingTitle} numberOfLines={1}>{listing.title}</Text>
                        <PriceDisplay listing={listing} />
                    </View>
                </TouchableOpacity>}

            {listing?.id && user && listing.user_id !== user.id && (
                <TouchableOpacity testID="chat-propose-viewing-btn"
                    onPress={() => setShowViewing(true)}
                    style={{ alignSelf: "flex-start", marginHorizontal: 12, marginTop: 8, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, backgroundColor: palette.primaryTintBg }} accessibilityRole="button">
                    <Text style={{ fontSize: 12, fontWeight: "700", color: palette.primaryText }}>
                        {t("اقترح موعد معاينة")}
                    </Text>
                </TouchableOpacity>
            )}
            {!!listing && (
                <ViewingProposeModal visible={showViewing}
                    listing={listing}
                    countryCode={listing.country_code}
                    conversationId={convoId}
                    onClose={() => setShowViewing(false)}
                    onDone={() => showFeedback(t("تم إرسال اقتراح المعاينة"))} />
            )}

            <ChatSafetyNoteMobile />
            <ChatSafetyBannerMobile messages={messages} currentUserId={user?.id} />
            <ChatBlockedNoticeMobile blocked={chatBlocked?.verdict} draftText={chatBlocked?.draft} receiverId={other?.id} onDismiss={() => setChatBlocked(null)} />
            <ReportDialogMobile visible={!!reportDialog}
              contextPreview={reportDialog?.preview || other?.name || ""}
              title={reportDialog?.kind === "message" ? t("إبلاغ عن الرسالة") : t("الإبلاغ عن المستخدم")}
              initialReason="scam"
              onClose={() => setReportDialog(null)}
              onSubmit={async (reason, details) => {
                const target = reportDialog;
                if (!target) throw new Error("report_target_missing");
                try {
                  if (target.kind === "message") {
                    await api.post(`/chat/messages/${encId(target.id)}/report`, { reason, details });
                  } else {
                    const codes = target.kind === "guardian"
                      ? (target.patterns || []).map(pat => pat.code).filter(Boolean).join(",") : "";
                    await api.post("/reports", {
                      target_type: "user", target_id: other.id, reason,
                      details: [details, codes ? `guardian:${codes}` : ""].filter(Boolean).join(" ").slice(0, 1000),
                    });
                    if (target.kind === "guardian") setGuardian(null);
                  }
                  showFeedback(t("تم"), t("تم استلام بلاغك"));
                } catch (e) {
                  showFeedback(t("خطأ"), t("تعذر إرسال البلاغ"));
                  throw e;
                }
              }} />
            {guardian ? (
              <View testID="chat-guardian-hold" style={{ margin: 12, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: palette.danger, backgroundColor: palette.surfaceElevated }}>
                <Text style={{ fontWeight: "900", color: palette.danger }}>{t("حارس المحادثة")}</Text>
                {guardian.patterns.map(pat => (
                  <Text key={pat.code} style={{ color: palette.danger, marginTop: 4 }}>{t(pat.warning_ar)}</Text>
                ))}
                <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
                  <TouchableOpacity style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: palette.danger }}
                    onPress={() => {
                      // Real user report; draft stays in the input.
                      setInput(guardian.text);
                      setReportDialog({ kind: "guardian", patterns: guardian.patterns });
                    }} accessibilityRole="button" testID="chat-guardian-report-btn">
                    <Text style={{ fontWeight: "800", color: palette.danger }}>{t("إبلاغ")}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity disabled={guardianLeft > 0}
                    style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: palette.danger, opacity: guardianLeft > 0 ? 0.5 : 1 }}
                    onPress={async () => {
                      const held = guardian.text;
                      try { await api.post("/chat/guardian/check", { text: held, action: "i_understand_continue" }); } catch (_) {}
                      setGuardian(null);
                      sendText(held);
                    }} accessibilityRole="button">
                    <Text style={{ fontWeight: "800", color: palette.danger }}>{t("أفهم، أكمل")}{guardianLeft > 0 ? ` (${guardianLeft})` : ""}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
            <SafetyNoticeMobile testID="chat-safety-notice" />
            <View style={{ paddingHorizontal: 12, paddingVertical: 6, backgroundColor: palette.surface }}>
                <TextInput placeholderTextColor={palette.textMuted} value={threadSearch.q} onChangeText={runThreadSearch} testID="chat-thread-search"
                    accessibilityLabel={t("بحث في المحادثة")} placeholder={t("بحث في المحادثة")}
                    style={{ borderWidth: 1, borderColor: palette.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, color: palette.text }} maxLength={2000} />
                {threadSearch.results ? <Text style={{ fontSize: 12, color: palette.textMuted, marginTop: 4 }} testID="chat-thread-search-results">{threadSearch.results.length}</Text> : null}
                {threadSearch.results?.slice(0, 5).map(r => (
                  <TouchableOpacity key={r.id} testID={`search-hit-${r.id}`} accessibilityRole="button"
                    style={{ minHeight: 48, justifyContent: "center" }}
                    onPress={() => { const idx = messages.findIndex(m => m.id === r.id); setHighlightedMsgId(r.id); if (idx >= 0) listRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.5 }); setTimeout(() => setHighlightedMsgId(null), 3000); }}>
                    <Text numberOfLines={1} style={{ fontSize: 12, color: palette.text }}>{r.text}</Text>
                  </TouchableOpacity>))}
            </View>

            {pinnedMsgs.length > 0 ? (
              <View testID="chat-pinned-messages" style={{ margin: 12, marginBottom: 0, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surfaceElevated }}>
                <Text style={{ fontWeight: "700", color: palette.primaryText, fontSize: 12 }}>{t("رسائل مثبتة")} ({pinnedMsgs.length})</Text>
                {pinnedMsgs.map(pm => (
                  <TouchableOpacity key={pm.id} testID={`pinned-jump-${pm.id}`} style={{ minHeight: 48, justifyContent: "center" }}
                    onPress={() => { const idx = messages.findIndex(m => m.id === pm.id); if (idx >= 0) listRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.5 }); }} accessibilityRole="button">
                    <Text numberOfLines={1} style={{ color: palette.text, fontSize: 14 }}>{pm.text || (pm.image ? t("صورة") : pm.voice ? t("رسالة صوتية") : pm.video ? t("فيديو") : pm.document ? t("مستند") : t("رسالة"))}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
            {/* Messages */}
            {loading ? <View style={{
      flex: 1,
      justifyContent: "center"
    }}><ActivityIndicator color={palette.primary} /></View> : <View style={{ flex: 1 }}>
                  <FlatList ref={listRef} data={messages} keyExtractor={(m, i) => idOf(recOf(m).id) || `row-${i}`} onScroll={event => {
                    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
                    const distance = contentSize.height - (contentOffset.y + layoutMeasurement.height);
                    isAtBottomRef.current = distance < 80;
                  }} scrollEventThrottle={100} contentContainerStyle={{
                    padding: 12,
                    paddingBottom: 16
                  }} ListHeaderComponent={hasMoreOlder ? <TouchableOpacity testID="chat-load-older" onPress={loadOlder} disabled={loadingOlder} style={{ padding: 12, minHeight: 48, alignItems: "center" }} accessibilityRole="button"><Text style={{ color: palette.primaryText, fontWeight: "800" }}>{t("عرض المزيد")}</Text></TouchableOpacity> : null} renderItem={({
                    item,
                    index
                  }) => {
                    const prev = messages[index - 1];
                    const prevTs = prev?.ts || prev?.created_at;
                    const itemTs = item.ts || item.created_at;
                    const showDay = !prev || fmtDay(prevTs, t) !== fmtDay(itemTs, t);
                    return <>
                              {showDay && <View style={s.dayChip}><Text style={s.dayChipText}>{fmtDay(itemTs, t)}</Text></View>}
                              <View testID={highlightedMsgId === item.id ? `msg-highlighted-${item.id}` : undefined}
                                style={highlightedMsgId === item.id ? { borderWidth: 2, borderColor: palette.primary, borderRadius: 16, marginHorizontal: 8 } : undefined}>
                                <MessageBubble m={item} myId={user.id} isPinned={pinnedMsgs.some(x => x.id === item.id)} isMine={item.sender_id === user.id} onImagePress={setLightbox} onLongPress={setLongPressMsg} onSwipeReply={setReplyTo} />
                              </View>
                          </>;
                  }} ListFooterComponent={otherTyping ? <TypingIndicator /> : null} onContentSizeChange={() => {
                    if (isAtBottomRef.current || !didInitialScrollRef.current) {
                      listRef.current?.scrollToEnd({ animated: didInitialScrollRef.current });
                      didInitialScrollRef.current = true;
                    }
                  }} />
                </View>}

            {/* Action sheet */}
            {showActions && <View style={s.actionSheet}>
                    <TouchableOpacity onPress={sendImage} style={s.actionBtn} accessibilityRole="button" testID="chat-image-btn" accessibilityLabel={t("صورة")}>
                        <View style={[s.actionIcon, {
          backgroundColor: palette.success
        }]}><ImageIcon size={22} color={palette.onPrimary} /></View>
                        <Text style={s.actionLabel}>{t("صورة")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={sendCamera} style={s.actionBtn} accessibilityRole="button" testID="chat-camera-btn" accessibilityLabel={t("الكاميرا")}>
                        <View style={[s.actionIcon, {
          backgroundColor: palette.success
        }]}><Camera size={22} color={palette.onPrimary} /></View>
                        <Text style={s.actionLabel}>{t("الكاميرا")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={sendVideo} style={s.actionBtn} accessibilityRole="button" testID="chat-video-btn" accessibilityLabel={t("فيديو")}>
                        <View style={[s.actionIcon, {
          backgroundColor: palette.primary
        }]}><Video size={22} color={palette.onPrimary} /></View>
                        <Text style={s.actionLabel}>{t("فيديو")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={sendDocument} style={s.actionBtn} accessibilityRole="button" testID="chat-document-btn" accessibilityLabel={t("مستند")}>
                        <View style={[s.actionIcon, {
          backgroundColor: palette.primary
        }]}><FileText size={22} color={palette.onPrimary} /></View>
                        <Text style={s.actionLabel}>{t("مستند")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={sendLocation} style={s.actionBtn} accessibilityRole="button">
                        <View style={[s.actionIcon, {
          backgroundColor: palette.danger
        }]}><MapPin size={22} color={palette.onPrimary} /></View>
                        <Text style={s.actionLabel}>{t("الموقع")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => {
        setShowActions(false);
      }} style={s.actionBtn} accessibilityRole="button">
                        <View style={[s.actionIcon, {
          backgroundColor: palette.textMuted
        }]}><X size={22} color={palette.onPrimary} /></View>
                        <Text style={s.actionLabel}>{t("إغلاق")}</Text>
                    </TouchableOpacity>
                </View>}

            {blocked && <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: palette.surfaceElevated }} testID="chat-blocked-banner">
                <Text style={{ flex: 1, color: palette.danger, fontSize: 14, fontWeight: "700" }}>{t("هذا المستخدم محظور")}</Text>
                <TouchableOpacity onPress={toggleBlock} testID="chat-unblock-btn" accessibilityRole="button">
                    <Text style={{ color: palette.danger, fontWeight: "700", fontSize: 14 }}>{t("إلغاء حظر المستخدم")}</Text>
                </TouchableOpacity>
            </View>}

            {/* Composer */}
            <View style={{
      paddingBottom: Math.max(insets.bottom, 8),
      backgroundColor: palette.bg
    }}>
                {editing && <View style={s.replyBox}>
                        <View style={[s.replyBar, { backgroundColor: palette.primary }]} />
                        <View style={{ flex: 1 }}>
                            <Text style={s.replyBoxName}>{t("تعديل الرسالة")}</Text>
                            <Text style={s.replyBoxText} numberOfLines={1}>{(editing.text || "").slice(0, 80)}</Text>
                        </View>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إلغاء")} onPress={() => { setEditing(null); setInput(""); }} style={s.replyBoxClose} hitSlop={10}>
                            <X size={16} color={palette.textMuted} />
                        </TouchableOpacity>
                    </View>}
                {replyTo && <View style={s.replyBox}>
                        <View style={[s.replyBar, {
          backgroundColor: palette.primary
        }]} />
                        <View style={{
          flex: 1
        }}>
                            <Text style={s.replyBoxName}>{replyTo.sender_id === user.id ? t("ردك على نفسك") : `رد على ${other.name}`}</Text>
                            <Text style={s.replyBoxText} numberOfLines={1}>{(replyTo.text || "").slice(0, 80)}</Text>
                        </View>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إلغاء الرد")} onPress={() => setReplyTo(null)} style={s.replyBoxClose} hitSlop={10}>
                            <X size={16} color={palette.textMuted} />
                        </TouchableOpacity>
                    </View>}
                {!editing && <View testID="chat-quick-replies" style={{ flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingTop: 8, alignItems: "center" }}>
                    {[t("هل ما زال هذا الإعلان متاحًا؟"), t("شكراً لك!")].map(q => (
                      <TouchableOpacity key={q} testID="chat-quick-reply" accessibilityRole="button" accessibilityLabel={q}
                        onPress={() => { setInput(q); persistDraft(q); }}
                        style={{ borderWidth: 1, borderColor: palette.border, borderRadius: 999, paddingHorizontal: 12, minHeight: 48, justifyContent: "center" }}>
                        <Text style={{ color: palette.text, fontSize: 12, fontWeight: "700" }}>{q}</Text>
                      </TouchableOpacity>))}
                    {input.length > 3500 && <Text testID="chat-char-counter" accessibilityLiveRegion="polite" style={{ marginStart: "auto", color: palette.textMuted, fontSize: 12, fontWeight: "700" }}>{4000 - input.length} / 4000</Text>}
                  </View>}
                <View style={[s.composer, {
        paddingBottom: 0
      }]}>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إرفاق")} onPress={() => setShowActions(v => !v)} style={s.composerIconBtn} hitSlop={8} testID="chat-attach-btn">
                    <Plus size={24} color={palette.textMuted} style={{
            transform: [{
              rotate: showActions ? "45deg" : "0deg"
            }]
          }} />
                </TouchableOpacity>
                <TextInput value={input} onChangeText={handleInputChange} placeholder={t("رسالة...")} accessibilityLabel={t("رسالة...")} placeholderTextColor={palette.textMuted} style={s.composerInput} multiline maxLength={4000} onBlur={() => sendTyping(false)} />
                {input.trim() ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إرسال")} onPress={() => sendText()} style={s.sendBtn} testID="chat-send-btn">
                        <Send size={20} color={palette.onPrimary} />
                    </TouchableOpacity> : <TouchableOpacity accessibilityRole="button" accessibilityLabel={recording ? t("إيقاف التسجيل") : t("تسجيل صوتي")} onPress={toggleRecording} style={[s.sendBtn, recording && {
          backgroundColor: palette.danger
        }]}>
                        {uploading ? <ActivityIndicator color={palette.onPrimary} size="small" /> : <Mic size={22} color={palette.onPrimary} />}
                    </TouchableOpacity>}
                </View>
            </View>

            {/* Image Lightbox */}
            {lightbox && <Modal visible transparent animationType="fade" onRequestClose={() => setLightbox(null)}>
                    <View style={s.lightboxBg}>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} style={s.lightboxClose} onPress={() => setLightbox(null)} hitSlop={10}>
                            <X size={28} color={palette.onPrimary} />
                        </TouchableOpacity>
                        <Image source={{
          uri: lightbox
        }} style={s.lightboxImg} resizeMode="contain" />
                    </View>
                </Modal>}

            {/* Long-press action sheet — Reactions row at top + Reply / Forward / Copy */}
            {longPressMsg && <Modal visible transparent animationType="fade" onRequestClose={() => setLongPressMsg(null)}>
                <View style={s.lpBg}>
                    <Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={() => setLongPressMsg(null)} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                    <View style={s.lpSheet}>
                        {/* Emoji reactions strip — WhatsApp-style */}
                        <View style={s.reactRow}>
                            {["❤️", "👍", "😂", "😮", "😢", "🙏"].map(em => (
                                <TouchableOpacity
                                    key={em}
                                    onPress={async () => {
                                        const mid = longPressMsg.id;
                                        setLongPressMsg(null);
                                        try {
                                            await api.post(`/chat/messages/${encId(mid)}/react`, { emoji: em });
                                            // Optimistic local update — patch the matching message
                                            setMessages(prev => prev.map(m => m.id === mid ? { ...m, reactions: _toggleReactionLocal(m.reactions, em, user?.id) } : m));
                                        } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الإجراء")); }
                                    }}
                                    style={s.reactBtn}
                                    testID={`msg-react-${em}`}
                                    hitSlop={6} accessibilityRole="button">
                                    <Text style={s.reactEmoji}>{em}</Text>
                                </TouchableOpacity>
                            ))}
                        </View>
                        <TouchableOpacity onPress={() => { setReplyTo(longPressMsg); setLongPressMsg(null); }} style={s.lpRow} testID="msg-action-reply" accessibilityRole="button">
                            <Reply size={20} color={palette.text} /><Text style={s.lpText}>{t("الرد")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => { setForwardSrc(longPressMsg); setLongPressMsg(null); }} style={s.lpRow} testID="msg-action-forward" accessibilityRole="button">
                            <Forward size={20} color={palette.text} /><Text style={s.lpText}>{t("إعادة توجيه")}</Text>
                        </TouchableOpacity>
                        {(longPressMsg.text) ? <TouchableOpacity onPress={async () => {
                            try { await Share.share({ message: longPressMsg.text }); }
                            catch { /* share sheet dismissed */ }
                            setLongPressMsg(null);
                        }} style={s.lpRow} testID="msg-action-copy" accessibilityRole="button">
                            <Copy size={20} color={palette.text} /><Text style={s.lpText}>{t("نسخ النص")}</Text>
                        </TouchableOpacity> : null}
                        {longPressMsg.text ? <TouchableOpacity onPress={() => { const m = longPressMsg; setLongPressMsg(null); translateMsg(m); }} style={s.lpRow} testID="msg-action-translate" accessibilityRole="button"><Copy size={20} color={palette.text} /><Text style={s.lpText}>{t("ترجمة")}</Text></TouchableOpacity> : null}
                        {longPressMsg.sender_id === user?.id && longPressMsg.text && Date.now() - new Date(longPressMsg.ts || longPressMsg.created_at).getTime() < 15 * 60 * 1000 ? <TouchableOpacity onPress={() => { setEditing(longPressMsg); setReplyTo(null); setInput(longPressMsg.text || ""); setLongPressMsg(null); }} style={s.lpRow} testID="msg-action-edit" accessibilityRole="button"><Pencil size={20} color={palette.text} /><Text style={s.lpText}>{t("تعديل")}</Text></TouchableOpacity> : null}
                        <TouchableOpacity onPress={async () => { const message = longPressMsg; setLongPressMsg(null); try { const { data } = await api.post(`/chat/messages/${encId(message.id)}/star`); setMessages(prev => prev.map(m => m.id === message.id ? { ...m, starred_by: data.starred ? [...new Set([...(m.starred_by || []), user.id])] : (m.starred_by || []).filter(id => id !== user.id) } : m)); } catch (_) { showFeedback(t("خطأ"), t("تعذر تنفيذ الإجراء")); } }} style={s.lpRow} testID="msg-action-star" accessibilityRole="button"><Star size={20} color={palette.text} /><Text style={s.lpText}>{(longPressMsg.starred_by || []).includes(user?.id) ? t("إلغاء التمييز") : t("تمييز بنجمة")}</Text></TouchableOpacity>
                        {!String(longPressMsg.id).startsWith("tmp_") ? <TouchableOpacity onPress={() => { const message = longPressMsg; setLongPressMsg(null); togglePin(message); }} style={s.lpRow} testID="msg-action-pin" accessibilityRole="button"><Pin size={20} color={palette.text} /><Text style={s.lpText}>{pinnedMsgs.some(x => x.id === longPressMsg.id) ? t("إلغاء تثبيت الرسالة") : t("تثبيت الرسالة")}</Text></TouchableOpacity> : null}
                        <TouchableOpacity onPress={async () => { const message = longPressMsg; setLongPressMsg(null); try { await api.post(`/chat/messages/${encId(message.id)}/delete-for-me`); setMessages(prev => prev.filter(m => m.id !== message.id)); } catch (_) { showFeedback(t("خطأ"), t("تعذر حذف الرسالة")); } }} style={s.lpRow} testID="msg-action-delete-for-me" accessibilityRole="button"><Trash2 size={20} color={palette.text} /><Text style={s.lpText}>{t("حذف لدي")}</Text></TouchableOpacity>
                        {longPressMsg.sender_id === user?.id ? <TouchableOpacity onPress={async () => { const message = longPressMsg; setLongPressMsg(null); try { await api.delete(`/chat/messages/${encId(message.id)}`); setMessages(prev => prev.filter(m => m.id !== message.id)); } catch (_) { showFeedback(t("خطأ"), t("تعذر حذف الرسالة")); } }} style={s.lpRow} testID="msg-action-delete-all" accessibilityRole="button"><Trash2 size={20} color={palette.danger} /><Text style={[s.lpText, { color: palette.danger }]}>{t("حذف لدى الجميع")}</Text></TouchableOpacity> : null}
                        <TouchableOpacity onPress={() => { const message = longPressMsg; setLongPressMsg(null); setReportDialog({ kind: "message", id: message.id, preview: message.text || "" }); }} style={s.lpRow} testID="msg-action-report" accessibilityRole="button"><Flag size={20} color={palette.text} /><Text style={s.lpText}>{t("إبلاغ عن الرسالة")}</Text></TouchableOpacity>
                    </View>
                </View>
            </Modal>}

            {/* Image preview before send */}
            {pendingImage ? <Modal visible transparent animationType="fade" onRequestClose={() => setPendingImage(null)}>
                <View style={{ flex: 1, backgroundColor: palette.mediaOverlay, justifyContent: "center", padding: 16 }} testID="chat-image-preview">
                    <Image source={{ uri: pendingImage.uri }} style={{ width: "100%", height: "62%", borderRadius: 16 }} resizeMode="contain" accessible accessibilityLabel={t("عرض الصورة")} />
                    <TextInput value={imageCaption} onChangeText={(v) => setImageCaption(textOf(v, 2000))} testID="chat-image-caption"
                        accessibilityLabel={t("تعليق على الصورة")} placeholder={t("تعليق على الصورة")}
                        placeholderTextColor={palette.textMuted} maxLength={1000}
                        style={{ marginTop: 14, borderWidth: 1, borderColor: palette.borderStrong, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, color: palette.onPrimary }} />
                    <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
                        <TouchableOpacity onPress={() => setPendingImage(null)} testID="chat-image-preview-cancel" accessibilityRole="button" accessibilityLabel={t("إلغاء")}
                            style={{ flex: 1, minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: palette.borderStrong, alignItems: "center", justifyContent: "center" }}>
                            <Text style={{ color: palette.onPrimary, fontWeight: "800" }}>{t("إلغاء")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={confirmSendImage} disabled={uploading} testID="chat-image-preview-send" accessibilityRole="button" accessibilityLabel={t("إرسال")} accessibilityState={{ disabled: uploading, busy: uploading }}
                            style={{ flex: 1, minHeight: 48, borderRadius: 12, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center", overflow: "hidden", opacity: uploading ? 0.85 : 1 }}>
                            <Text style={{ color: palette.onPrimary, fontWeight: "900" }}>{t("إرسال")}</Text>
                            {uploading ? <ButtonProgressBar color={palette.lime} testID="chat-send-progress" /> : null}
                        </TouchableOpacity>
                    </View>
                </View>
            </Modal> : null}

            {/* Forward contact picker */}
            {forwardSrc && <ForwardPicker src={forwardSrc} onClose={() => setForwardSrc(null)} currentUser={user} onForwarded={() => { setForwardSrc(null); }} />}
            <NativeVoiceCall visible={voiceCallVisible} video={callVideo} role={incomingCall ? "receiver" : "caller"} to={incomingCall?.from || other.id} convoId={convoId} callId={incomingCall?.call_id || outgoingCall?.call_id} signalingEvents={nativeCallSignals} socketConnected={connected} name={other.name} incomingAccepted={incomingCallAccepted} systemMute={systemMute} onAcceptIncoming={acceptIncomingCall} onRejectIncoming={() => { const activeCall = incomingCall; if (activeCall?.call_id) wsSend({ type: "call_reject", to: activeCall.from || other.id, convo_id: convoId, call_id: activeCall.call_id, data: {} }); endNativeCall(activeCall?.call_id, "local"); setVoiceCallVisible(false); setIncomingCallAccepted(false); setIncomingCall(null); setActiveCallSignal(null); setNativeCallSignals([]); }} onSignal={wsSend} onClose={({ signalAlreadySent = false } = {}) => { const activeCall = incomingCall || outgoingCall; if (activeCall?.call_id) endNativeCall(activeCall.call_id, signalAlreadySent ? "local" : "remote"); if (!signalAlreadySent && activeCall?.call_id) wsSend({ type: "call_hangup", to: incomingCall?.from || other.id, convo_id: convoId, call_id: activeCall.call_id, data: {} }); setVoiceCallVisible(false); setIncomingCallAccepted(false); setIncomingCall(null); setOutgoingCall(null); setActiveCallSignal(null); setNativeCallSignals([]); }} />
        </KeyboardAvoidingView>;
}

function ForwardPicker({ src, onClose, currentUser, onForwarded }) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
    const t = tOf(recOf(useI18n()).t);
    const [list, setList] = useState([]);
    const [loading, setLoading] = useState(true);
    useEffect(() => {
        (async () => {
            try {
                const { data } = await api.get("/chat/conversations");
                const list = Array.isArray(data) ? data : (Array.isArray(data?.conversations) ? data.conversations : (Array.isArray(data?.items) ? data.items : []));
                setList(normalizeConversations(list));
            } catch (_) {} finally { setLoading(false); }
        })();
    }, []);
    const send = async (other) => {
        try {
            await api.post("/chat/send", {
                receiver_id: other.id,
                client_message_id: `fwd_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
                kind: "text",
                text: src.text || "",
                forwarded_from_id: src.id
            });
            onForwarded();
            showFeedback(t("تمت إعادة التوجيه"));
        } catch (_) {
            showFeedback(t("خطأ"), t("تعذرت إعادة التوجيه"));
        }
    };
    return <Modal visible transparent animationType="fade" onRequestClose={onClose}>
        <View style={s.lpBg}>
            <Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={onClose} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
            <View style={[s.lpSheet, { maxHeight: "70%" }]}>
                <Text style={s.fwdTitle}>{t("إعادة توجيه إلى")}</Text>
                {loading ? <ActivityIndicator color={palette.primary} style={{ padding: 20 }} /> :
                  list.length === 0 ? <Text style={s.fwdEmpty}>{t("لا توجد محادثات")}</Text> :
                  <FlatList data={list} keyExtractor={(c, i) => idOf(recOf(c).id) || `row-${i}`} {...FLAT_PERF} renderItem={({ item }) => (
                    <TouchableOpacity onPress={() => send({ id: item.other_id, name: item.other_name })} style={s.fwdRow} testID={`fwd-to-${item.other_id}`} accessibilityRole="button">
                        <Text style={s.fwdName}>{item.other_name || t("مستخدم")}</Text>
                        <Text style={s.fwdSub} numberOfLines={1}>{item.last_message || ""}</Text>
                    </TouchableOpacity>
                  )} />}
            </View>
        </View>
    </Modal>;
}

// Inline chat video (expo-video, native controls; tap to play).
function ChatVideoPlayer({ url, testID, captionsUrl }) {
  const player = useVideoPlayer(url || null, (p) => { p.loop = false; });
  if (!url) return null;
  return <View style={{ width: 240, height: 180 }}>
    <VideoView player={player} testID={testID}
      style={{ width: 240, height: 180, borderRadius: 12 }}
      contentFit="cover" nativeControls allowsFullscreen
      allowsPictureInPicture={false} />
    <CaptionOverlay player={player} captionsUrl={captionsUrl}
      testID={testID ? `${testID}-captions` : undefined} />
  </View>;
}

// =============== Message Bubble ===============
function MessageBubble({
  m,
  myId,
  isPinned,
  isMine,
  onImagePress,
  onLongPress,
  onSwipeReply
}) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  const [shareStopped, setShareStopped] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [liveCoords, setLiveCoords] = useState(null);
  // D2: keep a live share actually live while this bubble is mounted.
  // Sender: PATCH the current position on an interval. Receiver: poll the
  // share and move the pin. Both stop on unmount, on explicit stop
  // (shareStopped), at expiry, or when the backend says the share is over
  // (409/404/403 sender-side, active=false receiver-side); transient
  // network errors just skip a tick.
  const liveShareId = m.location?.live_share_id || null;
  const liveExpiresAt = m.location?.expires_at || null;
  useEffect(() => {
    if (!liveShareId || shareStopped) return undefined;
    const expiresMs = liveExpiresAt ? new Date(liveExpiresAt).getTime() : NaN;
    if (!Number.isNaN(expiresMs) && expiresMs <= Date.now()) return undefined;
    let cancelled = false;
    let ticking = false;
    let lastSentAt = 0;
    let lastSentCoords = null;
    const stop = () => { if (!cancelled) setShareStopped(true); };
    const tick = async () => {
      // Backgrounded: no receiver poll, no GPS read, no PATCH. The
      // share is foreground-permission only, so background ticks
      // could only fail or burn battery/requests; the next active
      // tick (<=15s after return) resumes both directions.
      if (cancelled || ticking || AppState.currentState !== "active") return;
      ticking = true;
      try {
        if (isMine) {
          const perm = await Location.getForegroundPermissionsAsync().catch(() => null);
          if (cancelled || perm?.status !== "granted") return;
          const loc = await Location.getCurrentPositionAsync({});
          if (cancelled) return;
          const coords = { lat: loc.coords.latitude, lng: loc.coords.longitude };
          // Stationary sender (web parity): skip the PATCH while
          // moved <25m and the last send is <60s old.
          const nowMs = Date.now();
          if (lastSentCoords && nowMs - lastSentAt < 60000) {
            const dLat = (coords.lat - lastSentCoords.lat) * 111320;
            const dLng = (coords.lng - lastSentCoords.lng) * 111320
              * Math.cos(coords.lat * Math.PI / 180);
            if (dLat * dLat + dLng * dLng < 25 * 25) {
              if (!cancelled) setLiveCoords(coords);
              return;
            }
          }
          await api.patch(`/chat/location-share/${encId(liveShareId)}`, coords);
          lastSentAt = nowMs;
          lastSentCoords = coords;
          if (!cancelled) setLiveCoords(coords);
        } else {
          const { data } = await api.get(`/chat/location-share/${encId(liveShareId)}`, { retry: false });
          if (cancelled) return;
          const share = parseLiveShare(data);
          if (!share?.active || share.lat == null || share.lng == null) { stop(); return; }
          setLiveCoords({ lat: share.lat, lng: share.lng });
        }
      } catch (e) {
        const status = statusOf(e);
        if (status === 409 || status === 404 || status === 403) stop();
      } finally {
        ticking = false;
      }
    };
    tick();
    const interval = setInterval(tick, 15000); // receiver 15s = web parity (was 10s)
    const expiryTimer = Number.isNaN(expiresMs)
      ? null
      : setTimeout(stop, Math.max(0, expiresMs - Date.now()));
    return () => {
      cancelled = true;
      clearInterval(interval);
      if (expiryTimer) clearTimeout(expiryTimer);
    };
  }, [liveShareId, liveExpiresAt, isMine, shareStopped]);
  // Swipe-to-reply (WhatsApp-style). Horizontal pan ≥ 60 px in the user's
  // natural reading direction (RTL → swipe LEFT, LTR → swipe RIGHT) triggers
  // onSwipeReply(m). The bubble follows the finger up to ±90 px then springs
  // back. We intentionally only intercept when the swipe is mostly horizontal
  // so vertical list scrolling stays smooth.
  const translateX = useRef(new Animated.Value(0)).current;
  const reducedMotion = useReducedMotion();
  const reducedMotionRef = useRef(false);
  reducedMotionRef.current = reducedMotion;
  const SWIPE_TRIGGER = 60;
  const MAX_TRANSLATE = 90;
  const panResponder = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
    onPanResponderMove: (_e, g) => {
      const dx = Math.max(-MAX_TRANSLATE, Math.min(MAX_TRANSLATE, g.dx));
      translateX.setValue(dx);
    },
    onPanResponderRelease: (_e, g) => {
      const triggered = Math.abs(g.dx) > SWIPE_TRIGGER;
      if (reducedMotionRef.current) translateX.setValue(0);
      else Animated.spring(translateX, { toValue: 0, useNativeDriver: true, damping: 18, stiffness: 220, mass: 0.9 }).start();
      if (triggered && onSwipeReply) onSwipeReply(m);
    },
    onPanResponderTerminate: () => {
      if (reducedMotionRef.current) translateX.setValue(0);
      else Animated.spring(translateX, { toValue: 0, useNativeDriver: true, damping: 18, stiffness: 220, mass: 0.9 }).start();
    },
  })).current;
  const text = m.text || "";
  // Unified schema: read media from dedicated fields (matches Web).
  //    Fallback (backward-compat): older messages stored the URL inside `text`
  //    with an emoji prefix — keep parsing those so the history still renders.
  const legacyImage = text.startsWith("📷 ");
  const legacyVoice = text.startsWith("🎙️ ");
  const legacyLocation = text.startsWith("📍 ");
  const isImage = !!m.image || legacyImage;
  const isVoice = !!m.voice || legacyVoice;
  const isVideo = !!m.video;
  const isDocument = !!m.document;
  const isLocation = !!m.location || legacyLocation;
  // Build the URL (or coords) for whichever media this message carries.
  let url = null;
  if (m.image) url = m.image;
  else if (m.voice) url = m.voice;
  else if (m.video) url = m.video;
  else if (m.document) url = m.document;
  else if (liveCoords && liveCoords.lat != null && liveCoords.lng != null)
    url = `https://maps.google.com/?q=${liveCoords.lat},${liveCoords.lng}`;
  else if (m.location && (m.location.lat != null) && (m.location.lng != null))
    url = `https://maps.google.com/?q=${m.location.lat},${m.location.lng}`;
  else if (legacyImage) url = text.slice("📷 ".length).trim();
  else if (legacyVoice) url = text.slice("🎙️ ".length).trim();
  else if (legacyLocation) url = text.slice("📍 ".length).trim();
  // Hide the raw URL when the message has a media field (web→mobile would
  // otherwise dump the bare Cloudinary link below the player).  Plain text
  // messages still render through the normal `text` path below.
  const showText = !isImage && !isVoice && !isVideo && !isDocument && !isLocation && text.length > 0;
  // Strict null-guard per owner mandate — never destructure or access reply_to
  // sub-properties unless explicitly validated. Prevents the runtime crash
  // "Property 'replyTo' doesn't exist" reported on the previous build.
  const replyTo = m?.reply_to ?? null;
  const call = m?.system_type === "call" ? m.call : null;
  if (call) {
    const duration = Math.max(0, countOf(recOf(call).duration_seconds));
    const durationLabel = duration ? `${String(Math.floor(duration / 60)).padStart(2, "0")}:${String(duration % 60).padStart(2, "0")}` : "";
    const statusLabel = call.status === "missed" ? (isMine ? t("لم يتم الرد") : t("مكالمة فائتة"))
      : call.status === "rejected" ? t("تم رفض المكالمة")
        : call.status === "connected" ? t("مكالمة جارية")
          : call.status === "ended" ? t("انتهت مكالمة صوتية")
            : (isMine ? t("مكالمة صوتية صادرة") : t("مكالمة صوتية واردة"));
    const warning = call.status === "missed" || call.status === "rejected";
    return <View style={{ alignItems: "center", marginVertical: 10 }} testID={`call-timeline-${call.id}`}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 16, backgroundColor: palette.surfaceElevated, borderWidth: 1, borderColor: palette.border }}>
        <Phone size={18} color={warning ? palette.danger : palette.primaryText} />
        <Text style={{ color: warning ? palette.danger : palette.text, fontSize: 12, fontWeight: "700" }}>{statusLabel}{durationLabel ? ` · ${durationLabel}` : ""}</Text>
        <Text style={{ color: palette.textMuted, fontSize: 12 }}>{fmtTime(m.ts || m.created_at)}</Text>
      </View>
    </View>;
  }
  return <Animated.View {...panResponder.panHandlers} style={{ transform: [{ translateX }] }}>
    <TouchableOpacity activeOpacity={0.85} onLongPress={() => onLongPress?.(m)} delayLongPress={350} style={[s.bubbleWrap, {
    alignItems: isMine ? "flex-end" : "flex-start"
  }]} accessibilityRole="button"
      accessibilityHint={t("اضغط مطولًا لخيارات الرسالة")}
      accessibilityActions={[{ name: "longpress", label: t("خيارات الرسالة") }]}
      onAccessibilityAction={(e) => { if (e?.nativeEvent?.actionName === "longpress") onLongPress?.(m); }}>
            <View style={[s.bubble, isMine ? s.bubbleMine : s.bubbleOther, isImage && {
      padding: 3
    }]}>
                {/* Forwarded badge (shown above the bubble content). */}
                {m.forwarded_from ? <View style={s.fwdBadge}>
                    <Forward size={16} color={palette.primaryDeep} /><Text style={s.fwdBadgeText}>{t("معاد توجيهها")}{m.forwarded_from.name ? ` · ${m.forwarded_from.name}` : ""}</Text>
                </View> : null}
                {/* Quoted reply preview */}
                {replyTo && <View style={[s.replyPreview, isMine && {
        backgroundColor: palette.surfaceElevated
      }]}>
                        <View style={[s.replyBar, {
          backgroundColor: isMine ? palette.onBubbleOwn : palette.primary
        }]} />
                        <View style={{
          flex: 1
        }}>
                            <Text style={[s.replyName, isMine && {
            color: palette.onBubbleOwn
          }]} numberOfLines={1}>
                                {replyTo.sender_name || (replyTo.sender_id === m.sender_id ? t("أنت") : "")}
                            </Text>
                            <Text style={[s.replyText, isMine && {
            color: palette.onBubbleOwn
          }]} numberOfLines={1}>
                                {replyTo.kind === "video" ? t("فيديو") : replyTo.kind === "document" ? t("مستند") : (replyTo.text || "").startsWith("📷") ? t("صورة") : (replyTo.text || "").startsWith("🎙️") ? t("رسالة صوتية") : (replyTo.text || "").startsWith("📍") ? t("الموقع") : replyTo.text || ""}
                            </Text>
                        </View>
                    </View>}
                {isImage && url ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("عرض الصورة")} onPress={() => onImagePress?.(url)} activeOpacity={0.9}>
                        <Image source={{
          uri: thumbUrl(url, 660)
        }} style={s.bubbleImg} resizeMode="cover" />
                    </TouchableOpacity> : isVoice && url ? <VoicePlayer url={url} isMine={isMine} duration_ms={m.voice_duration_ms} /> : isVideo && url ? <ChatVideoPlayer url={url} testID={`video-${m.id}`} captionsUrl={m.media && m.media.captions_url} /> : isDocument && url ? <TouchableOpacity onPress={() => safeOpen(Linking, url).catch(() => {})} style={s.locationBubble} testID={`document-${m.id}`} accessibilityRole="button" accessibilityLabel={t("مستند")}>
                        <FileText size={18} color={isMine ? palette.onBubbleOwn : palette.primaryText} />
                        <Text style={[s.bubbleText, isMine && { color: palette.onBubbleOwn }]}>{t("مستند")}{m.media?.size_bytes ? ` · ${(m.media.size_bytes / 1048576).toFixed(1)} MB` : ""}</Text>
                    </TouchableOpacity> : isLocation && url ? (() => {
                        const expiresAt = m.location?.expires_at ? new Date(m.location.expires_at) : null;
                        const expired = shareStopped || (expiresAt && !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() <= Date.now());
                        return <View>
                        <TouchableOpacity onPress={() => safeOpen(Linking, url).catch(() => {})} style={s.locationBubble} testID={liveShareId ? `live-location-${liveShareId}` : undefined} accessibilityRole="button">
                        <MapPin size={16} color={isMine ? palette.onBubbleOwn : palette.primaryText} />
                        <Text style={[s.bubbleText, isMine && {
          color: palette.onBubbleOwn
        }]}>{liveShareId ? (expired ? t("انتهت مشاركة الموقع") : `${t("موقع حي حتى")} ${expiresAt ? expiresAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}`) : t("الموقع المشترك")}</Text>
                    </TouchableOpacity>
                        {isMine && liveShareId && !expired && <TouchableOpacity disabled={shareBusy} onPress={async () => {
                            setShareBusy(true);
                            try {
                              await api.post(`/chat/location-share/${encId(liveShareId)}/stop`);
                              setShareStopped(true);
                            } catch (_) {
                              showFeedback(t("خطأ"), t("تعذر إيقاف مشاركة الموقع"));
                            } finally { setShareBusy(false); }
                          }} style={{ paddingVertical: 6 }} testID={`live-location-stop-${liveShareId}`} accessibilityRole="button">
                            <Text style={{ color: palette.danger, fontWeight: "700", fontSize: 12 }}>{shareBusy ? t("جاري الحفظ...") : t("إيقاف مشاركة الموقع")}</Text>
                          </TouchableOpacity>}
                        </View>;
                      })() : showText ? <Text style={[s.bubbleText, isMine && {
        color: palette.onBubbleOwn
      }]} selectable>{renderLinkedText(text, isMine, palette, openChatLink)}</Text> : null}
                <View style={[s.metaRow, isImage && {
        paddingHorizontal: 8,
        paddingBottom: 4
      }]}>
                    {isPinned ? <Pin size={16} color={palette.primary} /> : null}
                    {(m.starred_by || []).includes(myId) ? <Star size={16} color={palette.warning} fill={palette.warning} /> : null}
                    {m.edited_at ? <Text style={[s.metaTime, isMine && { color: palette.onBubbleOwn }]}>{t("تم التعديل")}</Text> : null}
                    <Text style={[s.metaTime, isMine && {
          color: palette.onBubbleOwn
        }]}>{fmtTime(m.ts || m.created_at)}</Text>
                    {isMine && (
                      m.failed ? <Text style={{ color: palette.danger, fontSize: 12, fontWeight: "700" }}>!</Text>
                      : m.pending ? <Check size={16} color={palette.onBubbleOwn} />
                      : m.read ? <CheckCheck size={16} color={palette.onBubbleOwn} strokeWidth={3} />
                      : m.delivered ? <CheckCheck size={16} color={palette.onBubbleOwn} strokeWidth={3} />
                      : <Check size={16} color={palette.onBubbleOwn} strokeWidth={3} />
                    )}
                </View>
            </View>
            {/* Reactions row — rendered just below the bubble, slightly offset
                to overlap the bottom edge (WhatsApp style). */}
            {m.reactions && Object.keys(m.reactions).length > 0 && (
                <View style={[s.reactionsRow, isMine ? { alignSelf: "flex-end" } : { alignSelf: "flex-start" }]}>
                    {Object.entries(m.reactions).map(([em, users]) => (
                        <View key={em} style={s.reactionChip}>
                            <Text style={s.reactionChipEmoji}>{em}</Text>
                            {(users || []).length > 1 && <Text style={s.reactionChipCount}>{(users || []).length}</Text>}
                        </View>
                    ))}
                </View>
            )}
        </TouchableOpacity>
  </Animated.View>;
}

// =============== Voice Player ===============
function VoicePlayer({
  url,
  isMine,
  duration_ms
}) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  const player = useAudioPlayer(url);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const cycleRate = () => {
    const next = nextVoiceRate(rate);
    setRate(next);
    try {
      if (typeof player?.setPlaybackRate === "function") player.setPlaybackRate(next);
      else if (player) player.playbackRate = next;
    } catch (_) {}
  };
  const [progress, setProgress] = useState(0); // 0..1 position
  const [elapsed, setElapsed] = useState(0);   // seconds played
  // Ensure playback-route audio mode (not record route) BEFORE every play.
  // Solves "voice messages don't play back" — iOS keeps the session in
  // record mode (earpiece) after recording until reset.
  const ensurePlaybackMode = useCallback(async () => {
    try {
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    } catch (_) {}
  }, []);
  // Stable per-message waveform — derived from the URL so each clip has its
  // own pseudo-random heights instead of every bubble showing the same shape.
  const BARS = useMemo(() => {
    const seed = (url || "").split("").reduce((a, c) => a + c.charCodeAt(0), 0);
    return Array.from({ length: 22 }, (_, i) => {
      const x = Math.sin((seed + i * 37) * 0.61);
      return 5 + Math.round(((x + 1) / 2) * 18); // 5..23 px
    });
  }, [url]);
  const toggle = async () => {
    if (!player) return;
    try {
      if (playing) {
        player.pause();
        setPlaying(false);
      } else {
        // Reset audio session every time → guarantees speaker-route playback.
        await ensurePlaybackMode();
        // If clip already finished, rewind before playing again.
        try { if ((player.currentTime || 0) >= (player.duration || 0) - 0.1) player.seekTo(0); } catch (_) {}
        player.play();
        setPlaying(true);
      }
    } catch (_) {
      showFeedback(t("خطأ"), t("تعذر تشغيل الصوت"));
    }
  };
  useEffect(() => {
    if (!player || !playing) return undefined;
    // Fast tick (120ms) for smooth waveform animation while playing.
    // Paused bubbles need no tick: toggle() keeps `playing` in sync with
    // the player, and the tick itself flips it off at clip end.
    const interval = setInterval(() => {
      if (player.playing !== playing) setPlaying(player.playing);
      const dur = player.duration || (duration_ms ? duration_ms / 1000 : 0);
      const cur = player.currentTime || 0;
      if (dur > 0) setProgress(Math.min(1, cur / dur));
      setElapsed(cur);
      if (cur >= (dur || 0) - 0.1 && (dur || 0) > 0) {
        player.seekTo(0);
        player.pause();
        setPlaying(false);
        setProgress(0);
        setElapsed(0);
      }
    }, 120);
    return () => clearInterval(interval);
  }, [player, playing, duration_ms]);
  const totalSec = duration_ms ? duration_ms / 1000 : (player?.duration || 0);
  const label = (() => {
    if (!totalSec) return t("صوت");
    const used = playing ? elapsed : totalSec;
    const m = Math.floor(used / 60);
    const s = Math.floor(used % 60).toString().padStart(2, "0");
    return `${m}:${s}`;
  })();
  return <View style={s.voiceBubble}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={playing ? t("إيقاف الرسالة الصوتية") : t("تشغيل الرسالة الصوتية")} onPress={toggle} style={[s.voicePlayBtn, isMine && { backgroundColor: palette.surface }]}>
                {playing ? <Pause size={16} color={isMine ? palette.onBubbleOwn : palette.primaryText} fill={isMine ? palette.onBubbleOwn : palette.primaryText} /> : <Play size={16} color={isMine ? palette.onBubbleOwn : palette.primaryText} fill={isMine ? palette.onBubbleOwn : palette.primaryText} />}
            </TouchableOpacity>
            <View style={s.voiceWave}>
                {BARS.map((h, i) => {
                  // Bars before the playhead are "active" (filled), after are dim.
                  const pos = (i + 0.5) / BARS.length;
                  const passed = pos <= progress;
                  // Active bar bounces a bit while playing for a TikTok-like animation.
                  const bonus = playing && Math.abs(pos - progress) < 0.08 ? 4 : 0;
                  return <View key={i} style={[s.voiceBar, {
                    height: h + bonus,
                    backgroundColor: passed
                      ? (isMine ? palette.onBubbleOwn : palette.primaryText)
                      : palette.borderStrong
                  }]} />;
                })}
            </View>
            <Text style={[s.voiceTime, {
      color: isMine ? palette.onBubbleOwn : palette.textMuted
    }]}>{label}</Text>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("سرعة تشغيل الرسالة الصوتية")} onPress={cycleRate} testID="voice-rate-btn" hitSlop={8}>
                <Text style={[s.voiceTime, { fontWeight: "700", color: isMine ? palette.onBubbleOwn : palette.primaryText }]}>{rate === 1 ? "1x" : rate === 1.5 ? "1.5x" : "2x"}</Text>
            </TouchableOpacity>
        </View>;
}

// =============== Typing Indicator ===============
function TypingIndicator() {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  return <View style={[s.bubbleWrap, {
    alignItems: "flex-start"
  }]}>
            <View style={[s.bubble, s.bubbleOther, {
      paddingVertical: 12,
      flexDirection: "row",
      gap: 4
    }]}>
                <Dot delay={0} />
                <Dot delay={150} />
                <Dot delay={300} />
            </View>
        </View>;
}
function Dot({
  delay
}) {
  const palette = paletteOf(recOf(useThemeMode()).palette);
  const reducedMotion = useReducedMotion();
  const [bright, setBright] = useState(false);
  useEffect(() => {
    if (reducedMotion) { setBright(true); return undefined; }
    let id = null;
    const start = setTimeout(() => {
      id = setInterval(() => setBright(b => !b), 500);
    }, delay);
    return () => { clearTimeout(start); if (id) clearInterval(id); };
  }, [delay, reducedMotion]);
  return <View style={{
    width: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: bright ? palette.primary : palette.textMuted,
    opacity: bright ? 1 : 0.4
  }} />;
}

// =============== Styles ===============
const makeStyles = (palette) => StyleSheet.create({
  // Guest
  guestWrap: {
    flex: 1,
    backgroundColor: palette.bg,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 14
  },
  guestIcon: {
    width: 80,
    height: 80,
    borderRadius: 999,
    backgroundColor: palette.primaryTintBg,
    alignItems: "center",
    justifyContent: "center"
  },
  guestTitle: {
    fontSize: 22,
    fontWeight: "900",
    color: palette.text
  },
  guestSub: {
    color: palette.textMuted,
    fontSize: 14,
    textAlign: "center"
  },
  guestBtn: {
    backgroundColor: palette.primary,
    borderRadius: 999,
    paddingHorizontal: 24,
    paddingVertical: 12
  },
  guestBtnText: {
    color: palette.onPrimary,
    fontSize: 14,
    fontWeight: "700"
  },
  // Conversations list
  listHeader: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    backgroundColor: palette.bg
  },
  listTitle: {
    fontSize: 26,
    fontWeight: "900",
    color: palette.text,
    marginBottom: 10
  },
  searchPillBtn: { minHeight: 44, justifyContent: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: palette.surface,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: palette.border,
    paddingHorizontal: 14,
    paddingVertical: 8
  },
  searchInput: {
    flex: 1,
    color: palette.text,
    fontSize: 16,
    paddingVertical: 0
  },
  convoRow: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    backgroundColor: palette.surface,
    gap: 10
  },
  sep: {
    height: 1,
    backgroundColor: palette.border,
    marginStart: 70
  },
  avatarWrap: {
    width: 52,
    height: 52,
    position: "relative"
  },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 999
  },
  avatarGrad: {
    width: 52,
    height: 52,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center"
  },
  avatarText: {
    color: palette.onPrimary,
    fontWeight: "900",
    fontSize: 20
  },
  onlineDot: {
    position: "absolute",
    bottom: 1,
    end: 1,
    width: 13,
    height: 13,
    borderRadius: 999,
    backgroundColor: palette.success,
    borderWidth: 2,
    borderColor: palette.surface
  },
  convoTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  convoName: {
    fontSize: 16,
    fontWeight: "700",
    color: palette.text,
    flex: 1,
    marginEnd: 6
  },
  convoTime: {
    fontSize: 12,
    color: palette.textMuted
  },
  convoBottom: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 2,
    gap: 6
  },
  convoMsg: {
    flex: 1,
    fontSize: 14,
    color: palette.textMuted
  },
  unreadBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 999,
    backgroundColor: palette.notify,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 5
  },
  unreadText: {
    color: palette.onNotify,
    fontSize: 12,
    fontWeight: "700"
  },
  empty: {
    alignItems: "center",
    padding: 40,
    gap: 10
  },
  emptyIcon: {
    width: 80,
    height: 80,
    borderRadius: 999,
    backgroundColor: palette.primaryTintBg,
    alignItems: "center",
    justifyContent: "center"
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: palette.text
  },
  emptySub: {
    color: palette.textMuted,
    fontSize: 12,
    textAlign: "center"
  },
  // Thread header
  threadHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
    paddingBottom: 6,
    gap: 4
  },
  headBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    padding: 6
  },
  threadAvatar: {
    width: 38,
    height: 38,
    borderRadius: 999,
    backgroundColor: palette.surfaceElevated,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden"
  },
  threadName: {
    color: palette.onPrimary,
    fontSize: 16,
    fontWeight: "700",
    flexShrink: 1
  },
  verifiedDot: {
    width: 12,
    height: 12,
    borderRadius: 999,
    backgroundColor: palette.success
  },
  threadStatus: {
    color: palette.onMedia,
    fontSize: 12,
    marginTop: 1
  },
  // Listing context
  listingPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 8,
    backgroundColor: palette.primaryTintBg,
    borderBottomWidth: 1,
    borderColor: palette.border
  },
  listingThumb: {
    width: 38,
    height: 38,
    borderRadius: 8
  },
  listingTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: palette.text
  },
  listingPrice: {
    fontSize: 12,
    color: palette.primaryText,
    fontWeight: "700",
    marginTop: 1
  },
  // Day chip
  dayChip: {
    alignSelf: "center",
    backgroundColor: palette.surface,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
    marginVertical: 10
  },
  dayChipText: {
    fontSize: 12,
    fontWeight: "700",
    color: palette.text
  },
  // Bubble
  bubbleWrap: {
    marginBottom: 8,
    paddingHorizontal: 4
  },
  bubble: {
    maxWidth: "82%",
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 8,
    ...safeShadow.card,
    shadowOpacity: 0.05
  },
  bubbleMine: {
    // Batch 4 identity: own bubble is primary-tint; dark text is
    // off-white via onBubbleOwn (7.70:1), light text is black.
    backgroundColor: palette.bubbleOwn,
    borderBottomEndRadius: 6
  },
  bubbleOther: {
    backgroundColor: palette.bubbleOther,
    borderBottomStartRadius: 6
  },
  bubbleText: {
    fontSize: 16,
    color: palette.text,
    lineHeight: 20
  },
  bubbleImg: {
    width: 220,
    height: 160,
    borderRadius: 14,
    marginVertical: 2
  },
  voiceBubble: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minWidth: 180,
    paddingVertical: 4
  },
  voicePlayBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: palette.primary,
    alignItems: "center",
    justifyContent: "center"
  },
  voiceWave: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flex: 1
  },
  voiceBar: {
    width: 2.5,
    borderRadius: 1
  },
  voiceTime: {
    fontSize: 12,
    fontWeight: "700"
  },
  locationBubble: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 2
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 4,
    marginTop: 4
  },
  metaTime: {
    fontSize: 12,
    color: palette.textMuted,
    fontWeight: "600"
  },
  // Composer
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    paddingHorizontal: 8,
    paddingTop: 6,
    backgroundColor: palette.bg
  },
  composerIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.surface
  },
  composerInput: {
    flex: 1,
    backgroundColor: palette.surface,
    borderRadius: 22,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 16,
    color: palette.text,
    maxHeight: 100,
    minHeight: 48
  },
  sendBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: palette.success,
    alignItems: "center",
    justifyContent: "center"
  },
  // Action sheet
  actionSheet: {
    flexDirection: "row",
    justifyContent: "space-around",
    paddingVertical: 14,
    backgroundColor: palette.surface,
    borderTopWidth: 1,
    borderColor: palette.border
  },
  actionBtn: {
    alignItems: "center",
    gap: 5
  },
  actionIcon: {
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center"
  },
  actionLabel: {
    fontSize: 12,
    color: palette.text,
    fontWeight: "700"
  },
  // Lightbox
  lightboxBg: {
    flex: 1,
    backgroundColor: palette.mediaOverlay,
    alignItems: "center",
    justifyContent: "center"
  },
  // Long-press action sheet + forward picker
  lpBg: {
    flex: 1,
    backgroundColor: palette.mediaOverlay,
    justifyContent: "center",
    alignItems: "stretch",
    paddingHorizontal: 20
  },
  lpSheet: {
    backgroundColor: palette.surface,
    borderRadius: 20,
    padding: 8,
    ...safeShadow.cardLarge
  },
  lpRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 14,
    marginVertical: 2
  },
  lpText: {
    fontSize: 16,
    color: palette.text,
    fontWeight: "700",
    textAlign: "auto"
  },
  fwdTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: palette.text,
    textAlign: "auto",
    padding: 12,
    paddingBottom: 8
  },
  fwdEmpty: {
    padding: 24,
    color: palette.textMuted,
    textAlign: "center"
  },
  fwdRow: {
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 14,
    marginVertical: 2,
    backgroundColor: palette.surfaceCard
  },
  fwdName: {
    fontSize: 14,
    fontWeight: "700",
    color: palette.text,
    textAlign: "auto"
  },
  fwdSub: {
    fontSize: 12,
    color: palette.textMuted,
    textAlign: "auto",
    marginTop: 2
  },
  fwdBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: palette.primaryTintBg,
    borderRadius: 999,
    alignSelf: "flex-start",
    marginBottom: 6
  },
  fwdBadgeText: {
    fontSize: 12,
    color: palette.primaryDeep,
    fontWeight: "700"
  },
  // Reaction strip inside long-press sheet — 6 emojis in a row.
  reactRow: {
    flexDirection: "row",
    justifyContent: "space-around",
    paddingVertical: 8,
    paddingHorizontal: 8,
    marginBottom: 6,
    backgroundColor: palette.surfaceElevated,
    borderRadius: 999
  },
  reactBtn: {
    width: 48, height: 48, alignItems: "center", justifyContent: "center"
  },
  reactEmoji: {
    fontSize: 26
  },
  // Reaction chips displayed under a message bubble.
  reactionsRow: {
    flexDirection: "row",
    gap: 3,
    marginTop: -4,
    marginBottom: 6,
    paddingHorizontal: 4
  },
  reactionChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    backgroundColor: palette.surface,
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
    shadowColor: palette.brandBlack,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 3,
    elevation: 2
  },
  reactionChipEmoji: {
    fontSize: 12
  },
  reactionChipCount: {
    fontSize: 12,
    color: palette.textMuted,
    fontWeight: "700"
  },
  lightboxClose: {
    position: "absolute",
    top: 60,
    end: 20,
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: palette.surfaceElevated,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 10
  },
  lightboxImg: {
    width: "100%",
    height: "85%"
  },
  // Reply
  replyPreview: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 6,
    backgroundColor: palette.border,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 4,
    marginBottom: 4,
    overflow: "hidden"
  },
  replyBar: {
    width: 3,
    borderRadius: 2
  },
  replyName: {
    fontSize: 12,
    fontWeight: "700",
    color: palette.primaryText,
    marginBottom: 1
  },
  replyText: {
    fontSize: 12,
    color: palette.textMuted
  },
  replyBox: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8,
    backgroundColor: palette.surface,
    borderRadius: 16,
    marginHorizontal: 8,
    marginTop: 6,
    paddingHorizontal: 6,
    paddingVertical: 6,
    paddingEnd: 10,
    ...safeShadow.card,
    shadowOpacity: 0.04
  },
  replyBoxName: {
    fontSize: 12,
    fontWeight: "700",
    color: palette.primaryText
  },
  replyBoxText: {
    fontSize: 14,
    color: palette.textMuted,
    marginTop: 1
  },
  replyBoxClose: {
    width: 24,
    height: 24,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center"
  }
});