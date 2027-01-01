import * as LocalAuthentication from "expo-local-authentication";
import { showFeedback } from "./feedbackStore";
import * as SecureStore from "expo-secure-store";
import { tr } from "./I18nContext";

const CRED_KEY = "hp_biometric_creds";
const FLAG_KEY = "hp_biometric_enabled";

const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
// Length caps before trim/store: SecureStore values are size-limited,
// and an unbounded email/password would be scanned, JSON-encoded and
// rejected (or worse, half-stored) instead of failing closed here.
// Control/bidi/zero-width characters in a stored email are never part
// of a real address; they only spoof display and break the login call.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const validCreds = (email, password) =>
    typeof email === "string" && email.length <= 320 && email.trim().length > 0 &&
    !UNSAFE_TEXT.test(email.trim()) && !/\s/.test(email.trim()) &&
    typeof password === "string" && password.length > 0 && password.length <= 1024;
const authSucceeded = (result) => {
    try { return isPlainObject(result) && result.success === true; }
    catch (_) { return false; }
};
// Serialize enable/disable/login: concurrent calls double-prompted,
// and a disable racing an enable could delete first and then watch
// the enable resurrect the credentials the user just cleared.
let opChain = Promise.resolve();
const serialized = (fn) => {
    const run = opChain.then(fn, fn);
    opChain = run.then(() => {}, () => {});
    return run;
};

/**
 * Biometric Login helpers.
 * - isBiometricAvailable(): checks hardware + enrolled biometrics
 * - enableBiometric(email, password): prompts once, stores creds securely
 * - tryBiometricLogin(): prompts and returns stored creds or null
 * - disableBiometric(): clears stored creds
 */

export async function isBiometricAvailable() {
    try {
        const compatible = await LocalAuthentication.hasHardwareAsync();
        if (compatible !== true) return { available: false, reason: "hardware" };
        const enrolled = await LocalAuthentication.isEnrolledAsync();
        if (enrolled !== true) return { available: false, reason: "not_enrolled" };
        const rawTypes = await LocalAuthentication.supportedAuthenticationTypesAsync();
        const types = Array.isArray(rawTypes)
            ? [...new Set(rawTypes.filter((t) => t === 1 || t === 2 || t === 3))] : [];
        return { available: true, types };
    } catch (_) {
        return { available: false, reason: "error" };
    }
}

export async function isBiometricEnabled() {
    try {
        const v = await SecureStore.getItemAsync(FLAG_KEY);
        return v === "1";
    } catch (_) { return false; }
}

async function enableBiometricImpl(email, password) {
    if (!validCreds(email, password)) return false;
    const { available } = await isBiometricAvailable();
    if (!available) {
        try {
        showFeedback(tr("تعذّر التفعيل"), tr("جهازك لا يدعم البصمة أو لم تُسجّل بصمة/FaceID في الإعدادات."));
        } catch (_) {}
        return false;
    }
    // Authenticate once to confirm user's identity BEFORE we store creds
    let result;
    try {
        result = await LocalAuthentication.authenticateAsync({
            promptMessage: tr("أثبت هويتك لتفعيل الدخول بالبصمة"),
            fallbackLabel: tr("استخدم كلمة المرور"), // label only: PIN fallback disabled below, password login is the fallback
            disableDeviceFallback: true,
        });
    } catch (_) { return false; }
    if (!authSucceeded(result)) return false;
    // Snapshot any previously working creds: a failed re-enable must
    // not destroy the login that was already working.
    let prevCreds = null; let prevFlag = null;
    try { prevCreds = await SecureStore.getItemAsync(CRED_KEY); } catch (_) {}
    try { prevFlag = await SecureStore.getItemAsync(FLAG_KEY); } catch (_) {}
    try {
        await SecureStore.setItemAsync(CRED_KEY, JSON.stringify({ email: email.trim(), password }), {
            requireAuthentication: false, // we already authenticated above; avoid double prompt on retrieve
            keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
        });
        await SecureStore.setItemAsync(FLAG_KEY, "1");
        return true;
    } catch (e) {
        try {
            if (typeof prevCreds === "string" && prevCreds) await SecureStore.setItemAsync(CRED_KEY, prevCreds);
            else await SecureStore.deleteItemAsync(CRED_KEY);
        } catch (_) {}
        try {
            if (prevFlag === "1") await SecureStore.setItemAsync(FLAG_KEY, "1");
            else await SecureStore.deleteItemAsync(FLAG_KEY);
        } catch (_) {}
        try {
        showFeedback(tr("خطأ"), tr("تعذّر حفظ بيانات الدخول بأمان"));
        } catch (_) {}
        return false;
    }
}

async function disableBiometricImpl() {
    // Report verified removal: silently swallowing a failed delete
    // left stored credentials behind while the UI showed disabled.
    let ok = true;
    try { await SecureStore.deleteItemAsync(CRED_KEY); } catch (_) { ok = false; }
    try { await SecureStore.deleteItemAsync(FLAG_KEY); } catch (_) { ok = false; }
    try {
        if (await SecureStore.getItemAsync(CRED_KEY)) ok = false;
        if (await SecureStore.getItemAsync(FLAG_KEY)) ok = false;
    } catch (_) { ok = false; }
    return ok;
}

/**
 * Returns {email, password} after successful biometric prompt, or null if not available / user cancelled.
 */
async function tryBiometricLoginImpl() {
    const enabled = await isBiometricEnabled();
    if (!enabled) return null;
    const { available } = await isBiometricAvailable();
    if (!available) return null;
    let result;
    try {
        result = await LocalAuthentication.authenticateAsync({
            promptMessage: tr("الدخول إلى شاري"),
            fallbackLabel: tr("كلمة المرور"),
            disableDeviceFallback: true,
        });
    } catch (_) { return null; }
    if (!authSucceeded(result)) return null;
    try {
        const raw = await SecureStore.getItemAsync(CRED_KEY);
        const parsed = typeof raw === "string" && raw && raw.length <= 4096
            ? JSON.parse(raw) : null;
        if (!isPlainObject(parsed) || !validCreds(parsed.email, parsed.password)) {
            // Enabled flag with missing/corrupt creds prompted on every
            // launch and could never succeed; clear the stale state.
            await disableBiometricImpl();
            return null;
        }
        return { email: parsed.email.trim(), password: parsed.password };
    } catch (_) { return null; }
}

export const enableBiometric = (email, password) =>
    serialized(() => enableBiometricImpl(email, password));
export const disableBiometric = () => serialized(disableBiometricImpl);
export const tryBiometricLogin = () => serialized(tryBiometricLoginImpl);
