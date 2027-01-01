import { useCallback, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { toLatinDigits } from "../latinDigits";
import { confirmWith } from "../bidGuard";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { View, Text, ScrollView, TouchableOpacity, Pressable, StyleSheet, ActivityIndicator, TextInput, Modal, KeyboardAvoidingView, Platform } from "react-native";
import { Tag, Check, X, RefreshCw, Clock } from "lucide-react-native";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { colors } from "../theme";
import { useAuth } from "../AuthContext";
import api from "../api";

// Hardening helpers: contexts, API rows and callbacks degrade on their own
// instead of crashing the offers journey or repeating an action.
const safeGet = (obj, key) => {
    try { return obj == null ? undefined : obj[key]; } catch (_) { return undefined; }
};
const CTRL_RE = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const CTRL_TEST = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const safeStr = (value, max) => (typeof value === "string" ? value.slice(0, max).replace(CTRL_RE, "") : "");
const safeSet = (setter, value) => { try { setter(value); } catch (_) {} };
const safeCtx = (fn) => {
    try {
        const value = fn();
        return value && typeof value === "object" ? value : {};
    } catch (_) { return {}; }
};
const safeId = (value) => {
    if (typeof value === "string") {
        if (value.length > 160) return "";
        const id = value.trim();
        if (!id || id === "." || id === ".." || /\s/.test(id) || CTRL_TEST.test(id)) return "";
        return id.slice(0, 128);
    }
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
    return "";
};
const plainNumber = (value) => {
    if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
    if (typeof value !== "string" || value.length > 32) return NaN;
    const text = value.trim();
    return /^\d+(\.\d+)?$/.test(text) ? Number(text) : NaN;
};
const cleanAmount = (value) => {
    const n = plainNumber(value);
    return Number.isFinite(n) && n > 0 ? Math.min(1000000000000, n) : 0;
};
function cleanOffer(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const listing = safeGet(value, "listing");
    const rawStatus = safeStr(safeGet(value, "status"), 32).trim().toLowerCase();
    const status = ["accepted", "rejected", "expired", "countered", "pending", "withdrawn", "superseded", "auto_rejected"].includes(rawStatus) ? rawStatus : "pending";
    const rawExpiry = safeStr(safeGet(value, "expires_at"), 64);
    let expiresText = "";
    let expiresPast = false;
    if (rawExpiry) {
        try {
            const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(rawExpiry);
            const calendarOk = !iso || (() => { const d = new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3])); return d.getUTCFullYear() === +iso[1] && d.getUTCMonth() === +iso[2] - 1 && d.getUTCDate() === +iso[3]; })();
            const date = calendarOk ? new Date(rawExpiry) : null;
            if (date && Number.isFinite(date.getTime())) { expiresText = safeStr(date.toLocaleString(), 64); expiresPast = date.getTime() < Date.now(); }
        } catch (_) { expiresText = ""; expiresPast = false; }
    }
    const rawAmount = plainNumber(safeGet(value, "amount"));
    const id = safeId(safeGet(value, "id"));
    if (id === "") return null;
    return Object.freeze({
        id,
        listing_id: safeId(safeGet(value, "listing_id")),
        title: safeStr(safeGet(listing, "title"), 300),
        amount: Number.isFinite(rawAmount) ? Math.min(1000000000000, Math.max(0, rawAmount)) : 0,
        currency: safeStr(safeGet(value, "currency"), 12),
        status,
        is_seller: safeGet(value, "is_seller") === true,
        conversation_id: safeId(safeGet(value, "conversation_id")),
        counter_rounds: Math.max(0, Math.min(100, Math.floor(cleanAmount(safeGet(value, "counter_rounds")) || 0))),
        max_counter_rounds: Math.max(0, Math.min(100, Math.floor(cleanAmount(safeGet(value, "max_counter_rounds")) || 0))),
        asking: cleanAmount(safeGet(listing, "price")),
        reserve_until: cleanAmount(safeGet(value, "reserve_until")),
        expires_at: expiresText ? rawExpiry : "",
        expiresText,
        expiresPast,
    });
}
function cleanOffers(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (let i = 0; i < Math.min(list.length, 500) && out.length < 100; i++) {
        let item;
        try { item = list[i]; } catch (_) { continue; }
        const offer = cleanOffer(item);
        if (offer && !seen.has(String(offer.id))) { seen.add(String(offer.id)); out.push(offer); }
    }
    return Object.freeze(out);
}
const clientActionId = () => {
    try {
        const cryptoObj = safeGet(globalThis, "crypto");
        const randomUUID = safeGet(cryptoObj, "randomUUID");
        if (typeof randomUUID === "function") {
            const id = safeStr(randomUUID.call(cryptoObj), 128);
            if (id) return id;
        }
    } catch (_) {}
    return `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 18)}`;
};

