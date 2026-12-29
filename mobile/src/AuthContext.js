import { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import * as Linking from "expo-linking";
import api, { saveToken, clearToken, syncProfileLanguage, hasStoredSession } from "./api";
import { currentLang } from "./I18nContext";
import { unregisterForNotifications } from "./notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { consumeOAuthPending } from "./oauthPending";

const AuthCtx = createContext(null);

// Hardening helpers: every external value (props, API rows, deep links,
// storage/session helpers) degrades on its own instead of crashing the
// provider or leaving a half-logged-in state.
const safeGet = (obj, key) => {
    try { return obj == null ? undefined : obj[key]; } catch (_) { return undefined; }
};
const safeStr = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");
const safeSet = (setter, value) => { try { setter(value); } catch (_) {} };
const clampExpires = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.min(3600, Math.max(30, Math.floor(n))) : 300;
};
function cleanRecord(value, maxKeys = 100, maxStr = 1000) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    let keys = [];
    try { keys = Object.keys(value).slice(0, maxKeys); } catch (_) { return null; }
    const out = {};
    for (const key of keys) {
        if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
        const v = safeGet(value, key);
        if (typeof v === "string") out[key] = v.slice(0, maxStr);
        else if (Array.isArray(v)) {
            const items = [];
            for (let i = 0; i < Math.min(v.length, 50); i++) {
                let item;
                try { item = v[i]; } catch (_) { continue; }
                items.push(typeof item === "string" ? item.slice(0, maxStr) : item);
            }
            out[key] = items;
        } else if (v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) out[key] = v;
        else if (v && typeof v === "object") out[key] = v;
    }
    return out;
}
async function bestEffort(fn) {
    try { return await fn(); } catch (_) { return undefined; }
}

