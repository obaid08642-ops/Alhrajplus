import { useEffect, useMemo, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { View, Text, TextInput, TouchableOpacity, StyleSheet, ActivityIndicator, ScrollView, I18nManager } from "react-native";
import { ShieldCheck, Smartphone, ArrowLeft, ArrowRight } from "lucide-react-native";
import { useNavigation } from "@react-navigation/native";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { colors } from "../theme";
import api from "../api";
import { toLatinDigits } from "../latinDigits";
import { phoneChannelRefusal, PHONE_PROOF_KEY, PHONE_TELEGRAM_UNAVAILABLE_KEY, PHONE_NO_CHANNEL_REFUSAL_KEY, PHONE_TELEGRAM_PENDING_KEY, PHONE_MEANING_KEY } from "../trust";

const safeGet=(o,k)=>{try{return o&&typeof o==="object"?o[k]:undefined;}catch(_){return undefined;}};
const asObj=(v)=>v&&typeof v==="object"&&!Array.isArray(v)?v:null;
const str=(v,max)=>typeof v==="string"?v.slice(0,max):"";
const idVal=(v)=>{if(typeof v==="number"&&Number.isFinite(v))return v;if(typeof v==="string"&&v.trim())return v.trim().slice(0,128);return null;};
const tryCall=(fn,fb)=>{try{const v=fn();return v===undefined?fb:v;}catch(_){return fb;}};

const detailText=(e,fb)=>{const d=str(safeGet(safeGet(safeGet(e,"response"),"data"),"detail"),300);return d||fb;};

export default function PhoneVerificationScreen() { 
  const authCtx = asObj(useAuth());
  const user = asObj(safeGet(authCtx, "user"));
  const refresh = safeGet(authCtx, "refresh");
  const i18nCtx = asObj(useI18n());
  const tRaw = safeGet(i18nCtx, "t");
  const t = typeof tRaw === "function" ? (k) => { const v = tryCall(() => tRaw(k), k); return typeof v === "string" && v ? v : k; } : (k) => k;
  const themeCtx = asObj(useThemeMode());
  const palette = asObj(safeGet(themeCtx, "palette")) || {};
  const s = makeStyles_s(palette);
  const nav = asObj(useNavigation());
  const safeColors = asObj(tryCall(() => colors, null)) || {};
  const userPhone = str(safeGet(user, "phone"), 32);
  const verified = safeGet(user, "phone_verified") === true;
  const countryCode = str(safeGet(user, "country_code"), 8) || undefined;
  const verifiedPhone = str(safeGet(user, "phone_full"), 32) || userPhone;
  const [phone, setPhone] = useState(userPhone);
  const [code, setCode] = useState("");
  const [stage, setStage] = useState(verified ? "verified" : "entry");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [last4, setLast4] = useState("");
  const [channel, setChannel] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const busyRef = useRef(false);
  const codeRef = useRef(null);
  const autoRef = useRef("");
  const phoneClean = str(phone, 32);
  const codeClean = str(code, 10).replace(/\D/g, "").slice(0, 10);
  const stageClean = stage === "confirm" || stage === "verified" ? stage : "entry";
  const busyClean = busy === true;
  const errorClean = str(error, 300);
  const last4Clean = str(last4, 4).replace(/\D/g, "").slice(0, 4);
  const heading = useMemo(() => verified ? t("رقم الهاتف موثّق") : t("توثيق رقم الهاتف"), [verified, t]);
  const guestLogin = () => { tryCall(() => { const navFn = safeGet(nav, "navigate"); if (typeof navFn === "function") navFn.call(nav, "Login", { returnTo: "PhoneVerification" }); }, undefined); };
  const onPhoneChange = (v) => setPhone(toLatinDigits(str(v, 32)));
  const onCodeChange = (v) => setCode(toLatinDigits(str(v, 10)).replace(/\D/g, "").slice(0, 10));
  const changeNumber = () => { setStage("entry"); setCode(""); setError(""); };

  const start = async () => {
    if (busyRef.current) return false;
    const normalized = phoneClean.replace(/[^\d+]/g, "");
    const digits = normalized.replace(/\D/g, "");
    if (digits.length < 6 || digits.length > 15) {
      setError(t("أدخل رقم هاتف صالحًا"));
      return false;
    }
    busyRef.current = true;
    setBusy(true); setError("");
    try {
      const res = await api.post("/auth/phone-verification/start", { phone: normalized, country_code: countryCode });
      const data = asObj(safeGet(res, "data"));
      setLast4(str(safeGet(data, "phone_last4"), 4).replace(/\D/g, "").slice(0, 4));
      setChannel(safeGet(data, "channel") === "telegram_contact" ? "telegram_contact" : "sms_otp");
      setStage("confirm");
      setCooldown(60);
      setTimeout(() => codeRef.current?.focus(), 250);
      return true;
    } catch (e) {
      setError(phoneChannelRefusal(e) ? t(PHONE_NO_CHANNEL_REFUSAL_KEY) : detailText(e, t("تعذر إرسال رمز التحقق")));
      return false;
    } finally { busyRef.current = false; setBusy(false); }
  };

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const id = setTimeout(() => setCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);
  // A complete 6-digit code confirms itself (once per distinct code).
  useEffect(() => {
    if (stageClean !== "confirm" || channel === "telegram_contact" || busyClean) return;
    if (!/^\d{6}$/.test(codeClean)) { autoRef.current = ""; return; }
    if (autoRef.current === codeClean) return;
    autoRef.current = codeClean;
    confirm();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeClean, stageClean, channel]);

  const confirm = async () => {
    if (busyRef.current) return false;
    if (channel !== "telegram_contact" && !/^\d{4,10}$/.test(codeClean.trim())) {
      setError(t("أدخل رمز التحقق الصحيح"));
      return false;
    }
    busyRef.current = true;
    setBusy(true); setError("");
    try {
      await api.post("/auth/phone-verification/confirm", { phone: phoneClean, code: codeClean.trim(), country_code: countryCode });
      if (typeof refresh === "function") { try { await refresh(); } catch (_) {} }
      setStage("verified");
      tryCall(() => showFeedback(t("تم التحقق"), t("أصبح رقم حسابك صالحًا للاستخدام في الإعلانات")), undefined);
      return true;
    } catch (e) {
      setError(phoneChannelRefusal(e) ? t(PHONE_NO_CHANNEL_REFUSAL_KEY) : detailText(e, t("تعذر تأكيد رمز التحقق")));
      return false;
    } finally { busyRef.current = false; setBusy(false); }
  };

  if (!user) {
    return <View testID="phone-verification-guest" style={[s.wrap, { backgroundColor: palette.bg, alignItems: "center", justifyContent: "center" }]}>
      <ShieldCheck size={40} color={safeColors.primary} />
      <Text accessibilityRole="header" style={[s.title, { color: palette.text, marginTop: 16 }]}>{t("توثيق رقم الهاتف")}</Text>
      <TouchableOpacity testID="phone-verification-guest-login-btn" accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={guestLogin} style={[s.submit, { backgroundColor: safeColors.primary, paddingHorizontal: 28, marginTop: 18 }]}><Text style={s.submitText}>{t("تسجيل الدخول")}</Text></TouchableOpacity>
    </View>;
  }

  return <ScrollView contentContainerStyle={[s.wrap, { backgroundColor: palette.bg }]} keyboardShouldPersistTaps="handled">
    <View style={[s.icon, { backgroundColor: `${safeColors.primary}18` }]}><ShieldCheck size={31} color={safeColors.primary} /></View>
    <Text accessibilityRole="header" style={[s.title, { color: palette.text }]}>{heading}</Text>
    <Text style={[s.subtitle, { color: palette.textMuted }]}>{t("لن يظهر رقم الحساب في الإعلانات إلا بعد تأكيده برسالة SMS.")}</Text>
    <Text testID="phone-proof-note" style={[s.note, { color: palette.textMuted, marginTop: 0, marginBottom: 18 }]}>{t(PHONE_PROOF_KEY)} {t(PHONE_TELEGRAM_UNAVAILABLE_KEY)} {t(PHONE_MEANING_KEY)}</Text>
    {stageClean === "verified" ? <View style={[s.success, { backgroundColor: palette.successBg }]}><ShieldCheck size={22} color={palette.success} /><View style={{ flex: 1 }}><Text style={s.successTitle}>{t("تم توثيق الهاتف")}</Text><Text style={s.successSub}>{verifiedPhone}</Text></View></View> : <>
      <Text style={[s.label, { color: palette.text }]}>{t("رقم الهاتف")}</Text>
      <View style={[s.inputWrap, { backgroundColor: palette.surface, borderColor: palette.border }]}><Smartphone size={21} color={safeColors.primary} /><TextInput testID="phone-verification-phone" accessibilityLabel={t("أدخل رقمك بدون مسافات")} accessibilityState={{ disabled: busyClean || stageClean === "confirm" }} value={phoneClean} onChangeText={onPhoneChange} keyboardType="phone-pad" placeholder={t("أدخل رقمك بدون مسافات")} placeholderTextColor={palette.textMuted} style={[s.input, { color: palette.text }]} textAlign="left" editable={!busyClean && stageClean !== "confirm"} autoComplete="tel" textContentType="telephoneNumber" returnKeyType="send" onSubmitEditing={start} /></View>
      {stageClean === "confirm" && channel === "telegram_contact" && <Text testID="phone-telegram-pending" style={[s.note, { color: palette.textMuted }]}>{t(PHONE_TELEGRAM_PENDING_KEY)}</Text>}
      {stageClean === "confirm" && channel !== "telegram_contact" && <><Text style={[s.label, { color: palette.text }]}>{t("رمز التحقق")}{last4Clean ? ` ••••${last4Clean}` : ""}</Text><TextInput ref={codeRef} testID="phone-verification-code" accessibilityLabel={t("رمز التحقق")} accessibilityState={{ disabled: busyClean }} value={codeClean} onChangeText={onCodeChange} keyboardType="number-pad" maxLength={10} placeholder="123456" placeholderTextColor={palette.textMuted} style={[s.codeInput, { backgroundColor: palette.surface, color: palette.text, borderColor: palette.border }]} textAlign="center" autoComplete="one-time-code" textContentType="oneTimeCode" autoFocus returnKeyType="go" onSubmitEditing={confirm} /></>}
      {!!errorClean && <Text testID="phone-verification-error" accessibilityRole="alert" style={s.error}>{errorClean}</Text>}
      <TouchableOpacity testID="phone-verification-submit" accessibilityRole="button" accessibilityLabel={stageClean === "confirm" ? t("تأكيد الرمز") : t("إرسال رمز التحقق")} accessibilityState={{ disabled: busyClean, busy: busyClean }} onPress={stageClean === "confirm" ? confirm : start} disabled={busyClean} style={[s.submit, { backgroundColor: safeColors.primary }, busyClean && { opacity: .6 }]}>{busyClean ? <ActivityIndicator color={palette.onPrimary} /> : <><Text style={s.submitText}>{stageClean === "confirm" ? t("تأكيد الرمز") : t("إرسال رمز التحقق")}</Text>{I18nManager.isRTL ? <ArrowLeft size={20} color={palette.onPrimary} /> : <ArrowRight size={20} color={palette.onPrimary} />}</>}</TouchableOpacity>
      {stageClean === "confirm" && channel !== "telegram_contact" && <TouchableOpacity testID="phone-verification-resend" accessibilityRole="button" accessibilityLabel={t("إعادة إرسال الرمز")} accessibilityState={{ disabled: busyClean || cooldown > 0 }} disabled={busyClean || cooldown > 0} onPress={() => { setCode(""); autoRef.current = ""; start(); }} style={s.link}><Text style={{ color: cooldown > 0 ? palette.textMuted : safeColors.primary, fontWeight: "800" }}>{cooldown > 0 ? `${t("إعادة إرسال الرمز")} (${cooldown})` : t("إعادة إرسال الرمز")}</Text></TouchableOpacity>}
      {stageClean === "confirm" && <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تغيير الرقم")} onPress={changeNumber} style={s.link}><Text style={{ color: safeColors.primaryText, fontWeight: "800" }}>{t("تغيير الرقم")}</Text></TouchableOpacity>}
    </>}
    <Text style={[s.note, { color: palette.textMuted }]}>{t(PHONE_NO_CHANNEL_REFUSAL_KEY)}</Text>
  </ScrollView>;
}

const makeStyles_s = (palette) => StyleSheet.create({
  wrap: { flexGrow: 1, padding: 22, paddingTop: 42 }, icon: { width: 64, height: 64, borderRadius: 22, alignItems: "center", justifyContent: "center", alignSelf: "center", marginBottom: 16 }, title: { fontSize: 23, fontWeight: "900", textAlign: "center" }, subtitle: { fontSize: 14, lineHeight: 21, textAlign: "center", marginTop: 9, marginBottom: 26 }, label: { fontSize: 14, fontWeight: "800", textAlign: "auto", marginBottom: 8 }, inputWrap: { borderWidth: 1, borderRadius: 15, paddingHorizontal: 13, alignItems: "center", flexDirection: "row", marginBottom: 17 }, input: { flex: 1, height: 50, fontSize: 16, marginStart: 10 }, codeInput: { borderWidth: 1, borderRadius: 15, height: 56, fontSize: 22, fontWeight: "900", letterSpacing: 7, marginBottom: 16 }, submit: { minHeight: 52, borderRadius: 15, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8, marginTop: 4 }, submitText: { color: palette.onPrimary, fontWeight: "900", fontSize: 16 }, error: { color: palette.danger, fontSize: 14, textAlign: "auto", marginBottom: 12 }, link: { alignSelf: "center", minHeight: 48, justifyContent: "center", paddingHorizontal: 14 }, note: { fontSize: 12, lineHeight: 18, textAlign: "center", marginTop: 20 }, success: { borderRadius: 16, padding: 15, flexDirection: "row", alignItems: "center", gap: 11 }, successTitle: { color: palette.success, fontSize: 14, fontWeight: "900" }, successSub: { color: palette.success, fontSize: 12, marginTop: 3 },
});
