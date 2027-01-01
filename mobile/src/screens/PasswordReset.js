import { useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { View, Text, TextInput, TouchableOpacity, StyleSheet, ScrollView, KeyboardAvoidingView, Platform } from "react-native";
import api, { formatApiError } from "../api";
import { theme, shadow } from "../theme";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { normalizeProviders, resendOutcome } from "../accountJourney";
import { useThemeMode } from "../ThemeContext";

// Password capability gate (S10/U-119): forgot/reset are dead ends
// when the server runs otp_only, so a deep link into them shows an
// honest notice + sign-in route instead of a form ending in 503.
function usePasswordCapability() {
  const [state, setState] = useState("loading");
  useEffect(() => {
    let alive = true;
    api.get("/auth/providers")
      .then(({ data }) => { if (alive) setState(normalizeProviders(data).passwordReset ? "yes" : "no"); })
      .catch(() => { if (alive) setState("no"); });
    return () => { alive = false; };
  }, []);
  return state;
}
function PasswordUnavailable({ navigation }) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const { t } = useI18n();
  return <View style={[styles.scroll, { justifyContent: "center" }]} testID="password-unavailable"><View style={styles.card}>
    <Text style={styles.title}>{t("كلمة المرور غير مفعّلة")}</Text>
    <Text style={styles.success}>{t("الدخول بكلمة المرور غير مفعّل. استخدم رمز البريد أو إحدى طرق الدخول المتاحة.")}</Text>
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => goTo(navigation, "Login")} style={styles.btn} testID="password-unavailable-login">
      <Text style={styles.btnText}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View></View>;
}
function goTo(navigation, route) {
  try { if (typeof navigation?.navigate === "function") navigation.navigate(route); } catch (_) {}
}
function errText(e, fallback) {
  try {
    const m = formatApiError(e);
    if (typeof m === "string" && m) return m;
  } catch (_) {}
  return fallback;
}
export function ForgotPasswordScreen({
  navigation
}) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const { t } = useI18n();
  const passwordCapability = usePasswordCapability();

  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
  const busyRef = useRef(false);
  const aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const submit = async () => {
    const cleanEmail = email.trim();
    if (busyRef.current || !cleanEmail) return;
    busyRef.current = true;
    setErr("");
    setBusy(true);
    try {
      await api.post("/auth/forgot-password", {
        email: cleanEmail
      });
      if (aliveRef.current) setDone(true);
    } catch (e) {
      if (aliveRef.current) setErr(errText(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  if (passwordCapability === "no") return <PasswordUnavailable navigation={navigation} />;
  return <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}><ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
            <View style={styles.card}>
                <Text style={styles.title}>{t("نسيت كلمة المرور؟")}</Text>
                {err ? <Text style={styles.err}>{err}</Text> : null}
                {done ? <>
                        <Text style={styles.success}>{t("تحقق من بريدك الإلكتروني للرابط")}</Text>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إعادة تعيين كلمة المرور")} onPress={() => goTo(navigation, "ResetPassword")} style={styles.btn}>
                            <Text style={styles.btnText}>{t("إعادة تعيين كلمة المرور")}</Text>
                        </TouchableOpacity>
                    </> : <>
                        <TextInput accessibilityLabel={t("البريد الإلكتروني")} placeholder={t("البريد الإلكتروني")} placeholderTextColor={palette.textMuted} value={email} maxLength={254} onChangeText={(v) => setEmail(v.slice(0, 254))} autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" keyboardType="email-address" style={styles.input} testID="mobile-forgot-email" autoFocus
                            returnKeyType="send" onSubmitEditing={submit} />
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إرسال رابط الاستعادة")} accessibilityState={{ disabled: busy || !email.trim(), busy }} onPress={submit} disabled={busy || !email.trim()} style={[styles.btn, (busy || !email.trim()) && styles.btnDisabled]} testID="mobile-forgot-submit">
                            <Text style={styles.btnText}>{busy ? "..." : t("إرسال رابط الاستعادة")}</Text>
                        </TouchableOpacity>
                    </>}
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => goTo(navigation, "Login")} style={{
        marginTop: 12,
        alignItems: "center"
      }}>
                    <Text style={{
          color: palette.primaryText,
          fontWeight: "700"
        }}>{t("تسجيل الدخول")}</Text>
                </TouchableOpacity>
            </View>
        </ScrollView></KeyboardAvoidingView>;
}
export function ResetPasswordScreen({
  navigation,
  route
}) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const { t } = useI18n();
  const passwordCapability = usePasswordCapability();
  const [token, setToken] = useState(String(route?.params?.token || "")); // deep-link ?token= was dropped
  const pwRef = useRef(null);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const busyRef = useRef(false);
  const aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const submit = async () => {
    const cleanToken = token.trim();
    if (busyRef.current || !cleanToken || pw.length < 8 || pw.length > 128) return;
    busyRef.current = true;
    setErr("");
    setBusy(true);
    try {
      await api.post("/auth/reset-password", {
        token: cleanToken,
        new_password: pw
      });
      showFeedback(t("تم تغيير كلمة المرور بنجاح"));
      goTo(navigation, "Login");
    } catch (e) {
      if (aliveRef.current) setErr(errText(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  if (passwordCapability === "no") return <PasswordUnavailable navigation={navigation} />;
  return <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}><ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
            <View style={styles.card}>
                <Text style={styles.title}>{t("إعادة تعيين كلمة المرور")}</Text>
                {err ? <Text style={styles.err}>{err}</Text> : null}
                <TextInput accessibilityLabel={t("رمز التحقق")} placeholder={t("رمز التحقق")} placeholderTextColor={palette.textMuted} value={token} maxLength={4096} onChangeText={(v) => setToken(v.slice(0, 4096))} autoCapitalize="none" autoCorrect={false} autoComplete="one-time-code" textContentType="oneTimeCode" style={styles.input} testID="mobile-reset-token"
                    autoFocus={!token} returnKeyType="next"
                    onSubmitEditing={() => pwRef.current?.focus()} />
                <TextInput accessibilityLabel={t("كلمة المرور الجديدة")} placeholder={t("كلمة المرور الجديدة")} placeholderTextColor={palette.textMuted} value={pw} onChangeText={setPw} secureTextEntry autoComplete="new-password" textContentType="newPassword" style={styles.input} maxLength={128} testID="mobile-reset-password"
                    ref={pwRef} autoFocus={!!token} returnKeyType="go"
                    onSubmitEditing={submit} />
                {pw.length > 0 && pw.length < 8 ? (
                    <Text style={styles.hint}>{t("كلمة المرور 8 أحرف على الأقل")}</Text>
                ) : null}
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("حفظ")} accessibilityState={{ disabled: busy || !token.trim() || pw.length < 8, busy }} onPress={submit} disabled={busy || !token.trim() || pw.length < 8} style={[styles.btn, (busy || !token.trim() || pw.length < 8) && styles.btnDisabled]} testID="mobile-reset-submit">
                    <Text style={styles.btnText}>{busy ? "..." : t("حفظ")}</Text>
                </TouchableOpacity>
            </View>
        </ScrollView></KeyboardAvoidingView>;
}
// Mirror of web VerifyEmailPage hygiene: the token is single-use, so
// it is validated (string only, bounded, no whitespace/control/bidi)
// and processed exactly once per token value — a remount or effect
// re-run must not burn it twice and flip success into a false error.
// Server copy is untrusted display text: bounded + bidi/control-free.
const VERIFY_BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;
function cleanVerifyToken(v) {
  if (typeof v !== "string") return null;
  const clean = v.trim();
  return clean.length > 0 && clean.length <= 4096 &&
    !/[\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/.test(clean)
    ? clean : null;
}
function safeVerifyMsg(v, fallback) {
  if (typeof v !== "string") return fallback;
  const clean = v.replace(VERIFY_BAD_CHARS, "").trim().slice(0, 300);
  return clean || fallback;
}
export function VerifyEmailScreen({ navigation, route }) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const { t } = useI18n();
  const auth = useAuth();
  const accountEmail = typeof auth?.user?.email === "string" ? auth.user.email : "";
  const [state, setState] = useState("loading");
  const [msg, setMsg] = useState("");
  const [email, setEmail] = useState("");
  const [resendBusy, setResendBusy] = useState(false);
  const [resendMsg, setResendMsg] = useState("");
  const processedRef = useRef(null);
  useEffect(() => {
    const token = cleanVerifyToken(route?.params?.token);
    if (!token) { setState("err"); setMsg(t("رابط تأكيد غير صالح")); return; }
    if (processedRef.current === token) return;
    processedRef.current = token;
    (async () => {
      try {
        await api.get("/auth/verify-email", { params: { token } });
        if (processedRef.current !== token) return;
        setState("ok"); setMsg(t("تم تأكيد بريدك الإلكتروني بنجاح."));
        try { await auth?.refresh?.(); } catch (_) {}
      } catch (e) {
        if (processedRef.current !== token) return;
        setState("err"); setMsg(errText(e, t("تعذر تأكيد البريد")));
      }
    })();
  }, [route?.params?.token]); // eslint-disable-line react-hooks/exhaustive-deps
  // Expired/consumed link must not be a dead end (U-119): resend a
  // fresh verification email. The endpoint requires {email}; the
  // signed-in account email is used when known.
  const resend = async () => {
    const target = (accountEmail || email).trim().toLowerCase();
    if (resendBusy || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      setResendMsg(t("أدخل بريدًا إلكترونيًا صحيحًا."));
      return;
    }
    setResendBusy(true);
    setResendMsg("");
    try {
      const { data } = await api.post("/auth/resend-verification", { email: target });
      const outcome = resendOutcome(data);
      setResendMsg(outcome === "already_verified"
        ? t("بريدك موثّق بالفعل")
        : outcome === "not_sent"
          ? t("تعذر إرسال بريد التحقق")
          : t("إذا كان الحساب موجودًا فسيصلك بريد تحقق جديد."));
      if (outcome === "already_verified") { try { await auth?.refresh?.(); } catch (_) {} }
    } catch (e) {
      setResendMsg(errText(e, t("تعذر إرسال بريد التحقق")));
    } finally {
      setResendBusy(false);
    }
  };
  return <View style={[styles.scroll, { justifyContent: "center" }]} testID="verify-email-screen"><View style={styles.card}>
    <Text style={styles.title}>{t("تأكيد البريد الإلكتروني")}</Text>
    {state === "loading" ? <Text style={styles.success}>{t("جاري تأكيد بريدك الإلكتروني...")}</Text>
      : <Text style={state === "ok" ? styles.success : styles.err}>{msg}</Text>}
    {state === "err" && <>
      {!accountEmail && <TextInput accessibilityLabel={t("البريد الإلكتروني")} placeholder={t("البريد الإلكتروني")} placeholderTextColor={palette.textMuted} value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" keyboardType="email-address" maxLength={254} style={styles.input} testID="verify-email-resend-email" />}
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إعادة إرسال بريد التحقق")} accessibilityState={{ disabled: resendBusy, busy: resendBusy }} onPress={resend} disabled={resendBusy} style={[styles.btn, resendBusy && styles.btnDisabled]} testID="verify-email-resend-btn">
        <Text style={styles.btnText}>{resendBusy ? "..." : t("إعادة إرسال بريد التحقق")}</Text>
      </TouchableOpacity>
      {resendMsg ? <Text accessibilityLiveRegion="polite" style={styles.success}>{resendMsg}</Text> : null}
    </>}
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => goTo(navigation, "Login")} style={styles.btn} testID="verify-email-login-btn">
      <Text style={styles.btnText}>{t("تسجيل الدخول")}</Text>
    </TouchableOpacity>
  </View></View>;
}
const makeStyles_styles = (palette) => StyleSheet.create({
  scroll: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 16,
    backgroundColor: palette.bg
  },
  card: {
    backgroundColor: palette.surface,
    borderRadius: theme.radius.xl,
    padding: 20,
    borderWidth: 1,
    borderColor: palette.border,
    ...shadow.soft
  },
  title: {
    fontSize: 18,
    fontWeight: "800",
    textAlign: "center",
    color: palette.text,
    marginBottom: 16
  },
  input: {
    backgroundColor: palette.surfaceElevated,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: palette.border,
    paddingHorizontal: 14,
    minHeight: 52,
    fontSize: 16,
    color: palette.text,
    marginBottom: 10,
    textAlign: "auto"
  },
  btn: {
    backgroundColor: palette.primary,
    minHeight: 54,
    justifyContent: "center",
    borderRadius: theme.radius.md,
    alignItems: "center",
    marginTop: 6
  },
  btnDisabled: {
    opacity: 0.6
  },
  btnText: {
    color: palette.primaryFg,
    fontWeight: "900",
    fontSize: 16
  },
  err: {
    backgroundColor: palette.dangerBg,
    color: palette.danger,
    padding: 10,
    borderRadius: theme.radius.md,
    marginBottom: 10,
    textAlign: "auto"
  },
  hint: {
    color: palette.textMuted,
    fontSize: 14,
    marginBottom: 8,
    textAlign: "auto"
  },
  success: {
    backgroundColor: palette.successBg,
    color: palette.success,
    padding: 10,
    borderRadius: theme.radius.md,
    marginBottom: 10,
    textAlign: "center",
    fontWeight: "700"
  }
});