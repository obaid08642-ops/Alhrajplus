import { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import * as Linking from "expo-linking";
import api, { saveToken, clearToken, syncProfileLanguage, hasStoredSession, saveBanAppealToken } from "./api";
import { currentLang } from "./I18nContext";
import { unregisterForNotifications } from "./notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform, AppState } from "react-native";
import { consumeOAuthPending } from "./oauthPending";
import { classifySession, isAuthRejection } from "./accountJourney";
import { disableBiometric } from "./biometric";
import { purgePrivateDataOnLogout } from "./syncWiring";
import { resetCompareLocal } from "./compareStore";

// Last verified profile, cached so an offline cold start with a
// stored credential shows the account (unverified) instead of
// impersonating a guest (S10 three-way session, U-119/U-023).
const CACHED_USER_KEY = "hp_cached_user";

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
    // "loading" | "authenticated" | "guest" | "unverified"
    const [sessionState, setSessionState] = useState("loading");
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

    const cacheUser = useCallback(async (profile) => {
        try {
            if (profile) await AsyncStorage.setItem(CACHED_USER_KEY, JSON.stringify(profile));
            else await AsyncStorage.removeItem(CACHED_USER_KEY);
        } catch (_) {}
    }, []);
    const readCachedUser = useCallback(async () => {
        try {
            const raw = await AsyncStorage.getItem(CACHED_USER_KEY);
            if (typeof raw !== "string" || !raw || raw.length > 20000) return null;
            return cleanRecord(JSON.parse(raw));
        } catch (_) { return null; }
    }, []);

    const fetchMe = useCallback(() => guard("fetchMe", async () => {
        try {
            // Guest fast path: no stored credential => no session to
            // restore, so never block first frame on the network.
            if (!(await hasStoredSession())) {
                safeSet(setUser, false);
                safeSet(setSessionState, "guest");
                return false;
            }
            const response = await api.get("/auth/me");
            const data = cleanRecord(safeGet(response, "data"));
            if (!data || !safeGet(data, "id")) {
                // A 200 without a profile is malformed, not a logout:
                // keep the cached account as unverified.
                const cached = await readCachedUser();
                if (cached) {
                    safeSet(setUser, cached);
                    safeSet(setSessionState, "unverified");
                    return cached;
                }
                safeSet(setUser, false);
                safeSet(setSessionState, "unverified");
                return false;
            }
            safeSet(setUser, data);
            safeSet(setSessionState, "authenticated");
            cacheUser(data);
            syncLanguageIfNeeded(data);
            return data;
        } catch (err) {
            const status = safeGet(safeGet(err, "response"), "status");
            const state = classifySession({
                hasStoredCredential: true,
                status: typeof status === "number" ? status : null,
            });
            if (state === "guest" && isAuthRejection(status)) {
                // Only a real 401/403 ends the session.
                safeSet(setUser, false);
                safeSet(setSessionState, "guest");
                cacheUser(null);
                return false;
            }
            // Offline / 5xx / timeout with a stored credential:
            // unverified, never a false guest. The cached profile
            // stays visible and a later refresh (foreground/retry)
            // restores the verified session without re-login.
            const cached = await readCachedUser();
            if (cached) safeSet(setUser, cached);
            safeSet(setSessionState, "unverified");
            return cached || false;
        } finally {
            safeSet(setLoading, false);
        }
    }), [guard, syncLanguageIfNeeded, cacheUser, readCachedUser]);

    useEffect(() => { fetchMe(); }, [fetchMe]);

    // Returning to the foreground while unverified (offline cold
    // start) retries verification; success restores the session
    // with no re-login, a real 401/403 alone becomes guest.
    const sessionStateRef = useRef("loading");
    useEffect(() => { sessionStateRef.current = sessionState; }, [sessionState]);
    useEffect(() => {
        let sub = null;
        try {
            sub = AppState.addEventListener("change", (next) => {
                if (next === "active" && sessionStateRef.current === "unverified") {
                    fetchMe();
                }
            });
        } catch (_) { sub = null; }
        return () => { try { sub?.remove?.(); } catch (_) {} };
    }, [fetchMe]);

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
                try { consumed = await consumeOAuthPending(safeStr(frag.get("state"), 512)); } catch (_) { return; }
                if (!consumed) return;
            }
            if (mfaRequired) {
                safeSet(setMfaChallenge, { id: challengeId, expiresIn: 300 });
                return;
            }
            if (token) {
                try { await saveToken(token, refresh || undefined); } catch (_) { return; }
                // fetchMe is single-flight: on a cold deep-link launch
                // the initial session restore may still be in flight,
                // and joining it would keep the pre-login guest/old
                // user. Await it out, then run once more with the
                // freshly saved token.
                await bestEffort(() => fetchMe());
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
        safeSet(setSessionState, profile ? "authenticated" : "guest");
        if (profile) cacheUser(profile);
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
            // Supported markets only: a stale unsupported code would
            // 400 country_unsupported on request AND verify.
            return typeof stored === "string"
                && ["EG","SA","AE","KW","QA","BH","OM"].includes(stored)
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
        // Fold Arabic-Indic/Eastern/fullwidth digits (Arabic
        // keyboards) to Latin before stripping, or a correctly
        // typed code is silently emptied.
        const cleanCode = safeStr(code, 12)
            .replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (c) => {
                const cp = c.codePointAt(0);
                const zero = cp >= 0xff10 ? 0xff10 : cp >= 0x06f0 ? 0x06f0 : 0x0660;
                return String(cp - zero);
            })
            .replace(/\D/g, "");
        if (!identifier || cleanCode.length < 4) {
            throw new Error("invalid_otp_code");
        }
        const country = await otpCountry();
        let response;
        try {
            response = await api.post("/auth/otp/verify", {
                channel: "email", identifier, code: cleanCode, purpose: "login",
                platform: Platform.OS === "ios" ? "ios" : "android",
                ...(country ? { country } : {}),
            });
        } catch (e) {
            // S13: identity proven but account banned/suspended — keep
            // only the appeal-scoped token (secure storage), no session.
            const appealToken = safeGet(safeGet(safeGet(e, "response"), "data"), "appeal_token");
            if (typeof appealToken === "string" && appealToken.length <= 4096
                && await saveBanAppealToken(appealToken)) {
                const err = new Error("account_not_active");
                err.appealUrl = "/ban-appeal";
                throw err;
            }
            throw e;
        }
        return applyAuthResponse(response);
    });
    // Staging-only test sign-in: renders only when the server flag
    // staging_test_login is true (hard staging guard server-side;
    // always false in production). Secret is never stored.
    const stagingLogin = (email, secret) => guard("stagingLogin", async () => {
        const identifier = cleanOtpEmail(email);
        const cleanSecret = safeStr(secret, 512).trim();
        if (!identifier || cleanSecret.length < 32) {
            throw new Error("invalid_credentials");
        }
        const response = await api.post("/auth/staging/login", {
            email: identifier, secret: cleanSecret,
            platform: Platform.OS === "ios" ? "ios" : "android",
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
        // Biometric credentials belong to the signed-in account:
        // logout wipes them so the next user of this device cannot
        // sign in as the previous one (S10/U-120).
        await bestEffort(() => disableBiometric());
        await bestEffort(() => cacheUser(null));
        // S21 shared device: no outbox/chat/draft/media residue.
        await bestEffort(() => purgePrivateDataOnLogout());
        await bestEffort(() => resetCompareLocal());
        safeSet(setUser, false);
        safeSet(setSessionState, "guest");
        safeSet(setMfaChallenge, null);
    });

    return (
        <AuthCtx.Provider value={{ user, loading, sessionState, login, register, requestEmailOtp, verifyEmailOtp, stagingLogin, logout, refresh: fetchMe, mfaChallenge, verifyMfa, startMfaChallenge, clearMfaChallenge: () => safeSet(setMfaChallenge, null) }}>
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
        sessionState: ["authenticated", "guest", "unverified"].includes(safeGet(ctx, "sessionState"))
            ? safeGet(ctx, "sessionState") : "loading",
        login: fn("login"),
        register: fn("register"),
        requestEmailOtp: fn("requestEmailOtp"),
        verifyEmailOtp: fn("verifyEmailOtp"),
        stagingLogin: fn("stagingLogin"),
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
