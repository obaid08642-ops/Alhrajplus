import { useEffect, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Device from "expo-device";
import { Bell } from "lucide-react-native";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import {
  getPushPermissionState, requestPushPermissionAndRegister,
} from "../notifications";
import {
  decidePushPriming, PUSH_PRIMING_DISMISSED_KEY,
} from "../pushPriming";

// S26: explain the value BEFORE the one-shot OS prompt. Shown only to
// signed-in users whose permission is still askable and who have not
// dismissed it recently; "enable" is the explicit action that fires
// the system dialog, "not now" is respected for 14 days.
export default function PushPermissionPriming({ signedIn }) {
  const { t } = useI18n();
  const { palette } = useThemeMode();
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!signedIn) { setVisible(false); return undefined; }
    (async () => {
      try {
        const [perm, dismissedRaw] = await Promise.all([
          getPushPermissionState(),
          AsyncStorage.getItem(PUSH_PRIMING_DISMISSED_KEY).catch(() => null),
        ]);
        const decision = decidePushPriming({
          signedIn: true,
          isDevice: Device.isDevice,
          permissionStatus: perm.status,
          canAskAgain: perm.canAskAgain,
          dismissedAt: Number(dismissedRaw) || 0,
          now: Date.now(),
        });
        if (alive) setVisible(decision.show);
      } catch (_) { if (alive) setVisible(false); }
    })();
    return () => { alive = false; };
  }, [signedIn]);

  if (!visible) return null;
  const styles = makeStyles(palette);

  const dismiss = async () => {
    setVisible(false);
    try {
      await AsyncStorage.setItem(
        PUSH_PRIMING_DISMISSED_KEY, String(Date.now()));
    } catch (_) { /* dismissal is best-effort */ }
  };
  const enable = async () => {
    if (busy) return;
    setBusy(true);
    try { await requestPushPermissionAndRegister(); } catch (_) {}
    setBusy(false);
    setVisible(false);
  };

  return (
    <View style={styles.card} testID="push-priming">
      <Bell size={20} color={palette.primary} />
      <View style={styles.texts}>
        <Text style={styles.title}>
          {t("فعّل الإشعارات لتصلك الرسائل والمكالمات")}
        </Text>
        <Text style={styles.body}>
          {t("نرسل لك تنبيهًا عند وصول رسالة أو مكالمة أو رد على إعلانك. يمكنك إيقافها في أي وقت من الإعدادات.")}
        </Text>
        <View style={styles.actions}>
          <TouchableOpacity
            style={styles.enableBtn}
            onPress={enable}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={t("تفعيل الإشعارات")}
            testID="push-priming-enable"
          >
            <Text style={styles.enableText}>{t("تفعيل الإشعارات")}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.laterBtn}
            onPress={dismiss}
            accessibilityRole="button"
            accessibilityLabel={t("ليس الآن")}
            testID="push-priming-later"
          >
            <Text style={styles.laterText}>{t("ليس الآن")}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const makeStyles = (palette) => StyleSheet.create({
  card: {
    flexDirection: "row", gap: 10, marginHorizontal: 14, marginTop: 10,
    padding: 14, borderRadius: 14, borderWidth: 1,
    borderColor: palette.border, backgroundColor: palette.surface,
  },
  texts: { flex: 1, gap: 4 },
  title: { color: palette.text, fontSize: 15, fontWeight: "800" },
  body: { color: palette.textMuted, fontSize: 13, lineHeight: 19 },
  actions: { flexDirection: "row", gap: 8, marginTop: 8 },
  enableBtn: {
    paddingHorizontal: 16, paddingVertical: 9, borderRadius: 10,
    backgroundColor: palette.primary,
  },
  enableText: { color: palette.onPrimary, fontSize: 13, fontWeight: "800" },
  laterBtn: {
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10,
    borderWidth: 1, borderColor: palette.border,
  },
  laterText: { color: palette.text, fontSize: 13, fontWeight: "700" },
});
