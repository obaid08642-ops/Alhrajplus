import { useState, useEffect, useRef, useCallback } from "react";
import { showFeedback } from "../feedbackStore";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { View, Text, TextInput, Pressable, StyleSheet, KeyboardAvoidingView, Platform, ScrollView, I18nManager } from "react-native";
import { PressableScale } from "../components/ui/motion";
import { ChevronLeft, ChevronRight, Globe, Fingerprint } from "lucide-react-native";
import { useAuth } from "../AuthContext";
import { colors, radius, shadow, state as stateTokens } from "../theme";
import { useThemeMode } from "../ThemeContext";
import api, { formatApiError } from "../api";
import { signInWithGoogle, signInWithApple, signInWithX, signInWithSnapchat, signInWithTelegram } from "../socialAuth";
import { isBiometricAvailable, isBiometricEnabled, enableBiometric, tryBiometricLogin } from "../biometric";
import { useI18n } from "../I18nContext";
import { validatePhone, phoneExampleFor } from "../phoneValidator";
import { toLatinDigits } from "../latinDigits";
import { trackEvent } from "../analytics";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { PENDING_ACTION_KEY, parsePendingAction, pendingActionRoute, isAuthenticated } from "../guestGate";
import { referralOpenPayload } from "../earnedCoins";
import { normalizeProviders, anySignInMethod, buildRegisterPayload, maskEmail, SUPPORTED_COUNTRIES, COUNTRY_NAMES_AR, normalizeCountryCode, normalizeLanguage } from "../accountJourney";
import { useCountry } from "../CountryContext";
import { OptionSheet } from "../components/ui/primitives";
import CityPickerMobile from "../components/CityPickerMobile";

function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function recordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function plainCopyOf(v) {
  const rec = recordOf(v);
  const out = {};
  let keys = [];
  try { keys = Object.keys(rec).slice(0, 200); } catch (_) { keys = []; }
  for (const key of keys) out[key] = field(rec, key);
  return out;
}
function recordOrNull(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? plainCopyOf(v) : null;
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function idOf(v) { return textOf(v, 200).trim(); }
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function countOf(v) {
  return Math.min(1000000000, Math.max(0, Math.floor(finiteOf(v, 0))));
}
function numberTextOf(v) { return countOf(v).toLocaleString("en-US"); }
function rowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const row of v.slice(0, 500)) {
    if (row && typeof row === "object" && !Array.isArray(row)) out.push(plainCopyOf(row));
  }
  return out;
}
function useTOf(tRaw) {
  return useCallback((v) => {
    try {
      const r = typeof tRaw === "function" ? tRaw(v) : v;
      return typeof r === "string" && r ? r.slice(0, 500) : v;
    } catch (_) { return v; }
  }, [tRaw]);
}
function safeUserOf(v) { return recordOrNull(v); }
function navigateOf(nav, route, params) {
  try {
    const navigate = field(nav, "navigate");
    if (typeof navigate === "function" && /^[A-Za-z][A-Za-z0-9_]*$/.test(textOf(route, 80))) {
      navigate(route, params);
    }
  } catch (_) {}
}
function callOf(fn, ...args) {
  if (typeof fn !== "function") return undefined;
  return fn(...args);
}
function errorTextOf(err, fallback) {
  try {
    const formatted = typeof formatApiError === "function" ? formatApiError(err) : "";
    return textOf(formatted, 500) || fallback;
  } catch (_) { return fallback; }
}
function alertOf(title, message, buttons) {
  try { showFeedback(textOf(title, 300), message == null ? undefined : textOf(message, 1000), buttons); } catch (_) {}
}

const paletteOf = (p) => ({ ...colors, ...recordOf(p) });
const safeThemeRadius = radius;
const shadowSoft = recordOf(field(shadow, "soft"));
function platformOSOf() { return textOf(field(Platform, "OS"), 20); }
function routeNameOf(v) {
  const name = textOf(v, 80).trim();
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(name) ? name : "";
}
function paramsOf(v) { return plainCopyOf(v); }
function authenticatedOf(user) {
  try { return typeof isAuthenticated === "function" && isAuthenticated(user) === true; }
  catch (_) { return false; }
}
async function asyncCallOf(fn, ...args) {
  if (typeof fn !== "function") throw new Error("unavailable");
  return fn(...args);
}


// Helper: navigate to the main tabs in a way that clears the auth stack so
// the user cannot accidentally swipe back into the login screen post-login.
// Tries multiple navigation strategies for maximum reliability.
function goHome(navigation) {
  if (!navigation || typeof navigation !== "object") return;
  try {
    const canGoBack = field(navigation, "canGoBack");
    if (typeof canGoBack === "function" && canGoBack.call(navigation) === true) {
      const popToTop = field(navigation, "popToTop");
      if (typeof popToTop === "function") { popToTop.call(navigation); return; }
    }
  } catch (_) {}
  try {
    const reset = field(navigation, "reset");
    if (typeof reset === "function") {
      reset.call(navigation, { index: 0, routes: [{ name: "Main" }] });
      return;
    }
  } catch (_) {}
  navigateOf(navigation, "Main");
}

// Resume-after-login consumer for the guest gate: a gated action
// (contact/publish/comment/reveal) stashed hp_pending_guest_action
// before sending the guest here. Consume it exactly once after a real
// sign-in and land back on the original target; expired/malformed or
// absent pending actions fall back to the normal home navigation.
// Never consume while still a guest (social/MFA may not have produced
// a user yet) so the stash survives until authentication completes.
let pendingResumeInFlight = null;
let lastResumeKey = null;
let lastResumeAt = 0;
async function resumeOrHome(navigation, user, routeParams) {
  if (!navigation || typeof navigation !== "object") return;
  const safeUser = safeUserOf(user);
  if (!authenticatedOf(safeUser)) { goHome(navigation); return; }
  const key = idOf(field(safeUser, "id")) || idOf(field(safeUser, "user_id"));
  if (!key) { goHome(navigation); return; } // missing-id: no resume dedupe key
  const now = Date.now();
  if (lastResumeKey === key && now - lastResumeAt < 5000) return;
  lastResumeKey = key;
  lastResumeAt = now;
  if (!pendingResumeInFlight) {
    pendingResumeInFlight = (async () => {
      try {
        const raw = await AsyncStorage.getItem(PENDING_ACTION_KEY);
        if (typeof raw !== "string" || !raw || raw.length > 10000) return null;
        await AsyncStorage.removeItem(PENDING_ACTION_KEY);
        const parsed = typeof parsePendingAction === "function" ? parsePendingAction(raw) : null;
        const routed = typeof pendingActionRoute === "function"
          ? pendingActionRoute(parsed, safeUser) : null;
        const rec = plainCopyOf(routed);
        const name = routeNameOf(field(rec, "name"));
        return name ? { name, params: paramsOf(field(rec, "params")) } : null;
      } catch (_) { return null; }
    })();
  }
  let route = null;
  try { route = await pendingResumeInFlight; } finally { pendingResumeInFlight = null; }
  const safeRouteParams = plainCopyOf(routeParams);
  // Explicit returnTo wins over the stashed pending action. Only
  // allowlisted account screens may be resumed (never auth/admin or
  // an arbitrary route name from params); params stay a plain copy.
  const RETURN_TO_SCREENS = ["Post", "Offers", "Trust",
    "BuyRequests", "Support", "Favorites", "Watchlist", "MyListings",
    "SellerDashboard", "MyReports", "Viewings", "Adjacent", "SellerTools",
    "HiddenListings", "VerifySeller", "Notifications",
    "SavedSearches", "Following", "PriceAlerts", "MyApplications",
    "MyCars", "ListingDetail", "Chat", "Settings", "Main",
    "PhoneVerification", "MfaSecurity", "NotifSettings", "Sessions", "AccountSettings",
    "CallHistory", "StorefrontSettings", "SellerProfile", "Coins", "Search"];
  // Legacy alias from before the journey merge: TrustTransparency
  // is the same screen as Trust.
  const returnToRaw = textOf(field(safeRouteParams, "returnTo"), 80);
  const returnToName = returnToRaw === "TrustTransparency" ? "Trust" : returnToRaw;
  if (RETURN_TO_SCREENS.includes(returnToName)) {
    route = { name: returnToName, params: paramsOf(field(safeRouteParams, "returnParams")) };
  }
  if (route && routeNameOf(route.name)) {
    try {
      const routes = route.name === "Main" ? [route] : [{ name: "Main" }, route];
      const reset = field(navigation, "reset");
      if (typeof reset === "function") {
        reset.call(navigation, { index: routes.length - 1, routes });
        return;
      }
    } catch (_) {}
    navigateOf(navigation, route.name, route.params);
    return;
  }
  goHome(navigation);
}

