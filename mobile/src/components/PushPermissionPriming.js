import { useEffect, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { state as stateTokens } from "../theme";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Device from "expo-device";
import { Bell } from "lucide-react-native";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import {
  getPushPermissionState, requestPushPermissionAndRegister,
} from "../notifications";
import {
  decidePushPriming, decidePushSettingsPrompt, PUSH_PRIMING_DISMISSED_KEY,
} from "../pushPriming";

// S26: explain the value BEFORE the one-shot OS prompt. Shown only to
// signed-in users whose permission is still askable and who have not
// dismissed it recently; "enable" is the explicit action that fires
// the system dialog, "not now" is respected for 14 days.
export default function PushPermissionPriming({ signedIn }) {
  const { t } = useI18n();
  const { palette } = useThemeMode();
  const [visible, setVisible] = useState(false);
  const [mode, setMode] = useState("prime"); // prime | settings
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
        const input = {
          signedIn: true,
          isDevice: Device.isDevice,
          permissionStatus: perm.status,
          canAskAgain: perm.canAskAgain,
          dismissedAt: Number(dismissedRaw) || 0,
          now: Date.now(),
        };
        const decision = decidePushPriming(input);
        if (decision.show) {
          if (alive) { setMode("prime"); setVisible(true); }
          return;
        }
        // Hard denial: OS prompt is gone forever; offer the device
        // settings link instead of silently never asking again.
        const settings = decidePushSettingsPrompt(input);
        if (alive) { setMode("settings"); setVisible(settings.show); }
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
    // A denial at the OS prompt may be final: switch straight to
    // the settings-link card rather than vanishing without a path.
    try {
      const perm = await getPushPermissionState();
      if (perm.status === "denied" && perm.canAskAgain === false) {
        setMode("settings");
        return;
      }
    } catch (_) {}
    setVisible(false);
  };
  const openSettings = () => { Linking.openSettings().catch(() => {}); };

  return (
    <View style={styles.card} testID="push-priming">
      <Bell size={22} color={palette.primary} />
      <View style={styles.texts}>
        <Text style={styles.title}>
          {mode === "settings"
            ? t("الإشعارات مرفوضة من إعدادات الجهاز")
            : t("فعّل الإشعارات لتصلك الرسائل والمكالمات")}
        </Text>
        <Text style={styles.body}>
          {mode === "settings"
            ? t("فعّل الإشعارات من إعدادات الجهاز لتصلك الرسائل والمكالمات.")
            : t("نرسل لك تنبيهًا عند وصول رسالة أو مكالمة أو رد على إعلانك. يمكنك إيقافها في أي وقت من الإعدادات.")}
        </Text>
        <View style={styles.actions}>
          {mode === "settings" ? (
            <Pressable
              style={({ pressed }) => [styles.enableBtn, pressed && { opacity: stateTokens.pressedOpacity }]}
              onPress={openSettings}
              accessibilityRole="button"
              accessibilityLabel={t("الإعدادات")}
              testID="push-priming-open-settings"
            >
              <Text style={styles.enableText}>{t("الإعدادات")}</Text>
            </Pressable>
          ) : (
            <Pressable
              style={({ pressed }) => [styles.enableBtn, pressed && { opacity: stateTokens.pressedOpacity }]}
              onPress={enable}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={t("تفعيل الإشعارات")}
              testID="push-priming-enable"
            >
              <Text style={styles.enableText}>{t("تفعيل الإشعارات")}</Text>
            </Pressable>
          )}
          <Pressable
            style={({ pressed }) => [styles.laterBtn, pressed && { opacity: stateTokens.pressedOpacity }]}
            onPress={dismiss}
            accessibilityRole="button"
            accessibilityLabel={t("ليس الآن")}
            testID="push-priming-later"
          >
            <Text style={styles.laterText}>{t("ليس الآن")}</Text>
          </Pressable>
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
  title: { color: palette.text, fontSize: 16, fontWeight: "700" },
  body: { color: palette.textMuted, fontSize: 14, lineHeight: 19 },
  actions: { flexDirection: "row", gap: 8, marginTop: 8 },
  enableBtn: {
    paddingHorizontal: 16, paddingVertical: 9, borderRadius: 10, minHeight: 44, justifyContent: "center",
    backgroundColor: palette.primary,
  },
  enableText: { color: palette.onPrimary, fontSize: 14, fontWeight: "700" },
  laterBtn: {
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10, minHeight: 44, justifyContent: "center",
    borderWidth: 1, borderColor: palette.border,
  },
  laterText: { color: palette.text, fontSize: 14, fontWeight: "700" },
});
