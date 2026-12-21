import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { ShieldAlert } from "lucide-react-native";
import { useI18n } from "../I18nContext";

// Task B: canonical safety warning (detail / chat / posting).
// Mirrors backend/safety_copy.py NOTICE.
export const SAFETY_NOTICE_AR =
  "تنبيه سلامة: لا تحوّل عربوناً أو أي مبلغ لشخص لا تعرفه أبداً، وادفع فقط عند المقابلة في مكان عام بعد معاينة السلعة. المنصة وسيط لربط الطرفين فقط، وليست طرفاً في البيع ولا تستلم أو تحتفظ بأموال الصفقات ولا تتحمّل مسؤولية الصفقات بين المستخدمين."; // i18n-data: t()/tr() key or canonical copy

export function safetyTestIdOf(v) {
  return typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v.trim()) ? v.trim() : "safety-notice";
}

export default function SafetyNoticeMobile(props) {
  const testID = safetyTestIdOf(props?.testID);
  const { t } = useI18n();
  const nav = useNavigation();
  return (
    <View style={styles.box} testID={testID}>
      <ShieldAlert size={16} color="#D97706" />
      <View style={{ flex: 1 }}>
        <Text style={styles.text}>{t(SAFETY_NOTICE_AR)}</Text>
        <TouchableOpacity
          onPress={() => { try { const r = nav.navigate("StaticPage", { slug: "safety" }); if (r && typeof r.catch === "function") r.catch(() => {}); } catch (_) {} }}
          testID={`${testID}-centre-link`}>
          <Text style={styles.link}>{t("مركز السلامة")}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: "row", gap: 8, marginHorizontal: 12, marginTop: 10,
    padding: 12, borderRadius: 16, borderWidth: 1,
    borderColor: "rgba(217,119,6,0.45)",
    backgroundColor: "rgba(245,158,11,0.12)",
  },
  text: { fontSize: 11, color: "#57534E", lineHeight: 16, textAlign: "right" },
  link: { color: "#B45309", fontSize: 11, fontWeight: "800", textDecorationLine: "underline", marginTop: 4, textAlign: "right" },
});
