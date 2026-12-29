import { useState, useEffect, useRef, useCallback } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { View, Text, TextInput, TouchableOpacity, StyleSheet, KeyboardAvoidingView, Platform, ScrollView, Alert, Modal } from "react-native";
import { ChevronLeft, Globe, Fingerprint } from "lucide-react-native";
import { useAuth } from "../AuthContext";
import { theme, shadow } from "../theme";
import { useThemeMode } from "../ThemeContext";
import api, { formatApiError } from "../api";
import { signInWithGoogle, signInWithApple, signInWithX, signInWithSnapchat } from "../socialAuth";
import { isBiometricAvailable, isBiometricEnabled, enableBiometric, tryBiometricLogin } from "../biometric";
import { useI18n } from "../I18nContext";
import { validatePhone, phoneExampleFor } from "../phoneValidator";
import { toLatinDigits } from "../latinDigits";
import { trackEvent } from "../analytics";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { PENDING_ACTION_KEY, parsePendingAction, pendingActionRoute, isAuthenticated } from "../guestGate";
import * as Linking from "expo-linking";
import { useCountry } from "../CountryContext";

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
  try { Alert.alert(textOf(title, 300), message == null ? undefined : textOf(message, 1000), buttons); } catch (_) {}
}

const safeThemeColors = plainCopyOf(field(theme, "colors"));
const safeThemeRadius = plainCopyOf(field(theme, "radius"));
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
  if (textOf(field(safeRouteParams, "returnTo"), 80) === "Post") {
    route = { name: "Post", params: paramsOf(field(safeRouteParams, "returnParams")) };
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
  const navigation = field(props, "navigation");
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useTOf(field(i18n, "t"));
  const langRaw = textOf(field(i18n, "lang"), 20).trim();
  const setLang = field(i18n, "setLang");
  const [open, setOpen] = useState(false);
  const navRef = useRef(0);
  const LANG_LABELS = {
    auto: "تلقائي حسب الجهاز", ar: "العربية 🇸🇦", en: "English 🇬🇧", hi: "हिन्दी 🇮🇳",
    ur: "اردو 🇵🇰", bn: "বাংলা 🇧🇩", fr: "Français 🇫🇷"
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
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("الرئيسية")} onPress={go} style={styles.headerHomeBtn} testID="auth-header-home-btn" hitSlop={6}>
        <ChevronLeft size={18} color={safeThemeColors.primary} strokeWidth={2.6} />
        <Text style={styles.headerHomeText}>{t("الرئيسية")}</Text>
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("اختر اللغة")} accessibilityState={{ expanded: open }} onPress={() => setOpen(true)} style={styles.headerLangPill} testID="auth-header-lang-btn" hitSlop={6}>
        <Globe size={14} color={safeThemeColors.primaryDeep} strokeWidth={2.4} />
        <Text style={styles.headerLangText}>{LANG_LABELS[lang] || lang}</Text>
      </TouchableOpacity>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} activeOpacity={1} onPress={() => setOpen(false)} style={styles.langSheetBg}>
          <View style={styles.langSheet}>
            <Text style={styles.langSheetTitle}>{t("اختر اللغة")}</Text>
            {supported.map(code => (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={LANG_LABELS[code]} accessibilityState={{ selected: code === lang }} key={code} onPress={() => pick(code)} style={[styles.langRow, code === lang && styles.langRowActive]} testID={`auth-lang-opt-${code}`}>
                <Text style={[styles.langRowText, code === lang && { color: safeThemeColors.primary, fontWeight: "900" }]}>{LANG_LABELS[code]}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

function SocialButtons(props) {
  const navigation = field(props, "navigation");
  const onSuccess = field(props, "onSuccess");
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useTOf(field(i18n, "t"));
  const auth = plainCopyOf(safeHookValue(useAuth));
  const startMfaChallenge = field(auth, "startMfaChallenge");
  const [busy, setBusy] = useState(null);
  const busyRef = useRef(false);
  const aliveRef = useRef(true);
  const loginWithTelegram = field(auth, "loginWithTelegram");
  const countryCtx = plainCopyOf(safeHookValue(useCountry));
  const startCountry = ["EG", "SA", "AE", "KW", "QA", "BH", "OM"]
    .includes(textOf(field(countryCtx, "country"), 8).toUpperCase())
    ? textOf(field(countryCtx, "country"), 8).toUpperCase() : "EG";
  const [tgWaiting, setTgWaiting] = useState(false);
  const [tgBotUrl, setTgBotUrl] = useState("");
  const tgCancelRef = useRef(false);
  // Telegram is fail-closed (unlike the legacy social defaults):
  // the button appears only when /auth/providers confirms
  // telegram_otp === true.
  const [providers, setProviders] = useState({ google: true, apple: true, x: true, snapchat: true, telegram: false });
  useEffect(() => {
    aliveRef.current = true;
    let request = null;
    try { request = api.get("/auth/providers"); } catch (_) { request = null; }
    if (request && typeof request.then === "function") {
      request.then((response) => {
        if (!aliveRef.current) return;
        const data = plainCopyOf(field(response, "data"));
        setProviders({
          google: field(data, "google") !== false,
          apple: field(data, "apple") !== false,
          x: field(data, "x") !== false,
          snapchat: field(data, "snapchat") !== false,
          telegram: field(data, "telegram_otp") === true,
        });
      }).catch(() => {});
    }
    return () => { aliveRef.current = false; };
  }, []);
  const run = (provider, fn) => async () => {
    if (busyRef.current) return; // double-tap social guard
    if (!["google", "apple", "x", "snapchat"].includes(provider) || typeof fn !== "function") return;
    busyRef.current = true;
    setBusy(provider);
    try {
      const result = plainCopyOf(await fn());
      const challengeId = idOf(field(result, "challenge_id"));
      if (field(result, "mfa_required") === true && challengeId) {
        try { callOf(startMfaChallenge, challengeId); } catch (_) {}
        return;
      }
      let fresh = null;
      try { fresh = safeUserOf(await asyncCallOf(onSuccess)); } catch (_) { fresh = null; }
      await resumeOrHome(navigation, fresh && idOf(field(fresh, "id")) ? fresh : null);
    } catch (e) {
      const message = textOf(field(e, "message"), 500);
      if (aliveRef.current && !message.includes(t("إلغاء")) && !message.toLowerCase().includes("cancel")) {
        alertOf(t("خطأ"), message || `${t("حدث خطأ. حاول مرة أخرى.")} (${provider})`);
      }
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(null);
    }
  };
  // Telegram one-tap (web parity): opens the bot, user presses
  // Start once, polling completes sign-in here. No code typed.
  const startTelegram = async () => {
    if (busyRef.current || typeof loginWithTelegram !== "function") return;
    busyRef.current = true;
    tgCancelRef.current = false;
    setBusy("telegram");
    setTgWaiting(true);
    setTgBotUrl("");
    try {
      const result = plainCopyOf(await loginWithTelegram(startCountry, {
        platform: platformOSOf() === "ios" ? "ios" : "android",
        openUrl: async (url) => { try { await Linking.openURL(url); } catch (_) {} },
        onBotUrl: (url) => { if (aliveRef.current) setTgBotUrl(textOf(url, 512)); },
        isCancelled: () => tgCancelRef.current,
      }));
      const challenge = plainCopyOf(field(result, "challenge"));
      const challengeId = idOf(field(challenge, "id"));
      if (field(result, "mfaRequired") === true && challengeId) {
        try { callOf(startMfaChallenge, challengeId); } catch (_) {}
        return;
      }
      let fresh = null;
      try { fresh = safeUserOf(await asyncCallOf(onSuccess)); } catch (_) { fresh = null; }
      await resumeOrHome(navigation,
        fresh && idOf(field(fresh, "id")) ? fresh
          : (idOf(field(result, "id")) ? result : null));
    } catch (e) {
      const code = textOf(field(e, "code"), 64);
      if (aliveRef.current && code !== "cancelled") {
        alertOf(t("خطأ"), code === "expired"
          ? t("انتهت مهلة الدخول عبر Telegram — حاول مرة أخرى")
          : code === "not_configured"
            ? t("الدخول عبر Telegram غير مُعد على الخادم حالياً")
            : t("تعذر إكمال الدخول عبر Telegram — حاول مرة أخرى"));
      }
    } finally {
      busyRef.current = false;
      if (aliveRef.current) { setBusy(null); setTgWaiting(false); setTgBotUrl(""); }
    }
  };
  const cancelTelegram = () => { tgCancelRef.current = true; setTgWaiting(false); };
  const isAndroid = platformOSOf() === "android";
  const socialBtn = (provider, label, btnStyle, textStyle, iconText, iconStyle, testID, hidden) => (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!busy, busy: busy === provider }} onPress={run(provider, provider === "google" ? signInWithGoogle : provider === "apple" ? signInWithApple : provider === "x" ? signInWithX : signInWithSnapchat)} disabled={!!busy || hidden} style={[btnStyle, busy && styles.btnDisabled, hidden && { display: "none" }]} testID={testID}>
      {!!iconText && <Text style={iconStyle}>{iconText}</Text>}
      <Text style={textStyle}>{busy === provider ? "..." : label}</Text>
    </TouchableOpacity>
  );
  return <View style={{ gap: 8 }}>
            {providers.google !== false && socialBtn("google", t("متابعة بحساب Google"), styles.googleBtn, styles.googleText, "G", styles.googleIcon, "mobile-google-btn", false)}
            {providers.apple !== false && socialBtn("apple", t("متابعة بحساب Apple"), styles.appleBtn, styles.appleText, "", styles.appleIcon, "mobile-apple-btn", isAndroid)}
            <View style={{ flexDirection: "row", gap: 8 }}>
                {providers.x !== false && socialBtn("x", "X", styles.xBtn, styles.xText, "", styles.xText, "mobile-x-btn", false)}
                {providers.snapchat !== false && socialBtn("snapchat", "Snapchat", styles.snapBtn, styles.snapText, "", styles.snapText, "mobile-snap-btn", false)}
            </View>
            {providers.telegram === true && !tgWaiting && (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("متابعة عبر Telegram — بدون رمز")} accessibilityState={{ disabled: !!busy, busy: busy === "telegram" }} onPress={startTelegram} disabled={!!busy} style={[styles.telegramBtn, busy && styles.btnDisabled]} testID="mobile-telegram-btn">
                <Text style={styles.telegramText}>{busy === "telegram" ? "..." : t("متابعة عبر Telegram — بدون رمز")}</Text>
              </TouchableOpacity>
            )}
            {tgWaiting && (
              <View style={styles.telegramWaiting} testID="mobile-telegram-waiting">
                <Text style={styles.telegramWaitingText}>{t("افتح Telegram واضغط Start مرة واحدة، وسيتم دخولك تلقائياً هنا — بدون أي رمز.")}</Text>
                {!!tgBotUrl && (
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("فتح بوت Telegram")} onPress={() => { Linking.openURL(tgBotUrl).catch(() => {}); }} testID="mobile-telegram-bot-link">
                    <Text style={styles.telegramLink}>{t("فتح بوت Telegram")}</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إلغاء")} onPress={cancelTelegram} testID="mobile-telegram-cancel-btn">
                  <Text style={styles.telegramCancel}>{t("إلغاء")}</Text>
                </TouchableOpacity>
              </View>
            )}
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
  const safePalette = plainCopyOf(field(themeMode, "palette"));
  const auth = plainCopyOf(safeHookValue(useAuth));
  const user = safeUserOf(field(auth, "user"));
  const userId = idOf(field(user, "id"));
  const login = field(auth, "login");
  const refresh = field(auth, "refresh");
  const mfaChallenge = field(auth, "mfaChallenge");
  const verifyMfa = field(auth, "verifyMfa");
  const clearMfaChallenge = field(auth, "clearMfaChallenge");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [mfaCode, setMfaCode] = useState("");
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
  return <KeyboardAvoidingView behavior={platformOSOf() === "ios" ? "padding" : undefined} style={[styles.wrap, { backgroundColor: safePalette.bg, paddingTop: topInset }]}>
            <ScrollView contentContainerStyle={styles.scroll}>
                <AuthHeader navigation={navigation} />
                <View style={styles.card}>
                    <View style={styles.logo}>
                        <Text style={styles.logoMain}>{t("شاري")}</Text>
                        <Text style={styles.logoSub}>{".net"}</Text>
                    </View>
                    <Text style={styles.title}>{t("تسجيل الدخول")}</Text>

                    {err ? <View accessibilityLiveRegion="polite" style={styles.errorBox}><Text style={styles.errorText}>{err}</Text></View> : null}

                    {mfaChallenge ? <><Text style={[styles.enableBioText, { textAlign: "center", marginBottom: 10 }]}>{t("أدخل رمز تطبيق المصادقة أو أحد رموز الاسترداد لإتمام تسجيل الدخول")}</Text>
                        <TextInput placeholder={t("رمز التحقق أو رمز الاسترداد")} placeholderTextColor={safeThemeColors.textMuted} value={mfaCode} maxLength={64} onChangeText={(v) => setMfaCode(textOf(v, 64))} autoCapitalize="characters" autoComplete="one-time-code" textContentType="oneTimeCode" accessibilityLabel={t("رمز التحقق أو رمز الاسترداد")} style={styles.input} testID="mobile-mfa-code" />
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تأكيد التحقق")} accessibilityState={{ disabled: busy, busy }} onPress={submitMfa} disabled={busy} style={[styles.btn, busy && styles.btnDisabled]} testID="mobile-mfa-submit"><Text style={styles.btnText}>{busy ? "..." : t("تأكيد التحقق")}</Text></TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("العودة إلى تسجيل الدخول")} onPress={() => { try { callOf(clearMfaChallenge); } catch (_) {} setMfaCode(""); }} style={styles.linkWrap} testID="mobile-mfa-back"><Text style={styles.linkText}>{t("العودة إلى تسجيل الدخول")}</Text></TouchableOpacity>
                    </> : <><TextInput placeholder={t("البريد الإلكتروني")} placeholderTextColor={safeThemeColors.textMuted} value={email} maxLength={254} onChangeText={(v) => setEmail(textOf(v, 254))} autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" accessibilityLabel={t("البريد الإلكتروني")} keyboardType="email-address" style={styles.input} testID="mobile-login-email" />
                    <TextInput placeholder={t("كلمة المرور")} placeholderTextColor={safeThemeColors.textMuted} value={password} maxLength={256} onChangeText={(v) => setPassword(textOf(v, 256))} secureTextEntry autoComplete="current-password" textContentType="password" accessibilityLabel={t("كلمة المرور")} style={styles.input} testID="mobile-login-password" />
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} accessibilityState={{ disabled: busy, busy }} onPress={submit} disabled={busy} style={[styles.btn, busy && styles.btnDisabled]} testID="mobile-login-submit"><Text style={styles.btnText}>{busy ? "..." : t("تسجيل الدخول")}</Text></TouchableOpacity>
                    {bioEnabled && bioAvailable && <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${t("الدخول بـ")}${bioLabel}`} accessibilityState={{ disabled: busy, busy }} onPress={doBiometricLogin} disabled={busy} style={[styles.bioBtn]} testID="mobile-biometric-btn"><Fingerprint size={20} color={safeThemeColors.primary} /><Text style={styles.bioText}>{t("الدخول بـ")}{bioLabel}</Text></TouchableOpacity>}</>}

                    {askEnable && <View style={styles.enableBioBox}>
                            <Text style={styles.enableBioText}>{t("تفعيل الدخول بـ")}{bioLabel}{t("في المرات القادمة؟")}</Text>
                            <View style={styles.enableBioRow}>
                                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تفعيل")} onPress={doEnableBio} style={styles.enableBioYes} testID="mobile-enable-bio-yes">
                                    <Text style={styles.enableBioYesText}>{t("تفعيل")}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("ليس الآن")} onPress={() => { setAskEnable(false); resumeOrHome(navigation, user, routeParams); }} style={styles.enableBioNo}>
                                    <Text style={styles.enableBioNoText}>{t("ليس الآن")}</Text>
                                </TouchableOpacity>
                            </View>
                        </View>}

                    <View style={styles.divider}><View style={styles.line} /><Text style={styles.dividerText}>{t("أو")}</Text><View style={styles.line} /></View>
                    <SocialButtons navigation={navigation} onSuccess={() => asyncCallOf(refresh)} />

                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إنشاء حساب")} onPress={() => go("Register", { returnTo: textOf(field(routeParams, "returnTo"), 80) || undefined, returnParams: paramsOf(field(routeParams, "returnParams")) })} style={styles.linkWrap}>
                        <Text style={styles.linkText}>{t("ليس لديك حساب؟")} <Text style={styles.linkStrong}>{t("إنشاء حساب")}</Text></Text>
                    </TouchableOpacity>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("نسيت كلمة المرور؟")} onPress={() => go("ForgotPassword")} style={{
          marginTop: 6,
          alignItems: "center"
        }} testID="mobile-forgot-link">
                        <Text style={[styles.linkStrong, {
            fontSize: 12
          }]}>{t("نسيت كلمة المرور؟")}</Text>
                    </TouchableOpacity>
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
  const safePalette = plainCopyOf(field(themeMode, "palette"));
  const auth = plainCopyOf(safeHookValue(useAuth));
  const user = safeUserOf(field(auth, "user"));
  const userId = idOf(field(user, "id"));
  const register = field(auth, "register");
  const refresh = field(auth, "refresh");
  const initialRefCode = textOf(field(routeParams, "ref"), 32).trim().toUpperCase();
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    phone: "",
    country_code: "SA",
    referral_code: initialRefCode
  });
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
  useEffect(() => {
    const code = initialRefCode;
    if (!code) return;
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
    try {
      const request = api.post("/referral/open", { code, visitor_id: `mobile_${suffix}`, session_id: `mobile_${suffix}`, platform: "mobile" });
      if (request && typeof request.catch === "function") request.catch(() => {});
    } catch (_) {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      phone: textOf(field(form, "phone"), 20),
      country_code: textOf(field(form, "country_code"), 10) || "SA",
      referral_code: textOf(field(form, "referral_code"), 32).trim().toUpperCase(),
    };
    busyRef.current = true;
    setErr("");
    setBusy(true);
    try {
      let validation = {};
      try {
        validation = plainCopyOf(typeof validatePhone === "function"
          ? validatePhone(safeForm.phone, safeForm.country_code) : null);
      } catch (_) { validation = {}; }
      if (field(validation, "ok") !== true) {
        if (aliveRef.current) setErr(textOf(field(validation, "error"), 500) || t("حدث خطأ. حاول مرة أخرى."));
        return;
      }
      const signedIn = await asyncCallOf(register, {
        ...safeForm,
        phone: textOf(field(validation, "normalized"), 20) || safeForm.phone
      });
      await resumeOrHome(navigation, signedIn, routeParams);
    } catch (e) {
      if (aliveRef.current) setErr(errorTextOf(e, t("حدث خطأ. حاول مرة أخرى.")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };
  return <KeyboardAvoidingView behavior={platformOSOf() === "ios" ? "padding" : undefined} style={[styles.wrap, { backgroundColor: safePalette.bg }]}>
            <ScrollView contentContainerStyle={styles.scroll}>
                <AuthHeader navigation={navigation} />
                <View style={styles.card}>
                    <View style={styles.logo}>
                        <Text style={styles.logoMain}>{t("شاري")}</Text>
                        <Text style={styles.logoSub}>{".net"}</Text>
                    </View>
                    <Text style={styles.title}>{t("إنشاء حساب")}</Text>

                    {err ? <View accessibilityLiveRegion="polite" style={styles.errorBox}><Text style={styles.errorText}>{err}</Text></View> : null}

                    <TextInput placeholder={t("الاسم الكامل")} placeholderTextColor={safeThemeColors.textMuted} value={form.name} maxLength={100} onChangeText={v => setForm((prev) => ({ ...plainCopyOf(prev), name: textOf(v, 100) }))} autoComplete="name" textContentType="name" accessibilityLabel={t("الاسم الكامل")} style={styles.input} />
                    <TextInput placeholder={t("البريد الإلكتروني")} placeholderTextColor={safeThemeColors.textMuted} value={form.email} maxLength={254} onChangeText={v => setForm((prev) => ({ ...plainCopyOf(prev), email: textOf(v, 254) }))} autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" accessibilityLabel={t("البريد الإلكتروني")} keyboardType="email-address" style={styles.input} />
                    <TextInput placeholder={t("كلمة المرور")} placeholderTextColor={safeThemeColors.textMuted} value={form.password} maxLength={256} onChangeText={v => setForm((prev) => ({ ...plainCopyOf(prev), password: textOf(v, 256) }))} secureTextEntry autoComplete="new-password" textContentType="newPassword" accessibilityLabel={t("كلمة المرور")} style={styles.input} />
                    <TextInput placeholder={t("رقم الجوال") + (phoneExample ? ` (${phoneExample})` : "")} placeholderTextColor={safeThemeColors.textMuted} value={form.phone} maxLength={20} onChangeText={v => setForm((prev) => ({ ...plainCopyOf(prev), phone: (() => { try { return textOf(typeof toLatinDigits === "function" ? toLatinDigits(textOf(v, 40)) : textOf(v, 40), 40).replace(/\D/g, "").slice(0, 20); } catch (_) { return textOf(v, 40).replace(/\D/g, "").slice(0, 20); } })() }))} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" accessibilityLabel={t("رقم الجوال")} style={styles.input} testID="register-phone-input" />

                    <TextInput placeholder={t("كود الإحالة (اختياري)")} placeholderTextColor={safeThemeColors.textMuted} value={form.referral_code} maxLength={32} onChangeText={v => setForm((prev) => ({ ...plainCopyOf(prev), referral_code: textOf(v, 32).toUpperCase() }))} autoCapitalize="characters" accessibilityLabel={t("كود الإحالة (اختياري)")} style={styles.input} testID="register-referral-input" />

                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إنشاء حساب")} accessibilityState={{ disabled: busy, busy }} onPress={submit} disabled={busy} style={[styles.btn, busy && styles.btnDisabled]}>
                        <Text style={styles.btnText}>{busy ? "..." : t("إنشاء حساب")}</Text>
                    </TouchableOpacity>

                    <View style={styles.divider}><View style={styles.line} /><Text style={styles.dividerText}>{t("أو")}</Text><View style={styles.line} /></View>
                    <SocialButtons navigation={navigation} onSuccess={() => asyncCallOf(refresh)} />

                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => go("Login")} style={styles.linkWrap}>
                        <Text style={styles.linkText}>{t("لديك حساب بالفعل؟")} <Text style={styles.linkStrong}>{t("تسجيل الدخول")}</Text></Text>
                    </TouchableOpacity>
                </View>
            </ScrollView>
        </KeyboardAvoidingView>;
}
const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: safeThemeColors.bg
  },
  scroll: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 16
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
    paddingVertical: 6
  },
  headerHomeText: {
    color: safeThemeColors.primary,
    fontWeight: "900",
    fontSize: 14
  },
  headerLangPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: safeThemeColors.surfaceCard,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
    shadowColor: "#89CFF0",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.10,
    shadowRadius: 6,
    elevation: 2
  },
  headerLangText: {
    color: safeThemeColors.primaryDeep,
    fontWeight: "800",
    fontSize: 12.5
  },
  langSheetBg: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.40)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24
  },
  langSheet: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "#fff",
    borderRadius: 20,
    padding: 16,
    shadowColor: "#89CFF0",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 24,
    elevation: 12
  },
  langSheetTitle: {
    fontSize: 16,
    fontWeight: "900",
    color: safeThemeColors.text,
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
    backgroundColor: "rgba(137,207,240,0.12)"
  },
  langRowText: {
    fontSize: 15,
    color: safeThemeColors.text,
    textAlign: "right",
    fontWeight: "700"
  },
  card: {
    backgroundColor: safeThemeColors.surface,
    borderRadius: safeThemeRadius.xl,
    padding: 20,
    borderWidth: 1,
    borderColor: safeThemeColors.border,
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
    color: safeThemeColors.secondary
  },
  logoSub: {
    fontSize: 16,
    fontWeight: "700",
    color: safeThemeColors.primary,
    marginStart: 6
  },
  title: {
    fontSize: 18,
    fontWeight: "800",
    textAlign: "center",
    color: safeThemeColors.text,
    marginBottom: 16
  },
  errorBox: {
    backgroundColor: "#FEE2E2",
    padding: 10,
    borderRadius: safeThemeRadius.md,
    marginBottom: 10
  },
  errorText: {
    color: "#B91C1C",
    textAlign: "right",
    fontSize: 13
  },
  input: {
    backgroundColor: safeThemeColors.surfaceElevated,
    borderRadius: safeThemeRadius.md,
    borderWidth: 1,
    borderColor: safeThemeColors.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    color: safeThemeColors.text,
    marginBottom: 10,
    textAlign: "right"
  },
  btn: {
    backgroundColor: safeThemeColors.primary,
    paddingVertical: 14,
    borderRadius: safeThemeRadius.md,
    alignItems: "center",
    marginTop: 6
  },
  btnDisabled: {
    opacity: 0.6
  },
  btnText: {
    color: safeThemeColors.primaryFg,
    fontWeight: "900",
    fontSize: 15
  },
  bioBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: safeThemeColors.surfaceElevated,
    borderWidth: 2,
    borderColor: safeThemeColors.primary,
    borderRadius: safeThemeRadius.md,
    paddingVertical: 12,
    marginTop: 8
  },
  bioIcon: {
    fontSize: 18
  },
  bioText: {
    color: safeThemeColors.primary,
    fontWeight: "800",
    fontSize: 14
  },
  enableBioBox: {
    backgroundColor: "#E8F2FA",
    borderRadius: safeThemeRadius.md,
    padding: 12,
    marginTop: 10,
    borderWidth: 1,
    borderColor: safeThemeColors.primary + "40"
  },
  enableBioText: {
    color: safeThemeColors.text,
    fontSize: 13,
    textAlign: "center",
    marginBottom: 10,
    fontWeight: "700"
  },
  enableBioRow: {
    flexDirection: "row",
    gap: 8
  },
  enableBioYes: {
    flex: 1,
    backgroundColor: safeThemeColors.primary,
    paddingVertical: 10,
    borderRadius: safeThemeRadius.md,
    alignItems: "center"
  },
  enableBioYesText: {
    color: safeThemeColors.primaryFg,
    fontWeight: "900",
    fontSize: 13
  },
  enableBioNo: {
    flex: 1,
    backgroundColor: "transparent",
    paddingVertical: 10,
    borderRadius: safeThemeRadius.md,
    alignItems: "center",
    borderWidth: 1,
    borderColor: safeThemeColors.border
  },
  enableBioNoText: {
    color: safeThemeColors.textMuted,
    fontWeight: "700",
    fontSize: 13
  },
  linkWrap: {
    marginTop: 14,
    alignItems: "center"
  },
  linkText: {
    color: safeThemeColors.textMuted,
    fontSize: 13
  },
  linkStrong: {
    color: safeThemeColors.primary,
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
    backgroundColor: safeThemeColors.border
  },
  dividerText: {
    color: safeThemeColors.textMuted,
    fontSize: 11
  },
  googleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: safeThemeColors.border,
    paddingVertical: 12,
    borderRadius: safeThemeRadius.md
  },
  googleIcon: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "#4285F4",
    color: "#fff",
    textAlign: "center",
    lineHeight: 24,
    fontWeight: "900",
    fontSize: 14
  },
  googleText: {
    color: "#222",
    fontWeight: "800",
    fontSize: 14
  },
  appleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#000",
    paddingVertical: 12,
    borderRadius: safeThemeRadius.md
  },
  appleIcon: {
    color: "#fff",
    fontSize: 16
  },
  appleText: {
    color: "#fff",
    fontWeight: "800",
    fontSize: 14
  },
  xBtn: {
    flex: 1,
    backgroundColor: "#000",
    paddingVertical: 11,
    borderRadius: safeThemeRadius.md,
    alignItems: "center"
  },
  xText: {
    color: "#fff",
    fontWeight: "900",
    fontSize: 14
  },
  snapBtn: {
    flex: 1,
    backgroundColor: "#FFFC00",
    paddingVertical: 11,
    borderRadius: safeThemeRadius.md,
    alignItems: "center"
  },
  snapText: {
    color: "#000",
    fontWeight: "900",
    fontSize: 14
  },
  telegramBtn: {
    backgroundColor: "#229ED9",
    paddingVertical: 12,
    borderRadius: safeThemeRadius.md,
    alignItems: "center"
  },
  telegramText: {
    color: "#fff",
    fontWeight: "900",
    fontSize: 14
  },
  telegramWaiting: {
    backgroundColor: "rgba(34,158,217,0.10)",
    borderWidth: 1,
    borderColor: "rgba(34,158,217,0.35)",
    borderRadius: safeThemeRadius.md,
    padding: 12,
    gap: 8,
    alignItems: "center"
  },
  telegramWaitingText: {
    color: safeThemeColors.text,
    fontSize: 12,
    textAlign: "center"
  },
  telegramLink: {
    color: "#229ED9",
    fontWeight: "900",
    fontSize: 14
  },
  telegramCancel: {
    color: safeThemeColors.textMuted,
    fontSize: 12
  }
});