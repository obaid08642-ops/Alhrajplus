import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { ShieldAlert } from "lucide-react-native";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

// Task B: canonical safety warning (detail / chat / posting).
// Mirrors backend/safety_copy.py NOTICE.
export const SAFETY_NOTICE_AR =
  "تنبيه سلامة: لا تحوّل عربوناً أو أي مبلغ لشخص لا تعرفه أبداً، وادفع فقط عند المقابلة في مكان عام بعد معاينة السلعة. المنصة وسيط لربط الطرفين فقط، وليست طرفاً في البيع ولا تستلم أو تحتفظ بأموال الصفقات ولا تتحمّل مسؤولية الصفقات بين المستخدمين."; // i18n-data: t()/tr() key or canonical copy

export function safetyTestIdOf(v) {
  return typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v.trim()) ? v.trim() : "safety-notice";
}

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
export default function SafetyNoticeMobile(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  // A throwing testID getter, a missing/throwing i18n context, or
  // rendering outside a NavigationContainer (useNavigation throws)
  // must never take the canonical safety warning itself down: the
  // notice still renders with the source Arabic copy and the centre
  // link simply becomes a no-op without navigation.
  const testID = safetyTestIdOf(field(props, "testID"));
  const t = safeT(useI18n, 2000);
  let nav = null;
  try { nav = useNavigation(); } catch (_) { nav = null; }
  const openSafety = () => {
    try {
      const navigate = field(nav, "navigate");
      if (typeof navigate !== "function") return;
      const r = navigate.call(nav, "StaticPage", { slug: "safety" });
      if (r && typeof r.catch === "function") r.catch(() => {});
    } catch (_) {}
  };
  return (
    <View style={styles.box} testID={testID}>
      <ShieldAlert size={16} color={palette.warning} />
      <View style={{ flex: 1 }}>
        <Text style={styles.text}>{t(SAFETY_NOTICE_AR)}</Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={t("مركز السلامة")}
          accessibilityState={{ disabled: typeof field(nav, "navigate") !== "function" }}
          disabled={typeof field(nav, "navigate") !== "function"}
          hitSlop={8}
          onPress={openSafety}
          testID={`${testID}-centre-link`}>
          <Text style={styles.link}>{t("مركز السلامة")}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const makeStyles_styles = (palette) => StyleSheet.create({
  box: {
    flexDirection: "row", gap: 8, marginHorizontal: 12, marginTop: 10,
    padding: 12, borderRadius: 16, borderWidth: 1,
    borderColor: palette.primaryTintBg,
    backgroundColor: palette.warningBg,
  },
  text: { fontSize: 11, color: palette.textMuted, lineHeight: 16, textAlign: "right" },
  link: { color: palette.warning, fontSize: 11, fontWeight: "800", textDecorationLine: "underline", marginTop: 4, textAlign: "right" },
});