// Top header for auth screens — RIGHT: back-to-home, LEFT: language picker pill.
function AuthHeader(props) {
  const palette = paletteOf(field(safeHookValue(useThemeMode), "palette")); const styles = makeStyles(palette);
  const navigation = field(props, "navigation");
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useTOf(field(i18n, "t"));
  const langRaw = textOf(field(i18n, "lang"), 20).trim();
  const setLang = field(i18n, "setLang");
  const [open, setOpen] = useState(false);
  const navRef = useRef(0);
  const LANG_LABELS = {
    auto: "تلقائي حسب الجهاز", ar: "العربية", en: "English", hi: "हिन्दी",
    ur: "اردو", bn: "বাংলা", fr: "Français"
  }; // i18n-data: language names shown in their own language
  const lang = Object.prototype.hasOwnProperty.call(LANG_LABELS, langRaw) ? langRaw : "auto";
  const supportedRaw = field(i18n, "supported");
  const supported = (Array.isArray(supportedRaw) ? supportedRaw : Object.keys(LANG_LABELS))
    .map((code) => textOf(code, 20).trim())
    .filter((code, idx, arr) => Object.prototype.hasOwnProperty.call(LANG_LABELS, code) && arr.indexOf(code) === idx)
    .slice(0, 20);
  const go = () => {
    const now = Date.now();
    if (now - navRef.current < 600) return; // double-tap nav guard
    navRef.current = now;
    goHome(navigation);
  };
  const pick = (code) => {
    try { callOf(setLang, code); } catch (_) {}
    setOpen(false);
  };
  return (
    <View style={styles.authHeader} testID="auth-header">
      <PressableScale accessibilityRole="button" accessibilityLabel={t("الرئيسية")} onPress={go} style={styles.headerHomeBtn} testID="auth-header-home-btn" hitSlop={6}>
        {I18nManager.isRTL ? <ChevronRight size={20} color={palette.primary} strokeWidth={2.6} /> : <ChevronLeft size={20} color={palette.primary} strokeWidth={2.6} />}
        <Text style={styles.headerHomeText}>{t("الرئيسية")}</Text>
      </PressableScale>
      <PressableScale accessibilityRole="button" accessibilityLabel={t("اختر اللغة")} accessibilityState={{ expanded: open }} onPress={() => setOpen(true)} style={styles.headerLangPill} testID="auth-header-lang-btn" hitSlop={6}>
        <Globe size={16} color={palette.primaryDeep} strokeWidth={2.4} />
        <Text style={styles.headerLangText}>{LANG_LABELS[lang] || lang}</Text>
      </PressableScale>
      <OptionSheet open={open} onClose={() => setOpen(false)}
        title={t("اختر اللغة")}
        labels={{ close: t("إغلاق"), search: t("ابحث..."), empty: t("لا توجد نتائج") }}
        options={supported.map(code => ({
          key: code, label: LANG_LABELS[code], testID: `auth-lang-opt-${code}`,
        }))}
        selectedKey={lang}
        onPick={(o) => pick(o.key)} />
    </View>
  );
}

// Provider capabilities (S10/U-119): fail closed. Nothing renders
// until /auth/providers proves it configured — no dead social
// button, no dead password form in otp_only mode, no dead OTP
// toggle when email OTP is unconfigured. A failed fetch leaves
// every method closed and the screen offers an honest retry.
function useProviders() {
  const [providers, setProviders] = useState({ google: false, apple: false, appleNative: false, x: false, snapchat: false, telegram: false, emailOtp: false, password: false, passwordLogin: false, passwordRegister: false, passwordReset: false, stagingTestLogin: false });
  const [providersState, setProvidersState] = useState("loading");
  const aliveRef = useRef(true);
  const load = useCallback(() => {
    setProvidersState("loading");
    let request = null;
    try { request = api.get("/auth/providers"); } catch (_) { request = null; }
    if (!request || typeof request.then !== "function") {
      if (aliveRef.current) setProvidersState("error");
      return;
    }
    request.then((response) => {
      if (!aliveRef.current) return;
      const data = plainCopyOf(field(response, "data"));
      // normalizeProviders is the single capability mapping
      // (accountJourney): explicit booleans only, password aliases
      // first-present-wins, password_optional never a capability.
      setProviders(normalizeProviders(data));
      setProvidersState("ready");
    }).catch(() => { if (aliveRef.current) setProvidersState("error"); });
  }, []);
  useEffect(() => {
    aliveRef.current = true;
    load();
    return () => { aliveRef.current = false; };
  }, [load]);
  return { providers, providersState, reloadProviders: load };
}

function ProvidersNotice(props) {
  const palette = paletteOf(field(safeHookValue(useThemeMode), "palette")); const styles = makeStyles(palette);
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useTOf(field(i18n, "t"));
  const state = textOf(field(props, "state"), 20);
  const providers = plainCopyOf(field(props, "providers"));
  const onRetry = field(props, "onRetry");
  if (state === "loading") {
    return <Text style={styles.enableBioText} testID="providers-loading">{t("جارٍ التحقق من طرق الدخول المتاحة...")}</Text>;
  }
  if (state === "error") {
    return <View testID="providers-error">
      <Text style={styles.enableBioText}>{t("تعذر التحقق من طرق الدخول المتاحة. تحقق من الاتصال ثم أعد المحاولة.")}</Text>
      <PressableScale accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} onPress={() => { try { callOf(onRetry); } catch (_) {} }} style={styles.linkWrap} testID="providers-retry">
        <Text style={styles.linkStrong}>{t("إعادة المحاولة")}</Text>
      </PressableScale>
    </View>;
  }
  if (!anySignInMethod(providers)) {
    return <Text style={styles.enableBioText} testID="providers-none">{t("لا توجد طريقة دخول مهيأة حاليًا. حاول لاحقًا أو تواصل مع الدعم.")}</Text>;
  }
  return null;
}

