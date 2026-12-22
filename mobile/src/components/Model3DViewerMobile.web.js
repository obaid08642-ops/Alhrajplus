import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { X } from "lucide-react-native";
import { useI18n, tr as globalTr } from "../I18nContext";


export function modelTextOf(t, key) {
  if (typeof t !== "function") return key;
  try { const v = t(key); return typeof v === "string" && v ? v : key; } catch (_) { return key; }
}
export function tr(key) {
  return modelTextOf(globalTr, key);
}
export function modelCloseOf(onClose) {
  return typeof onClose === "function" ? onClose : undefined;
}

export default function Model3DViewerMobileWeb(props) {
  const { onClose } = props && typeof props === "object" ? props : {};
  const i18n = useI18n();
  const t = i18n && typeof i18n === "object" ? i18n.t : null;
  const tr = (key) => modelTextOf(t, key);
  return <View style={styles.root}>
    <Text style={styles.title}>{tr("نموذج ثلاثي الأبعاد")}</Text>
    <Text style={styles.text}>{tr("عرض النموذج ثلاثي الأبعاد متاح في تطبيق الجوال الأصلي.")}</Text>
    <TouchableOpacity onPress={modelCloseOf(onClose)} style={styles.close} accessibilityRole="button" accessibilityLabel={tr("إغلاق")}><X size={20} color="#FFFFFF" /></TouchableOpacity>
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#111827", alignItems: "center", justifyContent: "center", padding: 28 },
  title: { color: "#FFFFFF", fontSize: 20, fontWeight: "800" },
  text: { color: "#CBD5E1", marginTop: 10, textAlign: "center" },
  close: { position: "absolute", top: 48, right: 18, width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(0,0,0,.65)", alignItems: "center", justifyContent: "center" },
});
