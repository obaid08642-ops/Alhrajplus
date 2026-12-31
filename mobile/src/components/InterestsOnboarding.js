import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Icon } from "./ui/Icon";
import { state as stateTokens } from "../theme";
import api from "../api";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import {
  INTERESTS_MAX, cleanInterestSlugs, interestsStorageKey,
  interestsDoneKey,
} from "../interests";

// Onboarding interest picker (mobile): shown once, skippable, never
// blocks browsing. Picks feed recommendation ranking only — NOT
// category follows, no alerts. Guests keep picks in AsyncStorage
// per country; signed-in users persist on the account.
export default function InterestsOnboarding() {
  const { t, lang } = useI18n();
  const { user } = useAuth();
  const countryCtx = useCountry();
  const cc = countryCtx?.country?.code || countryCtx?.country || "";
  const { palette } = useThemeMode();
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [categories, setCategories] = useState([]);
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!cc) return;
      try {
        const done = await AsyncStorage.getItem(interestsDoneKey(cc));
        if (done === "1") { if (!cancelled) setReady(true); return; }
        if (user) {
          const { data } = await api.get("/users/me/interests");
          if (cleanInterestSlugs(data?.category_slugs).length) {
            if (!cancelled) setReady(true);
            return;
          }
        } else {
          const raw = await AsyncStorage.getItem(
            interestsStorageKey(cc));
          if (cleanInterestSlugs(raw ? JSON.parse(raw) : []).length) {
            if (!cancelled) setReady(true);
            return;
          }
        }
        const { data } = await api.get("/meta/categories", {
          params: { lang, view: "summary" },
        });
        const items = Array.isArray(data?.items) ? data.items
          : Array.isArray(data) ? data : [];
        if (!cancelled) {
          setCategories(items
            .filter((c) => c && typeof c.key === "string" &&
              c.key !== "all")
            .slice(0, 24));
          setOpen(items.length > 0);
          setReady(true);
        }
      } catch (_) {
        if (!cancelled) setReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, [cc, user, lang]);

  if (!ready || !open || !categories.length) return null;

  const skip = async () => {
    try { await AsyncStorage.setItem(interestsDoneKey(cc), "1"); }
    catch (_) { /* storage unavailable: hide for this session */ }
    setOpen(false);
  };
  const toggle = (slug) => {
    setSelected((prev) => (prev.includes(slug)
      ? prev.filter((s) => s !== slug)
      : prev.length >= INTERESTS_MAX ? prev : [...prev, slug]));
  };
  const save = async () => {
    if (busy || !selected.length) return;
    setBusy(true);
    setError("");
    try {
      if (user) {
        await api.put("/users/me/interests",
          { category_slugs: selected });
      } else {
        await AsyncStorage.setItem(interestsStorageKey(cc),
          JSON.stringify(selected));
      }
      await AsyncStorage.setItem(interestsDoneKey(cc), "1");
      setOpen(false);
    } catch (_) {
      setError(t("تعذر حفظ اهتماماتك، حاول مرة أخرى"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      testID="interests-onboarding"
      style={[s.card, {
        backgroundColor: palette.surface, borderColor: palette.border,
      }]}
    >
      <View style={s.head}>
        <View style={[s.icon, { backgroundColor: palette.primary }]}>
          <Icon name="sparkles" size={20} color={palette.onPrimary} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[s.title, { color: palette.text }]}>
            {t("ما الذي يهمك؟")}
          </Text>
          <Text style={[s.sub, { color: palette.textMuted }]}>
            {t("اختر فئاتك المفضلة وسنرتب لك المقترحات بناءً عليها. لن تصلك تنبيهات بسبب هذا الاختيار.")}
          </Text>
        </View>
        <Pressable
          testID="interests-skip-x"
          accessibilityRole="button"
          accessibilityLabel={t("تخطي")}
          onPress={skip}
          style={({ pressed }) => [s.closeBtn, pressed && { opacity: stateTokens.pressedOpacity }]}
        >
          <Icon name="close" size={20} color={palette.textMuted} />
        </Pressable>
      </View>
      <View style={s.chips}>
        {categories.map((cat) => {
          const active = selected.includes(cat.key);
          return (
            <Pressable
              key={cat.key}
              testID={`interest-chip-${cat.key}`}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => toggle(cat.key)}
              style={({ pressed }) => [s.chip, {
                backgroundColor: active
                  ? palette.primary : palette.surfaceElevated,
                borderColor: active ? palette.primary : palette.border,
              }, pressed && { opacity: stateTokens.pressedOpacity }]}
            >
              <Text style={[s.chipText, {
                color: active ? palette.onPrimary : palette.text,
              }]}>
                {cat.name || cat.name_ar || cat.key}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {!!error && (
        <Text style={[s.error, { color: palette.danger }]}>{error}</Text>
      )}
      <View style={s.actions}>
        <Pressable
          testID="interests-skip"
          accessibilityRole="button"
          onPress={skip}
          style={({ pressed }) => [s.skipBtn, { borderColor: palette.borderStrong }, pressed && { opacity: stateTokens.pressedOpacity }]}
        >
          <Text style={[s.btnText, { color: palette.text }]}>
            {t("تخطي")}
          </Text>
        </Pressable>
        <Pressable
          testID="interests-save"
          accessibilityRole="button"
          disabled={busy || !selected.length}
          accessibilityState={{ disabled: busy || !selected.length }}
          onPress={save}
          style={({ pressed }) => [s.saveBtn, {
            backgroundColor: palette.primary,
            opacity: busy || !selected.length ? 0.5 : 1,
          }, pressed && { opacity: stateTokens.pressedOpacity }]}
        >
          <Text style={[s.btnText, { color: palette.onPrimary }]}>
            {busy ? t("جاري التحميل...") : t("حفظ اهتماماتي")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: {
    marginHorizontal: 14, marginTop: 12, borderRadius: 24,
    borderWidth: 1, padding: 16,
  },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  icon: {
    width: 44, height: 44, borderRadius: 22,
    alignItems: "center", justifyContent: "center",
  },
  title: { fontSize: 19, fontWeight: "700", textAlign: "right" },
  sub: { fontSize: 13, lineHeight: 19, textAlign: "right", marginTop: 2 },
  closeBtn: {
    minWidth: 44, minHeight: 44,
    alignItems: "center", justifyContent: "center",
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginVertical: 14 },
  chip: {
    minHeight: 44, paddingHorizontal: 14, borderRadius: 999,
    borderWidth: 1, justifyContent: "center",
  },
  chipText: { fontSize: 13, fontWeight: "700" },
  error: { fontSize: 13, textAlign: "right", marginBottom: 10 },
  actions: { flexDirection: "row", gap: 8 },
  skipBtn: {
    minHeight: 48, paddingHorizontal: 20, borderRadius: 999,
    borderWidth: 2, justifyContent: "center",
  },
  saveBtn: {
    flex: 1, minHeight: 48, borderRadius: 999,
    alignItems: "center", justifyContent: "center",
  },
  btnText: { fontSize: 15, fontWeight: "700" },
});