function SocialButtons(props) {
  const palette = paletteOf(field(safeHookValue(useThemeMode), "palette")); const styles = makeStyles(palette);
  const navigation = field(props, "navigation");
  const onSuccess = field(props, "onSuccess");
  const providers = plainCopyOf(field(props, "providers"));
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useTOf(field(i18n, "t"));
  const auth = plainCopyOf(safeHookValue(useAuth));
  const startMfaChallenge = field(auth, "startMfaChallenge");
  const [busy, setBusy] = useState(null);
  const busyRef = useRef(false);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  const run = (provider, fn) => async () => {
    if (busyRef.current) return; // double-tap social guard
    if (!["google", "apple", "x", "snapchat", "telegram"].includes(provider) || typeof fn !== "function") return;
    busyRef.current = true;
    setBusy(provider);
    try {
      const result = plainCopyOf(await fn());
      const challengeId = idOf(field(result, "challenge_id"));
      if (field(result, "mfa_required") === true && challengeId) {
        try { callOf(startMfaChallenge, challengeId); } catch (_) {}
        // Only Login renders the MFA form: from Register the
        // challenge would be invisible until it expires.
        const mfaScreen = textOf(field(props, "mfaScreen"), 40);
        if (mfaScreen) navigateOf(navigation, mfaScreen);
        return;
      }
      let fresh = null;
      try { fresh = safeUserOf(await asyncCallOf(onSuccess)); } catch (_) { fresh = null; }
      await resumeOrHome(navigation, fresh && idOf(field(fresh, "id")) ? fresh : null);
    } catch (e) {
      if (field(e, "appealUrl") === "/ban-appeal") {
        navigateOf(navigation, "BanAppeal");
        return;
      }
      const message = textOf(field(e, "message"), 500);
      if (aliveRef.current && !message.includes(t("إلغاء")) && !message.toLowerCase().includes("cancel")) {
        alertOf(t("خطأ"), message || `${t("حدث خطأ. حاول مرة أخرى.")} (${provider})`);
      }
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(null);
    }
  };
  const isAndroid = platformOSOf() === "android";
  // Apple: iOS native sheet needs only apple_native; Android uses
  // the web OAuth flow in signInWithApple (needs providers.apple).
  // Hiding the button on Android stranded Apple-created accounts.
  const appleVisible = isAndroid
    ? providers.apple === true
    : providers.apple === true || providers.appleNative === true;
  const socialBtn = (provider, label, btnStyle, textStyle, iconText, iconStyle, testID, hidden) => (
    <PressableScale accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!busy, busy: busy === provider }} onPress={run(provider, provider === "google" ? signInWithGoogle : provider === "apple" ? signInWithApple : provider === "x" ? signInWithX : provider === "telegram" ? signInWithTelegram : signInWithSnapchat)} disabled={!!busy || hidden} style={[btnStyle, busy && styles.btnDisabled, hidden && { display: "none" }]} testID={testID}>
      {!!iconText && <Text style={iconStyle}>{iconText}</Text>}
      <Text style={textStyle}>{busy === provider && provider !== "telegram" ? "..." : label}</Text>
    </PressableScale>
  );
  return <View style={{ gap: 8 }}>
            {providers.google === true && socialBtn("google", t("متابعة بحساب Google"), styles.googleBtn, styles.googleText, "G", styles.googleIcon, "mobile-google-btn", false)}
            {appleVisible && socialBtn("apple", t("متابعة بحساب Apple"), styles.appleBtn, styles.appleText, "", styles.appleIcon, "mobile-apple-btn", false)}
            <View style={{ flexDirection: "row", gap: 8 }}>
                {providers.x === true && socialBtn("x", "X", styles.xBtn, styles.xText, "", styles.xText, "mobile-x-btn", false)}
                {providers.snapchat === true && socialBtn("snapchat", "Snapchat", styles.snapBtn, styles.snapText, "", styles.snapText, "mobile-snap-btn", false)}
            </View>
            {providers.telegram === true && socialBtn("telegram", busy === "telegram" ? t("افتح تيليجرام واضغط بدء…") : t("متابعة بتيليجرام بضغطة واحدة"), styles.telegramBtn, styles.telegramText, "", styles.telegramText, "mobile-telegram-btn", false)}
        </View>;
}
export function LoginScreen(props) {
  const navigation = field(props, "navigation");
  const route = plainCopyOf(field(props, "route"));
  const routeParams = plainCopyOf(field(route, "params"));
  const insets = plainCopyOf(safeHookValue(useSafeAreaInsets));
  const topInset = Math.min(200, Math.max(0, finiteOf(field(insets, "top"), 0)));
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useTOf(field(i18n, "t"));
  const themeMode = plainCopyOf(safeHookValue(useThemeMode));
  const palette = paletteOf(field(themeMode, "palette")); const styles = makeStyles(palette);
  const auth = plainCopyOf(safeHookValue(useAuth));
  const user = safeUserOf(field(auth, "user"));
  const userId = idOf(field(user, "id"));
  const login = field(auth, "login");
  const requestEmailOtp = field(auth, "requestEmailOtp");
  const verifyEmailOtp = field(auth, "verifyEmailOtp");
  const stagingLogin = field(auth, "stagingLogin");
  const refresh = field(auth, "refresh");
  const mfaChallenge = field(auth, "mfaChallenge");
  const verifyMfa = field(auth, "verifyMfa");
  const clearMfaChallenge = field(auth, "clearMfaChallenge");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const passwordRef = useRef(null);
  const otpRef = useRef(null);
  const mfaRef = useRef(null);
  const [otpMode, setOtpMode] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [stagingSecret, setStagingSecret] = useState("");
  const { providers, providersState, reloadProviders } = useProviders();
  const passwordAvailable = providers.passwordLogin === true;
  const emailOtpAvailable = providers.emailOtp === true;
  const stagingAvailable = providers.stagingTestLogin === true;
  // Default to the OTP form when password is not a configured
  // capability; never present the dead password form (U-119).
  useEffect(() => {
    if (providersState === "ready" && !passwordAvailable && emailOtpAvailable) {
      setOtpMode(true);
    }
  }, [providersState, passwordAvailable, emailOtpAvailable]);
  useEffect(() => {
    if (otpCooldown <= 0) return undefined;
    const timer = setTimeout(() => setOtpCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => clearTimeout(timer);
  }, [otpCooldown]);
  const [bioAvailable, setBioAvailable] = useState(false);
  const [bioEnabled, setBioEnabled] = useState(false);
  const [bioLabel, setBioLabel] = useState(t("البصمة"));
  const [askEnable, setAskEnable] = useState(false);
  const aliveRef = useRef(true);
  const busyRef = useRef(false);
  const navRef = useRef(0);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const go = (routeName, params) => {
    const now = Date.now();
    if (now - navRef.current < 600) return; // double-tap nav guard
    navRef.current = now;
    navigateOf(navigation, routeName, params);
  };
  useEffect(() => {
    if (userId) resumeOrHome(navigation, user, routeParams);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, navigation]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const info = plainCopyOf(await asyncCallOf(isBiometricAvailable));
        if (cancelled || !aliveRef.current) return;
        const available = field(info, "available") === true;
        setBioAvailable(available);
        const types = Array.isArray(field(info, "types")) ? field(info, "types") : [];
        if (types.includes(2)) setBioLabel("FaceID");
        else if (types.includes(1)) setBioLabel(t("بصمة الإصبع"));
        const enabled = await asyncCallOf(isBiometricEnabled);
        if (cancelled || !aliveRef.current) return;
        setBioEnabled(enabled === true);
        if (enabled === true && available && !busyRef.current) {
          const creds = plainCopyOf(await asyncCallOf(tryBiometricLogin));
          const credEmail = textOf(field(creds, "email"), 254);
          const credPassword = textOf(field(creds, "password"), 256);
          if (credEmail && credPassword && !cancelled && aliveRef.current) {
            busyRef.current = true;
            setBusy(true);
            try {
              const signedIn = await asyncCallOf(login, credEmail, credPassword);
              await resumeOrHome(navigation, signedIn, routeParams);
            } catch (_) {} finally {
              busyRef.current = false;
              if (aliveRef.current) setBusy(false);
            }
          }
        }
      } catch (_) {}
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const submit = async () => {
    if (busyRef.current) return; // double-tap submit guard
    const safeEmail = textOf(email, 254).trim();
    const safePassword = textOf(password, 256);
    if (!safeEmail || !safePassword) {
      setErr(t("حدث خطأ. حاول مرة أخرى."));
      return;
    }
    busyRef.current = true;
    setErr("");
    setBusy(true);
    try {
      const result = plainCopyOf(await asyncCallOf(login, safeEmail, safePassword));
      if (field(result, "mfaRequired") === true) return;
      await resumeOrHome(navigation, result, routeParams);
      try {
        const enabled = await asyncCallOf(isBiometricEnabled);
        if (enabled !== true && bioAvailable && aliveRef.current) {
          alertOf(
            `${t("تفعيل الدخول بـ")}${bioLabel}`,
            t("في المرات القادمة؟"),
            [
              { text: t("ليس الآن"), style: "cancel" },
              { text: t("تفعيل"), onPress: async () => {
                try {
                  const ok = await asyncCallOf(enableBiometric, safeEmail, safePassword);
                  if (ok === true && aliveRef.current) alertOf(`${t("تفعيل الدخول بـ")}${bioLabel}.`);
                } catch (_) {}
              } }
            ]
          );
        }
      } catch (_) {}
    } catch (e) {
      if (field(e, "appealUrl") === "/ban-appeal") {
        try { navigation.navigate("BanAppeal"); } catch (_) {}
      } else if (aliveRef.current) setErr(errorTextOf(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  const submitOtp = async () => {
    if (busyRef.current) return; // double-tap otp guard
    const safeEmail = textOf(email, 254).trim();
    if (!safeEmail) { setErr(t("حدث خطأ. حاول مرة أخرى.")); return; }
    busyRef.current = true;
    setErr("");
    setBusy(true);
    try {
      if (!otpSent) {
        await asyncCallOf(requestEmailOtp, safeEmail);
        if (aliveRef.current) { setOtpSent(true); setOtpCooldown(60); }
      } else {
        const result = plainCopyOf(await asyncCallOf(verifyEmailOtp, safeEmail, textOf(otpCode, 12)));
        if (field(result, "mfaRequired") === true) return;
        await resumeOrHome(navigation, result, routeParams);
      }
    } catch (e) {
      if (field(e, "appealUrl") === "/ban-appeal") {
        try { navigation.navigate("BanAppeal"); } catch (_) {}
      } else if (aliveRef.current) setErr(errorTextOf(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  // Journey-remaining: a complete 6-digit code submits itself.
  const otpAutoRef = useRef("");
  useEffect(() => {
    if (!otpSent || busy) return;
    if (!/^\d{6}$/.test(textOf(otpCode, 12))) { otpAutoRef.current = ""; return; }
    if (otpAutoRef.current === otpCode) return;
    otpAutoRef.current = otpCode;
    submitOtp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otpCode, otpSent]);
  const resendOtp = async () => {
    if (busyRef.current || otpCooldown > 0) return;
    const safeEmail = textOf(email, 254).trim();
    if (!safeEmail) { setErr(t("حدث خطأ. حاول مرة أخرى.")); return; }
    busyRef.current = true;
    setErr("");
    setBusy(true);
    try {
      await asyncCallOf(requestEmailOtp, safeEmail);
      if (aliveRef.current) { setOtpCode(""); setOtpCooldown(60); }
    } catch (e) {
      if (aliveRef.current) setErr(errorTextOf(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  const submitStaging = async () => {
    if (busyRef.current) return; // double-tap staging guard
    const safeEmail = textOf(email, 254).trim();
    if (!safeEmail || !textOf(stagingSecret, 512)) {
      setErr(t("حدث خطأ. حاول مرة أخرى."));
      return;
    }
    busyRef.current = true;
    setErr("");
    setBusy(true);
    try {
      const result = plainCopyOf(await asyncCallOf(stagingLogin, safeEmail, textOf(stagingSecret, 512)));
      setStagingSecret("");
      await resumeOrHome(navigation, result, routeParams);
    } catch (e) {
      if (aliveRef.current) setErr(errorTextOf(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  const submitMfa = async () => {
    if (busyRef.current) return; // double-tap mfa guard
    const code = textOf(mfaCode, 64).trim();
    if (!code) { setErr(t("حدث خطأ. حاول مرة أخرى.")); return; }
    busyRef.current = true;
    setErr(""); setBusy(true);
    try {
      const signedIn = await asyncCallOf(verifyMfa, code);
      await resumeOrHome(navigation, signedIn, routeParams);
    } catch (e) {
      if (aliveRef.current) setErr(errorTextOf(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  const doEnableBio = async () => {
    if (busyRef.current) return; // double-tap biometric guard
    busyRef.current = true;
    try {
      const ok = await asyncCallOf(enableBiometric, textOf(email, 254).trim(), textOf(password, 256));
      if (ok === true && aliveRef.current) {
        setBioEnabled(true);
        alertOf(`${t("تفعيل الدخول بـ")}${bioLabel}.`);
      }
    } catch (_) {}
    busyRef.current = false;
    if (aliveRef.current) setAskEnable(false);
    resumeOrHome(navigation, user, routeParams);
  };
  const doBiometricLogin = async () => {
    if (busyRef.current) return; // double-tap biometric guard
    busyRef.current = true;
    setBusy(true);
    try {
      const creds = plainCopyOf(await asyncCallOf(tryBiometricLogin));
      const credEmail = textOf(field(creds, "email"), 254);
      const credPassword = textOf(field(creds, "password"), 256);
      if (credEmail && credPassword) {
        const signedIn = await asyncCallOf(login, credEmail, credPassword);
        await resumeOrHome(navigation, signedIn, routeParams);
      } else if (aliveRef.current) {
        setErr(t("حدث خطأ. حاول مرة أخرى."));
      }
    } catch (e) {
      if (aliveRef.current) setErr(errorTextOf(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  return <KeyboardAvoidingView behavior={platformOSOf() === "ios" ? "padding" : undefined} style={[styles.wrap, { backgroundColor: palette.bg, paddingTop: topInset }]}>
            <ScrollView contentContainerStyle={styles.scroll}>
                <AuthHeader navigation={navigation} />
                <View style={styles.card}>
                    <View style={styles.logo}>
                        <Text style={styles.logoMain}>{t("شاري")}</Text>
                        <Text style={styles.logoSub}>{".net"}</Text>
                    </View>
                    <Text style={styles.slogan}>{t("هتلاقي البايع والشاري")}</Text>
                    <Text style={styles.title}>{t("تسجيل الدخول")}</Text>

                    {err ? <View accessibilityLiveRegion="polite" style={styles.errorBox}><Text style={styles.errorText}>{err}</Text></View> : null}

                    {mfaChallenge ? <><Text style={[styles.enableBioText, { textAlign: "center", marginBottom: 10 }]}>{t("أدخل رمز تطبيق المصادقة أو أحد رموز الاسترداد لإتمام تسجيل الدخول")}</Text>
                        <TextInput placeholder={t("رمز التحقق أو رمز الاسترداد")} placeholderTextColor={palette.textMuted} value={mfaCode} maxLength={64} onChangeText={(v) => setMfaCode(textOf(v, 64))} autoCapitalize="characters" autoComplete="one-time-code" textContentType="oneTimeCode" accessibilityLabel={t("رمز التحقق أو رمز الاسترداد")} style={styles.input} testID="mobile-mfa-code" ref={mfaRef} autoFocus
                            returnKeyType="done" onSubmitEditing={submitMfa} />
                        <PressableScale accessibilityRole="button" accessibilityLabel={t("تأكيد التحقق")} accessibilityState={{ disabled: busy, busy }} onPress={submitMfa} disabled={busy} style={[styles.btn, busy && styles.btnDisabled]} testID="mobile-mfa-submit"><Text style={styles.btnText}>{busy ? "..." : t("تأكيد التحقق")}</Text></PressableScale>
                        <PressableScale accessibilityRole="button" accessibilityLabel={t("العودة إلى تسجيل الدخول")} onPress={() => { try { callOf(clearMfaChallenge); } catch (_) {} setMfaCode(""); }} style={styles.linkWrap} testID="mobile-mfa-back"><Text style={styles.linkText}>{t("العودة إلى تسجيل الدخول")}</Text></PressableScale>
                    </> : <><ProvidersNotice state={providersState} providers={providers} onRetry={reloadProviders} />
                    {(passwordAvailable || emailOtpAvailable || stagingAvailable) && <TextInput placeholder={t("البريد الإلكتروني")} placeholderTextColor={palette.textMuted} value={email} maxLength={254} onChangeText={(v) => setEmail(textOf(v, 254))} autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" accessibilityLabel={t("البريد الإلكتروني")} keyboardType="email-address" style={styles.input} testID="mobile-login-email"
                        returnKeyType={otpMode ? "send" : "next"}
                        onSubmitEditing={() => (otpMode ? submitOtp() : passwordRef.current?.focus())} />}
                    {passwordAvailable && !otpMode && <><TextInput placeholder={t("كلمة المرور")} placeholderTextColor={palette.textMuted} value={password} maxLength={256} onChangeText={(v) => setPassword(textOf(v, 256))} secureTextEntry autoComplete="current-password" textContentType="password" accessibilityLabel={t("كلمة المرور")} style={styles.input} testID="mobile-login-password"
                        ref={passwordRef} returnKeyType="go" onSubmitEditing={submit} />
                    <PressableScale accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} accessibilityState={{ disabled: busy, busy }} onPress={submit} disabled={busy} style={[styles.btn, busy && styles.btnDisabled]} testID="mobile-login-submit"><Text style={styles.btnText}>{busy ? "..." : t("تسجيل الدخول")}</Text></PressableScale></>}
                    {passwordAvailable && <PressableScale accessibilityRole="button" accessibilityLabel={t("نسيت كلمة المرور؟")} onPress={() => go("ForgotPassword")} style={[styles.linkWrap, { marginTop: 2 }]} testID="mobile-forgot-link">
                        <Text style={styles.linkStrong}>{t("نسيت كلمة المرور؟")}</Text>
                    </PressableScale>}
                    {emailOtpAvailable && otpMode ? <>{otpSent && <Text style={styles.enableBioText} testID="mobile-otp-destination">{t("أرسلنا رمزًا إلى")} {maskEmail(email)}</Text>}
                    {otpSent && <TextInput placeholder={t("رمز التحقق المرسل إلى بريدك")} placeholderTextColor={palette.textMuted} value={otpCode} maxLength={12} onChangeText={(v) => setOtpCode((typeof toLatinDigits === "function" ? toLatinDigits(textOf(v, 12)) : textOf(v, 12)).replace(/\D/g, ""))} autoCapitalize="none" autoComplete="one-time-code" textContentType="oneTimeCode" accessibilityLabel={t("رمز التحقق المرسل إلى بريدك")} keyboardType="number-pad" style={styles.input} testID="mobile-otp-code"
                        ref={otpRef} autoFocus returnKeyType="go" onSubmitEditing={submitOtp} />}
                    <PressableScale accessibilityRole="button" accessibilityLabel={otpSent ? t("تأكيد الرمز والدخول") : t("إرسال رمز الدخول إلى بريدي")} accessibilityState={{ disabled: busy, busy }} onPress={submitOtp} disabled={busy} style={[styles.btn, busy && styles.btnDisabled]} testID="mobile-otp-submit"><Text style={styles.btnText}>{busy ? "..." : otpSent ? t("تأكيد الرمز والدخول") : t("إرسال رمز الدخول إلى بريدي")}</Text></PressableScale>
                    {otpSent && <PressableScale accessibilityRole="button" accessibilityLabel={t("إعادة إرسال الرمز")} accessibilityState={{ disabled: busy || otpCooldown > 0 }} onPress={resendOtp} disabled={busy || otpCooldown > 0} style={styles.linkWrap} testID="mobile-otp-resend"><Text style={styles.linkText}>{otpCooldown > 0 ? `${t("إعادة إرسال الرمز")} (${otpCooldown})` : t("إعادة إرسال الرمز")}</Text></PressableScale>}</> : null}
                    {passwordAvailable && emailOtpAvailable && <PressableScale accessibilityRole="button" accessibilityLabel={otpMode ? t("الدخول بكلمة المرور") : t("الدخول برمز يصلك على بريدك")} onPress={() => { setOtpMode(!otpMode); setOtpSent(false); setOtpCode(""); setErr(""); }} style={styles.linkWrap} testID="mobile-otp-toggle"><Text style={styles.linkText}>{otpMode ? t("الدخول بكلمة المرور") : t("الدخول برمز يصلك على بريدك")}</Text></PressableScale>}
                    {passwordAvailable && bioEnabled && bioAvailable && <PressableScale accessibilityRole="button" accessibilityLabel={`${t("الدخول بـ")}${bioLabel}`} accessibilityState={{ disabled: busy, busy }} onPress={doBiometricLogin} disabled={busy} style={[styles.bioBtn]} testID="mobile-biometric-btn"><Fingerprint size={22} color={palette.primary} /><Text style={styles.bioText}>{t("الدخول بـ")}{bioLabel}</Text></PressableScale>}</>}

                    {askEnable && <View style={styles.enableBioBox}>
                            <Text style={styles.enableBioText}>{t("تفعيل الدخول بـ")}{bioLabel}{t("في المرات القادمة؟")}</Text>
                            <View style={styles.enableBioRow}>
                                <PressableScale accessibilityRole="button" accessibilityLabel={t("تفعيل")} onPress={doEnableBio} style={styles.enableBioYes} testID="mobile-enable-bio-yes">
                                    <Text style={styles.enableBioYesText}>{t("تفعيل")}</Text>
                                </PressableScale>
                                <PressableScale accessibilityRole="button" accessibilityLabel={t("ليس الآن")} onPress={() => { setAskEnable(false); resumeOrHome(navigation, user, routeParams); }} style={styles.enableBioNo}>
                                    <Text style={styles.enableBioNoText}>{t("ليس الآن")}</Text>
                                </PressableScale>
                            </View>
                        </View>}

                    <View style={styles.divider}><View style={styles.line} /><Text style={styles.dividerText}>{t("أو")}</Text><View style={styles.line} /></View>
                    <SocialButtons navigation={navigation} providers={providers} onSuccess={() => asyncCallOf(refresh)} />
                    {stagingAvailable && <View testID="mobile-staging-login-form">
                        <Text style={[styles.enableBioText, { textAlign: "center", marginVertical: 8 }]}>{t("دخول حساب اختبار Staging (بيئة الاختبار فقط)")}</Text>
                        <TextInput placeholder={t("رمز دخول حساب الاختبار")} placeholderTextColor={palette.textMuted} value={stagingSecret} maxLength={512} onChangeText={(v) => setStagingSecret(textOf(v, 512))} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" accessibilityLabel={t("رمز دخول حساب الاختبار")} style={styles.input} testID="mobile-staging-login-secret" returnKeyType="go" onSubmitEditing={submitStaging} />
                        <PressableScale accessibilityRole="button" accessibilityLabel={t("دخول حساب الاختبار")} accessibilityState={{ disabled: busy, busy }} onPress={submitStaging} disabled={busy} style={[styles.btn, busy && styles.btnDisabled]} testID="mobile-staging-login-submit"><Text style={styles.btnText}>{busy ? "..." : t("دخول حساب الاختبار")}</Text></PressableScale>
                    </View>}

                    <PressableScale accessibilityRole="button" accessibilityLabel={t("إنشاء حساب")} onPress={() => go("Register", { returnTo: textOf(field(routeParams, "returnTo"), 80) || undefined, returnParams: paramsOf(field(routeParams, "returnParams")) })} style={styles.linkWrap}>
                        <Text style={styles.linkText}>{t("ليس لديك حساب؟")} <Text style={styles.linkStrong}>{t("إنشاء حساب")}</Text></Text>
                    </PressableScale>
                </View>
            </ScrollView>
        </KeyboardAvoidingView>;
}
export function RegisterScreen(props) {
  const navigation = field(props, "navigation");
  const route = plainCopyOf(field(props, "route"));
  const routeParams = plainCopyOf(field(route, "params"));
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useTOf(field(i18n, "t"));
  const themeMode = plainCopyOf(safeHookValue(useThemeMode));
  const palette = paletteOf(field(themeMode, "palette")); const styles = makeStyles(palette);
  const auth = plainCopyOf(safeHookValue(useAuth));
  const user = safeUserOf(field(auth, "user"));
  const userId = idOf(field(user, "id"));
  const register = field(auth, "register");
  const refresh = field(auth, "refresh");
  const requestEmailOtp = field(auth, "requestEmailOtp");
  const verifyEmailOtp = field(auth, "verifyEmailOtp");
  const { providers, providersState, reloadProviders } = useProviders();
  const passwordAvailable = providers.passwordRegister === true;
  const emailOtpAvailable = providers.emailOtp === true;
  const countryCtx = plainCopyOf(safeHookValue(useCountry));
  const browseCountry = normalizeCountryCode(textOf(field(countryCtx, "country"), 10));
  const langRaw = textOf(field(i18n, "lang"), 20).trim();
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [otpCooldown, setOtpCooldown] = useState(0);
  // Auto-open once for an invite link, then a real toggle (the old
  // derived open state made "hide" dead).
  const [optionalOpen, setOptionalOpen] = useState(() => /^[A-Za-z0-9_-]{6,32}$/.test(textOf(field(routeParams, "ref"), 64).trim()));
  const [countryOpen, setCountryOpen] = useState(false);
  useEffect(() => {
    if (otpCooldown <= 0) return undefined;
    const timer = setTimeout(() => setOtpCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => clearTimeout(timer);
  }, [otpCooldown]);
  const initialRef = (() => { const raw = textOf(field(routeParams, "ref"), 64).trim(); return /^[A-Za-z0-9_-]{6,32}$/.test(raw) ? raw : ""; })();
  // Multi-country registration (S10/U-119): the account country is
  // an explicit choice starting from the browse country — never
  // silently Saudi-only. City/language/referral ride along and are
  // sent, never dropped.
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    phone: "",
    country_code: browseCountry || "SA",
    city: "",
    referral_code: initialRef,
  });
  useEffect(() => {
    if (browseCountry) {
      setForm((prev) => {
        const cur = plainCopyOf(prev);
        return textOf(field(cur, "countryTouched"), 5) === "1"
          ? cur : { ...cur, country_code: browseCountry };
      });
    }
  }, [browseCountry]);
  const referralOpenedRef = useRef(false);
  useEffect(() => {
    // Invitee opened an invite link: record the open once
    // (fire-and-forget; registration still carries the code).
    if (!initialRef || referralOpenedRef.current) return;
    referralOpenedRef.current = true;
    (async () => {
      let visitorId = "";
      try {
        visitorId = (await AsyncStorage.getItem("hp_visitor_id")) || "";
        if (!/^[A-Za-z0-9_-]{8,128}$/.test(visitorId)) {
          visitorId = `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
          await AsyncStorage.setItem("hp_visitor_id", visitorId);
        }
      } catch (_) { visitorId = ""; }
      const payload = referralOpenPayload(initialRef, visitorId);
      if (payload) { try { api.post("/referral/open", payload).catch(() => {}); } catch (_) {} }
    })();
  }, [initialRef]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const aliveRef = useRef(true);
  const busyRef = useRef(false);
  const navRef = useRef(0);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const go = (routeName, params) => {
    const now = Date.now();
    if (now - navRef.current < 600) return; // double-tap nav guard
    navRef.current = now;
    navigateOf(navigation, routeName, params);
  };
  useEffect(() => {
    if (userId) resumeOrHome(navigation, user, routeParams);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, navigation]);
  useEffect(() => {
    try { callOf(trackEvent, "signup_started", { path: "/register" }); } catch (_) {}
  }, []);
  const phoneExample = (() => {
    try {
      return textOf(typeof phoneExampleFor === "function"
        ? phoneExampleFor(textOf(field(form, "country_code"), 10) || "SA") : "", 40);
    } catch (_) { return ""; }
  })();
  const submit = async () => {
    if (busyRef.current) return; // double-tap submit guard
    const safeForm = {
      name: textOf(field(form, "name"), 100).trim(),
      email: textOf(field(form, "email"), 254).trim(),
      password: textOf(field(form, "password"), 256),
      phone: textOf(field(form, "phone"), 20).trim(),
      country_code: normalizeCountryCode(textOf(field(form, "country_code"), 10)) || "SA",
      city: textOf(field(form, "city"), 100).trim(),
      language: normalizeLanguage(langRaw === "auto" ? "ar" : langRaw),
      referral_code: (() => { const raw = textOf(field(form, "referral_code"), 64).trim(); return /^[A-Za-z0-9_-]{6,32}$/.test(raw) ? raw : ""; })(),
    };
    if (!safeForm.name || !safeForm.email) {
      setErr(t("أدخل الاسم والبريد الإلكتروني."));
      return;
    }
    if (textOf(field(form, "referral_code"), 64).trim()
        && !safeForm.referral_code) {
      setErr(t("كود الإحالة غير صحيح؛ اتركه فارغًا أو أدخل الكود كاملًا."));
      return;
    }
    // Phone is optional (OTP era); when given it must belong to the
    // chosen account country.
    let normalizedPhone = "";
    if (safeForm.phone) {
      let validation = {};
      try {
        validation = plainCopyOf(typeof validatePhone === "function"
          ? validatePhone(safeForm.phone, safeForm.country_code) : null);
      } catch (_) { validation = {}; }
      if (field(validation, "ok") !== true) {
        setErr(t(textOf(field(validation, "error"), 500)) || t("حدث خطأ. حاول مرة أخرى."));
        return;
      }
      normalizedPhone = textOf(field(validation, "normalized"), 20) || safeForm.phone;
    }
    busyRef.current = true;
    setErr("");
    setBusy(true);
    try {
      // The chosen account country also becomes the browse country
      // so OTP auto-create and first screens agree with the account.
      // Mark it both ways the country resolvers read: a sticky
      // "profile" source and an explicit manual choice (auto marker
      // cleared), so revalidation never overrides the account country.
      // Each write is isolated: one storage failure must not drop
      // the remaining markers.
      try { await AsyncStorage.setItem("hp_country", safeForm.country_code); } catch (_) {}
      try { await AsyncStorage.setItem("hp_country_source", "profile"); } catch (_) {}
      try { await AsyncStorage.setItem("hp_country_manual", "1"); } catch (_) {}
      try { await AsyncStorage.removeItem("hp_country_auto"); } catch (_) {}
      if (passwordAvailable) {
        if (safeForm.password.length < 8) {
          setErr(t("كلمة المرور قصيرة. استخدم 8 أحرف على الأقل."));
          return;
        }
        const signedIn = await asyncCallOf(register, buildRegisterPayload({
          ...safeForm, phone: normalizedPhone,
        }));
        await resumeOrHome(navigation, signedIn, routeParams);
        return;
      }
      if (!emailOtpAvailable) {
        setErr(t("لا توجد طريقة إنشاء حساب مهيأة حاليًا. جرّب إحدى طرق الدخول المتاحة."));
        return;
      }
      // Password not configured: account creation is the email-OTP
      // flow (first verify auto-creates). No dead password form.
      if (!otpSent) {
        await asyncCallOf(requestEmailOtp, safeForm.email);
        if (aliveRef.current) { setOtpSent(true); setOtpCooldown(60); }
        return;
      }
      const signedIn = await asyncCallOf(verifyEmailOtp, safeForm.email, textOf(otpCode, 12));
      if (field(plainCopyOf(signedIn), "mfaRequired") === true) {
        go("Login", { returnTo: textOf(field(routeParams, "returnTo"), 80) || undefined, returnParams: paramsOf(field(routeParams, "returnParams")) });
        return;
      }
      // Persist the fields OTP auto-create cannot carry yet; a
      // failure here is surfaced, never silently dropped.
      try {
        await api.put("/users/me", {
          name: safeForm.name,
          ...(safeForm.city ? { city: safeForm.city } : {}),
          language: safeForm.language,
        });
      } catch (_) {
        if (aliveRef.current) setErr(t("تم إنشاء الحساب، لكن تعذر حفظ الاسم أو المدينة. أكملها من الإعدادات."));
      }
      if (safeForm.referral_code) {
        const payload = referralOpenPayload(safeForm.referral_code);
        if (payload) { try { await api.post("/referral/open", payload); } catch (_) {} }
      }
      await resumeOrHome(navigation, signedIn, routeParams);
    } catch (e) {
      if (aliveRef.current) setErr(errorTextOf(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  // A complete 6-digit register code submits itself, exactly like
  // login OTP; the ref makes each distinct code fire at most once
  // (a wrong code stays editable, resend clears it).
  const registerOtpAutoRef = useRef("");
  const registerEmailRef = useRef(null);
  const registerPasswordRef = useRef(null);
  const registerOtpRef = useRef(null);
  useEffect(() => {
    if (!otpSent || busy || passwordAvailable || !emailOtpAvailable) return;
    if (!/^\d{6}$/.test(textOf(otpCode, 12))) {
      registerOtpAutoRef.current = ""; return;
    }
    if (registerOtpAutoRef.current === otpCode) return;
    registerOtpAutoRef.current = otpCode;
    submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otpCode, otpSent, passwordAvailable, emailOtpAvailable]);
  const resendRegisterOtp = async () => {
    if (busyRef.current || otpCooldown > 0) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await asyncCallOf(requestEmailOtp, textOf(field(form, "email"), 254).trim());
      if (aliveRef.current) { setOtpCode(""); setOtpCooldown(60); }
    } catch (e) {
      if (aliveRef.current) setErr(errorTextOf(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  return <KeyboardAvoidingView behavior={platformOSOf() === "ios" ? "padding" : undefined} style={[styles.wrap, { backgroundColor: palette.bg }]}>
            <ScrollView contentContainerStyle={styles.scroll}>
                <AuthHeader navigation={navigation} />
                <View style={styles.card}>
                    <View style={styles.logo}>
                        <Text style={styles.logoMain}>{t("شاري")}</Text>
                        <Text style={styles.logoSub}>{".net"}</Text>
                    </View>
                    <Text style={styles.slogan}>{t("هتلاقي البايع والشاري")}</Text>
                    <Text style={styles.title}>{t("إنشاء حساب")}</Text>

                    {err ? <View accessibilityLiveRegion="polite" style={styles.errorBox}><Text style={styles.errorText}>{err}</Text></View> : null}
                    <ProvidersNotice state={providersState} providers={providers} onRetry={reloadProviders} />

                    <TextInput placeholder={t("الاسم الكامل")} placeholderTextColor={palette.textMuted} value={form.name} maxLength={100} onChangeText={v => setForm((prev) => ({ ...plainCopyOf(prev), name: textOf(v, 100) }))} autoComplete="name" textContentType="name" accessibilityLabel={t("الاسم الكامل")} style={styles.input}
                        returnKeyType="next" onSubmitEditing={() => registerEmailRef.current?.focus()} />
                    <TextInput placeholder={t("البريد الإلكتروني")} placeholderTextColor={palette.textMuted} value={form.email} maxLength={254} onChangeText={v => setForm((prev) => ({ ...plainCopyOf(prev), email: textOf(v, 254) }))} autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" accessibilityLabel={t("البريد الإلكتروني")} keyboardType="email-address" style={styles.input} ref={registerEmailRef}
                        returnKeyType="next" onSubmitEditing={() => registerPasswordRef.current?.focus()} />
                    <Text style={styles.enableBioText}>{t("دولة الحساب")}</Text>
                    {!countryOpen ? (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 }} testID="register-country-summary">
                            <Text style={styles.langRowText}>{t(COUNTRY_NAMES_AR[form.country_code] || form.country_code)}</Text>
                            <Pressable accessibilityRole="button" accessibilityLabel={t("تغيير")} accessibilityState={{ expanded: false }} onPress={() => setCountryOpen(true)} testID="register-country-change" style={({ pressed }) => [{ minHeight: 48, justifyContent: "center", paddingHorizontal: 8 }, pressed && { opacity: stateTokens.pressedOpacity }]}>
                                <Text style={[styles.linkText, { color: palette.primaryText }]}>{t("تغيير")}</Text>
                            </Pressable>
                        </View>
                    ) : (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 }} testID="register-country-picker">
                        {SUPPORTED_COUNTRIES.map((code) => (
                            <Pressable key={code} accessibilityRole="button" accessibilityLabel={t(COUNTRY_NAMES_AR[code])} accessibilityState={{ selected: form.country_code === code }} onPress={() => { setForm((prev) => ({ ...plainCopyOf(prev), country_code: code, countryTouched: "1", phone: "" })); setCountryOpen(false); }} style={({ pressed }) => [styles.langRow, form.country_code === code && styles.langRowActive, { borderWidth: 1, borderColor: palette.border }, pressed && { opacity: stateTokens.pressedOpacity }]} testID={`register-country-${code}`}>
                                <Text style={[styles.langRowText, form.country_code === code && { color: palette.primaryText }]}>{t(COUNTRY_NAMES_AR[code])}</Text>
                            </Pressable>
                        ))}
                    </View>
                    )}
                    {passwordAvailable && <TextInput placeholder={t("كلمة المرور")} placeholderTextColor={palette.textMuted} value={form.password} maxLength={256} onChangeText={v => setForm((prev) => ({ ...plainCopyOf(prev), password: textOf(v, 256) }))} secureTextEntry autoComplete="new-password" textContentType="newPassword" accessibilityLabel={t("كلمة المرور")} style={styles.input} testID="register-password-input"
                        ref={registerPasswordRef} returnKeyType="go" onSubmitEditing={submit} />}
                    {!passwordAvailable && emailOtpAvailable && otpSent && <>
                        <Text style={styles.enableBioText} testID="register-otp-destination">{t("أرسلنا رمزًا إلى")} {maskEmail(form.email)}</Text>
                        <TextInput placeholder={t("رمز التحقق المرسل إلى بريدك")} placeholderTextColor={palette.textMuted} value={otpCode} maxLength={12} onChangeText={(v) => setOtpCode((typeof toLatinDigits === "function" ? toLatinDigits(textOf(v, 12)) : textOf(v, 12)).replace(/\D/g, ""))} autoCapitalize="none" autoComplete="one-time-code" textContentType="oneTimeCode" accessibilityLabel={t("رمز التحقق المرسل إلى بريدك")} keyboardType="number-pad" style={styles.input} testID="register-otp-code"
                        ref={registerOtpRef} autoFocus returnKeyType="go" onSubmitEditing={submit} />
                        <PressableScale accessibilityRole="button" accessibilityLabel={t("إعادة إرسال الرمز")} accessibilityState={{ disabled: busy || otpCooldown > 0 }} onPress={resendRegisterOtp} disabled={busy || otpCooldown > 0} style={styles.linkWrap} testID="register-otp-resend">
                            <Text style={styles.linkText}>{otpCooldown > 0 ? `${t("إعادة إرسال الرمز")} (${otpCooldown})` : t("إعادة إرسال الرمز")}</Text>
                        </PressableScale>
                    </>}
                    <PressableScale accessibilityRole="button" accessibilityLabel={t("تفاصيل اختيارية (الجوال، المدينة، كود الدعوة)")} accessibilityState={{ expanded: optionalOpen }} onPress={() => setOptionalOpen(!optionalOpen)} style={styles.linkWrap} testID="register-optional-toggle"><Text style={styles.linkText}>{optionalOpen ? t("إخفاء التفاصيل الاختيارية") : t("تفاصيل اختيارية (الجوال، المدينة، كود الدعوة)")}</Text></PressableScale>
                    {optionalOpen && <>
                    <TextInput placeholder={t("رقم الجوال (اختياري)") + (phoneExample ? ` (${phoneExample})` : "")} placeholderTextColor={palette.textMuted} value={form.phone} maxLength={20} onChangeText={v => setForm((prev) => ({ ...plainCopyOf(prev), phone: (() => { try { return textOf(typeof toLatinDigits === "function" ? toLatinDigits(textOf(v, 40)) : textOf(v, 40), 40).replace(/\D/g, "").slice(0, 20); } catch (_) { return textOf(v, 40).replace(/\D/g, "").slice(0, 20); } })() }))} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" accessibilityLabel={t("رقم الجوال (اختياري)")} style={styles.input} testID="register-phone-input" />
                    <CityPickerMobile country={form.country_code} value={form.city} testID="register-city-input"
                        label={t("المدينة (اختياري)")}
                        onChange={(city) => setForm((prev) => ({ ...plainCopyOf(prev), city: textOf(city, 100) }))}
                        style={{ marginBottom: 10 }} />

                    <TextInput placeholder={t("كود الإحالة (اختياري)")} placeholderTextColor={palette.textMuted} value={form.referral_code} maxLength={64} onChangeText={v => setForm((prev) => ({ ...plainCopyOf(prev), referral_code: textOf(v, 64).trim() }))} autoCapitalize="characters" accessibilityLabel={t("كود الإحالة (اختياري)")} style={styles.input} testID="register-referral-input" /></>}

                    {/* Legal pages before creating the account (web
                        register parity): each opens the complete
                        StaticPage; back returns to this form intact. */}
                    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 16, marginBottom: 10 }}>
                        <PressableScale accessibilityRole="button" accessibilityLabel={t("الشروط والأحكام")} onPress={() => go("StaticPage", { slug: "terms" })} style={styles.linkWrap} testID="register-terms-link">
                            <Text style={styles.linkText}>{t("الشروط والأحكام")}</Text>
                        </PressableScale>
                        <PressableScale accessibilityRole="button" accessibilityLabel={t("سياسة الخصوصية")} onPress={() => go("StaticPage", { slug: "privacy" })} style={styles.linkWrap} testID="register-privacy-link">
                            <Text style={styles.linkText}>{t("سياسة الخصوصية")}</Text>
                        </PressableScale>
                    </View>

                    {(passwordAvailable || emailOtpAvailable) && <PressableScale accessibilityRole="button" accessibilityLabel={t("إنشاء حساب")} accessibilityState={{ disabled: busy, busy }} onPress={submit} disabled={busy} style={[styles.btn, busy && styles.btnDisabled]} testID="register-submit">
                        <Text style={styles.btnText}>{busy ? "..." : (!passwordAvailable && emailOtpAvailable && !otpSent ? t("إرسال رمز إنشاء الحساب إلى بريدي") : t("إنشاء حساب"))}</Text>
                    </PressableScale>}

                    <View style={styles.divider}><View style={styles.line} /><Text style={styles.dividerText}>{t("أو")}</Text><View style={styles.line} /></View>
                    <SocialButtons navigation={navigation} providers={providers} mfaScreen="Login" onSuccess={() => asyncCallOf(refresh)} />

                    <PressableScale accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => go("Login")} style={styles.linkWrap}>
                        <Text style={styles.linkText}>{t("لديك حساب بالفعل؟")} <Text style={styles.linkStrong}>{t("تسجيل الدخول")}</Text></Text>
                    </PressableScale>
                </View>
            </ScrollView>
        </KeyboardAvoidingView>;
}
const makeStyles = (palette) => StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: palette.bg
  },
  scroll: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 14
  },
  // Auth header — RIGHT: back-to-home; LEFT: language pill.
  authHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 4,
    paddingTop: 8,
    paddingBottom: 12
  },
  headerHomeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    minHeight: 48
  },
  headerHomeText: {
    color: palette.primaryText,
    fontWeight: "700",
    fontSize: 14
  },
  headerLangPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: palette.surfaceCard,
    borderRadius: 999,
    paddingHorizontal: 12,
    minHeight: 48,
    shadowColor: palette.brandBlack,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.10,
    shadowRadius: 6,
    elevation: 2
  },
  headerLangText: {
    color: palette.primaryDeep,
    fontWeight: "700",
    fontSize: 14
  },
  langSheetBg: {
    flex: 1,
    backgroundColor: palette.mediaOverlay,
    justifyContent: "center",
    alignItems: "center",
    padding: 24
  },
  langSheet: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: palette.surface,
    borderRadius: 20,
    padding: 16,
    shadowColor: palette.brandBlack,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 24,
    elevation: 12
  },
  langSheetTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: palette.text,
    textAlign: "center",
    marginBottom: 12
  },
  langRow: {
    paddingVertical: 13,
    paddingHorizontal: 12,
    borderRadius: 14,
    marginVertical: 2
  },
  langRowActive: {
    backgroundColor: palette.primaryTintBg
  },
  langRowText: {
    fontSize: 16,
    color: palette.text,
    textAlign: "auto",
    fontWeight: "700"
  },
  card: {
    backgroundColor: palette.surface,
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: palette.border,
    ...shadowSoft
  },
  logo: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "baseline",
    marginBottom: 12
  },
  logoMain: {
    fontSize: 30,
    fontWeight: "900",
    color: palette.secondary
  },
  logoSub: {
    fontSize: 16,
    fontWeight: "700",
    color: palette.primaryText,
    marginStart: 6
  },
  slogan: {
    fontSize: 14,
    textAlign: "center",
    color: palette.textMuted,
    marginBottom: 8
  },
  title: {
    fontSize: 20,
    fontWeight: "800",
    textAlign: "center",
    color: palette.text,
    marginBottom: 16
  },
  errorBox: {
    backgroundColor: palette.surfaceElevated,
    padding: 10,
    borderRadius: safeThemeRadius.md,
    marginBottom: 10
  },
  errorText: {
    color: palette.danger,
    textAlign: "auto",
    fontSize: 14
  },
  input: {
    backgroundColor: palette.surfaceElevated,
    borderRadius: 999,
    minHeight: 52,
    borderWidth: 1,
    borderColor: palette.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: palette.text,
    marginBottom: 10,
    textAlign: "auto"
  },
  btn: {
    backgroundColor: palette.primary,
    minHeight: 54,
    paddingVertical: 12,
    borderRadius: 999,
    alignItems: "center",
    marginTop: 6
  },
  btnDisabled: {
    opacity: 0.6
  },
  btnText: {
    color: palette.primaryFg,
    fontWeight: "700",
    fontSize: 16
  },
  bioBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: palette.surfaceElevated,
    borderWidth: 2,
    borderColor: palette.primary,
    borderRadius: safeThemeRadius.md,
    paddingVertical: 12,
    marginTop: 8
  },
  bioIcon: {
    fontSize: 18
  },
  bioText: {
    color: palette.primaryText,
    fontWeight: "700",
    fontSize: 14
  },
  enableBioBox: {
    backgroundColor: palette.primaryTintBg,
    borderRadius: safeThemeRadius.md,
    padding: 12,
    marginTop: 10,
    borderWidth: 1,
    borderColor: palette.borderStrong
  },
  enableBioText: {
    color: palette.text,
    fontSize: 14,
    textAlign: "center",
    marginBottom: 10,
    fontWeight: "700"
  },
  enableBioRow: {
    flexDirection: "row",
    gap: 8
  },
  enableBioYes: { minHeight: 44, justifyContent: "center",
    flex: 1,
    backgroundColor: palette.primary,
    paddingVertical: 10,
    borderRadius: safeThemeRadius.md,
    alignItems: "center"
  },
  enableBioYesText: {
    color: palette.primaryFg,
    fontWeight: "700",
    fontSize: 14
  },
  enableBioNo: { minHeight: 44, justifyContent: "center",
    flex: 1,
    backgroundColor: "transparent",
    paddingVertical: 10,
    borderRadius: safeThemeRadius.md,
    alignItems: "center",
    borderWidth: 1,
    borderColor: palette.border
  },
  enableBioNoText: {
    color: palette.textMuted,
    fontWeight: "700",
    fontSize: 14
  },
  linkWrap: {
    marginTop: 6,
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center"
  },
  linkText: {
    color: palette.textMuted,
    fontSize: 14
  },
  linkStrong: {
    color: palette.primaryText,
    fontWeight: "700"
  },
  divider: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginVertical: 12
  },
  line: {
    flex: 1,
    height: 1,
    backgroundColor: palette.border
  },
  dividerText: {
    color: palette.textMuted,
    fontSize: 12
  },
  googleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: palette.surface,
    borderWidth: 1,
    borderColor: palette.borderStrong,
    minHeight: 48,
    paddingVertical: 12,
    borderRadius: 999
  },
  googleIcon: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: palette.surface,
    color: palette.primaryText,
    textAlign: "center",
    lineHeight: 24,
    fontWeight: "700",
    fontSize: 14
  },
  googleText: {
    color: palette.text,
    fontWeight: "700",
    fontSize: 14
  },
  appleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: palette.brandBlack,
    minHeight: 48,
    paddingVertical: 12,
    borderRadius: 999
  },
  appleIcon: {
    color: palette.onMedia,
    fontSize: 16
  },
  appleText: {
    color: palette.onMedia,
    fontWeight: "700",
    fontSize: 14
  },
  xBtn: {
    flex: 1,
    backgroundColor: palette.brandBlack,
    minHeight: 48,
    paddingVertical: 12,
    borderRadius: 999,
    alignItems: "center"
  },
  xText: {
    color: palette.onMedia,
    fontWeight: "700",
    fontSize: 14
  },
  snapBtn: {
    flex: 1,
    backgroundColor: palette.surface,
    borderWidth: 1,
    borderColor: palette.borderStrong,
    minHeight: 48,
    paddingVertical: 12,
    borderRadius: 999,
    alignItems: "center"
  },
  snapText: {
    color: palette.text,
    fontWeight: "700",
    fontSize: 14
  },
  telegramBtn: {
    backgroundColor: palette.surface,
    borderWidth: 1,
    borderColor: palette.borderStrong,
    minHeight: 48,
    paddingVertical: 12,
    borderRadius: 999,
    alignItems: "center"
  },
  telegramText: {
    color: palette.text,
    fontWeight: "700",
    fontSize: 14
  }
});