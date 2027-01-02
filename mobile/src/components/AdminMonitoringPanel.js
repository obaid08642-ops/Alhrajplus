import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { ActivityIndicator, AppState, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { AlertTriangle, CheckCircle2, Database, Globe2, ListChecks, Mail, RefreshCw, ServerCog, ShieldAlert } from "lucide-react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { colors, shadow } from "../theme";
import { useThemeMode } from "../ThemeContext";

const EMPTY = { latest: null, history: [], metrics: {}, email_alerts_configured: false };
const STATUS = { // i18n-data: label keys rendered through t(current.label)
  healthy: { color: colors.success, bg: colors.successBg, label: "سليم", Icon: CheckCircle2 }, // i18n-data: label key via t()
  degraded: { color: colors.warning, bg: colors.warningBg, label: "بحاجة إلى متابعة", Icon: AlertTriangle }, // i18n-data: label key via t()
  down: { color: colors.danger, bg: colors.dangerBg, label: "عطل", Icon: ShieldAlert }, // i18n-data: label key via t()
  pending: { color: colors.textMuted, bg: colors.border, label: "بانتظار الفحص", Icon: ServerCog }, // i18n-data: label key via t()
};
const CHECK_LABELS = {
  mongo: "MongoDB", redis: "Redis", api_health: "API", robots: "robots.txt", sitemap: "sitemap.xml", listing_schema: "Schema الإعلان",
};

function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}

function safeT(useI18nFn) {
  let i18n = null;
  try { i18n = useI18nFn(); } catch (_) { i18n = null; }
  const tRaw = field(i18n, "t");
  return (key) => {
    try {
      const value = typeof tRaw === "function" ? tRaw(key) : null;
      return typeof value === "string" && value ? value.slice(0, 500) : key;
    } catch (_) { return key; }
  };
}

function latinNumber(value) {
  let num;
  try { num = Number(value || 0); } catch (_) { num = 0; }
  if (!Number.isFinite(num)) num = 0;
  return num.toLocaleString("en-US");
}

function errorTextOf(err, fallback) {
  const detail = field(field(field(err, "response"), "data"), "detail");
  return typeof detail === "string" && detail.trim()
    ? detail.trim().slice(0, 500) : fallback;
}

function objectRowsOf(value, cap) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (let i = 0; i < value.length && out.length < cap; i += 1) {
    const row = field(value, i);
    if (row && typeof row === "object" && !Array.isArray(row)) out.push(row);
  }
  return out;
}

function formatWhen(value, fallback) {
  if (!value || (typeof value !== "string" && typeof value !== "number")) return fallback;
  try {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return fallback;
    return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short", calendar: "gregory", numberingSystem: "latn" }).format(date);
  } catch (_) { return fallback; }
}

function StatusPill({ status }) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const t = safeT(useI18n);
  const current = STATUS[status] || STATUS.pending;
  const Icon = current.Icon;
  return <View style={[styles.pill, { backgroundColor: current.bg }]}><Icon size={16} color={current.color} /><Text style={[styles.pillText, { color: current.color }]}>{t(current.label)}</Text></View>;
}

