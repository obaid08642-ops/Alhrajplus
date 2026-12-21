import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { Alert } from "react-native";
import { tr } from "./I18nContext";

const CRED_KEY = "hp_biometric_creds";
const FLAG_KEY = "hp_biometric_enabled";

const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const validCreds = (email, password) =>
    typeof email === "string" && email.trim().length > 0 &&
    typeof password === "string" && password.length > 0;
const authSucceeded = (result) => isPlainObject(result) && result.success === true;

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
            ? rawTypes.filter((t) => t === 1 || t === 2 || t === 3) : [];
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

export async function enableBiometric(email, password) {
    if (!validCreds(email, password)) return false;
    const { available } = await isBiometricAvailable();
    if (!available) {
        Alert.alert(tr("تعذّر التفعيل"), tr("جهازك لا يدعم البصمة أو لم تُسجّل بصمة/FaceID في الإعدادات."));
        return false;
    }
    // Authenticate once to confirm user's identity BEFORE we store creds
    let result;
    try {
        result = await LocalAuthentication.authenticateAsync({
            promptMessage: tr("أثبت هويتك لتفعيل الدخول بالبصمة"),
            fallbackLabel: tr("استخدم كلمة المرور"),
            disableDeviceFallback: false,
        });
    } catch (_) { return false; }
    if (!authSucceeded(result)) return false;
    try {
        await SecureStore.setItemAsync(CRED_KEY, JSON.stringify({ email, password }), {
            requireAuthentication: false, // we already authenticated above; avoid double prompt on retrieve
            keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
        });
        await SecureStore.setItemAsync(FLAG_KEY, "1");
        return true;
    } catch (e) {
        try { await SecureStore.deleteItemAsync(CRED_KEY); } catch (_) {}
        try { await SecureStore.deleteItemAsync(FLAG_KEY); } catch (_) {}
        Alert.alert(tr("خطأ"), tr("تعذّر حفظ بيانات الدخول بأمان"));
        return false;
    }
}

export async function disableBiometric() {
    try { await SecureStore.deleteItemAsync(CRED_KEY); } catch (_) {}
    try { await SecureStore.deleteItemAsync(FLAG_KEY); } catch (_) {}
}

/**
 * Returns {email, password} after successful biometric prompt, or null if not available / user cancelled.
 */
export async function tryBiometricLogin() {
    const enabled = await isBiometricEnabled();
    if (!enabled) return null;
    const { available } = await isBiometricAvailable();
    if (!available) return null;
    let result;
    try {
        result = await LocalAuthentication.authenticateAsync({
            promptMessage: tr("الدخول إلى الحراج بلس"),
            fallbackLabel: tr("كلمة المرور"),
            disableDeviceFallback: false,
        });
    } catch (_) { return null; }
    if (!authSucceeded(result)) return null;
    try {
        const raw = await SecureStore.getItemAsync(CRED_KEY);
        if (typeof raw !== "string" || !raw) return null;
        const parsed = JSON.parse(raw);
        if (!isPlainObject(parsed) || !validCreds(parsed.email, parsed.password)) return null;
        return { email: parsed.email, password: parsed.password };
    } catch (_) { return null; }
}
