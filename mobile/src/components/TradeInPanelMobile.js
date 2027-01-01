import React, { useEffect, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
  ActivityIndicator, StyleSheet, Text, TextInput,
  TouchableOpacity, View,
} from "react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { toLatinDigits } from "../latinDigits";
import { colors as palette } from "../theme";
import { useThemeMode } from "../ThemeContext";
import { Select } from "./ui/primitives";

// S17 trade-in on car detail (mobile). Declared value is the buyer's
// own number; the difference is an estimate, never a valuation --
// the server label is shown verbatim.
export default function TradeInPanelMobile({ listing, user, onLogin }) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [brand, setBrand] = useState("");
  const [model, setModel] = useState("");
  const [year, setYear] = useState("");
  const [brands, setBrands] = useState([]);
  const [models, setModels] = useState([]);
  const cleanCatalog = (data) => {
    const rows = Array.isArray(data?.entries) ? data.entries : [];
    const seen = new Set(); const out = [];
    for (const r of rows.slice(0, 500)) {
      const key = typeof r?.key === "string" ? r.key.slice(0, 100) : "";
      const label = typeof r?.label === "string" ? r.label.slice(0, 100) : key;
      if (!key || seen.has(key)) continue;
      seen.add(key); out.push({ key, label });
    }
    return out;
  };
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    api.get("/meta/catalog/cars")
      .then(({ data }) => { if (!cancelled) setBrands(cleanCatalog(data)); })
      .catch(() => { if (!cancelled) setBrands([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!brand) { setModels([]); return undefined; }
    let cancelled = false;
    api.get("/meta/catalog/cars", { params: { brand } })
      .then(({ data }) => { if (!cancelled) setModels(cleanCatalog(data)); })
      .catch(() => { if (!cancelled) setModels([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brand]);
  const years = Array.from({ length: new Date().getFullYear() + 1 - 1980 + 1 },
    (_, i) => { const y = String(new Date().getFullYear() + 1 - i); return { key: y, label: y }; });
  const title = [brands.find((b) => b.key === brand)?.label || brand,
    models.find((m) => m.key === model)?.label || model, year]
    .filter(Boolean).join(" ");
  const [value, setValue] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  if (!listing || listing.category !== "cars") return null;

  const submit = async () => {
    if (!user) { if (onLogin) onLogin(); return; }
    const declared = Number(toLatinDigits(value));
    if (!title.trim() || !Number.isFinite(declared) || declared < 0) {
      showFeedback(t("خطأ"), t("أدخل سيارتك وقيمتها كما تقدّرها"));
      return;
    }
    setBusy(true);
    try {
      const { data } = await api.post(
        `/listings/${encodeURIComponent(listing.id)}/trade-in`,
        {
          trade_in_title: title.trim().slice(0, 120),
          trade_in_value: declared,
          message: message.trim().slice(0, 1000),
          country_code: listing.country_code || undefined,
        });
      setResult(data && typeof data === "object" ? data : {});
    } catch (_) {
      showFeedback(t("خطأ"), t("تعذر إرسال طلب الاستبدال"));
    } finally { setBusy(false); }
  };

  return (
    <View style={styles.card} testID="trade-in-panel">
      <Text style={styles.title}>{t("استبدل سيارتك")}</Text>
      <Text style={styles.sub}>
        {t("اعرض سيارتك الحالية كجزء من الثمن. القيمة كما تصرّح بها أنت، والتقييم النهائي عند المعاينة.")}
      </Text>
      {!open && !result && (
        <TouchableOpacity onPress={() => setOpen(true)}
          style={styles.btn} testID="trade-in-open"
          accessibilityRole="button" accessibilityLabel={t("طلب استبدال")}>
          <Text style={styles.btnText}>{t("طلب استبدال")}</Text>
        </TouchableOpacity>
      )}
      {open && !result && (
        <View>
          <Select testID="trade-in-brand" label={t("الماركة")} placeholder={t("الماركة")}
            options={brands} selectedKey={brand}
            valueLabel={(brands.find((b) => b.key === brand) || {}).label || brand}
            onChange={(o) => { setBrand(o.key); setModel(""); }} />
          <Select testID="trade-in-model" label={t("الموديل")} placeholder={t("الموديل")}
            options={models} selectedKey={model} disabled={!brand}
            valueLabel={(models.find((m) => m.key === model) || {}).label || model}
            onChange={(o) => setModel(o.key)} />
          <Select testID="trade-in-year" label={t("سنة الصنع")} placeholder={t("سنة الصنع")}
            options={years} selectedKey={year} valueLabel={year}
            onChange={(o) => setYear(o.key)} />
          <TextInput placeholderTextColor={palette.textMuted} value={value} keyboardType="decimal-pad"
            accessibilityLabel={t("القيمة التي تقدّرها لسيارتك")}
            onChangeText={(v) => setValue(toLatinDigits(v).replace(/[^0-9.]/g, "").slice(0, 20))}
            placeholder={t("القيمة التي تقدّرها لسيارتك")}
            style={styles.input} testID="trade-in-value" />
          <TextInput placeholderTextColor={palette.textMuted} value={message} maxLength={1000} multiline
            accessibilityLabel={t("رسالة اختيارية للبائع")}
            onChangeText={(v) => setMessage(v.slice(0, 1000))}
            placeholder={t("رسالة اختيارية للبائع")}
            style={styles.input} testID="trade-in-message" />
          <TouchableOpacity onPress={submit} disabled={busy || !brand || !model || !value}
            style={[styles.btn, (busy || !brand || !model || !value) && { opacity: 0.5 }]} testID="trade-in-submit"
            accessibilityRole="button" accessibilityLabel={t("إرسال طلب الاستبدال")}
            accessibilityState={{ disabled: busy || !brand || !model || !value, busy }}>
            {busy
              ? <ActivityIndicator color={palette.onPrimary} />
              : <Text style={styles.btnText}>{t("إرسال طلب الاستبدال")}</Text>}
          </TouchableOpacity>
        </View>
      )}
      {result && (
        <View testID="trade-in-result">
          {typeof result.estimated_difference === "number" && (
            <Text style={styles.sub}>
              {t("الفرق التقديري")}: {result.estimated_difference}
            </Text>
          )}
          {typeof result.label === "string" && (
            <Text style={styles.sub}>{result.label}</Text>
          )}
          <Text style={styles.sub}>
            {t("سيتواصل معك البائع إن قبل العرض مبدئياً.")}
          </Text>
        </View>
      )}
    </View>
  );
}

const makeStyles_styles = (palette) => StyleSheet.create({
  card: {
    backgroundColor: palette.surface, borderRadius: 16, padding: 16,
    marginVertical: 8, borderWidth: 1, borderColor: palette.border,
  },
  title: { fontSize: 16, fontWeight: "800", color: palette.text },
  sub: { fontSize: 14, color: palette.textMuted, marginTop: 6, lineHeight: 18 },
  input: {
    backgroundColor: palette.surfaceElevated || palette.surface,
    borderWidth: 1, borderColor: palette.border, borderRadius: 12,
    paddingHorizontal: 12, paddingVertical: 10, marginTop: 10, minHeight: 52,
    color: palette.text, fontSize: 16,
  },
  btn: {
    backgroundColor: palette.primary, borderRadius: 12,
    paddingVertical: 12, alignItems: "center", marginTop: 12, minHeight: 52, justifyContent: "center",
  },
  btnText: { color: palette.onPrimary, fontWeight: "700", fontSize: 14 },
});
