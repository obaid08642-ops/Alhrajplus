import React, { useCallback, useEffect, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
  ActivityIndicator, StyleSheet, Text, TextInput,
  TouchableOpacity, View,
} from "react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { colors as palette } from "../theme";
import { useThemeMode } from "../ThemeContext";

// S17 employer profile (mobile), wired to GET/PUT/DELETE
// /users/me/employer. Declared company card only -- saving never
// creates a "verified company" badge.
const FIELDS = [
  ["company_name", "اسم الشركة", 120], // i18n-data: label key, translated at render via tr()/t()
  ["sector", "القطاع", 80], // i18n-data: label key, translated at render via tr()/t()
  ["employer_type", "نوع جهة التوظيف", 40], // i18n-data: label key, translated at render via tr()/t()
  ["company_size", "حجم الشركة", 40], // i18n-data: label key, translated at render via tr()/t()
  ["logo_url", "رابط الشعار", 2048], // i18n-data: label key, translated at render via tr()/t()
];
const EMPTY = {
  company_name: "", about: "", employer_type: "", company_size: "",
  sector: "", logo_url: "", city_id: "",
};

export default function EmployerProfilePanelMobile() { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const { t } = useI18n();
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get("/users/me/employer");
      const p = data && typeof data === "object" ? data : {};
      setForm({
        company_name: p.company_name || "",
        about: p.about || "",
        employer_type: p.employer_type || "",
        company_size: p.company_size || "",
        sector: p.sector || "",
        logo_url: p.logo_url || "",
        city_id: p.city_id || "",
      });
    } catch (_) { setForm({ ...EMPTY }); }
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!form) return null;

  const save = async () => {
    if (form.company_name.trim().length < 2) {
      showFeedback(t("خطأ"), t("أدخل اسم الشركة"));
      return;
    }
    setBusy(true);
    try {
      await api.put("/users/me/employer", {
        company_name: form.company_name.trim(),
        about: form.about.slice(0, 2000),
        employer_type: form.employer_type.trim() || null,
        company_size: form.company_size.trim() || null,
        sector: form.sector.trim() || null,
        logo_url: form.logo_url.trim() || null,
        city_id: form.city_id || null,
      });
      showFeedback(t("تم"), t("تم حفظ ملف صاحب العمل"));
      load();
    } catch (_) {
      showFeedback(t("خطأ"), t("تعذر حفظ ملف صاحب العمل"));
    } finally { setBusy(false); }
  };

  const remove = () => {
    showFeedback(t("تأكيد"), t("حذف ملف صاحب العمل؟ لن تُحذف إعلانات الوظائف المنشورة."), [
      { text: t("إلغاء"), style: "cancel" },
      {
        text: t("حذف الملف"), style: "destructive",
        onPress: async () => {
          setBusy(true);
          try {
            await api.delete("/users/me/employer");
            showFeedback(t("تم"), t("تم حذف ملف صاحب العمل"));
            load();
          } catch (_) {
            showFeedback(t("خطأ"), t("تعذر حذف ملف صاحب العمل"));
          } finally { setBusy(false); }
        },
      },
    ]);
  };

  return (
    <View style={styles.card} testID="employer-profile-panel">
      <Text style={styles.title}>{t("ملف صاحب العمل")}</Text>
      <Text style={styles.sub}>
        {t("بطاقة شركتك كما تعلنها أنت، وتظهر مع إعلانات الوظائف. الحفظ لا يعني توثيقاً من المنصة.")}
      </Text>
      {FIELDS.map(([key, label, max]) => (
        <View key={key}>
          <Text style={styles.label}>{t(label)}</Text>
          <TextInput value={form[key]} maxLength={max} accessibilityLabel={t(label)}
            onChangeText={(v) => setForm({ ...form, [key]: v.slice(0, max) })}
            style={styles.input} testID={`employer-${key}`} />
        </View>
      ))}
      <Text style={styles.label}>{t("نبذة عن الشركة")}</Text>
      <TextInput value={form.about} maxLength={2000} multiline accessibilityLabel={t("نبذة عن الشركة")}
        onChangeText={(v) => setForm({ ...form, about: v.slice(0, 2000) })}
        style={styles.input} testID="employer-about" />
      <TouchableOpacity onPress={save} disabled={busy}
        style={styles.btn} testID="employer-save" accessibilityRole="button">
        {busy
          ? <ActivityIndicator color={palette.onPrimary} />
          : <Text style={styles.btnText}>{t("حفظ الملف")}</Text>}
      </TouchableOpacity>
      <TouchableOpacity onPress={remove} disabled={busy}
        style={[styles.btn, styles.btnDanger]} testID="employer-delete"
        accessibilityRole="button">
        <Text style={[styles.btnText, { color: palette.danger }]}>{t("حذف الملف")}</Text>
      </TouchableOpacity>
    </View>
  );
}

const makeStyles_styles = (palette) => StyleSheet.create({
  card: {
    backgroundColor: palette.surface, borderRadius: 16, padding: 16,
    margin: 12, borderWidth: 1, borderColor: palette.border,
  },
  title: { fontSize: 16, fontWeight: "800", color: palette.text },
  sub: { fontSize: 12, color: palette.textMuted, marginTop: 6, lineHeight: 18 },
  label: { fontSize: 12, fontWeight: "700", color: palette.text, marginTop: 12 },
  input: {
    backgroundColor: palette.surfaceElevated, borderWidth: 1,
    borderColor: palette.border, borderRadius: 12,
    paddingHorizontal: 12, paddingVertical: 10, marginTop: 6,
    color: palette.text, fontSize: 16,
  },
  btn: {
    backgroundColor: palette.primary, borderRadius: 12,
    paddingVertical: 12, alignItems: "center", marginTop: 14,
  },
  btnDanger: { backgroundColor: palette.dangerBg, marginTop: 8 },
  btnText: { color: palette.onPrimary, fontWeight: "700", fontSize: 14 },
});
