import { useMemo, useState } from "react";
import { Alert, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { Flag, ShieldAlert, X } from "lucide-react-native";
import api from "../api";
import { useI18n } from "../I18nContext";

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

export function safetyWarningCodes(message) {
  if (!message || message.deleted) return [];
  const codes = Array.isArray(message.safety_warning_codes)
    ? message.safety_warning_codes
    : (Array.isArray(message.safety_warnings)
      ? message.safety_warnings.map((w) => w?.code)
      : []);
  return codes.filter((c) => WARNING_LABELS[c]);
}

export default function ChatSafetyBannerMobile({ messages, currentUserId }) {
  const { t } = useI18n();
  const nav = useNavigation();
  const [dismissedFor, setDismissedFor] = useState(null);
  const [reportedFor, setReportedFor] = useState(null);
  const [busy, setBusy] = useState(false);

  const flagged = useMemo(() => {
    const incoming = (messages || []).filter(
      (m) => m && m.sender_id !== currentUserId
        && safetyWarningCodes(m).length > 0);
    if (!incoming.length) return null;
    const codes = [...new Set(
      incoming.flatMap((m) => safetyWarningCodes(m)))];
    return { latest: incoming[incoming.length - 1], codes };
  }, [messages, currentUserId]);

  if (!flagged || dismissedFor === flagged.latest.id) return null;

  const report = async () => {
    if (busy || reportedFor === flagged.latest.id) return;
    setBusy(true);
    try {
      await api.post(`/chat/messages/${flagged.latest.id}/report`, {
        reason: `scam_safety_warning:${flagged.codes.join(",")}`,
      });
      setReportedFor(flagged.latest.id);
      Alert.alert(t("تم استلام بلاغك"));
    } catch (_) {
      Alert.alert(t("تعذر إرسال البلاغ"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.banner} testID="chat-safety-banner">
      <ShieldAlert size={20} color="#D97706" />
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
          <TouchableOpacity onPress={report} disabled={busy || reportedFor === flagged.latest.id}
            style={[styles.reportBtn, (busy || reportedFor === flagged.latest.id) && { opacity: 0.5 }]}
            testID="chat-safety-report-btn">
            <Flag size={14} color="#fff" />
            <Text style={styles.reportText}>{t("إبلاغ عن الرسالة")}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => nav.navigate("StaticPage", { slug: "safety" })}
            testID="chat-safety-centre-link">
            <Text style={styles.link}>{t("اقرأ إرشادات السلامة")}</Text>
          </TouchableOpacity>
        </View>
      </View>
      <TouchableOpacity onPress={() => setDismissedFor(flagged.latest.id)}
        accessibilityLabel={t("إخفاء التحذير")}
        testID="chat-safety-dismiss-btn" hitSlop={8}>
        <X size={16} color="#78716C" />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    gap: 8,
    marginHorizontal: 12,
    marginTop: 10,
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(217,119,6,0.45)",
    backgroundColor: "rgba(245,158,11,0.12)",
  },
  title: { fontSize: 14, fontWeight: "800", color: "#92400E", textAlign: "right" },
  body: { fontSize: 12, color: "#57534E", marginTop: 2, textAlign: "right" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 },
  chip: {
    fontSize: 11, fontWeight: "700", color: "#92400E",
    backgroundColor: "rgba(245,158,11,0.18)",
    borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2,
    overflow: "hidden",
  },
  actions: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: 10 },
  reportBtn: {
    flexDirection: "row", alignItems: "center", gap: 6,
    backgroundColor: "#DC2626", borderRadius: 999,
    paddingHorizontal: 12, paddingVertical: 6,
  },
  reportText: { color: "#fff", fontSize: 12, fontWeight: "800" },
  link: { color: "#B45309", fontSize: 12, fontWeight: "800", textDecorationLine: "underline" },
});

// Task B: hard-block verdict + appeal-safe notice (mobile mirror).
export function parseChatBlocked(error) {
  const detail = error?.response?.data?.detail;
  if (!detail || typeof detail !== "object"
      || detail.code !== "chat_message_blocked") return null;
  return detail;
}

const BLOCK_LABELS = {
  external_link: (t) => t("رابط خارجي"),
  phone_number: (t) => t("رقم هاتف"),
  otp_code: (t) => t("رمز تحقق"),
};

export function ChatBlockedNoticeMobile({ blocked, draftText, receiverId, onDismiss }) {
  const { t } = useI18n();
  const nav = useNavigation();
  const [appealState, setAppealState] = useState(null);
  if (!blocked) return null;
  const appeal = async () => {
    if (appealState === "busy" || appealState === "sent") return;
    setAppealState("busy");
    try {
      await api.post("/chat/safety/appeal", {
        text: draftText || "",
        receiver_id: receiverId || null,
      });
      setAppealState("sent");
      Alert.alert(t("تم إرسال طلب المراجعة — لم تُرسل الرسالة"));
    } catch (_) {
      setAppealState("error");
      Alert.alert(t("تعذر إرسال طلب المراجعة"));
    }
  };
  return (
    <View style={[styles.banner, { borderColor: "rgba(220,38,38,0.45)", backgroundColor: "rgba(220,38,38,0.10)" }]}
      testID="chat-blocked-notice">
      <ShieldAlert size={20} color="#DC2626" />
      <View style={{ flex: 1 }}>
        <Text style={[styles.title, { color: "#991B1B" }]}>
          {t("لم تُرسل الرسالة: محتوى محظور في المحادثة")}
        </Text>
        <Text style={styles.body}>
          {t("عدّل الرسالة في خانة الكتابة دون المحتوى المحظور ثم أعد الإرسال.")}
        </Text>
        <View style={styles.chips}>
          {(blocked.blocked_codes || []).map((code) => (
            <Text key={code} style={styles.chip} testID={`chat-blocked-code-${code}`}>
              {BLOCK_LABELS[code] ? BLOCK_LABELS[code](t) : code}
            </Text>
          ))}
        </View>
        <View style={styles.actions}>
          <TouchableOpacity onPress={appeal}
            disabled={appealState === "busy" || appealState === "sent"}
            style={[styles.reportBtn, (appealState === "busy" || appealState === "sent") && { opacity: 0.5 }]}
            testID="chat-blocked-appeal-btn">
            <Text style={styles.reportText}>
              {appealState === "sent" ? t("تم إرسال طلب المراجعة") : t("أعتقد أن الحظر خطأ — طلب مراجعة")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => nav.navigate("StaticPage", { slug: "safety" })}
            testID="chat-blocked-centre-link">
            <Text style={styles.link}>{t("اقرأ إرشادات السلامة")}</Text>
          </TouchableOpacity>
        </View>
      </View>
      <TouchableOpacity onPress={onDismiss}
        accessibilityLabel={t("إخفاء التحذير")}
        testID="chat-blocked-dismiss-btn" hitSlop={8}>
        <X size={16} color="#78716C" />
      </TouchableOpacity>
    </View>
  );
}
