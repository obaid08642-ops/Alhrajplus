import { useEffect, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { WifiOff } from "lucide-react-native";
import { useI18n } from "../I18nContext";
import { subscribeConnectivity, fetchConnectivity } from "../connectivity";

// Shows only on a *known* offline state; unknown (no NetInfo in the
// binary yet) renders nothing rather than a false alarm.
const safeGet = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };
const CTRL_TEST = /[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069\uFEFF]/;

export default function OfflineBanner() {
  let rawT;
  try { rawT = safeGet(useI18n(), "t"); } catch (_) { rawT = undefined; }
  const t = (key) => {
    try {
      const value = typeof rawT === "function" ? rawT(key) : key;
      return typeof value === "string" && value && !CTRL_TEST.test(value.slice(0, 300)) ? value.slice(0, 300) : key;
    } catch (_) { return key; }
  };
  const [online, setOnline] = useState(null);

  useEffect(() => {
    let alive = true;
    let sawEvent = false;
    const apply = (s, fromEvent) => {
      const onlineValue = safeGet(s, "online");
      if (!alive || typeof onlineValue !== "boolean") return;
      if (fromEvent) sawEvent = true;
      else if (sawEvent) return; // stale initial fetch never overwrites a live event
      setOnline(onlineValue);
    };
    try {
      const pending = fetchConnectivity();
      const thenFn = safeGet(pending, "then");
      if (typeof thenFn === "function") {
        const chained = thenFn.call(pending, (s) => apply(s, false), () => {});
        const catchFn = safeGet(chained, "catch");
        if (typeof catchFn === "function") catchFn.call(chained, () => {});
      }
    } catch (_) {}
    let unsub = null;
    try { unsub = subscribeConnectivity((s) => apply(s, true)); } catch (_) { unsub = null; }
    return () => { alive = false; if (typeof unsub === "function") { try { unsub(); } catch (_) {} } };
  }, []);

  if (online !== false) return null;
  const label = t("لا يوجد اتصال بالإنترنت — ستُستأنف المزامنة عند عودة الاتصال");
  return (
    <View testID="offline-banner" accessibilityRole="alert" accessibilityLabel={label} style={styles.bar}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><WifiOff size={16} color="#fff" /></View>
      <Text style={styles.text}>
        {label}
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
