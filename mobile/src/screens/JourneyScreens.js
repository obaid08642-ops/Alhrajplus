/**
 * Phase 4 slice 4W-mobile — account/marketplace journeys that previously had
 * backend endpoints but no mobile surface:
 *   price alerts list/delete, auth sessions, support ticket detail/replies,
 *   voice-call history, seller storefront settings.
 * Every screen has honest loading / error (with retry) / empty states and
 * never fabricates rows. Shapes are taken from backend/server.py.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
  ActivityIndicator, FlatList, Image, KeyboardAvoidingView, Platform,
  ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import DateTimePicker from "@react-native-community/datetimepicker";
import { uploadSignedUri } from "../signedUpload";
import {
  STORE_DAYS, normalizeStoreHours, serializeStoreHours, invalidStoreDays,
} from "../storeHours";
import { useNavigation } from "@react-navigation/native";
import {
  Bell, Headset, LogOut, Phone, PhoneIncoming,
  PhoneMissed, PhoneOutgoing, ShieldCheck, Store, Trash2,
} from "lucide-react-native";
import api, { formatApiError, getBanAppealToken } from "../api";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { colors, shadow } from "../theme";

// FlatList perf defaults — defined once at module scope (same values as
// MoreScreens/OtherScreens FLAT_PERF).
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};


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
function recordOrNull(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? plainCopyOf(v) : null;
}
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function idOf(v) {
  const raw = textOf(v, 200).trim();
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(raw) ? raw : "";
}
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function countOf(v) {
  return Math.min(1000000000, Math.max(0, Math.floor(finiteOf(v, 0))));
}
function moneyTextOf(v, lang) {
  const num = Math.min(1e12, Math.max(0, finiteOf(v, 0)));
  try { return num.toLocaleString(lang === "ar" ? "ar" : "en-US"); }
  catch (_) { return String(num); }
}
function rowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  const seen = new Set();
  for (const row of v.slice(0, 500)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const copy = plainCopyOf(row);
    const rid = idOf(field(copy, "id"));
    if (rid) {
      if (seen.has(rid)) continue;
      seen.add(rid);
    }
    out.push(copy);
  }
  return out;
}
function dateTextOf(v) {
  if (typeof v !== "string" && typeof v !== "number") return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return ""; // invalid date: no display
  try { return d.toLocaleString(); } catch (_) { return ""; }
}
function errorTextOf(e, fallback) {
  let detail = field(field(field(e, "response"), "data"), "detail");
  if (detail === undefined) detail = e;
  try {
    const msg = typeof formatApiError === "function" ? formatApiError(detail) : "";
    const clean = textOf(msg, 300).trim();
    if (clean) return clean;
  } catch (_) { /* fall through */ }
  return textOf(fallback, 300);
}
function tOf(tRaw) {
  return (v) => {
    try {
      const r = typeof tRaw === "function" ? tRaw(v) : v;
      return typeof r === "string" ? r : textOf(v, 500);
    } catch (_) { return textOf(v, 500); }
  };
}
function callOf(fn, ...args) {
  try { return typeof fn === "function" ? fn(...args) : undefined; }
  catch (_) { return undefined; }
}

const safeColors = plainCopyOf(colors);
const safeShadow = plainCopyOf(shadow);
function useI18nOf() {
  const i18n = useI18n();
  const rawLang = textOf(field(i18n, "lang"), 16);
  return { t: tOf(field(i18n, "t")), lang: /^[A-Za-z-]{2,16}$/.test(rawLang) ? rawLang : "ar" };
}
function usePaletteOf() {
  return plainCopyOf(field(useThemeMode(), "palette"));
}
function useAuthOf() {
  const auth = useAuth();
  return {
    user: recordOrNull(field(auth, "user")),
    logout: field(auth, "logout"),
    refresh: field(auth, "refresh"),
  };
}
function platformOSOf() {
  try { return textOf(field(Platform, "OS"), 16); } catch (_) { return ""; }
}
function useNavToOf(navigation, allowed) {
  const navBusyRef = useRef(false);
  return (name, params) => { // double-tap nav guard
    if (navBusyRef.current || !allowed.includes(name)) return;
    navBusyRef.current = true;
    setTimeout(() => { navBusyRef.current = false; }, 600);
    callOf(field(navigation, "navigate"), name, params);
  };
}

function fmtWhen(value, lang) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return ""; // invalid date: no display
  const safeLang = /^[A-Za-z-]{2,16}$/.test(textOf(lang, 16)) ? textOf(lang, 16) : "ar";
  try {
    return d.toLocaleString(safeLang, { dateStyle: "medium", timeStyle: "short" });
  } catch (_) { return ""; }
}

/** Shared loading/error/empty block. `error` is a message string or "". */
function StateBlock(props) { 
  const { t } = useI18nOf();
  const palette = usePaletteOf();
  const s = makeStyles_s(palette);
  const retryBusyRef = useRef(false);
  const safeProps = plainCopyOf(props);
  const loading = field(safeProps, "loading") === true;
  const error = textOf(field(safeProps, "error"), 300);
  const empty = field(safeProps, "empty") === true;
  const emptyText = textOf(field(safeProps, "emptyText"), 500);
  const onRetry = field(safeProps, "onRetry");
  const testID = textOf(field(safeProps, "testID"), 64) || "state";
  if (loading) return <ActivityIndicator color={field(safeColors, "primary")} style={{ padding: 36 }} testID={`${testID}-loading`} />;
  if (error) {
    return (
      <View style={[s.stateCard, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]} testID={`${testID}-error`}>
        <Text style={[s.stateText, { color: palette.danger }]} accessibilityLiveRegion="polite">{error}</Text>
        <TouchableOpacity onPress={() => { // double-tap retry guard
          if (retryBusyRef.current) return;
          retryBusyRef.current = true;
          setTimeout(() => { retryBusyRef.current = false; }, 600);
          callOf(onRetry);
        }} style={s.retryBtn} testID={`${testID}-retry`}
          accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")}>
          <Text style={s.retryText}>{t("إعادة المحاولة")}</Text>
        </TouchableOpacity>
      </View>
    );
  }
  if (empty) {
    return (
      <View style={[s.stateCard, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]} testID={`${testID}-empty`}>
        <Text style={[s.stateText, { color: field(palette, "textMuted") }]} accessibilityLiveRegion="polite">{emptyText}</Text>
      </View>
    );
  }
  return null;
}

function GuestGate(props) { 
  const { t } = useI18nOf();
  const palette = usePaletteOf();
  const s = makeStyles_s(palette);
  const nav = useNavigation();
  const navTo = useNavToOf(nav, ["Login"]);
  const testID = textOf(field(plainCopyOf(props), "testID"), 64) || "guest";
  const returnTo = textOf(field(plainCopyOf(props), "returnTo"), 64);
  return (
    <View style={[s.center, { backgroundColor: field(palette, "bg") }]} testID={testID}>
      <Text style={[s.stateText, { color: field(palette, "textMuted") }]}>{t("يجب تسجيل الدخول أولاً")}</Text>
      <TouchableOpacity onPress={() => navTo("Login", returnTo ? { returnTo } : undefined)} style={s.primaryBtn} testID={`${testID}-login-btn`}
        accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")}>
        <Text style={s.primaryBtnText}>{t("تسجيل الدخول")}</Text>
      </TouchableOpacity>
    </View>
  );
}

