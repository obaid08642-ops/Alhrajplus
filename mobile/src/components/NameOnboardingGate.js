import { useState } from "react";
import { Modal, View, Text, TextInput, TouchableOpacity, ActivityIndicator } from "react-native";
import api from "../api";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { theme } from "../theme";
import { needsDisplayName, validateDisplayName } from "../displayNameGate";
import { colors } from "../theme";

// New-user name onboarding (mobile parity with web NameOnboardingGate).
// Email-OTP / Telegram / some social signups create the account with an
// empty display_name and nothing ever asked for it, leaving the user
// nameless in chat, calls and listings. Asks once per app session,
// dismissible with "later", saves via the existing PUT /auth/me and
// refreshes the profile. Identity/colors unchanged (theme tokens only).
let skippedThisSession = false;

export default function NameOnboardingGate() { const { palette } = useThemeMode();
  const { user, loading, refresh } = useAuth();
  const { t } = useI18n();
  const { palette: colors } = useThemeMode();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [skipped, setSkipped] = useState(skippedThisSession);
  const open = !loading && !skipped && needsDisplayName(user);
  if (!open) return null;

  const skip = () => { skippedThisSession = true; setSkipped(true); };
  const save = async () => {
    if (busy) return;
    const verdict = validateDisplayName(value);
    if (!verdict.ok) { setError(t(verdict.error)); return; }
    setBusy(true); setError("");
    try {
      await api.put("/auth/me", { name: verdict.name });
      await refresh();
    } catch (_) {
      setError(t("تعذر حفظ الاسم، حاول مرة أخرى"));
    } finally { setBusy(false); }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={skip}>
      <View style={{ flex: 1, justifyContent: "center", padding: 20, backgroundColor: colors.mediaOverlay }}>
        <View testID="name-onboarding-gate" style={{ backgroundColor: colors.bg, borderRadius: 24, padding: 20, gap: 10 }}>
          <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>{t("ما اسمك؟")}</Text>
          <Text style={{ color: colors.textMuted, fontSize: 14, lineHeight: 19 }}>
            {t("سيظهر اسمك للبائعين والمشترين في المحادثات والمكالمات وإعلاناتك، وبدونه لن يعرف الطرف الآخر من يراسله.")}
          </Text>
          <Text style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>{t("الاسم الكامل")}</Text>
          <TextInput
            testID="name-gate-input"
            value={value}
            placeholder={t("مثال: محمد العتيبي")}
            placeholderTextColor={colors.textMuted}
            autoComplete="name"
            maxLength={80}
            accessibilityLabel={t("الاسم الكامل")}
            autoFocus returnKeyType="done" onSubmitEditing={save}
            onChangeText={(v) => { setValue(v); if (error) setError(""); }}
            style={{ borderWidth: 1, borderColor: colors.textMuted, borderRadius: 12, paddingHorizontal: 12, minHeight: 52, color: colors.text, fontSize: 16 }}
          />
          {!!error && <Text testID="name-gate-error" accessibilityRole="alert" style={{ color: colors.danger, fontSize: 14 }}>{error}</Text>}
          <TouchableOpacity testID="name-gate-save" onPress={save} disabled={busy} accessibilityRole="button"
            accessibilityLabel={t("حفظ")} accessibilityState={{ disabled: busy, busy }}
            style={{ backgroundColor: palette.primary, borderRadius: 12, minHeight: 52, alignItems: "center", justifyContent: "center", opacity: busy ? 0.5 : 1 }}>
            {busy ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={{ color: colors.onPrimary, fontWeight: "700", fontSize: 14 }}>{t("حفظ")}</Text>}
          </TouchableOpacity>
          <TouchableOpacity testID="name-gate-skip" onPress={skip} accessibilityRole="button"
            accessibilityLabel={t("لاحقًا")} style={{ minHeight: 48, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: colors.textMuted, fontWeight: "700", fontSize: 14 }}>{t("لاحقًا")}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}