export default function AdminMonitoringPanel() { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  let i18n = null;
  try { i18n = useI18n(); } catch (_) { i18n = null; }
  const tRaw = field(i18n, "t");
  const t = useCallback((key) => {
    try {
      const value = typeof tRaw === "function" ? tRaw(key) : null;
      return typeof value === "string" && value ? value.slice(0, 500) : key;
    } catch (_) { return key; }
  }, [tRaw]);
  const [data, setData] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [running, setRunning] = useState(false);
  const [alertSending, setAlertSending] = useState(false);
  const [alertResult, setAlertResult] = useState("");
  const [error, setError] = useState("");
  const aliveRef = useRef(true);
  const loadSeqRef = useRef(0);
  const runRef = useRef(false);
  const alertRef = useRef(false);

  const load = useCallback(async ({ silent = false } = {}) => {
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    const current = () => aliveRef.current && loadSeqRef.current === seq;
    if (!silent) setRefreshing(true);
    setError("");
    try {
      const response = await api.get("/admin/monitoring");
      if (!current()) return;
      const next = field(response, "data");
      setData({ ...EMPTY, ...(next && typeof next === "object" && !Array.isArray(next) ? next : {}) });
    } catch (err) {
      if (current()) setError(errorTextOf(err, t("تعذر تحميل حالة المراقبة")));
    } finally {
      if (current()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [t]);

  useEffect(() => {
    aliveRef.current = true;
    load();
    // Backgrounded app never polls; returning refreshes immediately.
    const tick = () => { if (AppState.currentState === "active") load({ silent: true }); };
    const interval = setInterval(tick, 60000);
    const subState = AppState.addEventListener("change", (state) => { if (state === "active") tick(); });
    return () => {
      aliveRef.current = false;
      loadSeqRef.current += 1;
      clearInterval(interval);
      subState.remove();
    };
  }, [load]);

  const runNow = useCallback(() => {
    if (runRef.current) return; // double-tap: no stacked alerts/runs
    runRef.current = true;
    const release = () => { runRef.current = false; };
    try {
      showFeedback(t("تشغيل فحص المراقبة"), t("سيجري فحص API والفهرسة وSchema دون تعديل الإعلانات أو إرسال تنبيه بريد يدوي."), [
        { text: t("إلغاء"), style: "cancel", onPress: release },
        { text: t("فحص الآن"), onPress: async () => {
          if (aliveRef.current) { setRunning(true); setError(""); }
          try {
            const response = await api.post("/admin/monitoring/run");
            const result = field(response, "data");
            if (aliveRef.current && result && typeof result === "object" && !Array.isArray(result)) {
              setData(previous => ({ ...previous, latest: result, history: [result, ...objectRowsOf(previous.history, 29)] }));
            }
            await load({ silent: true });
          } catch (err) {
            if (aliveRef.current) setError(errorTextOf(err, t("تعذر تنفيذ الفحص")));
          } finally {
            release();
            if (aliveRef.current) setRunning(false);
          }
        } },
      ], { onDismiss: release });
    } catch (_) { release(); }
  }, [load, t]);

  // Delivery proof parity with web: POST the real admin test-alert
  // endpoint; result is status/booleans only, never the address/key.
  const sendTestAlert = useCallback(async () => {
    if (alertRef.current) return;
    alertRef.current = true;
    if (aliveRef.current) { setAlertSending(true); setAlertResult(""); }
    try {
      const response = await api.post("/admin/ops/monitoring-test-alert");
      const status = field(field(response, "data"), "status");
      if (aliveRef.current) setAlertResult(status === "sent" ? t("تم الإرسال") : status === "not_configured" ? t("غير مهيأ") : t("تعذر الإرسال"));
    } catch (err) {
      if (aliveRef.current) setAlertResult(errorTextOf(err, t("تعذر الإرسال")));
    } finally {
      alertRef.current = false;
      if (aliveRef.current) setAlertSending(false);
    }
  }, [t]);

  const latestRaw = field(data, "latest");
  const latest = latestRaw && typeof latestRaw === "object" && !Array.isArray(latestRaw) ? latestRaw : null;
  const latestStatus = typeof field(latest, "status") === "string" ? field(latest, "status") : "pending";
  const checkRows = objectRowsOf(field(latest, "checks"), 50);
  const historyRows = objectRowsOf(field(data, "history"), 10);
  const metrics = field(data, "metrics");
  const latency = field(metrics, "latency_ms");
  if (loading) return <View style={styles.loading}><ActivityIndicator color={palette.primary} /><Text style={styles.muted}>{t("جاري تحميل مراقبة المنصة...")}</Text></View>;

  return <View style={styles.root} testID="admin-monitoring-panel">
    <View style={[styles.header, shadowCard]}>
      <View style={styles.headerIcon}><ServerCog size={22} color={palette.onPrimary} /></View>
      <View style={styles.headerCopy}><Text style={styles.title}>{t("مراقبة المنصة والفهرسة")}</Text><Text style={styles.subtitle}>{t("API وMongo وRedis وrobots وsitemap وSchema الإعلان")}</Text></View>
      <StatusPill status={latestStatus} />
    </View>

    <View style={styles.actionRow}>
      <TouchableOpacity onPress={() => load()} style={styles.secondaryButton} disabled={refreshing || running} accessibilityRole="button" accessibilityState={{ disabled: refreshing || running, busy: refreshing }} accessibilityLabel={t("تحديث حالة المراقبة")}><RefreshCw size={18} color={palette.primary} /><Text style={styles.secondaryText}>{refreshing ? t("جاري التحديث...") : t("تحديث")}</Text></TouchableOpacity>
      <TouchableOpacity onPress={runNow} style={styles.primaryButton} disabled={running} accessibilityRole="button" accessibilityState={{ disabled: running, busy: running }} accessibilityLabel={t("فحص الآن")} testID="admin-monitoring-run"><ListChecks size={18} color={palette.onPrimary} /><Text style={styles.primaryText}>{running ? t("جاري الفحص...") : t("فحص الآن")}</Text></TouchableOpacity>
    </View>

    <View style={styles.metricsGrid}>
      <Metric label={t("فحوص فاشلة")} value={field(latest, "failed_count")} color={palette.danger} />
      <Metric label={t("تحذيرات")} value={field(latest, "warning_count")} color={palette.warning} />
      <Metric label={t("P95 API (ms)")} value={field(latency, "p95")} color={palette.primaryText} />
      <Metric label={t("أخطاء API")} value={field(metrics, "errors_total")} color={palette.primaryText} />
    </View>

    <View style={styles.metaRow}><Globe2 size={18} color={colorOf("textMuted", palette.textMuted)} /><Text style={styles.metaText}>{t("آخر فحص:")} {formatWhen(field(latest, "checked_at"), t("لم يُنفذ فحص بعد"))}</Text></View>
    <View style={styles.metaRow}><Mail size={18} color={colorOf("textMuted", palette.textMuted)} /><Text style={styles.metaText}>{field(data, "email_alerts_configured") === true ? t("تنبيه البريد مفعّل") : t("تنبيه البريد يحتاج إعداد Resend والبريد الإداري")}</Text></View>
    <View style={styles.actionRow}>
      <TouchableOpacity onPress={sendTestAlert} style={styles.secondaryButton} disabled={alertSending} accessibilityRole="button" accessibilityState={{ disabled: alertSending, busy: alertSending }} accessibilityLabel={t("إرسال") + " " + t("اختبار")} testID="admin-monitoring-test-alert"><Mail size={18} color={palette.primary} /><Text style={styles.secondaryText}>{alertSending ? t("جاري الإرسال...") : t("إرسال") + " " + t("اختبار")}</Text></TouchableOpacity>
    </View>
    {alertResult ? <Text style={styles.metaText} testID="admin-monitoring-test-alert-result">{alertResult}</Text> : null}
    {error ? <Text style={styles.error}>{error}</Text> : null}

    <Text style={styles.sectionTitle}>{t("فحوص الحالة")}</Text>
    <View style={styles.checks}>{checkRows.map((check, index) => <CheckCard key={typeof field(check, "name") === "string" ? field(check, "name") : index} check={check} t={t} />)}{!checkRows.length ? <Text style={styles.empty}>{t("لا توجد نتيجة فحص بعد")}</Text> : null}</View>

    <Text style={styles.sectionTitle}>{t("آخر حالات المراقبة")}</Text>
    <View style={[styles.history, shadowCard]}>{historyRows.map((row, index) => <View key={field(row, "id") ?? field(row, "checked_at") ?? index} style={styles.historyRow}><Text style={styles.historyWhen}>{formatWhen(field(row, "checked_at"), "—")}</Text><StatusPill status={field(row, "status")} /><Text style={styles.historyCounts}>{latinNumber(field(row, "failed_count"))} / {latinNumber(field(row, "warning_count"))}</Text></View>)}{!historyRows.length ? <Text style={styles.empty}>{t("لا توجد نتائج بعد")}</Text> : null}</View>
  </View>;
}

function Metric({ label, value, color }) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  return <View style={[styles.metric, shadowCard]}><Text style={[styles.metricValue, { color }]}>{latinNumber(value)}</Text><Text style={styles.metricLabel}>{label}</Text></View>;
}

function CheckCard({ check, t }) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const name = typeof field(check, "name") === "string" ? field(check, "name") : "";
  const detail = typeof field(check, "detail") === "string" && field(check, "detail") ? field(check, "detail").slice(0, 500) : "—";
  const statusCode = field(check, "status_code");
  const latencyMs = field(check, "latency_ms");
  const state = field(check, "ok") !== true ? STATUS.down : field(check, "warning") ? STATUS.degraded : STATUS.healthy;
  const Icon = name === "mongo" || name === "redis" ? Database : name === "api_health" ? ServerCog : Globe2;
  const response = [typeof statusCode === "string" || typeof statusCode === "number" ? statusCode : "—", latencyMs == null ? null : `${latinNumber(latencyMs)} ms`].filter(Boolean).join(" · ");
  return <View style={[styles.check, { borderColor: state.color + "55", backgroundColor: state.bg + "66" }]}><View style={styles.checkTop}><View style={[styles.checkIcon, { backgroundColor: state.color + "20" }]}><Icon size={18} color={state.color} /></View><View style={styles.checkCopy}><Text style={styles.checkName}>{name ? t(CHECK_LABELS[name] || name) : t("فحوص الحالة")}</Text><Text style={styles.checkDetail}>{detail}</Text></View><Text style={styles.checkResponse}>{response}</Text></View></View>;
}

const colorOf = (key, fallback) =>
  typeof colors?.[key] === "string" && colors[key] ? colors[key] : fallback;
const shadowCard = shadow?.card && (typeof shadow.card === "object" || typeof shadow.card === "number")
  ? shadow.card : undefined;

const makeStyles_styles = (palette) => StyleSheet.create({
  root: { marginTop: 16 }, loading: { alignItems: "center", padding: 24, gap: 10 }, muted: { color: colorOf("textMuted", palette.textMuted), fontSize: 12 },
  header: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 18, padding: 13, borderWidth: 1, borderColor: colorOf("border", palette.border), backgroundColor: colorOf("surface", palette.surface) }, headerIcon: { width: 40, height: 40, borderRadius: 14, backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" }, headerCopy: { flex: 1 }, title: { color: colorOf("text", palette.brandBlack), fontSize: 16, fontWeight: "700", textAlign: "auto" }, subtitle: { color: colorOf("textMuted", palette.textMuted), fontSize: 12, marginTop: 2, textAlign: "auto" },
  pill: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 5 }, pillText: { fontSize: 12, fontWeight: "700" }, actionRow: { flexDirection: "row", gap: 8, marginTop: 10 }, primaryButton: { flex: 1, minHeight: 48, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 6, backgroundColor: palette.primary, borderRadius: 12 }, primaryText: { color: palette.onPrimary, fontWeight: "700", fontSize: 12 }, secondaryButton: { flex: 1, minHeight: 48, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 6, borderRadius: 12, borderWidth: 1, borderColor: colorOf("border", palette.border), backgroundColor: colorOf("surface", palette.surface) }, secondaryText: { color: palette.primaryText, fontWeight: "700", fontSize: 12 },
  metricsGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }, metric: { width: "48.8%", borderRadius: 14, padding: 11, backgroundColor: colorOf("surface", palette.surface), borderWidth: 1, borderColor: colorOf("border", palette.border) }, metricValue: { fontSize: 18, fontWeight: "900" }, metricLabel: { marginTop: 2, color: colorOf("textMuted", palette.textMuted), fontSize: 12 }, metaRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 }, metaText: { flex: 1, color: colorOf("textMuted", palette.textMuted), fontSize: 12, textAlign: "auto" }, error: { color: palette.danger, backgroundColor: palette.dangerBg, padding: 10, borderRadius: 10, marginTop: 10, fontSize: 12, textAlign: "auto" },
  sectionTitle: { marginTop: 16, marginBottom: 8, color: colorOf("text", palette.brandBlack), fontSize: 14, fontWeight: "700", textAlign: "auto" }, checks: { gap: 8 }, check: { borderWidth: 1, borderRadius: 14, padding: 10 }, checkTop: { flexDirection: "row", alignItems: "center", gap: 8 }, checkIcon: { width: 30, height: 30, borderRadius: 10, alignItems: "center", justifyContent: "center" }, checkCopy: { flex: 1 }, checkName: { color: colorOf("text", palette.brandBlack), fontSize: 12, fontWeight: "700", textAlign: "auto" }, checkDetail: { color: colorOf("textMuted", palette.textMuted), fontSize: 12, marginTop: 2, textAlign: "auto" }, checkResponse: { color: colorOf("textMuted", palette.textMuted), fontSize: 12, fontVariant: ["tabular-nums"] },
  history: { borderRadius: 14, borderWidth: 1, borderColor: colorOf("border", palette.border), backgroundColor: colorOf("surface", palette.surface), paddingHorizontal: 11 }, historyRow: { minHeight: 46, flexDirection: "row", alignItems: "center", gap: 8, borderBottomWidth: 1, borderBottomColor: colorOf("border", palette.border) }, historyWhen: { flex: 1, color: colorOf("textMuted", palette.textMuted), fontSize: 12, fontVariant: ["tabular-nums"] }, historyCounts: { color: colorOf("textMuted", palette.textMuted), fontSize: 12, fontVariant: ["tabular-nums"] }, empty: { color: colorOf("textMuted", palette.textMuted), textAlign: "center", fontSize: 12, padding: 16 },
});