function useListLoader(loader, deps) {
  const { t } = useI18nOf();
  const [rows, setRowsRaw] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const aliveRef = useRef(true);
  const seqRef = useRef(0);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  const setRows = useCallback((next) => {
    setRowsRaw((prev) => rowsOf(typeof next === "function" ? callOf(next, rowsOf(prev)) : next));
  }, []);
  const load = useCallback(async () => {
    const seq = ++seqRef.current; // sequence race guard
    setLoading(true);
    setError("");
    try {
      const data = typeof loader === "function" ? await loader() : [];
      if (!aliveRef.current || seqRef.current !== seq) return;
      setRowsRaw(rowsOf(data));
    } catch (e) {
      if (!aliveRef.current || seqRef.current !== seq) return;
      setRowsRaw([]);
      setError(errorTextOf(e, t("تعذر تحميل البيانات")));
    } finally {
      if (aliveRef.current && seqRef.current === seq) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, Array.isArray(deps) ? deps : []);
  useEffect(() => { load(); }, [load]);
  return { rows: rowsOf(rows), setRows, loading, error, load };
}

// ---------------------------------------------------------------------------
// 1. Price alerts — GET /price-alerts, DELETE /price-alerts/{listing_id}
//    Creation lives on ListingDetail (POST /price-alerts/{listing_id}).
// ---------------------------------------------------------------------------
export function PriceAlertsScreen(props) { 
  const navigation = field(plainCopyOf(props), "navigation");
  const navTo = useNavToOf(navigation, ["ListingDetail"]);
  const busyRef = useRef(new Set());
  const { t, lang } = useI18nOf();
  const { user } = useAuthOf();
  const palette = usePaletteOf();
  const s = makeStyles_s(palette);
  const [busyId, setBusyId] = useState("");
  const { rows, setRows, loading, error, load } = useListLoader(async () => {
    if (!user) return [];
    const res = await api.get("/price-alerts");
    return field(res, "data");
  }, [idOf(field(user, "id"))]);

  if (!user) return <GuestGate testID="price-alerts-guest" returnTo="PriceAlerts" />;

  const remove = (item) => { // double-tap delete guard
    const listingId = idOf(field(item, "listing_id"));
    if (!listingId || busyRef.current.has(listingId)) return; // missing-id: no delete
    showFeedback(t("حذف تنبيه السعر؟"), textOf(field(item, "title"), 300), [
      { text: t("إلغاء"), style: "cancel" },
      {
        text: t("حذف"), style: "destructive",
        onPress: async () => {
          if (busyRef.current.has(listingId)) return;
          busyRef.current.add(listingId);
          setBusyId(listingId);
          try {
            await api.delete(`/price-alerts/${encodeURIComponent(listingId)}`);
            setRows((xs) => rowsOf(xs).filter((x) => idOf(field(x, "listing_id")) !== listingId));
          } catch (e) {
            showFeedback(t("خطأ"), errorTextOf(e, t("تعذر حذف تنبيه السعر")));
          } finally { busyRef.current.delete(listingId); setBusyId(""); }
        },
      },
    ]);
  };

  return (
    <View style={[s.root, { backgroundColor: field(palette, "bg") }]}>
      <View style={s.headRow}><Bell size={22} color={field(safeColors, "primary")} /><Text style={[s.title, { color: field(palette, "text") }]}>{t("تنبيهات الأسعار")}</Text></View>
      <FlatList
        data={rows}
        keyExtractor={(x, i) => idOf(field(x, "id")) || idOf(field(x, "listing_id")) || `alert-${i}`}
        {...FLAT_PERF}
        contentContainerStyle={s.content}
        refreshing={loading}
        onRefresh={load}
        ListEmptyComponent={<StateBlock loading={loading} error={error} empty={!loading && !error} emptyText={`${t("لا توجد تنبيهات أسعار بعد")}\n${t("أنشئ تنبيهًا من صفحة الإعلان وسنعلمك عند انخفاض السعر")}`} onRetry={load} testID="price-alerts" />}
        renderItem={({ item }) => {
          const listingId = idOf(field(item, "listing_id"));
          const title = textOf(field(item, "title"), 300) || t("إعلان");
          const created = fmtWhen(field(item, "created_at"), lang);
          return (
          <View style={[s.card, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]} testID={`price-alert-${listingId}`}>
            <TouchableOpacity style={{ flex: 1 }} disabled={!listingId}
              accessibilityRole="button" accessibilityLabel={title}
              accessibilityState={{ disabled: !listingId }}
              onPress={() => { if (listingId) navTo("ListingDetail", { id: listingId }); }}>
              <Text style={[s.cardTitle, { color: field(palette, "text") }]} numberOfLines={2}>{title}</Text>
              <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>
                {t("السعر المستهدف")}: {moneyTextOf(field(item, "target_price"), lang)}
                {field(item, "current_price") != null ? ` · ${t("السعر الحالي")}: ${moneyTextOf(field(item, "current_price"), lang)}` : ""}
              </Text>
              {!!created && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>{created}</Text>}
            </TouchableOpacity>
            <TouchableOpacity onPress={() => remove(item)} disabled={!listingId || busyId === listingId} style={s.iconBtn} testID={`price-alert-delete-${listingId}`} accessibilityRole="button" accessibilityLabel={t("حذف")} accessibilityState={{ disabled: !listingId || busyId === listingId, busy: busyId === listingId }}>
              {busyId === listingId ? <ActivityIndicator size="small" color={palette.danger} /> : <Trash2 size={20} color={palette.danger} />}
            </TouchableOpacity>
          </View>
          );
        }}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// 3a. Sessions — GET /auth/sessions, DELETE /auth/sessions/{id},
//     POST /auth/sessions/logout-all
// ---------------------------------------------------------------------------
export function SessionsScreen(props) { 
  const navigation = field(plainCopyOf(props), "navigation");
  const navTo = useNavToOf(navigation, ["Main"]);
  const busyRef = useRef(new Set());
  const { t, lang } = useI18nOf();
  const { user, logout } = useAuthOf();
  const palette = usePaletteOf();
  const s = makeStyles_s(palette);
  const [busyId, setBusyId] = useState("");
  const [verifyState, setVerifyState] = useState("");
  const { rows, setRows, loading, error, load } = useListLoader(async () => {
    if (!user) return [];
    const res = await api.get("/auth/sessions");
    return field(field(res, "data"), "sessions");
  }, [idOf(field(user, "id"))]);

  if (!user) return <GuestGate testID="sessions-guest" returnTo="Sessions" />;

  // Web SessionsPanel parity: GET /auth/session/verify proves the
  // current device session and surfaces its expiry.
  const verifyCurrent = async () => {
    if (busyRef.current.has("verify")) return;
    busyRef.current.add("verify");
    setBusyId("verify");
    setVerifyState("");
    try {
      const res = await api.get("/auth/session/verify");
      const data = plainCopyOf(field(res, "data"));
      setVerifyState(field(data, "valid") === true
        ? `${t("الجلسة الحالية")}${textOf(field(data, "expires_at"), 64) ? ` · ${textOf(field(data, "expires_at"), 64).slice(0, 10)}` : ""}`
        : t("تعذر تحميل الجلسات"));
    } catch (e) {
      setVerifyState(errorTextOf(e, t("تعذر تحميل الجلسات")));
    } finally {
      busyRef.current.delete("verify");
      setBusyId("");
    }
  };
  const finishLogout = async () => {
    try { if (typeof logout === "function") await logout(); } catch (_) { /* still navigate */ }
    navTo("Main", { screen: "HomeTab" });
  };
  const revoke = (session) => { // double-tap revoke guard
    const sessionId = idOf(field(session, "id"));
    if (!sessionId || busyRef.current.has(sessionId)) return; // missing-id: no revoke
    const isCurrent = field(session, "current") === true;
    showFeedback(t("إلغاء هذه الجلسة؟"), isCurrent ? t("هذه جلستك الحالية؛ سيتم تسجيل خروجك.") : "", [
      { text: t("إلغاء"), style: "cancel" },
      {
        text: t("إلغاء الجلسة"), style: "destructive",
        onPress: async () => {
          if (busyRef.current.has(sessionId)) return;
          busyRef.current.add(sessionId);
          setBusyId(sessionId);
          try {
            await api.delete(`/auth/sessions/${encodeURIComponent(sessionId)}`);
            if (isCurrent) { await finishLogout(); return; }
            setRows((xs) => rowsOf(xs).filter((x) => idOf(field(x, "id")) !== sessionId));
          } catch (e) {
            showFeedback(t("خطأ"), errorTextOf(e, t("تعذر إلغاء الجلسة")));
          } finally { busyRef.current.delete(sessionId); setBusyId(""); }
        },
      },
    ]);
  };
  const logoutAll = () => { // double-tap logout-all guard
    if (busyRef.current.has("all")) return;
    showFeedback(t("تسجيل الخروج من كل الأجهزة"), t("سيتم تسجيل خروجك من كل الأجهزة. متابعة؟"), [
      { text: t("إلغاء"), style: "cancel" },
      {
        text: t("تسجيل الخروج"), style: "destructive",
        onPress: async () => {
          if (busyRef.current.has("all")) return;
          busyRef.current.add("all");
          setBusyId("all");
          try {
            await api.post("/auth/sessions/logout-all");
            await finishLogout();
          } catch (e) {
            showFeedback(t("خطأ"), errorTextOf(e, t("تعذر إلغاء الجلسة")));
            busyRef.current.delete("all");
            setBusyId("");
          }
        },
      },
    ]);
  };

  return (
    <View style={[s.root, { backgroundColor: field(palette, "bg") }]}>
      <View style={s.headRow}><ShieldCheck size={22} color={field(safeColors, "primary")} /><Text style={[s.title, { color: field(palette, "text") }]}>{t("جلسات تسجيل الدخول")}</Text></View>
      <View style={{ paddingHorizontal: 16, paddingBottom: 8, gap: 6 }}>
        <TouchableOpacity onPress={verifyCurrent} disabled={busyId === "verify"} style={[s.revokeBtn, { minHeight: 48, justifyContent: "center", alignSelf: "flex-start" }, busyId === "verify" && { opacity: 0.5 }]} testID="session-verify" accessibilityRole="button" accessibilityLabel={t("التحقق من الجلسة الحالية")} accessibilityState={{ disabled: busyId === "verify", busy: busyId === "verify" }}>
          {busyId === "verify" ? <ActivityIndicator size="small" color={palette.danger} /> : <Text style={s.revokeText}>{t("التحقق من الجلسة الحالية")}</Text>}
        </TouchableOpacity>
        {!!verifyState && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]} testID="session-verify-state">{verifyState}</Text>}
      </View>
      <FlatList
        data={rows}
        keyExtractor={(x, i) => idOf(field(x, "id")) || `session-${i}`}
        {...FLAT_PERF}
        contentContainerStyle={s.content}
        refreshing={loading}
        onRefresh={load}
        ListEmptyComponent={<StateBlock loading={loading} error={error} empty={!loading && !error} emptyText={t("لا توجد جلسات نشطة")} onRetry={load} testID="sessions" />}
        ListFooterComponent={rows.length ? (
          <TouchableOpacity onPress={logoutAll} disabled={busyId === "all"} style={[s.dangerBtn, busyId === "all" && s.disabled]} testID="sessions-logout-all"
            accessibilityRole="button" accessibilityLabel={t("تسجيل الخروج من كل الأجهزة")}
            accessibilityState={{ disabled: busyId === "all", busy: busyId === "all" }}>
            <LogOut size={18} color={palette.onDanger} /><Text style={s.dangerBtnText}>{t("تسجيل الخروج من كل الأجهزة")}</Text>
          </TouchableOpacity>
        ) : null}
        renderItem={({ item }) => {
          const sessionId = idOf(field(item, "id"));
          const lastSeen = fmtWhen(field(item, "last_seen_at"), lang);
          const created = fmtWhen(field(item, "created_at"), lang);
          const expires = fmtWhen(field(item, "expires_at"), lang);
          return (
          <View style={[s.card, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]} testID={`session-${sessionId}`}>
            <View style={{ flex: 1 }}>
              <Text style={[s.cardTitle, { color: field(palette, "text") }]} numberOfLines={1}>
                {field(item, "current") === true ? t("الجلسة الحالية") : t("جلسة تسجيل دخول")}
                {field(item, "mfa_verified") === true ? ` · ${t("التحقق بخطوتين")}` : ""}
              </Text>
              {!!textOf(field(item, "user_agent"), 300) && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]} numberOfLines={2}>{textOf(field(item, "user_agent"), 300)}</Text>}
              {!!textOf(field(item, "ip"), 64) && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>IP: {textOf(field(item, "ip"), 64)}</Text>}
              {!!lastSeen && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>{t("آخر نشاط")}: {lastSeen}</Text>}
              {!!created && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>{t("بدأت في")}: {created}</Text>}
              {!!expires && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>{t("تنتهي في")}: {expires}</Text>}
            </View>
            <TouchableOpacity onPress={() => revoke(item)} disabled={!sessionId || busyId === sessionId} style={s.revokeBtn} testID={`session-revoke-${sessionId}`}
              accessibilityRole="button" accessibilityLabel={t("إلغاء الجلسة")}
              accessibilityState={{ disabled: !sessionId || busyId === sessionId, busy: busyId === sessionId }}>
              {busyId === sessionId ? <ActivityIndicator size="small" color={palette.danger} /> : <Text style={s.revokeText}>{t("إلغاء الجلسة")}</Text>}
            </TouchableOpacity>
          </View>
          );
        }}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// 5. Support ticket detail + replies —
//    GET /support/tickets/{id}, POST /support/tickets/{id}/replies {message}
// ---------------------------------------------------------------------------
export function SupportTicketDetailScreen(props) { 
  const route = field(plainCopyOf(props), "route");
  const aliveRef = useRef(true);
  const seqRef = useRef(0);
  const sendBusyRef = useRef(false);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  const { t, lang } = useI18nOf();
  const { user } = useAuthOf();
  const palette = usePaletteOf();
  const s = makeStyles_s(palette);
  const ticketId = idOf(field(plainCopyOf(field(route, "params")), "ticketId"));
  const [ticket, setTicket] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    const seq = ++seqRef.current; // sequence race guard
    if (!user) { setLoading(false); return; }
    if (!ticketId) { setLoading(false); setError(t("تعذر تحميل البيانات")); return; }
    setLoading(true); setError("");
    try {
      const res = await api.get(`/support/tickets/${encodeURIComponent(ticketId)}`);
      if (!aliveRef.current || seqRef.current !== seq) return;
      setTicket(recordOrNull(field(res, "data")));
    } catch (e) {
      if (!aliveRef.current || seqRef.current !== seq) return;
      setTicket(null);
      setError(errorTextOf(e, t("تعذر تحميل البيانات")));
    } finally {
      if (aliveRef.current && seqRef.current === seq) setLoading(false);
    }
  }, [ticketId, t, user]);
  useEffect(() => { load(); }, [load]);

  if (!user) return <GuestGate testID="support-detail-guest" returnTo="Support" />;

  const statusLabel = (status) => ({
    open: t("مفتوحة"), waiting_user: t("بانتظار ردك"),
    waiting_support: t("بانتظار الدعم"), pending_user: t("بانتظار ردك"),
    closed: t("مغلقة"), resolved: t("مغلقة"),
  }[textOf(status, 64)] || "");
  const messages = rowsOf(field(ticket, "messages"));

  const sendReply = async () => { // double-tap send guard
    const message = textOf(reply, 4000).trim();
    if (!message || !ticketId || sendBusyRef.current) return;
    sendBusyRef.current = true;
    setSending(true);
    try {
      const res = await api.post(`/support/tickets/${encodeURIComponent(ticketId)}/replies`, { message });
      if (!aliveRef.current) return;
      setReply("");
      const newMessage = recordOrNull(field(field(res, "data"), "message"));
      if (newMessage) {
        setTicket((prev) => {
          const safePrev = recordOrNull(prev);
          return safePrev ? { ...safePrev, status: "open", messages: [...rowsOf(field(safePrev, "messages")), newMessage] } : safePrev;
        });
      } else {
        await load();
      }
    } catch (e) {
      if (aliveRef.current) showFeedback(t("خطأ"), errorTextOf(e, t("تعذر إرسال الرد")));
    } finally {
      sendBusyRef.current = false;
      if (aliveRef.current) setSending(false);
    }
  };

  return (
    <KeyboardAvoidingView style={[s.root, { backgroundColor: field(palette, "bg") }]} behavior={platformOSOf() === "ios" ? "padding" : undefined}>
      <View style={s.headRow}><Headset size={22} color={field(safeColors, "primary")} /><Text style={[s.title, { color: field(palette, "text") }]}>{t("تفاصيل تذكرة الدعم")}</Text></View>
      {loading || error || !ticket ? (
        <View style={s.content}>
          <StateBlock loading={loading} error={error} empty={!loading && !error && !ticket} emptyText={t("لا توجد بيانات بعد")} onRetry={load} testID="support-detail" />
        </View>
      ) : (
        <>
          <FlatList
            data={messages}
            keyExtractor={(x, i) => idOf(field(x, "id")) || `msg-${i}`}
        {...FLAT_PERF}
            contentContainerStyle={s.content}
            refreshing={loading}
            onRefresh={load}
            ListHeaderComponent={(
              <View style={[s.card, s.columnCard, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]}>
                <Text style={[s.cardTitle, { color: field(palette, "text") }]}>{textOf(field(ticket, "subject"), 300)}</Text>
                <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>
                  {statusLabel(field(ticket, "status"))}
                  {textOf(field(ticket, "category"), 64) ? ` · ${textOf(field(ticket, "category"), 64)}` : ""}
                  {textOf(field(ticket, "priority"), 64) ? ` · ${textOf(field(ticket, "priority"), 64)}` : ""}
                </Text>
                {!!fmtWhen(field(ticket, "created_at"), lang) && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>{fmtWhen(field(ticket, "created_at"), lang)}</Text>}
                {rowsOf(field(ticket, "attachments")).map((att) => (
                  <TouchableOpacity key={idOf(field(att, "id"))} accessibilityRole="button"
                    accessibilityLabel={textOf(field(att, "file_name"), 180) || t("مرفق")}
                    testID={`support-attachment-${idOf(field(att, "id"))}`}
                    onPress={async () => {
                      try {
                        const res = await api.get(`/support/tickets/${encodeURIComponent(ticketId)}/attachments/${encodeURIComponent(idOf(field(att, "id")))}`);
                        const url = textOf(field(field(res, "data"), "url"), 2048);
                        if (url.startsWith("https://")) {
                          const { Linking } = require("react-native");
                          await Linking.openURL(url);
                        }
                      } catch (_) { showFeedback(t("خطأ"), t("تعذر تحميل البيانات")); }
                    }}>
                    <Text style={[s.cardSub, { color: field(safeColors, "primary"), fontWeight: "800" }]}>
                      {textOf(field(att, "file_name"), 180) || t("مرفق")}
                    </Text>
                  </TouchableOpacity>
                ))}
                <TouchableOpacity accessibilityRole="button"
                  accessibilityLabel={textOf(field(ticket, "status"), 64) === "closed" ? t("إعادة فتح التذكرة") : t("إغلاق التذكرة")}
                  testID="support-close-reopen"
                  onPress={async () => {
                    const close = textOf(field(ticket, "status"), 64) !== "closed";
                    try {
                      await api.post(`/support/tickets/${encodeURIComponent(ticketId)}/${close ? "close" : "reopen"}`);
                      await load();
                    } catch (e) { showFeedback(t("خطأ"), errorTextOf(e, t("تعذر حفظ البيانات"))); }
                  }}>
                  <Text style={[s.cardSub, { color: field(safeColors, "primary"), fontWeight: "800" }]}>
                    {textOf(field(ticket, "status"), 64) === "closed" ? t("إعادة فتح التذكرة") : t("إغلاق التذكرة")}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
            ListEmptyComponent={<StateBlock loading={false} error="" empty emptyText={t("لا توجد ردود بعد")} onRetry={load} testID="support-replies" />}
            renderItem={({ item }) => {
              const mine = !!idOf(field(user, "id"))
                && idOf(field(item, "author_id")) === idOf(field(user, "id"));
              const created = fmtWhen(field(item, "created_at"), lang);
              return (
                <View style={[s.bubble, mine ? s.bubbleMine : s.bubbleOther, { backgroundColor: mine ? field(safeColors, "primary") : field(palette, "surface"), borderColor: field(palette, "border") }]} testID={`support-msg-${idOf(field(item, "id"))}`}>
                  <Text style={[s.bubbleText, { color: mine ? palette.surface : field(palette, "text") }]}>{textOf(field(item, "message"), 4000)}</Text>
                  {!!created && <Text style={[s.bubbleTime, { color: mine ? palette.onMedia : field(palette, "textMuted") }]}>{created}</Text>}
                </View>
              );
            }}
          />
          {textOf(field(ticket, "status"), 64) !== "closed" && <View style={[s.composer, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]}>
            <TextInput
              value={textOf(reply, 4000)}
              onChangeText={(v) => setReply(textOf(v, 4000))}
              accessibilityLabel={t("اكتب ردك على التذكرة")}
              placeholder={t("اكتب ردك على التذكرة")}
              placeholderTextColor={field(palette, "textMuted")}
              multiline
              maxLength={4000}
              style={[s.composerInput, { color: field(palette, "text"), backgroundColor: field(palette, "surfaceCard"), borderColor: field(palette, "border") }]}
              testID="support-reply-input"
            />
            <TouchableOpacity onPress={sendReply} disabled={sending || !textOf(reply, 4000).trim()} style={[s.primaryBtn, (sending || !textOf(reply, 4000).trim()) && s.disabled]} testID="support-reply-send"
              accessibilityRole="button" accessibilityLabel={t("إرسال الرد")}
              accessibilityState={{ disabled: sending || !textOf(reply, 4000).trim(), busy: sending }}>
              {sending ? <ActivityIndicator color={palette.onPrimary} size="small" /> : <Text style={s.primaryBtnText}>{t("إرسال الرد")}</Text>}
            </TouchableOpacity>
          </View>}
        </>
      )}
    </KeyboardAvoidingView>
  );
}

// ---------------------------------------------------------------------------
// 7. Voice-call history — GET /voice/calls?limit=50 (Workers contract)
//     {calls:[{id, state, direction, kind, peer_id, peer_name,
//     answered_at, ended_at, duration_ms, created_at(epoch ms)}],
//     missed_count}. The old array/status shape never matched, so
//     history always rendered empty.
// ---------------------------------------------------------------------------
export function CallHistoryScreen(props) { 
  const navigation = field(plainCopyOf(props), "navigation");
  const navTo = useNavToOf(navigation, ["Chat"]);
  const { t, lang } = useI18nOf();
  const { user } = useAuthOf();
  const palette = usePaletteOf();
  const s = makeStyles_s(palette);
  const { rows, loading, error, load } = useListLoader(async () => {
    if (!user) return [];
    const res = await api.get("/voice/calls", { params: { limit: 50 } });
    const data = field(res, "data");
    return Array.isArray(field(data, "calls")) ? field(data, "calls") : data;
  }, [idOf(field(user, "id"))]);

  if (!user) return <GuestGate testID="call-history-guest" returnTo="CallHistory" />;

  const statusLabel = (call, outgoing) => {
    switch (textOf(field(call, "state") || field(call, "status"), 64)) {
      case "missed": return outgoing ? t("لم يتم الرد") : t("مكالمة فائتة");
      case "rejected": return t("تم رفض المكالمة");
      case "accepted": return t("مكالمة جارية");
      case "ended": return t("انتهت مكالمة صوتية");
      case "cancelled": return t("انتهت مكالمة صوتية");
      case "ringing": return t("جاري الاتصال");
      default: return "";
    }
  };
  const durationLabel = (call) => {
    const durMs = field(call, "duration_ms");
    if (typeof durMs !== "number" || !Number.isFinite(durMs) || durMs <= 0) return "";
    const secs = Math.min(86400, Math.round(durMs / 1000));
    return `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
  };

  return (
    <View style={[s.root, { backgroundColor: field(palette, "bg") }]}>
      <View style={s.headRow}><Phone size={22} color={field(safeColors, "primary")} /><Text style={[s.title, { color: field(palette, "text") }]}>{t("سجل المكالمات الصوتية")}</Text></View>
      <FlatList
        data={rows}
        keyExtractor={(x, i) => idOf(field(x, "id")) || `call-${i}`}
        {...FLAT_PERF}
        contentContainerStyle={s.content}
        refreshing={loading}
        onRefresh={load}
        ListEmptyComponent={<StateBlock loading={loading} error={error} empty={!loading && !error} emptyText={t("لا توجد مكالمات بعد")} onRetry={load} testID="call-history" />}
        renderItem={({ item }) => {
          const outgoing = textOf(field(item, "direction"), 16) === "outgoing"
            || (!!idOf(field(user, "id"))
              && idOf(field(item, "caller_id")) === idOf(field(user, "id")));
          const otherId = idOf(field(item, "peer_id"))
            || idOf(outgoing ? field(item, "callee_id") : field(item, "caller_id"));
          const peerName = textOf(field(item, "peer_name"), 120);
          const missed = ["missed", "rejected"].includes(
            textOf(field(item, "state") || field(item, "status"), 64));
          const Icon = missed ? PhoneMissed : outgoing ? PhoneOutgoing : PhoneIncoming;
          const dur = durationLabel(item);
          return (
            <TouchableOpacity
              style={[s.card, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]}
              disabled={!otherId}
              accessibilityRole="button"
              accessibilityLabel={outgoing ? t("مكالمة صوتية صادرة") : t("مكالمة صوتية واردة")}
              accessibilityState={{ disabled: !otherId }}
              onPress={() => { if (otherId) navTo("Chat", { to: otherId }); }}
              testID={`call-history-${idOf(field(item, "id"))}`}
            >
              <View style={[s.callIcon, { backgroundColor: missed ? palette.dangerBg : palette.primaryTintBg }]}>
                <Icon size={20} color={missed ? palette.danger : field(safeColors, "primary")} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[s.cardTitle, { color: field(palette, "text") }]}>{peerName || (outgoing ? t("مكالمة صوتية صادرة") : t("مكالمة صوتية واردة"))}</Text>
                <Text style={[s.cardSub, { color: missed ? palette.danger : field(palette, "textMuted") }]}>
                  {statusLabel(item, outgoing)}{dur ? ` · ${dur}` : ""}
                </Text>
                {!!fmtWhen(field(item, "created_at"), lang) && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>{fmtWhen(field(item, "created_at"), lang)}</Text>}
              </View>
            </TouchableOpacity>
          );
        }}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// 7c. Seller storefront settings — PUT /users/me/storefront
//     Prefill from GET /sellers/{own id} (public store fields).
// ---------------------------------------------------------------------------
export function StorefrontSettingsScreen(props) {
  const navigation = field(plainCopyOf(props), "navigation");
  const navTo = useNavToOf(navigation, ["SellerProfile"]);
  const aliveRef = useRef(true);
  const saveBusyRef = useRef(false);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  const { t } = useI18nOf();
  const { user, refresh } = useAuthOf();
  const palette = usePaletteOf();
  const s = makeStyles_s(palette);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState("");
  const [form, setForm] = useState({ store_name: "", store_description: "", store_logo: "", store_cover: "" });
  const [hours, setHours] = useState(() => normalizeStoreHours(null));
  const [picker, setPicker] = useState(null); // {day, field: open|close}
  const set = (key, value) => {
    if (!["store_name", "store_description", "store_logo", "store_cover"].includes(key)) return;
    setForm((x) => ({ ...plainCopyOf(x), [key]: textOf(value, 1000) }));
  };
  const setDay = (key, patch) => setHours((h) => {
    const days = field(plainCopyOf(h), "days") || {};
    const current = recordOf(field(days, key));
    return { ...plainCopyOf(h), days: { ...days,
      [key]: { open: "09:00", close: "22:00", closed: false,
        ...current, ...patch, configured: true } } };
  });
  const copyToAll = (key) => setHours((h) => {
    const days = field(plainCopyOf(h), "days") || {};
    const src = recordOf(field(days, key));
    const next = {};
    for (const { key: k } of STORE_DAYS) next[k] = { ...src, configured: true };
    return { ...plainCopyOf(h), days: next };
  });

  const load = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    const ownId = idOf(field(user, "id"));
    if (!ownId) { setLoading(false); setError(t("تعذر تحميل البيانات")); return; }
    setLoading(true); setError("");
    try {
      const res = await api.get(`/sellers/${encodeURIComponent(ownId)}`);
      if (!aliveRef.current) return;
      const data = recordOrNull(field(res, "data"));
      setHours(normalizeStoreHours(field(data, "business_hours")));
      setForm({
        store_name: textOf(field(data, "store_name"), 100) || textOf(field(user, "store_name"), 100),
        store_description: textOf(field(data, "store_description"), 1000) || textOf(field(user, "store_description"), 1000),
        store_logo: textOf(field(data, "store_logo"), 500) || textOf(field(user, "store_logo"), 500),
        store_cover: textOf(field(data, "store_cover"), 500) || textOf(field(user, "store_cover"), 500),
      });
    } catch (e) {
      if (!aliveRef.current) return;
      setError(errorTextOf(e, t("تعذر تحميل البيانات")));
      setForm({
        store_name: textOf(field(user, "store_name"), 100),
        store_description: textOf(field(user, "store_description"), 1000),
        store_logo: textOf(field(user, "store_logo"), 500),
        store_cover: textOf(field(user, "store_cover"), 500),
      });
    } finally { if (aliveRef.current) setLoading(false); }
  }, [user, t]);
  useEffect(() => { load(); }, [load]);

  if (!user) return <GuestGate testID="storefront-guest" returnTo="StorefrontSettings" />;

  // U-005: logo (1:1) / cover (3:1) pick with native crop, then the
  // signed upload (scope "store"); URL persists on save.
  const pickImage = async (kind) => {
    if (saveBusyRef.current || uploading) return;
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm?.granted) throw new Error("authorization_denied");
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: kind === "logo" ? [1, 1] : [3, 1],
        quality: 0.9,
      });
      const asset = result?.assets?.[0];
      if (result?.canceled || !asset?.uri) return;
      setUploading(kind);
      const uploaded = await uploadSignedUri({
        api, uri: asset.uri, kind: "image", scope: "store",
        mimeType: asset.mimeType || "image/jpeg",
        width: asset.width, height: asset.height,
      });
      if (!uploaded?.url) throw new Error("upload_failed");
      if (aliveRef.current) {
        set(kind === "logo" ? "store_logo" : "store_cover", uploaded.url);
      }
    } catch (e) {
      if (aliveRef.current) showFeedback(t("خطأ"), errorTextOf(e, t("تعذر رفع الصورة")));
    } finally { if (aliveRef.current) setUploading(""); }
  };

  const save = async () => {
    if (saveBusyRef.current) return;
    if (invalidStoreDays(hours).length) {
      showFeedback(t("خطأ"), t("تحقق من ساعات العمل: وقت الإغلاق لا يساوي وقت الفتح."));
      return;
    }
    const safeForm = plainCopyOf(form);
    saveBusyRef.current = true;
    setSaving(true);
    try {
      await api.put("/users/me/storefront", {
        store_name: textOf(field(safeForm, "store_name"), 100).trim(),
        store_description: textOf(field(safeForm, "store_description"), 1000).trim(),
        store_logo: textOf(field(safeForm, "store_logo"), 500).trim() || null,
        store_cover: textOf(field(safeForm, "store_cover"), 500).trim() || null,
        business_hours: serializeStoreHours(hours),
      });
      try { if (typeof refresh === "function") await refresh(); } catch (_) { /* saved already */ }
      if (aliveRef.current) showFeedback(t("تم"), t("تم حفظ إعدادات المتجر"));
    } catch (e) {
      if (aliveRef.current) showFeedback(t("خطأ"), errorTextOf(e, t("تعذر حفظ إعدادات المتجر")));
    } finally {
      saveBusyRef.current = false;
      if (aliveRef.current) setSaving(false);
    }
  };

  const formField = (key, placeholder, optsRaw) => {
    const opts = plainCopyOf(optsRaw);
    const maxLength = Math.min(1000, Math.max(1, countOf(field(opts, "maxLength")) || 500));
    return (
    <TextInput
      value={textOf(field(plainCopyOf(form), key), maxLength)}
      onChangeText={(v) => set(key, textOf(v, maxLength))}
      placeholder={textOf(placeholder, 200)}
      placeholderTextColor={field(palette, "textMuted")}
      multiline={field(opts, "multiline") === true}
      maxLength={maxLength}
      accessibilityLabel={textOf(placeholder, 200)}
      style={[s.field, { color: field(palette, "text"), backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }, field(opts, "multiline") === true && s.multiline]}
      testID={`storefront-${key}`}
    />
    );
  };

  const imageField = (kind, label) => {
    const url = textOf(field(plainCopyOf(form),
      kind === "logo" ? "store_logo" : "store_cover"), 500);
    return (
      <View testID={`storefront-${kind}`}>
        <Text style={[s.label, { color: field(palette, "text") }]}>{label}</Text>
        {!!url && (
          <Image source={{ uri: url }} resizeMode="cover"
            testID={`storefront-${kind}-preview`}
            style={kind === "logo"
              ? { width: 80, height: 80, borderRadius: 20, marginBottom: 8 }
              : { width: "100%", height: 96, borderRadius: 16, marginBottom: 8 }} />
        )}
        <View style={{ flexDirection: "row", gap: 8 }}>
          <TouchableOpacity onPress={() => pickImage(kind)}
            disabled={Boolean(uploading) || saving}
            style={[s.primaryBtn, (Boolean(uploading) || saving) && s.disabled]}
            testID={`storefront-${kind}-upload`}
            accessibilityRole="button"
            accessibilityLabel={kind === "logo" ? t("رفع الشعار") : t("رفع الغلاف")}>
            {uploading === kind
              ? <ActivityIndicator color={palette.onPrimary} size="small" />
              : <Text style={s.primaryBtnText}>{kind === "logo" ? t("رفع الشعار") : t("رفع الغلاف")}</Text>}
          </TouchableOpacity>
          {!!url && (
            <TouchableOpacity
              onPress={() => set(kind === "logo" ? "store_logo" : "store_cover", "")}
              style={s.revokeBtn} testID={`storefront-${kind}-remove`}
              accessibilityRole="button" accessibilityLabel={t("حذف الصورة")}>
              <Text style={s.revokeText}>{t("حذف الصورة")}</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  const pickerDate = () => {
    const days = field(plainCopyOf(hours), "days") || {};
    const day = recordOf(field(days, field(picker, "day")));
    const raw = textOf(field(day, field(picker, "field")), 5);
    const m = /^(\d{2}):(\d{2})$/.exec(raw);
    const d = new Date();
    d.setHours(m ? Number(m[1]) : 9, m ? Number(m[2]) : 0, 0, 0);
    return d;
  };

  return (
    <KeyboardAvoidingView style={[s.root, { backgroundColor: field(palette, "bg") }]} behavior={platformOSOf() === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={s.headRow}><Store size={22} color={field(safeColors, "primary")} /><Text style={[s.title, { color: field(palette, "text") }]}>{t("إعدادات واجهة المتجر")}</Text></View>
        {loading ? <ActivityIndicator color={field(safeColors, "primary")} style={{ padding: 36 }} testID="storefront-loading" /> : (
          <>
            {!!textOf(error, 300) && <Text style={[s.cardSub, { color: palette.danger, marginBottom: 10 }]} accessibilityLiveRegion="polite">{textOf(error, 300)}</Text>}
            <Text style={[s.label, { color: field(palette, "text") }]}>{t("اسم المتجر")}</Text>
            {formField("store_name", t("اسم المتجر"), { maxLength: 100 })}
            <Text style={[s.label, { color: field(palette, "text") }]}>{t("وصف المتجر")}</Text>
            {formField("store_description", t("وصف المتجر"), { multiline: true, maxLength: 1000 })}
            {imageField("logo", t("شعار المتجر"))}
            {imageField("cover", t("غلاف المتجر"))}
            <Text style={[s.label, { color: field(palette, "text") }]}>{t("ساعات العمل")}</Text>
            {STORE_DAYS.map(({ key, label }) => {
              const days = field(plainCopyOf(hours), "days") || {};
              const day = recordOf(field(days, key));
              const closed = field(day, "configured") === true
                && field(day, "closed") === true;
              return (
                <View key={key} testID={`storefront-day-${key}`}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
                  <Text style={{ width: 72, fontWeight: "800", color: field(palette, "text") }}>{t(label)}</Text>
                  <TouchableOpacity onPress={() => setDay(key, { closed: !closed })}
                    testID={`storefront-day-${key}-closed`}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: closed }}
                    accessibilityLabel={`${t(label)} ${t("مغلق")}`}
                    style={[s.revokeBtn, { borderWidth: 1, borderRadius: 999,
                      borderColor: field(palette, "border"),
                      backgroundColor: closed ? palette.dangerBg : field(palette, "surface") }]}>
                    <Text style={{ fontWeight: "700", fontSize: 12,
                      color: closed ? palette.danger : field(palette, "textMuted") }}>{t("مغلق")}</Text>
                  </TouchableOpacity>
                  {["open", "close"].map((f) => (
                    <TouchableOpacity key={f} disabled={closed}
                      onPress={() => setPicker({ day: key, field: f })}
                      testID={`storefront-day-${key}-${f}`}
                      accessibilityRole="button"
                      accessibilityLabel={`${t(label)} ${f === "open" ? t("من") : t("إلى")}`}
                      style={[s.field, { backgroundColor: field(palette, "surface"),
                        borderColor: field(palette, "border"), opacity: closed ? 0.4 : 1 }]}>
                      <Text style={{ color: field(palette, "text"), fontWeight: "700" }}>
                        {textOf(field(day, f), 5) || (f === "open" ? "09:00" : "22:00")}
                      </Text>
                    </TouchableOpacity>
                  ))}
                  <TouchableOpacity onPress={() => copyToAll(key)}
                    testID={`storefront-day-${key}-copy`}
                    accessibilityRole="button" accessibilityLabel={t("نسخ إلى كل الأيام")}
                    style={s.revokeBtn}>
                    <Text style={{ fontWeight: "700", fontSize: 12, color: field(safeColors, "primary") }}>{t("نسخ إلى كل الأيام")}</Text>
                  </TouchableOpacity>
                </View>
              );
            })}
            <TextInput
              value={textOf(field(plainCopyOf(hours), "note"), 200)}
              onChangeText={(v) => setHours((h) => ({ ...plainCopyOf(h), note: textOf(v, 200) }))}
              placeholder={t("ملاحظة ساعات العمل")}
              placeholderTextColor={field(palette, "textMuted")}
              maxLength={200}
              accessibilityLabel={t("ملاحظة ساعات العمل")}
              style={[s.field, { color: field(palette, "text"), backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]}
              testID="storefront-hours-note"
            />
            {picker && (
              <DateTimePicker value={pickerDate()} mode="time" is24Hour
                display={platformOSOf() === "ios" ? "spinner" : "default"}
                testID="storefront-time-picker"
                onChange={(_e, selected) => {
                  const target = picker;
                  setPicker(null);
                  if (selected instanceof Date
                      && !Number.isNaN(selected.getTime()) && target) {
                    const hh = String(selected.getHours()).padStart(2, "0");
                    const mm = String(selected.getMinutes()).padStart(2, "0");
                    setDay(target.day, { [target.field]: `${hh}:${mm}`, closed: false });
                  }
                }} />
            )}
            <TouchableOpacity onPress={save} disabled={saving} style={[s.primaryBtn, s.saveBtn, saving && s.disabled]} testID="storefront-save"
              accessibilityRole="button" accessibilityLabel={t("حفظ إعدادات المتجر")}
              accessibilityState={{ disabled: saving, busy: saving }}>
              {saving ? <ActivityIndicator color={palette.onPrimary} size="small" /> : <Text style={s.primaryBtnText}>{t("حفظ إعدادات المتجر")}</Text>}
            </TouchableOpacity>
            <TouchableOpacity onPress={() => { const ownId = idOf(field(user, "id")); if (ownId) navTo("SellerProfile", { sellerId: ownId }); }} style={s.linkBtn} testID="storefront-preview"
              accessibilityRole="button" accessibilityLabel={t("معاينة متجري")}>
              <Text style={[s.linkText, { color: field(safeColors, "primary") }]}>{t("معاينة متجري")}</Text>
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// ---------------------------------------------------------------------------
// S13 account-ban appeal — GET/POST /account/ban-appeal with the
// appeal-scoped token minted after identity proof at login. This is
// NOT a session: the token is rejected by every access-token route.
// ---------------------------------------------------------------------------
export function BanAppealScreen() { 
  const { t, lang } = useI18nOf();
  const palette = usePaletteOf();
  const s = makeStyles_s(palette);
  const [token, setToken] = useState("");
  const [items, setItems] = useState([]);
  const [accountStatus, setAccountStatus] = useState("");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const stored = await getBanAppealToken();
      if (!aliveRef.current) return;
      setToken(textOf(stored, 4096));
      if (!stored) { setLoading(false); return; }
      const res = await api.get("/account/ban-appeal", {
        headers: { Authorization: `Bearer ${stored}` },
      });
      if (!aliveRef.current) return;
      const data = recordOf(field(res, "data"));
      setAccountStatus(textOf(field(data, "account_status"), 32));
      setItems(rowsOf(field(data, "items")));
    } catch (e) {
      if (aliveRef.current) setError(errorTextOf(e, t("تعذر تحميل البيانات")));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);
  const submit = async () => {
    const text = textOf(reason, 2000).trim();
    if (!token || text.length < 10 || busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await api.post("/account/ban-appeal", { reason: text }, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!aliveRef.current) return;
      setReason("");
      setMessage(t("تم إرسال الاستئناف وسيُراجع من فريق الدعم"));
      await load();
    } catch (e) {
      if (aliveRef.current) setError(errorTextOf(e, t("تعذر حفظ البيانات")));
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };
  const statusLabel = (st) => ({
    pending: t("قيد المراجعة"), approved: t("تم قبول الاستئناف"),
    rejected: t("تم رفض الاستئناف"),
  }[textOf(st, 32)] || textOf(st, 32));
  return (
    <KeyboardAvoidingView style={[s.root, { backgroundColor: field(palette, "bg") }]} behavior={platformOSOf() === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" testID="ban-appeal-screen">
        <View style={s.headRow}><Headset size={22} color={field(safeColors, "primary")} /><Text style={[s.title, { color: field(palette, "text") }]}>{t("استئناف حظر الحساب")}</Text></View>
        <Text style={[s.cardSub, { color: field(palette, "textMuted"), paddingHorizontal: 14 }]}>
          {t("إذا حُظر حسابك وترى أن القرار غير صحيح، اشرح السبب وسيُراجع استئنافك مجانًا.")}
        </Text>
        {loading ? <ActivityIndicator color={field(safeColors, "primary")} style={{ padding: 36 }} testID="ban-appeal-loading" /> : (
          <>
            {!!message && <Text accessibilityLiveRegion="polite" style={[s.cardSub, { color: field(safeColors, "primary"), paddingHorizontal: 14 }]}>{message}</Text>}
            {!!error && <Text accessibilityLiveRegion="polite" style={[s.cardSub, { color: palette.danger, paddingHorizontal: 14 }]}>{error}</Text>}
            {!token && (
              <View style={[s.card, s.columnCard, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]} testID="ban-appeal-no-token">
                <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>
                  {t("سجل الدخول أولاً برمز التحقق، وسيظهر لك رابط الاستئناف إذا كان حسابك محظورًا.")}
                </Text>
              </View>
            )}
            {!!token && accountStatus === "active" && (
              <View style={[s.card, s.columnCard, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]}>
                <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>{t("حسابك نشط ولا يحتاج إلى استئناف.")}</Text>
              </View>
            )}
            {!!token && accountStatus !== "active" && (
              <View style={[s.card, s.columnCard, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]}>
                <TextInput
                  value={textOf(reason, 2000)}
                  onChangeText={(v) => setReason(textOf(v, 2000))}
                  accessibilityLabel={t("سبب الاستئناف")}
                  placeholder={t("اشرح لماذا ترى أن الحظر غير صحيح")}
                  placeholderTextColor={field(palette, "textMuted")}
                  multiline maxLength={2000}
                  style={[s.composerInput, { color: field(palette, "text"), backgroundColor: field(palette, "surfaceCard"), borderColor: field(palette, "border"), minHeight: 110 }]}
                  testID="ban-appeal-reason"
                />
                <TouchableOpacity onPress={submit} disabled={busy || textOf(reason, 2000).trim().length < 10}
                  style={[s.primaryBtn, { marginTop: 10 }, (busy || textOf(reason, 2000).trim().length < 10) && s.disabled]}
                  testID="ban-appeal-submit" accessibilityRole="button"
                  accessibilityLabel={t("إرسال الاستئناف")}
                  accessibilityState={{ disabled: busy || textOf(reason, 2000).trim().length < 10, busy }}>
                  {busy ? <ActivityIndicator color={palette.onPrimary} size="small" /> : <Text style={s.primaryBtnText}>{t("إرسال الاستئناف")}</Text>}
                </TouchableOpacity>
              </View>
            )}
            {items.map((item) => (
              <View key={idOf(field(item, "id"))} style={[s.card, s.columnCard, { backgroundColor: field(palette, "surface"), borderColor: field(palette, "border") }]} testID={`ban-appeal-${idOf(field(item, "id"))}`}>
                <Text style={[s.cardTitle, { color: field(palette, "text") }]}>{statusLabel(field(item, "status"))}</Text>
                {!!fmtWhen(field(item, "created_at"), lang) && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>{fmtWhen(field(item, "created_at"), lang)}</Text>}
                <Text style={[s.cardSub, { color: field(palette, "text") }]}>{textOf(field(item, "reason"), 2000)}</Text>
                {!!textOf(field(item, "decision_note"), 1000) && <Text style={[s.cardSub, { color: field(palette, "textMuted") }]}>{textOf(field(item, "decision_note"), 1000)}</Text>}
              </View>
            ))}
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const makeStyles_s = (palette) => StyleSheet.create({
  root: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 },
  content: { padding: 14, paddingBottom: 130 },
  headRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4 },
  title: { fontSize: 20, fontWeight: "900" },
  card: {
    flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1,
    borderRadius: 16, padding: 14, marginBottom: 10, ...plainCopyOf(field(safeShadow, "card")),
  },
  columnCard: { flexDirection: "column", alignItems: "stretch" },
  cardTitle: { fontSize: 16, fontWeight: "700" },
  cardSub: { fontSize: 12, marginTop: 3, lineHeight: 17 },
  iconBtn: { minHeight: 44, justifyContent: "center", padding: 8 },
  stateCard: { borderWidth: 1, borderRadius: 16, padding: 22, alignItems: "center", gap: 12 },
  stateText: { fontSize: 14, textAlign: "center", lineHeight: 20 },
  retryBtn: { minHeight: 44, justifyContent: "center", backgroundColor: field(safeColors, "primary"), borderRadius: 999, paddingHorizontal: 18, paddingVertical: 8 },
  retryText: { color: palette.onPrimary, fontWeight: "700", fontSize: 12 },
  primaryBtn: { minHeight: 44,
    backgroundColor: field(safeColors, "primary"), borderRadius: 999, paddingHorizontal: 18,
    paddingVertical: 10, alignItems: "center", justifyContent: "center",
  },
  primaryBtnText: { color: palette.onPrimary, fontWeight: "700", fontSize: 14 },
  dangerBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    backgroundColor: palette.danger, borderRadius: 16, paddingVertical: 14, marginTop: 6,
  },
  dangerBtnText: { color: palette.onDanger, fontWeight: "700", fontSize: 14 },
  disabled: { opacity: 0.55 },
  revokeBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 10, paddingVertical: 8 },
  revokeText: { color: palette.danger, fontWeight: "700", fontSize: 12 },
  bubble: { maxWidth: "85%", borderWidth: 1, borderRadius: 18, paddingHorizontal: 13, paddingVertical: 10, marginBottom: 10 },
  bubbleMine: { alignSelf: "flex-end" },
  bubbleOther: { alignSelf: "flex-start" },
  bubbleText: { fontSize: 14, lineHeight: 20 },
  bubbleTime: { fontSize: 12, marginTop: 4 },
  composer: {
    flexDirection: "row", alignItems: "flex-end", gap: 8, borderTopWidth: 1,
    padding: 10, paddingBottom: 18,
  },
  composerInput: {
    flex: 1, borderWidth: 1, borderRadius: 20, paddingHorizontal: 14,
    paddingVertical: 10, fontSize: 16, maxHeight: 110,
  },
  rank: { fontSize: 18, fontWeight: "900", width: 30, textAlign: "center" },
  callIcon: { width: 38, height: 38, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  label: { fontSize: 14, fontWeight: "700", marginTop: 12, marginBottom: 6 },
  field: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 13, paddingVertical: 12, fontSize: 16 },
  multiline: { minHeight: 92, textAlignVertical: "top" },
  saveBtn: { marginTop: 20, paddingVertical: 14, borderRadius: 16 },
  linkBtn: { alignItems: "center", paddingVertical: 14 },
  linkText: { fontWeight: "700", fontSize: 14 },
});
