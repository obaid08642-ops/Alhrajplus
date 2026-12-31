import React, { useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
  ActivityIndicator, StyleSheet, Text, TextInput,
  TouchableOpacity, View,
} from "react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { colors as palette } from "../theme";
import { useThemeMode } from "../ThemeContext";

// S17 trade-in on car detail (mobile). Declared value is the buyer's
// own number; the difference is an estimate, never a valuation --
// the server label is shown verbatim.
export default function TradeInPanelMobile({ listing, user, onLogin }) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [value, setValue] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  if (!listing || listing.category !== "cars") return null;

  const submit = async () => {
    if (!user) { if (onLogin) onLogin(); return; }
    const declared = Number(value);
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
          accessibilityRole="button">
          <Text style={styles.btnText}>{t("طلب استبدال")}</Text>
        </TouchableOpacity>
      )}
      {open && !result && (
        <View>
          <TextInput value={title} maxLength={120}
            onChangeText={(v) => setTitle(v.slice(0, 120))}
            placeholder={t("سيارتك الحالية (الماركة والموديل والسنة)")}
            style={styles.input} testID="trade-in-title" />
          <TextInput value={value} keyboardType="decimal-pad"
            onChangeText={setValue}
            placeholder={t("القيمة التي تقدّرها لسيارتك")}
            style={styles.input} testID="trade-in-value" />
          <TextInput value={message} maxLength={1000} multiline
            onChangeText={(v) => setMessage(v.slice(0, 1000))}
            placeholder={t("رسالة اختيارية للبائع")}
            style={styles.input} testID="trade-in-message" />
          <TouchableOpacity onPress={submit} disabled={busy}
            style={styles.btn} testID="trade-in-submit"
            accessibilityRole="button">
            {busy
              ? <ActivityIndicator color={palette.onMedia} />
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
  sub: { fontSize: 12, color: palette.textMuted, marginTop: 6, lineHeight: 18 },
  input: {
    backgroundColor: palette.surfaceElevated || palette.surface,
    borderWidth: 1, borderColor: palette.border, borderRadius: 12,
    paddingHorizontal: 12, paddingVertical: 10, marginTop: 10,
    color: palette.text, fontSize: 14,
  },
  btn: {
    backgroundColor: palette.primary, borderRadius: 12,
    paddingVertical: 12, alignItems: "center", marginTop: 12,
  },
  btnText: { color: palette.onMedia, fontWeight: "700", fontSize: 14 },
});
