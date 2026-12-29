import { useCallback, useRef, useState } from "react";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, ActivityIndicator, TextInput, Modal, Alert, KeyboardAvoidingView, Platform } from "react-native";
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
    const status = ["accepted", "rejected", "expired", "countered", "pending"].includes(rawStatus) ? rawStatus : "pending";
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
  };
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
      const result = Alert.alert(errorTitle, safeStr(detail, 300) || updateError);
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
      const response = await api.get("/offers/mine");
      const data = safeGet(response, "data");
      safeSet(setOffers, cleanOffers(Array.isArray(data) ? data : safeGet(data, "items")));
    } catch (_) { safeSet(setOffers, []); } finally { safeSet(setLoading, false); }
  }), [guard, user]);
  try { useFocusEffect(useCallback(() => { load(); }, [load])); } catch (_) {}

  const decide = (offer, action, amount) => {
    const clean = cleanOffer(offer);
    const cleanAction = ["accept", "reject", "counter"].includes(action) ? action : "";
    if (!clean || clean.id === "" || !cleanAction) { showError(""); return Promise.resolve(false); }
    const amountClean = cleanAction === "counter" ? cleanAmount(amount) : 0;
    if (cleanAction === "counter" && !amountClean) { showError(""); return Promise.resolve(false); }
    return guard(`decide:${String(clean.id)}:${cleanAction}`, async () => {
      safeSet(setBusy, clean.id);
      try {
        await api.patch(`/listing-offers/${encodeURIComponent(String(clean.id).slice(0, 128))}`, {
          action: cleanAction,
          counter_amount: amountClean || undefined,
          client_action_id: clientActionId(),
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
    const raw = safeStr(value, 32).replace(/[^0-9.]/g, "");
    const firstDot = raw.indexOf(".");
    const filtered = firstDot < 0 ? raw : raw.slice(0, firstDot + 1) + raw.slice(firstDot + 1).replace(/\./g, "");
    safeSet(setCounterAmount, filtered.slice(0, 32));
  };
  const cancelCounter = () => { if (busyId !== "") return; safeSet(setCounter, null); safeSet(setCounterAmount, ""); };
  const sendCounter = () => {
    if (!counterClean || !cleanAmount(counterAmountClean)) { showError(""); return Promise.resolve(false); }
    return decide(counterClean, "counter", counterAmountClean);
  };
  const guestTitle = t("سجل الدخول لإدارة عروضك");
  const titleText = t("العروض والمفاوضات");
  const subtitleText = t("العروض الواردة والصادرة مع الصلاحية والعروض المضادة");
  const emptyText = t("لا توجد عروض بعد");
  const modalTitle = t("العرض المضاد");

  if (!user) return (<View testID="offers-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
    <Text accessibilityRole="header" accessibilityLabel={guestTitle} style={{ fontSize: 15, fontWeight: "700", textAlign: "center" }}>{guestTitle}</Text>
    <TouchableOpacity testID="offers-guest-login-btn" accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} accessibilityState={{ disabled: false }} onPress={guestLogin} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: "#0B5FFF" }}>
      <Text style={{ color: "#fff", fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View>);
  return <ScrollView testID="offers-screen" style={[s.wrap, { backgroundColor: palette.bg }]} contentContainerStyle={[s.content, { paddingTop: 18 }]}>
    <Text accessibilityRole="header" accessibilityLabel={titleText} style={[s.title, { color: palette.text }]}>{titleText}</Text>
    <Text accessibilityRole="text" accessibilityLabel={subtitleText} style={[s.sub, { color: palette.textMuted }]}>{subtitleText}</Text>
    {isLoading ? <ActivityIndicator color={safeColors.primary} style={{ marginTop: 40 }} /> : offersClean.length === 0 ? <View style={s.empty}><Tag size={34} color={palette.textMuted} /><Text accessibilityRole="text" accessibilityLabel={emptyText} style={[s.emptyText, { color: palette.textMuted }]}>{emptyText}</Text></View> : offersClean.map((offer) => {
      const expired = ["accepted", "rejected", "expired"].includes(offer.status) || offer.expiresPast === true;
      const statusLabel = offer.status === "accepted" ? t("مقبول") : offer.status === "rejected" ? t("مرفوض") : offer.status === "expired" || offer.expiresPast === true ? t("منتهي") : offer.status === "countered" ? t("عرض مضاد") : t("قيد المراجعة");
      const metaText = `${offer.is_seller ? t("عرض وارد") : t("عرضي")} · ${offer.amount.toLocaleString()} ${offer.currency}`;
      const expiryLabel = t("ينتهي");
      return <View key={String(offer.id)} style={[s.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <TouchableOpacity testID={`offer-${offer.id}`} accessibilityRole="button" accessibilityLabel={offer.title || t("إعلان غير متاح")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => openListing(offer)} style={s.cardTop}>
          <View style={s.icon}><Tag size={18} color={safeColors.primary} /></View>
          <View style={{ flex: 1 }}><Text style={[s.listingTitle, { color: palette.text }]} numberOfLines={1}>{offer.title || t("إعلان غير متاح")}</Text><Text accessibilityRole="text" accessibilityLabel={metaText} style={[s.meta, { color: palette.textMuted }]}>{metaText}</Text></View>
          <View style={[s.badge, { backgroundColor: offer.status === "accepted" ? "#DCFCE7" : offer.status === "rejected" || offer.status === "expired" ? "#FEE2E2" : "#FEF3C7" }]}><Text accessibilityRole="text" accessibilityLabel={statusLabel} style={s.badgeText}>{statusLabel}</Text></View>
        </TouchableOpacity>
        {offer.expires_at && !expired && <Text accessibilityRole="text" accessibilityLabel={`${expiryLabel}: ${offer.expiresText}`} style={[s.expiry, { color: palette.textMuted }]}><Clock size={12} color="#D97706" /> {expiryLabel}: {offer.expiresText}</Text>}
        {offer.is_seller && offer.status === "pending" && !expired && <View style={s.actions}><TouchableOpacity testID={`offer-accept-${offer.id}`} accessibilityRole="button" accessibilityLabel={t("قبول")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => decide(offer, "accept")} disabled={busyId === offer.id} style={[s.action, { backgroundColor: "#059669" }]}><Check size={14} color="#fff" /><Text style={s.actionText}>{t("قبول")}</Text></TouchableOpacity><TouchableOpacity testID={`offer-counter-${offer.id}`} accessibilityRole="button" accessibilityLabel={t("عرض مضاد")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => openCounter(offer)} disabled={busyId === offer.id} style={[s.action, { backgroundColor: "#F59E0B" }]}><RefreshCw size={14} color="#fff" /><Text style={s.actionText}>{t("عرض مضاد")}</Text></TouchableOpacity><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("رفض")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => decide(offer, "reject")} disabled={busyId === offer.id} style={[s.action, { backgroundColor: "#DC2626" }]}><X size={14} color="#fff" /><Text style={s.actionText}>{t("رفض")}</Text></TouchableOpacity></View>}
        {!offer.is_seller && offer.status === "countered" && !expired && <View style={s.actions}><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("قبول العرض المضاد")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => decide(offer, "accept")} disabled={busyId === offer.id} style={[s.action, { backgroundColor: "#059669" }]}><Check size={14} color="#fff" /><Text style={s.actionText}>{t("قبول العرض المضاد")}</Text></TouchableOpacity><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("رفض")} accessibilityState={{ disabled: busyId === offer.id, busy: busyId === offer.id }} onPress={() => decide(offer, "reject")} disabled={busyId === offer.id} style={[s.action, { backgroundColor: "#DC2626" }]}><X size={14} color="#fff" /><Text style={s.actionText}>{t("رفض")}</Text></TouchableOpacity></View>}
      </View>;
    })}
    <Modal visible={!!counterClean} transparent animationType="fade" onRequestClose={cancelCounter}><KeyboardAvoidingView behavior={safeGet(Platform, "OS") === "ios" ? "padding" : undefined} style={s.modalBg}><View style={[s.modal, { backgroundColor: palette.surface }]}><Text accessibilityRole="header" accessibilityLabel={modalTitle} style={[s.modalTitle, { color: palette.text }]}>{modalTitle}</Text><TextInput testID="offer-counter-amount" accessibilityLabel={t("قيمة العرض")} accessibilityState={{ disabled: busyId !== "" }} value={counterAmountClean} onChangeText={onCounterAmountChange} keyboardType="decimal-pad" placeholder={t("قيمة العرض")} placeholderTextColor={palette.textMuted} style={[s.input, { color: palette.text, borderColor: palette.border }]} /><View style={s.modalActions}><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إلغاء")} accessibilityState={{ disabled: busyId !== "" }} disabled={busyId !== ""} onPress={cancelCounter} style={[s.modalBtn, { backgroundColor: palette.surfaceElevated }]}><Text style={{ color: palette.text, fontWeight: "800" }}>{t("إلغاء")}</Text></TouchableOpacity><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إرسال")} accessibilityState={{ disabled: !cleanAmount(counterAmountClean) || busyId !== "", busy: busyId !== "" }} disabled={!cleanAmount(counterAmountClean) || busyId !== ""} onPress={sendCounter} style={[s.modalBtn, { backgroundColor: safeColors.primary }]}><Text style={{ color: safeColors.primaryFg, fontWeight: "800" }}>{t("إرسال")}</Text></TouchableOpacity></View></View></KeyboardAvoidingView></Modal>
  </ScrollView>;
}

