/**
 * KYC identity-document badge (Task D) — mobile twin of web KycPanel.
 * Backend flag OFF by default pending owner legal sign-off: while
 * disabled with no prior submission this renders nothing. The badge
 * claims document review only, never a platform guarantee.
 */
import { useCallback, useEffect, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { BadgeCheck, ShieldCheck } from "lucide-react-native";
import api, { formatApiError } from "../api";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import { colors, radius, shadow } from "../theme";

const DOC_LABELS = {
  national_id: "بطاقة هوية وطنية", // i18n-data: t() key
  iqama: "إقامة", // i18n-data: t() key
  emirates_id: "هوية إماراتية", // i18n-data: t() key
  civil_id: "بطاقة مدنية", // i18n-data: t() key
  qid: "بطاقة قطرية", // i18n-data: t() key
  cpr: "بطاقة هوية بحرينية", // i18n-data: t() key
  passport: "جواز سفر", // i18n-data: t() key
};

export default function KycPanelMobile() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { palette } = useThemeMode();
  const [status, setStatus] = useState(null);
  const [docType, setDocType] = useState("");
  const [docNumber, setDocNumber] = useState("");
  const [front, setFront] = useState(null); // base64
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!user) { setStatus(null); return; }
    api.get("/users/me/kyc").then(({ data }) => {
      setStatus(data);
      if (data?.document_types?.length) setDocType((prev) => prev || data.document_types[0]);
    }).catch(() => setStatus(null));
  }, [user]);
  useEffect(() => { load(); }, [load]);

  if (!status) return null;
  if (!status.enabled && status.status === "none" && !status.badge_active) return null;

  const pickFront = async () => {
    try {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.8, base64: true,
    });
    const asset = res?.assets?.[0];
    if (asset?.base64) {
      const mime = asset.mimeType || "image/jpeg";
      setFront(`data:${mime};base64,${asset.base64}`);
    }
    } catch (_) {}
  };

  const submit = async () => {
    setBusy(true);
    try {
      const { data } = await api.post("/users/me/kyc", {
        document_type: docType,
        document_number: docNumber.trim(),
        front_image_base64: front,
        consent,
        consent_version: status.consent_version,
      });
      setStatus(data);
      setDocNumber(""); setFront(null); setConsent(false);
    } catch (e) {
      Alert.alert(t("خطأ"), formatApiError(e.response?.data?.detail) || t("تعذر إرسال طلب التوثيق"));
    } finally { setBusy(false); }
  };

  const withdraw = () => {
    Alert.alert(t("سحب الموافقة وحذف المستندات"),
      t("سحب الموافقة يحذف مستنداتك ويلغي الشارة. متابعة؟"), [
        { text: t("إلغاء"), style: "cancel" },
        { text: t("تأكيد"), style: "destructive", onPress: async () => {
          try {
            const { data } = await api.delete("/users/me/kyc");
            setStatus(data);
          } catch (_) {}
        } },
      ]);
  };

  const canSubmit = status.enabled && !status.badge_active && status.status !== "pending";
  const input = [s.input, { backgroundColor: palette.surfaceElevated || palette.surface,
    borderColor: palette.border, color: palette.text }];

  return (
    <View style={[s.card, shadow.card, { backgroundColor: palette.surface }]} testID="kyc-panel">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <ShieldCheck size={22} color="#059669" />
        <Text style={[s.title, { color: palette.text }]}>{t("توثيق الهوية بالمستند")}</Text>
        {status.badge_active ? <BadgeCheck size={18} color="#059669" testID="kyc-badge-active" /> : null}
      </View>
      <Text style={[s.body, { color: palette.textMuted }]}>
        {t("الشارة الخضراء تعني أن فريق المنصة راجع مستند هوية يطابق اسم الحساب وقت المراجعة فقط، وليست ضمانًا للبائع أو لأي تعامل. تُحذف صور المستند بعد ٣٠ يومًا من القرار، ولا يُحفظ رقم المستند كاملًا.")}
      </Text>
      {status.status === "pending" ? (
        <Text style={[s.body, { color: palette.text, fontWeight: "800" }]} testID="kyc-status">
          {t("طلبك بانتظار المراجعة")}{status.document_number_masked ? ` · ${status.document_number_masked}` : ""}
        </Text>
      ) : null}
      {canSubmit ? (
        <View style={{ gap: 10, marginTop: 10 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {(status.document_types || []).map((d) => (
              <TouchableOpacity key={d} onPress={() => setDocType(d)}
                testID={`kyc-doc-type-${d}`}
                style={[s.chip, docType === d && s.chipActive]}>
                <Text style={[s.chipText, docType === d && { color: "#fff" }]}>
                  {t(DOC_LABELS[d] || d)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <TextInput value={docNumber} onChangeText={setDocNumber}
            placeholder={t("رقم المستند")} placeholderTextColor={palette.textMuted}
            style={input} testID="kyc-doc-number" maxLength={40} />
          <TouchableOpacity onPress={pickFront} testID="kyc-pick-front" style={[s.btn, { backgroundColor: palette.surfaceElevated || palette.surface }]}>
            <Text style={[s.btnText, { color: palette.text }]}>
              {front ? t("تم اختيار صورة المستند") : t("صورة وجه المستند")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setConsent(!consent)} testID="kyc-consent"
            accessibilityRole="checkbox" accessibilityState={{ checked: consent }}>
            <Text style={[s.body, { color: palette.textMuted }]}>
              {consent ? "☑ " : "☐ "}
              {t("أوافق صراحةً على معالجة صورة مستند هويتي ورقمه لغرض مراجعة التوثيق فقط، وأعلم أنه يمكنني سحب الموافقة وحذف المستندات في أي وقت.")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={submit} disabled={busy || !front || !consent || !docNumber.trim()}
            testID="kyc-submit" style={[s.btn, { backgroundColor: "#059669", opacity: busy || !front || !consent ? 0.5 : 1 }]}>
            <Text style={[s.btnText, { color: "#fff" }]}>{busy ? t("جاري التحميل...") : t("إرسال للمراجعة")}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {(status.status === "pending" || status.badge_active) ? (
        <TouchableOpacity onPress={withdraw} testID="kyc-withdraw" style={{ marginTop: 10 }}>
          <Text style={{ color: "#DC2626", fontWeight: "800", fontSize: 12 }}>
            {t("سحب الموافقة وحذف المستندات")}
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: radius.lg || 20, padding: 16, marginHorizontal: 16, marginBottom: 14 },
  title: { fontSize: 15, fontWeight: "900" },
  body: { fontSize: 12, lineHeight: 20, marginTop: 8 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { backgroundColor: "#059669", borderColor: "#059669" },
  chipText: { fontSize: 12, fontWeight: "800", color: colors.text },
  btn: { borderRadius: 12, paddingVertical: 12, alignItems: "center" },
  btnText: { fontSize: 13, fontWeight: "900" },
});
