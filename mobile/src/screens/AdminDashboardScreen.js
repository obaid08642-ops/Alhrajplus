import { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl, StyleSheet, TextInput } from "react-native";
import { Shield, Users, FileText, Flag, MessageCircle, Eye, MousePointerClick, RefreshCw } from "lucide-react-native";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import api from "../api";
import { colors, shadow } from "../theme";
import AdminMonitoringPanel from "../components/AdminMonitoringPanel";
import OfflineBanner from "../components/OfflineBanner";
import { ADMIN_SECTIONS, adminParitySummary } from "../adminSections";

const EMPTY = { users: 0, listings: 0, active_listings: 0, pending_moderation: 0, open_reports: 0, messages_24h: 0, total_views: 0, total_clicks: 0 };

function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}
function plainCopyOf(v) {
  const rec = v && typeof v === "object" && !Array.isArray(v) ? v : {};
  const out = {};
  let keys = [];
  try { keys = Object.keys(rec).slice(0, 200); } catch (_) { keys = []; }
  for (const key of keys) out[key] = field(rec, key);
  return out;
}
const colorOf = (key, fallback) => {
  const value = field(colors, key);
  return typeof value === "string" && value ? value : fallback;
};
const shadowCard = (() => {
  const card = field(shadow, "card");
  return card && typeof card === "object" && !Array.isArray(card) ? card : {};
})();
function statTextOf(value) {
  let num;
  try { num = Number(value || 0); } catch (_) { num = 0; }
  if (!Number.isFinite(num)) num = 0;
  try { return num.toLocaleString("en-US"); } catch (_) { return String(Math.trunc(num)); }
}
function errorTextOf(err, fallback) {
  const detail = field(field(field(err, "response"), "data"), "detail");
  return typeof detail === "string" && detail ? detail.slice(0, 500) : fallback;
}
function statsOf(data) {
  const rec = plainCopyOf(data);
  const out = { ...EMPTY };
  for (const key of Object.keys(EMPTY)) {
    const value = field(rec, key);
    if (typeof value === "number" || typeof value === "string") out[key] = value;
  }
  return out;
}
function sectionRowsOf(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const raw of value.slice(0, 200)) {
    const sec = plainCopyOf(raw);
    const key = field(sec, "key");
    const label = field(sec, "label");
    const route = field(sec, "route");
    if (typeof key !== "string" || !key || typeof label !== "string" || !label) continue;
    out.push({ key: key.slice(0, 80), label: label.slice(0, 200),
      route: typeof route === "string" && route ? route.slice(0, 80) : null,
      webOnly: field(sec, "webOnly") === true });
    if (out.length >= 100) break;
  }
  return out;
}
function parityTextOf() {
  try {
    const summary = plainCopyOf(adminParitySummary());
    const mobile = Number(field(summary, "mobile"));
    const total = Number(field(summary, "total"));
    return `${Number.isFinite(mobile) ? Math.max(0, Math.trunc(mobile)) : 0}/${Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0}`;
  } catch (_) { return "0/0"; }
}