const s = StyleSheet.create({ wrap: { flex: 1 }, content: { padding: 18, paddingBottom: 100 }, center: { flex: 1, justifyContent: "center", alignItems: "center" }, title: { fontSize: 24, fontWeight: "900", marginBottom: 5 }, sub: { fontSize: 13, marginBottom: 18 }, card: { borderWidth: 1, borderRadius: 18, padding: 13, marginBottom: 10 }, cardTop: { flexDirection: "row", alignItems: "center", gap: 10 }, icon: { width: 40, height: 40, borderRadius: 14, backgroundColor: "rgba(59,130,246,.12)", alignItems: "center", justifyContent: "center" }, listingTitle: { fontSize: 14, fontWeight: "800" }, meta: { fontSize: 11, marginTop: 4 }, badge: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 9 }, badgeText: { fontSize: 10, fontWeight: "800", color: "#374151" }, expiry: { fontSize: 11, marginTop: 9, flexDirection: "row", alignItems: "center", gap: 4 }, actions: { flexDirection: "row", gap: 7, marginTop: 12 }, action: { flex: 1, borderRadius: 10, paddingVertical: 9, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 4 }, actionText: { color: "#fff", fontSize: 11, fontWeight: "800" }, empty: { alignItems: "center", padding: 60, gap: 10 }, emptyText: { fontSize: 14 }, modalBg: { flex: 1, backgroundColor: "rgba(0,0,0,.55)", alignItems: "center", justifyContent: "center", padding: 20 }, modal: { width: "100%", maxWidth: 420, borderRadius: 20, padding: 18 }, modalTitle: { fontSize: 18, fontWeight: "900", marginBottom: 12 }, input: { borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 16 }, modalActions: { flexDirection: "row", gap: 8, marginTop: 14 }, modalBtn: { flex: 1, alignItems: "center", padding: 12, borderRadius: 12 }
});