export default function OffersScreen() { 
  const i18n = safeCtx(useI18n);
  const rawT = safeGet(i18n, "t");
  const t = (key) => {
    try {
      const value = typeof rawT === "function" ? rawT(key) : key;
      return typeof value === "string" && value && !CTRL_TEST.test(value.slice(0, 300)) ? value.slice(0, 300) : key;
    } catch (_) { return key; }
  };
  const theme = safeCtx(useThemeMode);
  const rawPalette = safeGet(theme, "palette");
  const palette = {
    bg: safeStr(safeGet(rawPalette, "bg"), 64) || undefined,
    text: safeStr(safeGet(rawPalette, "text"), 64) || undefined,
    textMuted: safeStr(safeGet(rawPalette, "textMuted"), 64) || undefined,
    surface: safeStr(safeGet(rawPalette, "surface"), 64) || undefined,
    surfaceElevated: safeStr(safeGet(rawPalette, "surfaceElevated"), 64) || undefined,
    border: safeStr(safeGet(rawPalette, "border"), 64) || undefined,
    primary: safeStr(safeGet(rawPalette, "primary"), 64) || undefined,
    onMedia: safeStr(safeGet(rawPalette, "onMedia"), 64) || undefined,
    success: safeStr(safeGet(rawPalette, "success"), 64) || undefined,
    successBg: safeStr(safeGet(rawPalette, "successBg"), 64) || undefined,
    danger: safeStr(safeGet(rawPalette, "danger"), 64) || undefined,
    dangerBg: safeStr(safeGet(rawPalette, "dangerBg"), 64) || undefined,
    warning: safeStr(safeGet(rawPalette, "warning"), 64) || undefined,
    warningBg: safeStr(safeGet(rawPalette, "warningBg"), 64) || undefined,
    primaryTintBg: safeStr(safeGet(rawPalette, "primaryTintBg"), 64) || undefined,
    mediaOverlay: safeStr(safeGet(rawPalette, "mediaOverlay"), 64) || undefined,
  };
  const s = makeStyles_s(palette);
  const safeColors = {
    primary: safeStr(safeGet(colors, "primary"), 64) || undefined,
    primaryFg: safeStr(safeGet(colors, "primaryFg"), 64) || undefined,
  };
  const auth = safeCtx(useAuth);
  const rawUser = safeGet(auth, "user");
  const user = rawUser && typeof rawUser === "object" ? rawUser : null;
  const navigation = safeCtx(useNavigation);
  const [offers, setOffers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busy, setBusy] = useState("");
  const [counter, setCounter] = useState(null);
  const [counterAmount, setCounterAmount] = useState("");
  const busyRef = useRef(Object.create(null));
  const navRef = useRef(0);
  const guard = useCallback((key, fn) => {
    let map = Object.create(null);
    try { const cur = busyRef.current; map = cur && typeof cur === "object" && Object.getPrototypeOf(cur) === null ? cur : Object.create(null); } catch (_) { map = Object.create(null); }
    try { busyRef.current = map; } catch (_) {}
    if (map[key]) return map[key];
    const promise = (async () => fn())();
    map[key] = promise;
    const clear = () => { if (map[key] === promise) delete map[key]; };
    promise.then(clear, clear);
    return promise;
  }, []);
  const offersClean = cleanOffers(offers);
  const counterClean = cleanOffer(counter);
  const busyId = safeStr(busy, 128) || (typeof busy === "number" && Number.isFinite(busy) ? busy : "");
  const counterAmountClean = safeStr(counterAmount, 32);
  const isLoading = loading === true;
  const errorTitle = t("خطأ");
  const updateError = t("تعذر تحديث العرض");
  const showError = (detail) => {
    try {
      const result = showFeedback(errorTitle, safeStr(detail, 300) || updateError);
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch (_) {}
  };
  const navigate = (route, params) => {
    try {
      const fn = safeGet(navigation, "navigate");
      if (typeof fn !== "function") return;
      const result = params === undefined ? fn.call(navigation, route) : fn.call(navigation, route, params);
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch (_) {}
  };
  const navOnce = (fn) => { const now = Date.now(); if (now - navRef.current < 800) return; navRef.current = now; fn(); };
  const guestLogin = () => navOnce(() => navigate("Login", { returnTo: "Offers" }));
  const openListing = (offer) => {
    const clean = cleanOffer(offer);
    if (clean && clean.listing_id !== "") navOnce(() => navigate("ListingDetail", { id: clean.listing_id }));
  };

  const load = useCallback(() => guard("load", async () => {
    if (!user) { safeSet(setLoading, false); return; }
    safeSet(setLoading, true);
    try {
      const response = await api.get("/offers/mine", { params: { limit: 50, offset: 0 } });
      const data = safeGet(response, "data");
      const rows = cleanOffers(Array.isArray(data) ? data : safeGet(data, "items"));
      safeSet(setOffers, rows);
      safeSet(setHasMore, rows.length >= 50);
      safeSet(setLoadError, false);
    } catch (_) { safeSet(setLoadError, true); } finally { safeSet(setLoading, false); }
  }), [guard, user]);
  try { useFocusEffect(useCallback(() => { load(); }, [load])); } catch (_) {}
  const loadMore = () => guard("loadMore", async () => {
    if (!hasMore) return;
    safeSet(setLoadingMore, true);
    try {
      const response = await api.get("/offers/mine",
        { params: { limit: 50, offset: offersClean.length } });
      const data = safeGet(response, "data");
      const rows = cleanOffers(Array.isArray(data) ? data : safeGet(data, "items"));
      safeSet(setOffers, [...offersClean,
        ...rows.filter((n) => !offersClean.some((x) => String(x.id) === String(n.id)))]);
      safeSet(setHasMore, rows.length >= 50);
    } catch (_) { safeSet(setLoadError, true); }
    finally { safeSet(setLoadingMore, false); }
  });

  const decide = (offer, action, amount) => {
    const clean = cleanOffer(offer);
    const cleanAction = ["accept", "reject", "counter", "withdraw"].includes(action) ? action : "";
    if (!clean || clean.id === "" || !cleanAction) { showError(""); return Promise.resolve(false); }
    const amountClean = cleanAction === "counter" ? cleanAmount(amount) : 0;
    if (cleanAction === "counter" && !amountClean) { showError(""); return Promise.resolve(false); }
    return guard(`decide:${String(clean.id)}:${cleanAction}`, async () => {
      safeSet(setBusy, clean.id);
      try {
        // P4: confirm before accepting (reserves + opens chat).
        if (cleanAction === "accept") {
          const summaryText = `${clean.title}\n`
            + `${clean.amount.toLocaleString()} ${clean.currency}\n`
            + `${t("سيُحجز الإعلان مؤقتًا وتُفتح محادثة مع الطرف الآخر — الدفع خارج المنصة")}`;
          if (!await confirmWith(showFeedback, t, t("قبول هذا العرض؟"), summaryText, t("قبول"))) return false;
        }
        const confirmFlags = {};
        if (cleanAction === "counter" && clean.asking > 0 && amountClean > clean.asking) confirmFlags.confirm_above_asking = true;
        if (cleanAction === "counter" && clean.asking > 0 && amountClean * 4 < clean.asking) confirmFlags.confirm_far_below_asking = true;
        await api.patch(`/listing-offers/${encodeURIComponent(String(clean.id).slice(0, 128))}`, {
          action: cleanAction,
          counter_amount: amountClean || undefined,
          client_action_id: clientActionId(),
          ...confirmFlags,
        });
        safeSet(setCounter, null);
        safeSet(setCounterAmount, "");
        await load();
        return true;
      } catch (e) {
        showError(safeStr(safeGet(safeGet(safeGet(e, "response"), "data"), "detail"), 300));
        return false;
      } finally { safeSet(setBusy, ""); }
    });
  };
  const openCounter = (offer) => {
    const clean = cleanOffer(offer);
    if (!clean || clean.id === "") return;
    safeSet(setCounter, clean);
    safeSet(setCounterAmount, clean.amount ? String(clean.amount).slice(0, 32) : "");
  };
  const onCounterAmountChange = (value) => {
    const raw = toLatinDigits(safeStr(value, 32)).replace(/[^0-9.]/g, ""); // Arabic-Indic digits fold, never silently empty
    const firstDot = raw.indexOf(".");
    const filtered = firstDot < 0 ? raw : raw.slice(0, firstDot + 1) + raw.slice(firstDot + 1).replace(/\./g, "");
    safeSet(setCounterAmount, filtered.slice(0, 32));
  };
  const cancelCounter = () => { if (busyId !== "") return; safeSet(setCounter, null); safeSet(setCounterAmount, ""); };
  const sendCounter = async () => {
    if (!counterClean || !cleanAmount(counterAmountClean)) { showError(""); return false; }
    const amount = cleanAmount(counterAmountClean);
    const warning = counterClean.asking > 0 && amount > counterClean.asking
      ? "above" : counterClean.asking > 0 && amount * 4 < counterClean.asking
        ? "below" : "";
    if (warning) {
      const confirmed = await new Promise((resolve) => {
        try {
          showFeedback(t("عرض مضاد"),
            warning === "above"
              ? t("عرضك أعلى من سعر الطلب. هل تريد إرساله رغم ذلك؟")
              : t("عرضك أقل بكثير من سعر الطلب وقد يرفضه البائع. هل تريد إرساله؟"),
            [{ text: t("إلغاء"), style: "cancel", onPress: () => resolve(false) },
             { text: t("إرسال"), onPress: () => resolve(true) }],
            { cancelable: true, onDismiss: () => resolve(false) });
        } catch (_) { resolve(false); }
      });
      if (!confirmed) return false;
    }
    return decide(counterClean, "counter", counterAmountClean);
  };
  const guestTitle = t("سجل الدخول لإدارة عروضك");
  const titleText = t("العروض والمفاوضات");
  const subtitleText = t("العروض الواردة والصادرة مع الصلاحية والعروض المضادة");
  const emptyText = t("لا توجد عروض بعد");
  const modalTitle = t("العرض المضاد");

  if (!user) return (<View testID="offers-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text accessibilityRole="header" accessibilityLabel={guestTitle} style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{guestTitle}</Text>
    <TouchableOpacity testID="offers-guest-login-btn" accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} accessibilityState={{ disabled: false }} onPress={guestLogin} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
      <Text style={{ color: palette.onPrimary, fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
  return <ScrollView testID="offers-screen" style={[s.wrap, { backgroundColor: palette.bg }]} contentContainerStyle={[s.content, { paddingTop: 18 }]}>
    <Text accessibilityRole="header" accessibilityLabel={titleText} style={[s.title, { color: palette.text }]}>{titleText}</Text>
    <Text accessibilityRole="text" accessibilityLabel={subtitleText} style={[s.sub, { color: palette.textMuted }]}>{subtitleText}</Text>
    {loadError && !isLoading ? <View testID="offers-load-error" accessibilityLiveRegion="polite" style={{ marginBottom: 12, padding: 12, borderRadius: 12, backgroundColor: palette.dangerBg, flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }}><Text style={{ color: palette.danger, flex: 1, fontWeight: "700" }}>{t("تعذر تحميل العروض")}</Text><TouchableOpacity testID="offers-retry" accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} onPress={load} style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 12 }}><Text style={{ color: palette.danger, fontWeight: "800" }}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View> : null}
    {isLoading ? <ActivityIndicator color={safeColors.primary} style={{ marginTop: 40 }} /> : offersClean.length === 0 && !loadError ? <View style={s.empty}><Tag size={34} color={palette.textMuted} /><Text accessibilityRole="text" accessibilityLabel={emptyText} style={[s.emptyText, { color: palette.textMuted }]}>{emptyText}</Text></View> : offersClean.map((offer) => {
      const expired = !["pending", "countered"].includes(offer.status) || offer.expiresPast === true;
      const statusLabel = offer.status === "accepted" ? t("مقبول") : offer.status === "rejected" ? t("مرفوض") : offer.status === "expired" || offer.expiresPast === true ? t("منتهي") : offer.status === "countered" ? t("عرض مضاد") : offer.status === "withdrawn" ? t("مسحوب") : offer.status === "superseded" ? t("أُغلق لقبول عرض آخر") : t("قيد المراجعة");
      const metaText = `${offer.is_seller ? t("عرض وارد") : t("عرضي")} · ${offer.amount.toLocaleString()} ${offer.currency}`;
      const expiryLabel = t("ينتهي");
      return <View key={String(offer.id)} style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <TouchableOpacity testID={`offer-${offer.id}`} accessibilityRole="button" accessibilityLabel={offer.title || t("إعلان غير متاح")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => openListing(offer)} style={s.cardTop}>
          <View style={s.icon}><Tag size={20} color={palette.primary} /></View>
          <View style={{ flex: 1 }}><Text style={[s.listingTitle, { color: palette.text }]} numberOfLines={1}>{offer.title || t("إعلان غير متاح")}</Text><Text accessibilityRole="text" accessibilityLabel={metaText} style={[s.meta, { color: palette.textMuted }]}>{metaText}</Text></View>
          <View style={[s.badge, { backgroundColor: offer.status === "accepted" ? palette.successBg : offer.status === "rejected" || offer.status === "expired" ? palette.dangerBg : palette.warningBg }]}><Text accessibilityRole="text" accessibilityLabel={statusLabel} style={s.badgeText}>{statusLabel}</Text></View>
        </TouchableOpacity>
        {offer.expires_at && !expired && <Text accessibilityRole="text" accessibilityLabel={`${expiryLabel}: ${offer.expiresText}`} style={[s.expiry, { color: palette.textMuted }]}><Clock size={16} color={palette.warning} /> {expiryLabel}: {offer.expiresText}</Text>}
        {offer.is_seller && offer.status === "pending" && !expired && <View style={s.actions}><TouchableOpacity testID={`offer-accept-${offer.id}`} accessibilityRole="button" accessibilityLabel={t("قبول")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => decide(offer, "accept")} disabled={busyId === offer.id} style={[s.action, { backgroundColor: palette.success }]}><Check size={16} color={palette.onSuccess} /><Text style={[s.actionText, { color: palette.onSuccess }]}>{t("قبول")}</Text></TouchableOpacity><TouchableOpacity testID={`offer-counter-${offer.id}`} accessibilityRole="button" accessibilityLabel={t("عرض مضاد")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => openCounter(offer)} disabled={busyId === offer.id} style={[s.action, { backgroundColor: palette.warning }]}><RefreshCw size={16} color={palette.onWarning} /><Text style={[s.actionText, { color: palette.onWarning }]}>{t("عرض مضاد")}</Text></TouchableOpacity><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("رفض")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => decide(offer, "reject")} disabled={busyId === offer.id} style={[s.action, { backgroundColor: palette.danger }]}><X size={16} color={palette.onDanger} /><Text style={[s.actionText, { color: palette.onDanger }]}>{t("رفض")}</Text></TouchableOpacity></View>}
        {!offer.is_seller && offer.status === "countered" && !expired && <View style={s.actions}><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("قبول العرض المضاد")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => decide(offer, "accept")} disabled={busyId === offer.id} style={[s.action, { backgroundColor: palette.success }]}><Check size={16} color={palette.onSuccess} /><Text style={[s.actionText, { color: palette.onSuccess }]}>{t("قبول العرض المضاد")}</Text></TouchableOpacity><TouchableOpacity testID={`offer-counter-${offer.id}`} accessibilityRole="button" accessibilityLabel={t("عرض مضاد")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => openCounter(offer)} disabled={busyId === offer.id} style={[s.action, { backgroundColor: palette.warning }]}><RefreshCw size={16} color={palette.onWarning} /><Text style={[s.actionText, { color: palette.onWarning }]}>{t("عرض مضاد")}</Text></TouchableOpacity><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("رفض")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => decide(offer, "reject")} disabled={busyId === offer.id} style={[s.action, { backgroundColor: palette.danger }]}><X size={16} color={palette.onDanger} /><Text style={[s.actionText, { color: palette.onDanger }]}>{t("رفض")}</Text></TouchableOpacity><TouchableOpacity testID={`offer-withdraw-${offer.id}`} accessibilityRole="button" accessibilityLabel={t("سحب العرض")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => decide(offer, "withdraw")} disabled={busyId === offer.id} style={[s.action, { backgroundColor: palette.textMuted }]}><X size={16} color={palette.surface} /><Text style={[s.actionText, { color: palette.surface }]}>{t("سحب العرض")}</Text></TouchableOpacity></View>}
        {!offer.is_seller && offer.status === "pending" && !expired && <View style={s.actions}><TouchableOpacity testID={`offer-withdraw-${offer.id}`} accessibilityRole="button" accessibilityLabel={t("سحب العرض")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => decide(offer, "withdraw")} disabled={busyId === offer.id} style={[s.action, { backgroundColor: palette.textMuted }]}><X size={16} color={palette.surface} /><Text style={[s.actionText, { color: palette.surface }]}>{t("سحب العرض")}</Text></TouchableOpacity></View>}
        {offer.status === "accepted" && offer.conversation_id !== "" && <View style={s.actions}><TouchableOpacity testID={`offer-chat-${offer.id}`} accessibilityRole="button" accessibilityLabel={t("فتح المحادثة")} onPress={() => navOnce(() => navigate("Chat", { convo: offer.conversation_id, listing_id: offer.listing_id }))} style={[s.action, { backgroundColor: palette.success }]}><Check size={16} color={palette.onSuccess} /><Text style={[s.actionText, { color: palette.onSuccess }]}>{t("فتح المحادثة")}</Text></TouchableOpacity></View>}
        {offer.counter_rounds > 0 && <Text accessibilityRole="text" style={[s.expiry, { color: palette.textMuted }]}>{t("جولات التفاوض")}: {offer.counter_rounds}/{offer.max_counter_rounds || offer.counter_rounds}</Text>}
        {offer.status === "accepted" && offer.reserve_until > 0 && <Text accessibilityRole="text" style={[s.expiry, { color: palette.textMuted }]}>{t("محجوز مؤقتًا حتى")}: {new Date(offer.reserve_until).toLocaleString()}</Text>}
      </View>;
    })}
    {hasMore && offersClean.length > 0 ? <TouchableOpacity testID="offers-load-more" accessibilityRole="button" accessibilityLabel={t("عرض المزيد")} accessibilityState={{ disabled: loadingMore, busy: loadingMore }} disabled={loadingMore} onPress={loadMore} style={{ minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: 999, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, marginTop: 6 }}><Text style={{ color: palette.text, fontWeight: "800" }}>{loadingMore ? t("جاري التحميل...") : t("عرض المزيد")}</Text></TouchableOpacity> : null}
    <Modal visible={!!counterClean} transparent animationType="fade" onRequestClose={cancelCounter}><KeyboardAvoidingView behavior={safeGet(Platform, "OS") === "ios" ? "padding" : undefined} style={s.modalBg}><Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={cancelCounter} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} /><View style={[s.modal, { backgroundColor: palette.surface }]}><Text accessibilityRole="header" accessibilityLabel={modalTitle} style={[s.modalTitle, { color: palette.text }]}>{modalTitle}</Text><TextInput testID="offer-counter-amount" autoFocus returnKeyType="go" onSubmitEditing={sendCounter} accessibilityLabel={t("قيمة العرض")} accessibilityState={{ disabled: busyId !== "" }} value={counterAmountClean} onChangeText={onCounterAmountChange} keyboardType="decimal-pad" placeholder={t("قيمة العرض")} placeholderTextColor={palette.textMuted} style={[s.input, { color: palette.text, borderColor: palette.border }]} /><View style={s.modalActions}><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إلغاء")} accessibilityState={{ disabled: busyId !== "" }} disabled={busyId !== ""} onPress={cancelCounter} style={[s.modalBtn, { backgroundColor: palette.surfaceElevated }]}><Text style={{ color: palette.text, fontWeight: "800" }}>{t("إلغاء")}</Text></TouchableOpacity><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إرسال")} accessibilityState={{ disabled: !cleanAmount(counterAmountClean) || busyId !== "", busy: busyId !== "" }} disabled={!cleanAmount(counterAmountClean) || busyId !== ""} onPress={sendCounter} style={[s.modalBtn, { backgroundColor: safeColors.primary }]}><Text style={{ color: safeColors.primaryFg, fontWeight: "800" }}>{t("إرسال")}</Text></TouchableOpacity></View></View></KeyboardAvoidingView></Modal>
  </ScrollView>;
}

