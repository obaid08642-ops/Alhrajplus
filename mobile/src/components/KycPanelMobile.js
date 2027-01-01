/**
 * KYC identity-document badge (Task D) — mobile twin of web KycPanel.
 * Backend flag OFF by default pending owner legal sign-off: while
 * locked (S09) this stays visible, explains the legal closure, and
 * offers NO document/selfie upload. The badge
 * claims document review only, never a platform guarantee.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { View, Text, TextInput, TouchableOpacity, StyleSheet } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { BadgeCheck, ShieldCheck, Square, SquareCheck } from "lucide-react-native";
import api, { formatApiError } from "../api";
import { useI18n, tr as globalTr } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import { colors, radius, shadow } from "../theme";
import { kycLockState, KYC_LOCKED_TITLE_KEY, KYC_LOCKED_REASON_KEY, IDENTITY_BLOCKED_MEANING_KEY } from "../trust";

const DOC_LABELS = Object.freeze({
  national_id: "بطاقة هوية وطنية", // i18n-data: t() key
  iqama: "إقامة", // i18n-data: t() key
  emirates_id: "هوية إماراتية", // i18n-data: t() key
  civil_id: "بطاقة مدنية", // i18n-data: t() key
  qid: "بطاقة قطرية", // i18n-data: t() key
  cpr: "بطاقة هوية بحرينية", // i18n-data: t() key
  passport: "جواز سفر", // i18n-data: t() key
});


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
// Throwing getters / null or throwing contexts must never crash the
// KYC panel: every external read degrades, text falls back to Arabic.
const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const safeSet = (fn, v) => { try { if (typeof fn === "function") fn(v); } catch { /* degrade */ } };
const safeAlert = (...args) => {
  try { showFeedback(...args); } catch { /* degrade */ }
};
const CTRL_RE = /[\u0000-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const CTRL_TEST = /[\u0000-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
export function kycTextOf(v, cap) {
  const max = Number.isSafeInteger(cap) && cap > 0 ? cap : 200;
  if (typeof v === "string") return v.replace(CTRL_RE, "").trim().slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
export function kycDocTypesOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  let len = 0;
  try { len = Math.min(v.length, 50); } catch { return []; }
  for (let i = 0; i < len && out.length < 12; i++) {
    let d;
    try { d = v[i]; } catch { continue; }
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
  const rawStatus = safeGet(data, "status");
  const normStatus = typeof rawStatus === "string" && rawStatus.length <= 64
    ? rawStatus.trim().toLowerCase() : "";
  const status = /^[a-z_]{1,40}$/.test(normStatus) ? normStatus : "none";
  const consentVersion = kycTextOf(safeGet(data, "consent_version"), 64);
  return {
    enabled: safeGet(data, "enabled") === true,
    badge_active: safeGet(data, "badge_active") === true,
    status,
    document_types: kycDocTypesOf(safeGet(data, "document_types")),
    document_number_masked: kycTextOf(safeGet(data, "document_number_masked"), 64),
    consent_version: consentVersion || undefined,
  };
}
export function kycDocLabelKeyOf(d) {
  if (typeof d === "string" && Object.prototype.hasOwnProperty.call(DOC_LABELS, d)) {
    return DOC_LABELS[d];
  }
  return typeof d === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(d)
    ? d : DOC_LABELS.national_id;
}
export function kycCanSubmitOf(status, docType) {
  const s = kycRecordOf(status);
  const rawName = safeGet(s, "status");
  const name = typeof rawName === "string" && rawName.length <= 64
    ? rawName.trim().toLowerCase() : "";
  return safeGet(s, "enabled") === true && safeGet(s, "badge_active") === false
    && name !== "pending"
    && kycDocTypesOf(safeGet(s, "document_types")).includes(docType);
}
const KYC_IMAGE_MIMES = Object.freeze(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
export function kycImageDataUriOf(asset) {
  const a = kycRecordOf(asset);
  const b64 = safeGet(a, "base64");
  if (typeof b64 !== "string" || b64.length < 16 || b64.length > 12000000) return null;
  if (b64.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  const rawMime = safeGet(a, "mimeType");
  const mime = typeof rawMime === "string" ? rawMime.trim().toLowerCase() : "";
  return `data:${KYC_IMAGE_MIMES.includes(mime) ? mime : "image/jpeg"};base64,${b64}`;
}
export function kycTextTranslateOf(t, key) {
  try {
    const v = typeof t === "function" ? t(key) : null;
    if (typeof v === "string" && v.trim() && !CTRL_TEST.test(v.slice(0, 1000))) return v.slice(0, 1000);
  } catch (_) {}
  return typeof key === "string" ? key.slice(0, 1000) : "";
}
export function tr(key) {
  return kycTextTranslateOf(globalTr, key);
}
function kycColorOf(v) {
  return typeof v === "string" && v.trim() && v.trim().length <= 64
    && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : undefined;
}

export default function KycPanelMobile() { 
  const t = safeGet(useI18n(), "t");
  const tr = (key) => kycTextTranslateOf(t, key);
  const user = kycRecordOf(safeGet(useAuth(), "user"));
  let signedIn = false;
  try { signedIn = Object.keys(user).length > 0; } catch { signedIn = false; }
  const palette = kycRecordOf(safeGet(useThemeMode(), "palette"));
  const s = makeStyles_s(palette);
  const [status, setStatus] = useState(null);
  const [docType, setDocType] = useState("");
  const [docNumber, setDocNumber] = useState("");
  const [front, setFront] = useState(null); // base64
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const withdrawRef = useRef(false);
  const pickRef = useRef(false);
  const loadSeqRef = useRef(0);

  const load = useCallback(() => {
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    if (!signedIn) { safeSet(setStatus, null); return; }
    let pending;
    try {
      const get = safeGet(api, "get");
      if (typeof get !== "function") { safeSet(setStatus, null); return; }
      pending = Promise.resolve(get.call(api, "/users/me/kyc"));
    } catch { safeSet(setStatus, null); return; }
    pending.then((res) => {
      if (loadSeqRef.current !== seq) return;
      const next = kycStatusOf(safeGet(res, "data"));
      safeSet(setStatus, next);
      const types = next ? next.document_types : [];
      safeSet(setDocType, (prev) => (types.includes(prev) ? prev : (types[0] || "")));
    }).catch(() => { if (loadSeqRef.current === seq) safeSet(setStatus, null); });
  }, [signedIn]);
  useEffect(() => { try { load(); } catch { /* degrade */ } }, [load]);

  if (!status || typeof status !== "object" || Array.isArray(status)) return null;
  const statusName = safeGet(status, "status");
  const badgeActive = safeGet(status, "badge_active") === true;
  const docTypes = kycDocTypesOf(safeGet(status, "document_types"));
  const masked = kycTextOf(safeGet(status, "document_number_masked"), 64);
  const lock = kycLockState(status);

  const pickFront = async () => {
    // S09 hard guard: never open a document/selfie picker while locked.
    if (pickRef.current || busyRef.current || !kycLockState(status).canUpload) return;
    pickRef.current = true;
    try {
      const requestPerm = safeGet(ImagePicker, "requestMediaLibraryPermissionsAsync");
      const launch = safeGet(ImagePicker, "launchImageLibraryAsync");
      if (typeof requestPerm !== "function" || typeof launch !== "function") return;
      const perm = await requestPerm.call(ImagePicker);
      if (!perm || safeGet(perm, "granted") !== true) {
        // Denied photo access must explain itself (was a silent
        // dead tap); the settings path is the only way back.
        safeAlert(tr("إذن"), tr("نحتاج صلاحية الصور"));
        return;
      }
      const options = kycRecordOf(safeGet(ImagePicker, "MediaTypeOptions"));
      const res = await launch.call(ImagePicker, {
        mediaTypes: safeGet(options, "Images"),
        quality: 0.8, base64: true,
      });
      const assets = safeGet(res, "assets");
      let asset = null;
      if (Array.isArray(assets)) { try { asset = assets[0]; } catch { asset = null; } }
      const uri = kycImageDataUriOf(asset);
      if (uri) safeSet(setFront, uri);
    } catch (_) {} finally { pickRef.current = false; }
  };

  const submit = async () => {
    const number = typeof docNumber === "string"
      ? docNumber.replace(CTRL_RE, "").trim().slice(0, 40) : "";
    const frontOk = typeof front === "string" && front.length <= 12000100
      && /^data:image\/(jpeg|png|webp|heic|heif);base64,[A-Za-z0-9+/]+={0,2}$/.test(front);
    if (busy || busyRef.current || !kycCanSubmitOf(status, docType) || !frontOk
      || consent !== true || !number) return;
    busyRef.current = true;
    safeSet(setBusy, true);
    try {
      const post = safeGet(api, "post");
      if (typeof post !== "function") throw new Error("api");
      const res = await post.call(api, "/users/me/kyc", {
        document_type: docType,
        document_number: number,
        front_image_base64: front,
        consent,
        consent_version: kycTextOf(safeGet(status, "consent_version"), 64) || undefined,
      });
      safeSet(setStatus, kycStatusOf(safeGet(res, "data")));
      safeSet(setDocNumber, ""); safeSet(setFront, null); safeSet(setConsent, false);
    } catch (e) {
      let detail = "";
      try {
        const data = safeGet(safeGet(e, "response"), "data");
        detail = kycTextOf(formatApiError(safeGet(data, "detail")), 500);
      } catch { detail = ""; }
      safeAlert(tr("خطأ"), detail || tr("تعذر إرسال طلب التوثيق"));
    } finally { busyRef.current = false; safeSet(setBusy, false); }
  };

  const withdraw = () => {
    if (withdrawRef.current) return;
    safeAlert(withdrawLabel,
      tr("سحب الموافقة يحذف مستنداتك ويلغي الشارة. متابعة؟"), [
        { text: tr("إلغاء"), style: "cancel" },
        { text: tr("تأكيد"), style: "destructive", onPress: async () => {
          if (withdrawRef.current) return;
          withdrawRef.current = true;
          try {
            const del = safeGet(api, "delete");
            if (typeof del !== "function") return;
            const res = await del.call(api, "/users/me/kyc");
            safeSet(setStatus, kycStatusOf(safeGet(res, "data")));
          } catch (_) {} finally { withdrawRef.current = false; }
        } },
      ]);
  };

  const canSubmit = kycCanSubmitOf(status, docType);
  const input = [s.input, {
    backgroundColor: kycColorOf(safeGet(palette, "surfaceElevated")) || kycColorOf(safeGet(palette, "surface")),
    borderColor: kycColorOf(safeGet(palette, "border")), color: kycColorOf(safeGet(palette, "text")) }];
  const titleText = tr("توثيق الهوية بالمستند");
  const bodyText = tr("الشارة الخضراء تعني أن فريق المنصة راجع مستند هوية يطابق اسم الحساب وقت المراجعة فقط، وليست ضمانًا للبائع أو لأي تعامل. تُحذف صور المستند بعد ٣٠ يومًا من القرار، ولا يُحفظ رقم المستند كاملًا.");
  const pendingText = tr("طلبك بانتظار المراجعة");
  const docNumberLabel = tr("رقم المستند");
  const pickLabel = front ? tr("تم اختيار صورة المستند") : tr("صورة وجه المستند");
  const consentText = tr("أوافق صراحةً على معالجة صورة مستند هويتي ورقمه لغرض مراجعة التوثيق فقط، وأعلم أنه يمكنني سحب الموافقة وحذف المستندات في أي وقت.");
  const submitLabel = busy ? tr("جاري التحميل...") : tr("إرسال للمراجعة");
  const withdrawLabel = tr("سحب الموافقة وحذف المستندات");
  const submitDisabled = busy || !canSubmit || !front || !consent
    || !(typeof docNumber === "string" && docNumber.trim());

  return (
    <View style={[s.card, safeGet(shadow, "card"), { backgroundColor: kycColorOf(safeGet(palette, "surface")) }]} testID="kyc-panel">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <ShieldCheck size={24} color={palette.success} />
        <Text style={[s.title, { color: kycColorOf(safeGet(palette, "text")) }]}
          accessibilityRole="text" accessibilityLabel={titleText}>{titleText}</Text>
        {badgeActive ? <BadgeCheck size={20} color={palette.success} testID="kyc-badge-active" /> : null}
      </View>
      <Text style={[s.body, { color: kycColorOf(safeGet(palette, "textMuted")) }]}
        accessibilityRole="text" accessibilityLabel={bodyText}>
        {bodyText}
      </Text>
      {lock.locked ? (
        <View testID="kyc-locked" style={s.lockedBox}>
          <Text style={[s.body, { color: kycColorOf(safeGet(palette, "text")), fontWeight: "900" }]}
            accessibilityRole="text" accessibilityLabel={tr(KYC_LOCKED_TITLE_KEY)}>
            {tr(KYC_LOCKED_TITLE_KEY)}
          </Text>
          <Text style={[s.body, { color: kycColorOf(safeGet(palette, "textMuted")) }]}
            accessibilityRole="text" accessibilityLabel={tr(KYC_LOCKED_REASON_KEY)}>
            {tr(KYC_LOCKED_REASON_KEY)}
          </Text>
          <Text style={[s.body, { color: kycColorOf(safeGet(palette, "textMuted")) }]}
            accessibilityRole="text" accessibilityLabel={tr(IDENTITY_BLOCKED_MEANING_KEY)}>
            {tr(IDENTITY_BLOCKED_MEANING_KEY)}
          </Text>
        </View>
      ) : null}
      {statusName === "pending" ? (
        <Text style={[s.body, { color: kycColorOf(safeGet(palette, "text")), fontWeight: "800" }]} testID="kyc-status"
          accessibilityRole="text" accessibilityLabel={pendingText}>
          {pendingText}{masked ? ` · ${masked}` : ""}
        </Text>
      ) : null}
      {canSubmit ? (
        <View style={{ gap: 10, marginTop: 10 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {docTypes.map((d) => {
              const chipLabel = tr(kycDocLabelKeyOf(d));
              return (
              <TouchableOpacity key={d} disabled={!!busy} onPress={() => safeSet(setDocType, d)}
                testID={`kyc-doc-type-${d}`}
                accessibilityRole="button" accessibilityLabel={chipLabel}
                accessibilityState={{ selected: docType === d, disabled: !!busy }}
                style={[s.chip, docType === d && s.chipActive]}>
                <Text style={[s.chipText, docType === d && { color: palette.onSuccess }]}>
                  {chipLabel}
                </Text>
              </TouchableOpacity>
              );
            })}
          </View>
          <TextInput value={typeof docNumber === "string" ? docNumber : ""} onChangeText={(v) => safeSet(setDocNumber, typeof v === "string" ? v.replace(CTRL_RE, "").slice(0, 40) : "")}
            placeholder={docNumberLabel} placeholderTextColor={kycColorOf(safeGet(palette, "textMuted"))}
            accessibilityLabel={docNumberLabel}
            style={input} testID="kyc-doc-number" maxLength={40} />
          <TouchableOpacity onPress={pickFront} disabled={!!busy} testID="kyc-pick-front"
            accessibilityRole="button" accessibilityLabel={pickLabel}
            accessibilityState={{ disabled: !!busy }}
            style={[s.btn, { backgroundColor: kycColorOf(safeGet(palette, "surfaceElevated")) || kycColorOf(safeGet(palette, "surface")) }]}>
            <Text style={[s.btnText, { color: kycColorOf(safeGet(palette, "text")) }]}>
              {pickLabel}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => safeSet(setConsent, (prev) => prev !== true)} disabled={!!busy} testID="kyc-consent"
            accessibilityRole="checkbox" accessibilityLabel={consentText}
            accessibilityState={{ checked: consent === true, disabled: !!busy }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 48 }}>
              {consent ? <SquareCheck size={22} color={palette.primaryText} /> : <Square size={22} color={palette.textMuted} />}
              <Text style={[s.body, { flex: 1, color: kycColorOf(safeGet(palette, "textMuted")) }]}>{consentText}</Text>
            </View>
          </TouchableOpacity>
          <TouchableOpacity onPress={submit} disabled={submitDisabled}
            accessibilityRole="button" accessibilityLabel={submitLabel}
            accessibilityState={{ disabled: submitDisabled, busy: !!busy }}
            testID="kyc-submit" style={[s.btn, { backgroundColor: palette.success, opacity: busy || !front || !consent ? 0.5 : 1 }]}>
            <Text style={[s.btnText, { color: palette.onSuccess }]}>{submitLabel}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {(statusName === "pending" || badgeActive) ? (
        <TouchableOpacity onPress={withdraw} testID="kyc-withdraw" style={{ marginTop: 10 }}
          accessibilityRole="button" accessibilityLabel={withdrawLabel}>
          <Text style={{ color: palette.danger, fontWeight: "700", fontSize: 12 }}>
            {tr("سحب الموافقة وحذف المستندات")}
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const makeStyles_s = (palette) => StyleSheet.create({
  card: { borderRadius: (Number.isFinite(safeGet(radius, "lg")) && safeGet(radius, "lg") > 0 ? safeGet(radius, "lg") : 20), padding: 16, marginHorizontal: 16, marginBottom: 14 },
  title: { fontSize: 16, fontWeight: "700" },
  body: { fontSize: 12, lineHeight: 20, marginTop: 8 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  chip: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderColor: kycColorOf(safeGet(colors, "border")), borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { backgroundColor: palette.success, borderColor: palette.success },
  chipText: { fontSize: 12, fontWeight: "700", color: kycColorOf(safeGet(colors, "text")) },
  btn: { borderRadius: 12, paddingVertical: 12, alignItems: "center" },
  btnText: { fontSize: 14, fontWeight: "700" },
  lockedBox: { borderWidth: 1, borderColor: palette.warningBg, backgroundColor: palette.warningBg, borderRadius: 14, padding: 10, marginTop: 10 },
});
