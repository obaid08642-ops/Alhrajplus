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


// KYC status arrives from the API: only strict booleans may show the
// badge/form (enabled/badge_active "false" strings were truthy and
// rendered the badge + withdraw, a string status rendered the panel
// while disabled, string document_types crashed .map after seeding
// docType with its first character, "constructor" resolved through
// the DOC_LABELS prototype into t(), object masked numbers rendered
// "[object Object]", and an unbounded/non-string picker base64 or a
// crafted mimeType was interpolated straight into a data URI).
export function kycRecordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
export function kycTextOf(v, cap) {
  const max = Number.isSafeInteger(cap) && cap > 0 ? cap : 200;
  if (typeof v === "string") return v.trim().slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
export function kycDocTypesOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  const scan = Math.min(v.length, 50);
  for (let i = 0; i < scan && out.length < 12; i++) {
    const d = v[i];
    if (typeof d !== "string") continue;
    const key = d.trim();
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) continue;
    if (["constructor", "prototype", "toString", "hasOwnProperty", "valueOf"].includes(key)) continue;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}
export function kycStatusOf(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const status = typeof data.status === "string"
    && /^[a-z_]{1,40}$/.test(data.status.trim()) ? data.status.trim() : "none";
  const consentVersion = kycTextOf(data.consent_version, 64);
  return {
    ...data,
    enabled: data.enabled === true,
    badge_active: data.badge_active === true,
    status,
    document_types: kycDocTypesOf(data.document_types),
    document_number_masked: kycTextOf(data.document_number_masked, 64),
    consent_version: consentVersion || undefined,
  };
}
export function kycDocLabelKeyOf(d) {
  return Object.prototype.hasOwnProperty.call(DOC_LABELS, d) ? DOC_LABELS[d] : d;
}
export function kycCanSubmitOf(status, docType) {
  const s = kycRecordOf(status);
  return s.enabled === true && s.badge_active === false
    && s.status !== "pending"
    && kycDocTypesOf(s.document_types).includes(docType);
}
const KYC_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
export function kycImageDataUriOf(asset) {
  const a = kycRecordOf(asset);
  const b64 = a.base64;
  if (typeof b64 !== "string" || b64.length < 16 || b64.length > 12000000) return null;
  if (b64.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  const mime = typeof a.mimeType === "string" ? a.mimeType.trim().toLowerCase() : "";
  return `data:${KYC_IMAGE_MIMES.includes(mime) ? mime : "image/jpeg"};base64,${b64}`;
}
export function kycTextTranslateOf(t, key) {
  try {
    const v = typeof t === "function" ? t(key) : null;
    if (typeof v === "string" && v.trim()) return v.slice(0, 1000);
  } catch (_) {}
  return key;
}
function kycColorOf(v) {
  return typeof v === "string" && v.trim() && v.trim().length <= 64
    && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : undefined;
}

export default function KycPanelMobile() {
  const { t } = kycRecordOf(useI18n());
  const { user } = kycRecordOf(useAuth());
  const signedIn = Object.keys(kycRecordOf(user)).length > 0;
  const palette = kycRecordOf(kycRecordOf(useThemeMode()).palette);
  const [status, setStatus] = useState(null);
  const [docType, setDocType] = useState("");
  const [docNumber, setDocNumber] = useState("");
  const [front, setFront] = useState(null); // base64
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!signedIn) { setStatus(null); return; }
    api.get("/users/me/kyc").then(({ data }) => {
      const next = kycStatusOf(data);
      setStatus(next);
      const types = next ? next.document_types : [];
      setDocType((prev) => (types.includes(prev) ? prev : (types[0] || "")));
    }).catch(() => setStatus(null));
  }, [signedIn]);
  useEffect(() => { load(); }, [load]);

  if (!status) return null;
  if (!status.enabled && status.status === "none" && !status.badge_active) return null;

  const pickFront = async () => {
    try {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm || perm.granted !== true) return;
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.8, base64: true,
    });
    const asset = Array.isArray(res?.assets) ? res.assets[0] : null;
    const uri = kycImageDataUriOf(asset);
    if (uri) setFront(uri);
    } catch (_) {}
  };

  const submit = async () => {
    if (busy || !kycCanSubmitOf(status, docType) || !front
      || consent !== true || !docNumber.trim()) return;
    setBusy(true);
    try {
      const { data } = await api.post("/users/me/kyc", {
        document_type: docType,
        document_number: docNumber.trim(),
        front_image_base64: front,
        consent,
        consent_version: status.consent_version,
      });
      setStatus(kycStatusOf(data));
      setDocNumber(""); setFront(null); setConsent(false);
    } catch (e) {
      Alert.alert(kycTextTranslateOf(t, "خطأ"), kycTextOf(formatApiError(e?.response?.data?.detail), 500) || kycTextTranslateOf(t, "تعذر إرسال طلب التوثيق"));
    } finally { setBusy(false); }
  };

  const withdraw = () => {
    Alert.alert(kycTextTranslateOf(t, "سحب الموافقة وحذف المستندات"),
      kycTextTranslateOf(t, "سحب الموافقة يحذف مستنداتك ويلغي الشارة. متابعة؟"), [
        { text: kycTextTranslateOf(t, "إلغاء"), style: "cancel" },
        { text: kycTextTranslateOf(t, "تأكيد"), style: "destructive", onPress: async () => {
          try {
            const { data } = await api.delete("/users/me/kyc");
            setStatus(kycStatusOf(data));
          } catch (_) {}
        } },
      ]);
  };

  const canSubmit = kycCanSubmitOf(status, docType);
  const input = [s.input, {
    backgroundColor: kycColorOf(palette.surfaceElevated) || kycColorOf(palette.surface),
    borderColor: kycColorOf(palette.border), color: kycColorOf(palette.text) }];

  return (
    <View style={[s.card, kycRecordOf(shadow).card, { backgroundColor: kycColorOf(palette.surface) }]} testID="kyc-panel">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <ShieldCheck size={22} color="#059669" />
        <Text style={[s.title, { color: kycColorOf(palette.text) }]}>{kycTextTranslateOf(t, "توثيق الهوية بالمستند")}</Text>
        {status.badge_active ? <BadgeCheck size={18} color="#059669" testID="kyc-badge-active" /> : null}
      </View>
      <Text style={[s.body, { color: kycColorOf(palette.textMuted) }]}>
        {kycTextTranslateOf(t, "الشارة الخضراء تعني أن فريق المنصة راجع مستند هوية يطابق اسم الحساب وقت المراجعة فقط، وليست ضمانًا للبائع أو لأي تعامل. تُحذف صور المستند بعد ٣٠ يومًا من القرار، ولا يُحفظ رقم المستند كاملًا.")}
      </Text>
      {status.status === "pending" ? (
        <Text style={[s.body, { color: kycColorOf(palette.text), fontWeight: "800" }]} testID="kyc-status">
          {kycTextTranslateOf(t, "طلبك بانتظار المراجعة")}{status.document_number_masked ? ` · ${status.document_number_masked}` : ""}
        </Text>
      ) : null}
      {canSubmit ? (
        <View style={{ gap: 10, marginTop: 10 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {status.document_types.map((d) => (
              <TouchableOpacity key={d} onPress={() => setDocType(d)}
                testID={`kyc-doc-type-${d}`}
                style={[s.chip, docType === d && s.chipActive]}>
                <Text style={[s.chipText, docType === d && { color: "#fff" }]}>
                  {kycTextTranslateOf(t, kycDocLabelKeyOf(d))}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <TextInput value={docNumber} onChangeText={(v) => setDocNumber(typeof v === "string" ? v.slice(0, 40) : "")}
            placeholder={kycTextTranslateOf(t, "رقم المستند")} placeholderTextColor={kycColorOf(palette.textMuted)}
            style={input} testID="kyc-doc-number" maxLength={40} />
          <TouchableOpacity onPress={pickFront} testID="kyc-pick-front" style={[s.btn, { backgroundColor: kycColorOf(palette.surfaceElevated) || kycColorOf(palette.surface) }]}>
            <Text style={[s.btnText, { color: kycColorOf(palette.text) }]}>
              {front ? kycTextTranslateOf(t, "تم اختيار صورة المستند") : kycTextTranslateOf(t, "صورة وجه المستند")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setConsent(!consent)} testID="kyc-consent"
            accessibilityRole="checkbox" accessibilityState={{ checked: consent }}>
            <Text style={[s.body, { color: kycColorOf(palette.textMuted) }]}>
              {consent ? "☑ " : "☐ "}
              {kycTextTranslateOf(t, "أوافق صراحةً على معالجة صورة مستند هويتي ورقمه لغرض مراجعة التوثيق فقط، وأعلم أنه يمكنني سحب الموافقة وحذف المستندات في أي وقت.")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={submit} disabled={busy || !canSubmit || !front || !consent || !docNumber.trim()}
            testID="kyc-submit" style={[s.btn, { backgroundColor: "#059669", opacity: busy || !front || !consent ? 0.5 : 1 }]}>
            <Text style={[s.btnText, { color: "#fff" }]}>{busy ? kycTextTranslateOf(t, "جاري التحميل...") : kycTextTranslateOf(t, "إرسال للمراجعة")}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {(status.status === "pending" || status.badge_active) ? (
        <TouchableOpacity onPress={withdraw} testID="kyc-withdraw" style={{ marginTop: 10 }}>
          <Text style={{ color: "#DC2626", fontWeight: "800", fontSize: 12 }}>
            {kycTextTranslateOf(t, "سحب الموافقة وحذف المستندات")}
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: (radius && Number.isFinite(radius.lg) && radius.lg > 0 ? radius.lg : 20), padding: 16, marginHorizontal: 16, marginBottom: 14 },
  title: { fontSize: 15, fontWeight: "900" },
  body: { fontSize: 12, lineHeight: 20, marginTop: 8 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  chip: { borderWidth: 1, borderColor: kycColorOf(colors?.border), borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { backgroundColor: "#059669", borderColor: "#059669" },
  chipText: { fontSize: 12, fontWeight: "800", color: kycColorOf(colors?.text) },
  btn: { borderRadius: 12, paddingVertical: 12, alignItems: "center" },
  btnText: { fontSize: 13, fontWeight: "900" },
});