const makeStyles_s = (palette) => StyleSheet.create({ wrap: { flex: 1 }, content: { padding: 18, paddingBottom: 100 }, center: { flex: 1, justifyContent: "center", alignItems: "center" }, title: { fontSize: 26, fontWeight: "900", marginBottom: 5 }, sub: { fontSize: 14, marginBottom: 18 }, card: { borderWidth: 1, borderRadius: 18, padding: 13, marginBottom: 10 }, cardTop: { flexDirection: "row", alignItems: "center", gap: 10 }, icon: { width: 40, height: 40, borderRadius: 14, backgroundColor: palette.primaryTintBg, alignItems: "center", justifyContent: "center" }, listingTitle: { fontSize: 14, fontWeight: "800" }, meta: { fontSize: 12, marginTop: 4 }, badge: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 9 }, badgeText: { fontSize: 12, fontWeight: "800", color: palette.textMuted }, expiry: { fontSize: 12, marginTop: 9, flexDirection: "row", alignItems: "center", gap: 4 }, actions: { flexDirection: "row", gap: 7, marginTop: 12 }, action: { minHeight: 44, flex: 1, borderRadius: 10, paddingVertical: 9, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 4 }, actionText: { color: palette.onMedia, fontSize: 12, fontWeight: "800" }, empty: { alignItems: "center", padding: 60, gap: 10 }, emptyText: { fontSize: 14 }, modalBg: { flex: 1, backgroundColor: palette.mediaOverlay, alignItems: "center", justifyContent: "center", padding: 20 }, modal: { width: "100%", maxWidth: 420, borderRadius: 20, padding: 18 }, modalTitle: { fontSize: 18, fontWeight: "900", marginBottom: 12 }, input: { borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 16 }, modalActions: { flexDirection: "row", gap: 8, marginTop: 14 }, modalBtn: { minHeight: 44, justifyContent: "center", flex: 1, alignItems: "center", padding: 12, borderRadius: 12 }
});