export function AuthProvider(props) {
    const children = safeGet(props, "children");
    const [user, setUser] = useState(null);
    const [loading, setLoading] = useState(true);
    const [mfaChallenge, setMfaChallenge] = useState(null);
    const busyRef = useRef({});
    // Double-press / double-effect guard: concurrent calls of the same
    // action share one in-flight promise instead of repeating the request.
    const guard = useCallback((key, fn) => {
        let busy = {};
        try { busy = busyRef.current && typeof busyRef.current === "object" ? busyRef.current : {}; } catch (_) { busy = {}; }
        try { busyRef.current = busy; } catch (_) {}
        if (busy[key]) return busy[key];
        const promise = (async () => fn())();
        busy[key] = promise;
        const clear = () => { if (busy[key] === promise) delete busy[key]; };
        promise.then(clear, clear);
        return promise;
    }, []);

    // D1: after any login path (password, MFA, register, social/deep-link
    // refresh, restored session) push the device language to the profile so
    // notifications/emails follow the pick. Skipped when already in sync.
    // A throwing language helper must never log a valid user back out.
    const syncLanguageIfNeeded = useCallback((profile) => {
        try {
            const lang = safeStr(currentLang(), 35);
            if (profile && lang && safeGet(profile, "language") !== lang) {
                const result = syncProfileLanguage(lang);
                if (result && typeof result.catch === "function") result.catch(() => {});
            }
        } catch (_) {}
    }, []);

    const fetchMe = useCallback(() => guard("fetchMe", async () => {
        try {
            // Guest fast path: no stored credential => no session to
            // restore, so never block first frame on the network.
            if (!(await hasStoredSession())) {
                safeSet(setUser, false);
                return false;
            }
            const response = await api.get("/auth/me");
            const data = cleanRecord(safeGet(response, "data"));
            if (!data) {
                safeSet(setUser, false);
                return false;
            }
            safeSet(setUser, data);
            syncLanguageIfNeeded(data);
            return data;
        } catch (_) {
            safeSet(setUser, false);
            return false;
        } finally {
            safeSet(setLoading, false);
        }
    }), [guard, syncLanguageIfNeeded]);

    useEffect(() => { fetchMe(); }, [fetchMe]);

    // Capture tokens from a deep-link if the user returns to the app via
    // shaary://auth/callback#access_token=... while the app was already open
    // (cold-launch case). Hot-launch is handled inline by socialAuth.js, but
    // some Android variants resume the existing activity instead.
    useEffect(() => {
        const handle = async (rawUrl) => {
            const url = safeStr(rawUrl, 8192);
            if (!url || !url.includes("auth/callback")) return;
            const hashIdx = url.indexOf("#");
            if (hashIdx < 0) return;
            let frag;
            try { frag = new URLSearchParams(url.slice(hashIdx + 1)); } catch (_) { return; }
            const token = safeStr(frag.get("access_token"), 8192);
            const refresh = safeStr(frag.get("refresh_token"), 8192);
            const challengeId = safeStr(frag.get("challenge_id"), 128);
            const mfaRequired = Boolean(frag.get("mfa_required")) && Boolean(challengeId);
            // Login-CSRF gate: only accept tokens/challenges echoing
            // the state this app initiated (see oauthPending.js).
            // A duplicate delivery after socialAuth already consumed
            // the marker is ignored — tokens are already saved.
            // Fail closed: a throwing/rejecting marker check saves nothing.
            if (token || mfaRequired) {
                let consumed = false;
                try { consumed = await consumeOAuthPending(safeStr(frag.get("state"), 256)); } catch (_) { return; }
                if (!consumed) return;
            }
            if (mfaRequired) {
                safeSet(setMfaChallenge, { id: challengeId, expiresIn: 300 });
                return;
            }
            if (token) {
                try { await saveToken(token, refresh || undefined); } catch (_) { return; }
                await bestEffort(() => fetchMe());
            }
        };
        let sub = null;
        try {
            sub = Linking.addEventListener("url", (e) => { handle(safeGet(e, "url")).catch(() => {}); });
        } catch (_) { sub = null; }
        try {
            const initial = Linking.getInitialURL();
            Promise.resolve(initial).then(handle).catch(() => {});
        } catch (_) {}
        return () => {
            try {
                const remove = safeGet(sub, "remove");
                if (typeof remove === "function") remove.call(sub);
            } catch (_) {}
        };
    }, [fetchMe]);

    const applyAuthResponse = async (response) => {
        const data = cleanRecord(safeGet(response, "data"), 50, 8192);
        if (!data) throw new Error("invalid_response");
        if (data.mfa_required) {
            const challengeId = safeStr(data.challenge_id, 128);
            if (!challengeId) throw new Error("invalid_response");
            const challenge = { id: challengeId, expiresIn: clampExpires(data.expires_in) };
            safeSet(setMfaChallenge, challenge);
            return { mfaRequired: true, challenge };
        }
        const token = safeStr(data.access_token, 8192);
        if (data.access_token && !token) throw new Error("invalid_response");
        if (token) await saveToken(token, safeStr(data.refresh_token, 8192) || undefined);
        const profile = cleanRecord(data.user);
        safeSet(setUser, profile || false);
        safeSet(setMfaChallenge, null);
        if (profile) syncLanguageIfNeeded(profile);
        return profile;
    };
    const login = (email, password) => guard("login", async () => {
        const response = await api.post("/auth/login", {
            email: safeStr(email, 320),
            password: safeStr(password, 256),
        });
        return applyAuthResponse(response);
    });
    const startMfaChallenge = useCallback((challengeId) => {
        const id = safeStr(challengeId, 128);
        if (id) safeSet(setMfaChallenge, { id, expiresIn: 300 });
    }, []);
    const verifyMfa = (code) => guard("verifyMfa", async () => {
        const challengeId = safeStr(safeGet(mfaChallenge, "id"), 128);
        if (!challengeId) throw new Error("لا يوجد طلب تحقق ثنائي نشط"); // i18n-allow: legacy error string preserved verbatim
        const response = await api.post("/auth/mfa/login/verify", {
            challenge_id: challengeId,
            code: safeStr(code, 32).trim(),
        });
        return applyAuthResponse(response);
    });
    // Email OTP (web parity, lane D audit): mobile had password +
    // social + Telegram only, while password routes answer 503
    // otp_only on the Worker — so an email-only user had no mobile
    // sign-in at all. Same contract as web: request mints no session,
    // verify returns the login session shape (incl. MFA challenge)
    // and auto-creates a first-time account in the stored country.
    // No SMS anywhere; Telegram one-tap stays the primary path.
    const otpCountry = async () => {
        try {
            const stored = await AsyncStorage.getItem("hp_country");
            return typeof stored === "string" && /^[A-Z]{2}$/.test(stored)
                ? stored : undefined;
        } catch (_) { return undefined; }
    };
    const cleanOtpEmail = (email) => {
        const v = safeStr(email, 254).trim().toLowerCase();
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : "";
    };
    const requestEmailOtp = (email) => guard("requestEmailOtp", async () => {
        const identifier = cleanOtpEmail(email);
        if (!identifier) throw new Error("invalid_email");
        const country = await otpCountry();
        const response = await api.post("/auth/otp/request", {
            channel: "email", identifier, purpose: "login",
            ...(country ? { country } : {}),
        });
        const data = cleanRecord(safeGet(response, "data"));
        if (!data || safeGet(data, "ok") !== true) {
            throw new Error("invalid_otp_response");
        }
        return data;
    });
    const verifyEmailOtp = (email, code) => guard("verifyEmailOtp", async () => {
        const identifier = cleanOtpEmail(email);
        const cleanCode = safeStr(code, 12).replace(/\D/g, "");
        if (!identifier || cleanCode.length < 4) {
            throw new Error("invalid_otp_code");
        }
        const country = await otpCountry();
        const response = await api.post("/auth/otp/verify", {
            channel: "email", identifier, code: cleanCode, purpose: "login",
            platform: Platform.OS === "ios" ? "ios" : "android",
            ...(country ? { country } : {}),
        });
        return applyAuthResponse(response);
    });
    const register = (payload) => guard("register", async () => {
        const response = await api.post("/auth/register", cleanRecord(payload) || {});
        return applyAuthResponse(response);
    });
    const logout = () => guard("logout", async () => {
        // Unregister push + revoke the server session BEFORE dropping the
        // local tokens; both calls need the Authorization header. Every
        // step is best-effort so a throwing helper can never keep the
        // local session alive.
        await bestEffort(() => unregisterForNotifications());
        await bestEffort(() => api.post("/auth/logout"));
        await bestEffort(() => clearToken());
        safeSet(setUser, false);
        safeSet(setMfaChallenge, null);
    });

    return (
        <AuthCtx.Provider value={{ user, loading, login, register, requestEmailOtp, verifyEmailOtp, logout, refresh: fetchMe, mfaChallenge, verifyMfa, startMfaChallenge, clearMfaChallenge: () => safeSet(setMfaChallenge, null) }}>
            {children}
        </AuthCtx.Provider>
    );
}
export const useAuth = () => {
    let ctx = null;
    try { ctx = useContext(AuthCtx); } catch (_) { ctx = null; }
    const fn = (key) => {
        const value = safeGet(ctx, key);
        return typeof value === "function" ? value : async () => false;
    };
    const rawUser = safeGet(ctx, "user");
    const challenge = cleanRecord(safeGet(ctx, "mfaChallenge"), 10, 128);
    return {
        user: rawUser && typeof rawUser === "object" ? rawUser : (rawUser === null ? null : false),
        loading: safeGet(ctx, "loading") === true,
        login: fn("login"),
        register: fn("register"),
        requestEmailOtp: fn("requestEmailOtp"),
        verifyEmailOtp: fn("verifyEmailOtp"),
        logout: fn("logout"),
        refresh: fn("refresh"),
        mfaChallenge: challenge && safeStr(challenge.id, 128)
            ? { id: safeStr(challenge.id, 128), expiresIn: clampExpires(challenge.expiresIn) }
            : null,
        verifyMfa: fn("verifyMfa"),
        startMfaChallenge: typeof safeGet(ctx, "startMfaChallenge") === "function" ? safeGet(ctx, "startMfaChallenge") : () => {},
        clearMfaChallenge: typeof safeGet(ctx, "clearMfaChallenge") === "function" ? safeGet(ctx, "clearMfaChallenge") : () => {},
    };
};
