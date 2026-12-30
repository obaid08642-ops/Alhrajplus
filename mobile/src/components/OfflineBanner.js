import { useEffect, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity } from "react-native";
import { WifiOff, RefreshCw, AlertTriangle } from "lucide-react-native";
import { useI18n } from "../I18nContext";
import {
  subscribeSync, flushSyncNow, listDeadSyncTasks,
  retryDeadSyncTask, discardDeadSyncTask,
} from "../syncWiring";
import { useThemeMode } from "../ThemeContext";

// S21 global sync banner (mobile twin of web OfflineBanner):
// offline / weak / syncing / pending / dead-letter / storage-error
// from the sync coordinator, with retry/discard for dead letters.
const safeGet = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };
const CTRL_TEST = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069\uFEFF]/;

export default function OfflineBanner() { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  let rawT;
  try { rawT = safeGet(useI18n(), "t"); } catch (_) { rawT = undefined; }
  const t = (key) => {
    try {
      const value = typeof rawT === "function" ? rawT(key) : key;
      return typeof value === "string" && value && !CTRL_TEST.test(value.slice(0, 300)) ? value.slice(0, 300) : key;
    } catch (_) { return key; }
  };
  const [snap, setSnap] = useState(null);
  const [dead, setDead] = useState([]);
  useEffect(() => subscribeSync(setSnap), []);
  useEffect(() => {
    if (snap?.state === "dead_letter") {
      listDeadSyncTasks().then(setDead).catch(() => setDead([]));
    } else setDead([]);
  }, [snap?.state, snap?.dead]);

  if (!snap || snap.state === "online") return null;
  const n = snap.pending || 0;
  const labels = {
    offline: t("لا يوجد اتصال بالإنترنت — ستُستأنف المزامنة عند عودة الاتصال"),
    weak: t("اتصال ضعيف — فعّلنا توفير البيانات وتأجيل الرفع الثقيل"),
    syncing: t("جارٍ مزامنة {n} عنصر…").replace("{n}", String(n)),
    pending: t("بانتظار المزامنة: {n} عنصر").replace("{n}", String(n)),
    dead_letter: t("تعذّر إرسال {n} عنصر — راجعه وأعد المحاولة أو احذفه").replace("{n}", String(snap.dead || 0)),
    storage_error: t("مساحة التخزين ممتلئة — لم يُحفظ آخر عنصر على الجهاز"),
  };
  const label = labels[snap.state] || labels.offline;
  const Icon = snap.state === "dead_letter" || snap.state === "storage_error"
    ? AlertTriangle : snap.state === "syncing" ? RefreshCw : WifiOff;
  return (
    <View testID="offline-banner" accessibilityRole="alert" accessibilityLabel={label}
      accessibilityLiveRegion="polite" style={styles.bar}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Icon size={16} color={palette.onWarning} />
      </View>
      <Text style={styles.text}>{label}</Text>
      {(snap.state === "pending" || snap.state === "weak") && (
        <TouchableOpacity onPress={() => flushSyncNow().catch(() => {})}
          accessibilityRole="button" accessibilityLabel={t("مزامنة الآن")} style={styles.btn}>
          <Text style={styles.btnText}>{t("مزامنة الآن")}</Text>
        </TouchableOpacity>
      )}
      {snap.state === "dead_letter" && dead.slice(0, 2).map((task) => (
        <View key={task.id} style={styles.row}>
          <TouchableOpacity onPress={() => retryDeadSyncTask(task.id).catch(() => {})}
            accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} style={styles.btn}>
            <Text style={styles.btnText}>{t("إعادة المحاولة")}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => discardDeadSyncTask(task.id).catch(() => {})}
            accessibilityRole="button" accessibilityLabel={t("حذف")} style={styles.btn}>
            <Text style={styles.btnText}>{t("حذف")}</Text>
          </TouchableOpacity>
        </View>
      ))}
    </View>
  );
}

const makeStyles_styles = (palette) => StyleSheet.create({
  bar: {
    flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap",
    backgroundColor: palette.warning, paddingHorizontal: 14, paddingVertical: 10,
  },
  text: { flex: 1, color: palette.onWarning, fontSize: 12, fontWeight: "700" },
  row: { flexDirection: "row", gap: 6 },
  btn: {
    minHeight: 44, justifyContent: "center", paddingHorizontal: 10,
    borderRadius: 6, backgroundColor: palette.onMediaSoft,
  },
  btnText: { color: palette.onWarning, fontSize: 12, fontWeight: "700" },
});
