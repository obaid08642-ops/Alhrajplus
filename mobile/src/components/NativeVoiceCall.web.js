import { Modal, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useI18n } from "../I18nContext";

// Mobile web export is a development-preview target; the production website
// owns browser calling separately. Keep this fallback free of embedded browser
// and native modules so the mobile application has a single native call path.
function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}
function safeT(useI18nFn, cap) {
    // A missing/throwing i18n context (provider not yet mounted,
    // malformed value) degrades to the source Arabic label, never a
    // crash of the host screen. t throwing / returning a non-string
    // or a huge value likewise falls back instead of handing <Text>
    // an object child or an unbounded string.
    let i18n = null;
    try { i18n = useI18nFn(); } catch (_) { i18n = null; }
    const tRaw = field(i18n, "t");
    return (key) => {
        try {
            const value = typeof tRaw === "function" ? tRaw(key) : null;
            return typeof value === "string" && value ? value.slice(0, cap) : key;
        } catch (_) {
            return key;
        }
    };
}
export default function NativeVoiceCallWeb(props = {}) {
  const t = safeT(useI18n, 500);
  // Throwing prop getters / omitted or null props are a malformed
  // payload (hidden modal, default title), not a crash. A non-string
  // name (object child) or huge name must not crash/flood the title,
  // and a non-function or throwing onClose must not crash the press.
  const visible = Boolean(field(props, "visible"));
  const rawName = field(props, "name");
  const name = typeof rawName === "string" && rawName ? rawName.slice(0, 200)
    : typeof rawName === "number" && Number.isFinite(rawName) ? String(rawName)
    : "Haraj Plus";
  const onClose = field(props, "onClose");
  const close = () => {
    try {
      if (typeof onClose === "function") onClose({ signalAlreadySent: false });
    } catch (_) {}
  };
  return <Modal visible={visible} animationType="slide" onRequestClose={close}>
    <View style={styles.page}>
      <Text style={styles.title}>{name}</Text>
      <Text style={styles.text}>{t("المكالمات الصوتية متاحة في تطبيق الجوال الأصلي.")}</Text>
      <TouchableOpacity style={styles.button} onPress={close} accessibilityRole="button">
        <Text style={styles.buttonText}>{t("إغلاق")}</Text>
      </TouchableOpacity>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", padding: 28, backgroundColor: "#07152F" },
  title: { color: "#FFFFFF", fontSize: 24, fontWeight: "800", textAlign: "center" },
  text: { color: "#C9D7E8", marginTop: 12, textAlign: "center" },
  button: { marginTop: 28, paddingHorizontal: 24, paddingVertical: 14, borderRadius: 16, backgroundColor: "#EB4B51" },
  buttonText: { color: "#FFFFFF", fontWeight: "700" },
});
