import { useMemo, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { Flag, ShieldAlert, X } from "lucide-react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { parseChatBlockedError, chatAppealPayload } from "../reportReasons";
import { useThemeMode } from "../ThemeContext";
import ReportDialogMobile from "./ReportDialogMobile";

// Slice B (competitor gap batch 1): chat scam-warning banner —
// mobile mirror of web ChatSafetyBanner.js. Server flags risky
// incoming messages (safety_warnings) without blocking them; this
// banner surfaces the flags with a report button + safety centre.

const WARNING_LABELS = {
  payment_link: (t) => t("رابط دفع أو توصيل مشبوه"),
  qr_code: (t) => t("طلب مسح رمز QR"),
  otp_code: (t) => t("طلب رمز تحقق أو كود"),
  advance_payment: (t) => t("طلب عربون أو تحويل مقدم"),
  off_platform_early: (t) => t("طلب الانتقال خارج المنصة مبكراً"),
};

const ownKey = (o, k) => typeof k === "string"
  && Object.prototype.hasOwnProperty.call(o, k);
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
// Throwing getters / null or throwing contexts must never crash the
// safety banner: reads degrade, alerts/navigation are best-effort.
const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const safeTOf = (ctx) => {
  const raw = safeGet(ctx, "t");
  return (key) => {
    try {
      const v = typeof raw === "function" ? raw(key) : null;
      return typeof v === "string" && v.trim() ? v.slice(0, 500) : String(key).slice(0, 500);
    } catch { return String(key).slice(0, 500); }
  };
};
const useI18nOf = () => { try { const c = useI18n(); return isRecord(c) ? c : {}; } catch { return {}; } };
const navOf = () => {
  let raw = null;
  try { raw = useNavigation(); } catch { raw = null; }
  return { navigate: (...a) => {
    try { const fn = safeGet(raw, "navigate"); if (typeof fn === "function") fn.apply(raw, a); }
    catch { /* best-effort */ }
  } };
};
const alertOf = (msg) => {
  try {
    const r = showFeedback(msg);
    if (r && typeof r.catch === "function") r.catch(() => {});
  } catch { /* best-effort */ }
};
const safeCall = (fn) => { try { fn(); } catch { /* best-effort */ } };

export function plainMessageIdOf(v) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  return typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v) ? v : null;
}

export function safetyWarningCodes(message) {
  if (!isRecord(message) || safeGet(message, "deleted") === true) return [];
  const rawCodes = safeGet(message, "safety_warning_codes");
  const rawWarnings = safeGet(message, "safety_warnings");
  const codes = Array.isArray(rawCodes)
    ? rawCodes.slice(0, 1000)
    : (Array.isArray(rawWarnings)
      ? rawWarnings.slice(0, 1000).map((w) => (isRecord(w) ? safeGet(w, "code") : null))
      : []);
  return [...new Set(codes.filter((c) => ownKey(WARNING_LABELS, c)))];
}

export function flaggedSafetyOf(messages, currentUserId) {
  if (!Array.isArray(messages)) return null;
  const cur = plainMessageIdOf(currentUserId);
  const incoming = [];
  // Latest flagged message is what matters: scan the recent tail only.
  for (const m of messages.slice(-1000)) {
    try {
      if (isRecord(m) && plainMessageIdOf(safeGet(m, "id"))
        && !(cur && plainMessageIdOf(safeGet(m, "sender_id")) === cur)
        && safetyWarningCodes(m).length > 0) incoming.push(m);
    } catch { /* skip malformed row */ }
  }
  if (!incoming.length) return null;
  const latest = incoming[incoming.length - 1];
  const codes = [...new Set(incoming.flatMap((m) => safetyWarningCodes(m)))];
  return { latest, latestId: plainMessageIdOf(safeGet(latest, "id")), codes };
}

// S32a always-on proactive note; flagged banner below fires only
// after a risky message. Same copy as phone-reveal warning.
export function ChatSafetyNoteMobile() { const { palette } = useThemeMode();
  const t = safeTOf(useI18nOf());
  return (
    <View testID="chat-payment-safety-note" style={{ marginHorizontal: 12, marginTop: 8, borderWidth: 1, borderColor: palette.warning, backgroundColor: palette.primaryTintBg, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 }}>
      <Text style={{ color: palette.warning, fontSize: 12, lineHeight: 16, fontWeight: "700", textAlign: "right" }}>{t("تنبيه أمان: شاري بيع مباشر فقط — لا تدفع عربونًا ولا تفتح روابط دفع أو أكواد QR يرسلها البائع، وقابل البائع وافحص السلعة قبل أي دفع.")}</Text>
    </View>
  );
}

