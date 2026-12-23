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
    let sawEvent = false;
    const apply = (s, fromEvent) => {
      if (!alive || !s || typeof s.online !== "boolean") return;
      if (fromEvent) sawEvent = true;
      else if (sawEvent) return; // stale initial fetch never overwrites a live event
      setOnline(s.online);
    };
    try {
      const pending = fetchConnectivity();
      if (pending && typeof pending.then === "function") {
        pending.then((s) => apply(s, false)).catch(() => {});
      }
    } catch (_) {}
    let unsub = null;
    try { unsub = subscribeConnectivity((s) => apply(s, true)); } catch (_) { unsub = null; }
    return () => { alive = false; if (typeof unsub === "function") { try { unsub(); } catch (_) {} } };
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
