import { useEffect, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { WifiOff } from "lucide-react-native";
import { useI18n } from "../I18nContext";
import { subscribeConnectivity, fetchConnectivity } from "../connectivity";

// Shows only on a *known* offline state; unknown (no NetInfo in the
// binary yet) renders nothing rather than a false alarm.
export default function OfflineBanner() {
  const { t } = useI18n();
  const [online, setOnline] = useState(null);

  useEffect(() => {
    let alive = true;
    fetchConnectivity().then((s) => { if (alive) setOnline(s.online); });
    const unsub = subscribeConnectivity((s) => setOnline(s.online));
    return () => { alive = false; unsub(); };
  }, []);

  if (online !== false) return null;
  return (
    <View testID="offline-banner" accessibilityRole="alert" style={styles.bar}>
      <WifiOff size={16} color="#fff" />
      <Text style={styles.text}>
        {t("لا يوجد اتصال بالإنترنت — ستُستأنف المزامنة عند عودة الاتصال")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row", alignItems: "center", gap: 8,
    backgroundColor: "#B45309", paddingHorizontal: 14, paddingVertical: 10,
  },
  text: { flex: 1, color: "#fff", fontSize: 12, fontWeight: "700" },
});