export default function ChatSafetyBannerMobile(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const messages = safeGet(props, "messages");
  const currentUserId = safeGet(props, "currentUserId");
  const t = safeTOf(useI18nOf());
  const nav = navOf();
  const [dismissedFor, setDismissedFor] = useState(null);
  const [reportedFor, setReportedFor] = useState(null);
  const [reportDialogOpen, setReportDialogOpen] = useState(false);

  const flagged = useMemo(
    () => flaggedSafetyOf(messages, currentUserId),
    [messages, currentUserId]);

  if (!flagged || dismissedFor === flagged.latestId) return null;

  // U-017: confirm dialog first; cancelling sends zero requests.
  const submitReport = async (reason, details) => {
    await api.post(`/chat/messages/${flagged.latestId}/report`, {
      reason,
      details: [details, `safety_warning:${flagged.codes.join(",")}`]
        .filter(Boolean).join(" ").slice(0, 1000),
    });
    setReportedFor(flagged.latestId);
    alertOf(t("تم استلام بلاغك"));
  };

  return (
    <View style={styles.banner} testID="chat-safety-banner">
      <ShieldAlert size={22} color={palette.warning} />
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>
          {t("تحذير سلامة: قد تكون هذه المحادثة محاولة احتيال")}
        </Text>
        <Text style={styles.body}>
          {t("لا ترسل مالاً أو رمز تحقق، ولا تفتح روابط دفع أو توصيل خارج المنصة.")}
        </Text>
        <View style={styles.chips}>
          {flagged.codes.map((code) => (
            <Text key={code} style={styles.chip}
              testID={`chat-safety-flag-${code}`}>
              {WARNING_LABELS[code](t)}
            </Text>
          ))}
        </View>
        <View style={styles.actions}>
          <TouchableOpacity onPress={() => setReportDialogOpen(true)} disabled={reportedFor === flagged.latestId}
            style={[styles.reportBtn, reportedFor === flagged.latestId && { opacity: 0.5 }]}
            accessibilityRole="button" accessibilityLabel={t("إبلاغ عن الرسالة")}
            accessibilityState={{ disabled: reportedFor === flagged.latestId }}
            testID="chat-safety-report-btn">
            <Flag size={16} color={palette.onMedia} />
            <Text style={styles.reportText}>{t("إبلاغ عن الرسالة")}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => nav.navigate("StaticPage", { slug: "safety" })}
            accessibilityRole="button" accessibilityLabel={t("اقرأ إرشادات السلامة")}
            testID="chat-safety-centre-link">
            <Text style={styles.link}>{t("اقرأ إرشادات السلامة")}</Text>
          </TouchableOpacity>
        </View>
      </View>
      <ReportDialogMobile visible={reportDialogOpen}
        title={t("إبلاغ عن الرسالة")} initialReason="scam"
        contextPreview={typeof safeGet(flagged.latest, "text") === "string"
          ? safeGet(flagged.latest, "text")
          : (typeof safeGet(flagged.latest, "body") === "string"
            ? safeGet(flagged.latest, "body") : "")}
        onClose={() => setReportDialogOpen(false)}
        onSubmit={submitReport} />
      <TouchableOpacity onPress={() => setDismissedFor(flagged.latestId)}
        accessibilityRole="button"
        accessibilityLabel={t("إخفاء التحذير")}
        testID="chat-safety-dismiss-btn" hitSlop={8}>
        <X size={18} color={palette.textMuted} />
      </TouchableOpacity>
    </View>
  );
}

const makeStyles_styles = (palette) => StyleSheet.create({
  banner: {
    flexDirection: "row",
    gap: 8,
    marginHorizontal: 12,
    marginTop: 10,
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.primaryTintBg,
    backgroundColor: palette.warningBg,
  },
  title: { fontSize: 14, fontWeight: "700", color: palette.warning, textAlign: "right" },
  body: { fontSize: 12, color: palette.textMuted, marginTop: 2, textAlign: "right" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 },
  chip: {
    fontSize: 12, fontWeight: "700", color: palette.warning,
    backgroundColor: palette.warningBg,
    borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2,
    overflow: "hidden",
  },
  actions: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: 10 },
  reportBtn: { minHeight: 44, justifyContent: "center",
    flexDirection: "row", alignItems: "center", gap: 6,
    backgroundColor: palette.danger, borderRadius: 999,
    paddingHorizontal: 12, paddingVertical: 6,
  },
  reportText: { color: palette.onMedia, fontSize: 12, fontWeight: "700" },
  link: { color: palette.warning, fontSize: 12, fontWeight: "700", textDecorationLine: "underline" },
});

// Task B: hard-block verdict + appeal-safe notice (mobile mirror).
export function parseChatBlocked(error) {
  // Flat production body {detail, code, blocked_codes} and the
  // legacy nested {detail:{code,blocked_codes}} both parse.
  return parseChatBlockedError(error);
}