export default function AdminDashboardScreen(props) {
  const navigation = field(props, "navigation");
  const rawUser = field(safeHookValue(useAuth), "user");
  const user = rawUser && typeof rawUser === "object" && !Array.isArray(rawUser) ? plainCopyOf(rawUser) : null;
  const tRaw = field(safeHookValue(useI18n), "t");
  const t = useCallback((key) => {
    try {
      const value = typeof tRaw === "function" ? tRaw(key) : null;
      return typeof value === "string" && value ? value.slice(0, 500) : key;
    } catch (_) { return key; }
  }, [tRaw]);
  const palette = plainCopyOf(field(safeHookValue(useThemeMode), "palette"));
  const paletteBg = typeof field(palette, "bg") === "string" && field(palette, "bg") ? field(palette, "bg") : "#FFFFFF";
  const [stats, setStats] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [sectionQ, setSectionQ] = useState("");
  const [loadBusy, setLoadBusy] = useState(false);
  const aliveRef = useRef(true);
  const loadRef = useRef(false);
  const loadSeqRef = useRef(0);
  const navRef = useRef({ route: null, at: 0 });
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  const navigateOnce = (route) => {
    if (typeof route !== "string" || !route) return;
    const now = Date.now();
    const last = navRef.current;
    if (last.route === route && now - last.at < 600) return; // double-tap guard
    navRef.current = { route, at: now };
    try {
      const navigate = field(navigation, "navigate");
      if (typeof navigate === "function") navigate(route);
    } catch (_) {}
  };
  const role = field(user, "role");
  const adminMfaRequired = role === "admin" && field(user, "admin_mfa_required") && (!field(user, "mfa_enabled") || !field(user, "mfa_session_verified"));

  const load = useCallback(async () => {
    if (loadRef.current) return; // refresh/retry race guard
    loadRef.current = true;
    const seq = ++loadSeqRef.current;
    const current = () => aliveRef.current && loadSeqRef.current === seq;
    if (aliveRef.current) setLoadBusy(true);
    try {
      if (role !== "admin") {
        if (current()) {
          setLoading(false);
          setError(t("لا تملك صلاحية لوحة الإدارة"));
        }
        return;
      }
      if (adminMfaRequired) {
        if (current()) {
          setLoading(false);
          setError(t("فعّل وأكمل التحقق بخطوتين قبل فتح لوحة الإدارة"));
        }
        return;
      }
      if (current()) setError("");
      try {
        const response = await api.get("/admin/stats");
        if (current()) setStats(statsOf(field(response, "data")));
      } catch (e) {
        if (current()) setError(errorTextOf(e, t("تعذر تحميل لوحة الإدارة")));
      }
    } finally {
      loadRef.current = false;
      if (current()) {
        setLoading(false);
        setRefreshing(false);
        setLoadBusy(false);
      }
    }
  }, [role, t, adminMfaRequired]);

  useEffect(() => { load(); }, [load]);

  if (!user) return (<View testID="admin-guest" style={[styles.center, { backgroundColor: paletteBg }]}>
    <Shield size={42} color={colorOf("primary", "#0F766E")} />
    <Text style={styles.error}>{t("يجب تسجيل الدخول أولاً")}</Text>
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} testID="admin-guest-login-btn" onPress={() => navigateOnce("Login")} style={styles.retry}><Text style={styles.retryText}>{t("تسجيل الدخول")}</Text></TouchableOpacity>
  </View>);
  if (loading) return <View style={[styles.center, { backgroundColor: paletteBg }]} testID="admin-dashboard-screen"><ActivityIndicator size="large" color={colorOf("primary", "#0F766E")} /><Text style={styles.muted}>{t("جاري تحميل لوحة الإدارة...")}</Text></View>;
  if (error) return <View style={[styles.center, { backgroundColor: paletteBg }]} testID="admin-dashboard-screen"><Shield size={42} color={colorOf("danger", "#DC2626") || "#DC2626"} /><Text style={styles.error}>{error}</Text><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} onPress={load} disabled={loadBusy} accessibilityState={{ disabled: loadBusy, busy: loadBusy }} style={styles.retry}><RefreshCw size={16} color="#fff" /><Text style={styles.retryText}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View>;

  const rows = [
    { key: "users", label: t("المستخدمون"), value: stats.users, Icon: Users, color: "#2563EB", bg: "#DBEAFE" },
    { key: "listings", label: t("الإعلانات"), value: stats.listings, Icon: FileText, color: "#0EA5E9", bg: "#E0F2FE" },
    { key: "active", label: t("إعلانات نشطة"), value: stats.active_listings, Icon: Shield, color: "#059669", bg: "#D1FAE5" },
    { key: "pending", label: t("بانتظار المراجعة"), value: stats.pending_moderation, Icon: Flag, color: "#D97706", bg: "#FEF3C7" },
    { key: "reports", label: t("بلاغات مفتوحة"), value: stats.open_reports, Icon: Flag, color: "#DC2626", bg: "#FEE2E2" },
    { key: "messages", label: t("رسائل آخر 24 ساعة"), value: stats.messages_24h, Icon: MessageCircle, color: "#7C3AED", bg: "#EDE9FE" },
    { key: "views", label: t("إجمالي المشاهدات"), value: stats.total_views, Icon: Eye, color: "#0891B2", bg: "#CFFAFE" },
    { key: "clicks", label: t("إجمالي النقرات"), value: stats.total_clicks, Icon: MousePointerClick, color: "#BE185D", bg: "#FCE7F3" },
  ];

  return <ScrollView style={{ flex: 1, backgroundColor: paletteBg }} testID="admin-dashboard-screen" contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={colorOf("primary", "#0F766E")} />}>
    <View style={[styles.hero, shadowCard]}><Shield size={26} color="#fff" /><View style={{ flex: 1 }}><Text style={styles.heroTitle}>{t("لوحة الإدارة")}</Text><Text style={styles.heroSub}>{t("ملخص تشغيلي مباشر من بيانات المنصة")}</Text></View><TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تحديث")} onPress={load} disabled={loadBusy} accessibilityState={{ disabled: loadBusy, busy: loadBusy }} style={styles.heroRefresh}><RefreshCw size={16} color="#fff" /></TouchableOpacity></View>
    <View style={styles.grid}>{rows.map(({ key, label, value, Icon, color, bg }) => <View key={key} style={[styles.card, shadowCard]} testID={`admin-stat-${key}`}><View style={[styles.icon, { backgroundColor: bg }]}><Icon size={18} color={color} /></View><Text style={styles.value}>{statTextOf(value)}</Text><Text style={styles.label}>{label}</Text></View>)}</View>
    <OfflineBanner />
    <AdminMonitoringPanel />
    <View style={styles.sections} testID="admin-sections">
      <Text style={styles.sectionsTitle}>{t("أقسام الإدارة")} ({parityTextOf()})</Text>
      <TextInput testID="admin-sections-search" accessibilityLabel={t("بحث في أقسام الإدارة")} value={sectionQ} onChangeText={(v) => setSectionQ(typeof v === "string" ? v.slice(0, 60) : "")} placeholder={t("بحث في الأقسام...")} placeholderTextColor={colorOf("textMuted", "#64748B")} style={styles.sectionSearch} />
      {sectionRowsOf(ADMIN_SECTIONS).filter((sec) => !sectionQ.trim() || t(sec.label).includes(sectionQ.trim()) || sec.key.includes(sectionQ.trim().toLowerCase())).map((sec) => (
        <TouchableOpacity key={sec.key} testID={`admin-section-${sec.key}`}
          accessibilityRole="button" accessibilityLabel={t(sec.label)}
          disabled={!sec.route}
          accessibilityState={{ disabled: !sec.route }}
          onPress={() => navigateOnce(sec.route)}
          style={styles.sectionRow}>
          <Text style={styles.sectionLabel}>{t(sec.label)}</Text>
          <Text style={styles.sectionState}>{sec.webOnly ? t("ويب فقط حاليًا") : t("متاح هنا")}</Text>
        </TouchableOpacity>
      ))}
    </View>
    <View style={styles.note}><Shield size={16} color={colorOf("primary", "#0F766E")} /><Text style={styles.noteText}>{t("هذه الشاشة متاحة لحسابات الأدمن فقط. تبقى صلاحية Backend هي الحماية الفعلية لكل بيانات وأوامر الإدارة.")}</Text></View>
  </ScrollView>;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 }, content: { padding: 14, paddingBottom: 48 }, muted: { color: colorOf("textMuted", "#64748B"), fontSize: 13 }, error: { color: colorOf("text", "#0F172A"), fontSize: 14, fontWeight: "700", textAlign: "center" }, retry: { flexDirection: "row", gap: 7, alignItems: "center", backgroundColor: colorOf("primary", "#0F766E"), borderRadius: 999, paddingHorizontal: 16, paddingVertical: 10 }, retryText: { color: "#fff", fontWeight: "800", fontSize: 12 },
  hero: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: colorOf("primary", "#0F766E"), borderRadius: 22, padding: 18, marginBottom: 14 }, heroTitle: { color: "#fff", fontSize: 19, fontWeight: "900" }, heroSub: { color: "rgba(255,255,255,0.88)", fontSize: 12, marginTop: 2 }, heroRefresh: { width: 44, height: 44, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.16)" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 }, card: { width: "48.5%", backgroundColor: colorOf("surface", "#FFFFFF"), borderRadius: 18, borderWidth: 1, borderColor: colorOf("border", "#E2E8F0"), padding: 13 }, icon: { width: 35, height: 35, borderRadius: 12, alignItems: "center", justifyContent: "center", marginBottom: 9 }, value: { color: colorOf("text", "#0F172A"), fontSize: 22, fontWeight: "900" }, label: { color: colorOf("textMuted", "#64748B"), fontSize: 12, marginTop: 2 },
  sections: { backgroundColor: colorOf("surface", "#FFFFFF"), borderColor: colorOf("border", "#E2E8F0"), borderWidth: 1, borderRadius: 16, padding: 13, marginTop: 14 },
  sectionsTitle: { color: colorOf("text", "#0F172A"), fontSize: 15, fontWeight: "900", marginBottom: 8 },
  sectionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colorOf("border", "#E2E8F0") },
  sectionLabel: { flex: 1, color: colorOf("text", "#0F172A"), fontSize: 13, fontWeight: "700" },
  sectionState: { color: colorOf("textMuted", "#64748B"), fontSize: 12 },
  sectionSearch: { minHeight: 48, borderWidth: 1, borderColor: colorOf("border", "#E2E8F0"), borderRadius: 12, paddingHorizontal: 12, marginBottom: 8, color: colorOf("text", "#0F172A"), fontSize: 14 },
  note: { flexDirection: "row", gap: 8, alignItems: "flex-start", backgroundColor: colorOf("surface", "#FFFFFF"), borderColor: colorOf("border", "#E2E8F0"), borderWidth: 1, borderRadius: 16, padding: 13, marginTop: 14 }, noteText: { flex: 1, color: colorOf("textMuted", "#64748B"), fontSize: 12, lineHeight: 18 },
});