export function blockedCodesOf(blocked) {
  const raw = isRecord(blocked) ? safeGet(blocked, "blocked_codes") : null;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.slice(0, 1000).filter(
    (c) => typeof c === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(c)))];
}

export function appealPayloadOf(draftText, receiverId, blocked) {
  return chatAppealPayload(blocked, draftText, plainMessageIdOf(receiverId));
}

const BLOCK_LABELS = {
  external_link: (t) => t("رابط خارجي"),
  phone_number: (t) => t("رقم هاتف"),
  otp_code: (t) => t("رمز تحقق"),
};

export function ChatBlockedNoticeMobile(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const blocked = safeGet(props, "blocked");
  const draftText = safeGet(props, "draftText");
  const receiverId = safeGet(props, "receiverId");
  const onDismiss = safeGet(props, "onDismiss");
  const t = safeTOf(useI18nOf());
  const nav = navOf();
  const [appealState, setAppealState] = useState(null);
  if (!blocked) return null;
  const appeal = async () => {
    if (appealState === "busy" || appealState === "sent") return;
    setAppealState("busy");
    try {
      await api.post("/chat/safety/appeal", appealPayloadOf(draftText, receiverId, blocked));
      setAppealState("sent");
      alertOf(t("تم إرسال طلب المراجعة — لم تُرسل الرسالة"));
    } catch (_) {
      setAppealState("error");
      alertOf(t("تعذر إرسال طلب المراجعة"));
    }
  };
  return (
    <View style={[styles.banner, { borderColor: palette.dangerBg, backgroundColor: palette.dangerBg }]}
      testID="chat-blocked-notice">
      <ShieldAlert size={22} color={palette.danger} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.title, { color: palette.danger }]}>
          {t("لم تُرسل الرسالة: محتوى محظور في المحادثة")}
        </Text>
        <Text style={styles.body}>
          {typeof safeGet(blocked, "reason_ar") === "string" && safeGet(blocked, "reason_ar")
            ? String(safeGet(blocked, "reason_ar")).slice(0, 500)
            : t("عدّل الرسالة في خانة الكتابة دون المحتوى المحظور ثم أعد الإرسال.")}
        </Text>
        {appealState === "sent" ? (
          <Text style={[styles.body, { color: palette.success, fontWeight: "800" }]}
            accessibilityRole="text" testID="chat-blocked-appeal-result">
            {t("تم إرسال طلب المراجعة — لم تُرسل الرسالة")}
          </Text>
        ) : null}
        {appealState === "error" ? (
          <Text style={[styles.body, { color: palette.danger, fontWeight: "800" }]}
            accessibilityRole="alert" testID="chat-blocked-appeal-error">
            {t("تعذر إرسال طلب المراجعة")}
          </Text>
        ) : null}
        <View style={styles.chips}>
          {blockedCodesOf(blocked).map((code) => (
            <Text key={code} style={styles.chip} testID={`chat-blocked-code-${code}`}>
              {ownKey(BLOCK_LABELS, code) ? BLOCK_LABELS[code](t) : t("محتوى محظور")}
            </Text>
          ))}
        </View>
        <View style={styles.actions}>
          <TouchableOpacity onPress={appeal}
            disabled={appealState === "busy" || appealState === "sent"}
            style={[styles.reportBtn, (appealState === "busy" || appealState === "sent") && { opacity: 0.5 }]}
            accessibilityRole="button"
            accessibilityLabel={appealState === "sent" ? t("تم إرسال طلب المراجعة") : t("أعتقد أن الحظر خطأ — طلب مراجعة")}
            accessibilityState={{ disabled: appealState === "busy" || appealState === "sent" }}
            testID="chat-blocked-appeal-btn">
            <Text style={styles.reportText}>
              {appealState === "sent" ? t("تم إرسال طلب المراجعة") : t("أعتقد أن الحظر خطأ — طلب مراجعة")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => nav.navigate("StaticPage", { slug: "safety" })}
            accessibilityRole="button" accessibilityLabel={t("اقرأ إرشادات السلامة")}
            testID="chat-blocked-centre-link">
            <Text style={styles.link}>{t("اقرأ إرشادات السلامة")}</Text>
          </TouchableOpacity>
        </View>
      </View>
      <TouchableOpacity onPress={() => safeCall(() => { if (typeof onDismiss === "function") onDismiss(); })}
        accessibilityRole="button"
        accessibilityLabel={t("إخفاء التحذير")}
        testID="chat-blocked-dismiss-btn" hitSlop={8}>
        <X size={18} color={palette.textMuted} />
      </TouchableOpacity>
    </View>
  );
}
