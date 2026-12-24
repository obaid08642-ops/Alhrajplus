import { createContext, useContext, useEffect, useRef, useState, useCallback } from "react";
import api, { formatApiError, tokenStore } from "@/lib/api";
import { unsubscribeWebPush } from "@/lib/webPush";
import { syncProfileLanguage } from "@/contexts/I18nContext";

const isRecord = (v) => {
    try { return !!v && typeof v === "object" && !Array.isArray(v); }
    catch (_) { return false; }
};
const safeGet = (o, k) => { try { return o?.[k]; } catch (_) { return undefined; } };
// Only a plain record is a logged-in user; anything else is anonymous,
// never a truthy string/array consumers then dereference as a profile.
const safeUser = (v) => (isRecord(v) ? v : false);
const safeToken = (v) => (typeof v === "string" && v.length > 0
    && v.length <= 16384 && !/[\s\u0000-\u001f\u007f]/.test(v) ? v : null);
const safeChallengeId = (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v >= 0 ? v : null;
    return typeof v === "string" && v.length > 0 && v.length <= 256
        && v.trim() === v && !/[\s\u0000-\u001f\u007f]/.test(v) ? v : null;
};
// Countdown consumers break on NaN/negative/huge expiry; clamp to sane bounds.
const safeExpiresIn = (v) => {
    const n = typeof v === "number" ? v
        : (typeof v === "string" && v.trim() ? Number(v) : NaN);
    return Number.isFinite(n) && n > 0
        ? Math.min(3600, Math.max(30, Math.round(n))) : 300;
};
const safeLangTag = (v) => (typeof v === "string" && v.length <= 35
    && /^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8})*$/.test(v) ? v : null);
const safeEmail = (v) => (typeof v === "string" ? v.trim().slice(0, 320) : "");
const safeCode = (v) => {
    const t = typeof v === "string" ? v
        : (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
    return t.trim().slice(0, 64);
};
// Getter-safe bounded copy: a throwing getter or __proto__ key in a patch
// or register payload must not crash the merge or pollute the profile.
function sanitizeRecord(v, maxKeys = 100) {
    if (!isRecord(v)) return null;
    const out = {};
    let n = 0;
    try {
        for (const k of Object.keys(v)) {
            if (n >= maxKeys) break;
            if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
            try { out[k] = v[k]; n += 1; } catch (_) { /* skip throwing getter */ }
        }
    } catch (_) { return null; }
    return out;
}
// A hung push-unsubscribe/logout request must not hang logout forever.
const withTimeout = (p, ms) => Promise.race([
    Promise.resolve(p),
    new Promise((resolve) => { setTimeout(resolve, ms); }),
]);

const syncUiLanguage = () => {
    try {
        const tag = safeLangTag(localStorage.getItem("hp_lang"));
        if (tag) syncProfileLanguage(tag);
    } catch (_) {}
};

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
    const [user, setUser] = useState(null); // null = checking, false = anonymous, object = logged
    const [loading, setLoading] = useState(true);
    const [mfaChallenge, setMfaChallenge] = useState(null);
    const genRef = useRef(0);
    const fetchSeqRef = useRef(0);
    const flightRef = useRef(null);
    const logoutRef = useRef(null);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const fetchMe = useCallback(async () => {
        const gen = genRef.current;
        const seq = ++fetchSeqRef.current;
        const fresh = () => gen === genRef.current
            && seq === fetchSeqRef.current && mountedRef.current;
        try {
            const { data } = await api.get("/auth/me");
            const next = safeUser(data);
            if (fresh()) setUser(next);
            return next;
        } catch {
            if (fresh()) setUser(false);
            return false;
        } finally {
            if (fresh()) setLoading(false);
        }
    }, []);

    // One auth action at a time; a rapid double submit joins the in-flight
    // promise instead of racing a second request. A flight started before
    // a logout (older generation) is never joined or applied.
    const runAuth = (fn) => {
        const gen = genRef.current;
        if (flightRef.current && flightRef.current.gen === gen) {
            return flightRef.current.promise;
        }
        const promise = (async () => fn(gen))();
        flightRef.current = { gen, promise };
        const clear = () => {
            if (flightRef.current?.promise === promise) flightRef.current = null;
        };
        promise.then(clear, clear);
        return promise;
    };

    const applyAuthData = async (data, gen) => {
        const access = safeToken(safeGet(data, "access_token"));
        const refresh = safeToken(safeGet(data, "refresh_token"));
        if (access && gen === genRef.current) {
            try {
                tokenStore.save(refresh
                    ? { access_token: access, refresh_token: refresh }
                    : { access_token: access });
            } catch (_) { /* storage failure must not fail a valid login */ }
        }
        let next = safeUser(safeGet(data, "user"));
        // Cookie session: auth bodies carry no token on web, so a
        // missing user is resolved via /auth/me (cookie-authenticated)
        // exactly as a token session was.
        if (next === false) next = safeUser(await fetchMe());
        if (gen !== genRef.current || !mountedRef.current) return next;
        setUser(next);
        setMfaChallenge(null);
        syncUiLanguage();
        return next;
    };

    useEffect(() => {
        // OAuth callback page handles its own token capture; skip /me here.
        if (typeof window !== "undefined") {
            const p = typeof safeGet(window.location, "pathname") === "string"
                ? window.location.pathname : "";
            const h = typeof safeGet(window.location, "hash") === "string"
                ? window.location.hash : "";
            if (p.startsWith("/auth/callback") || p.startsWith("/auth/google/callback") ||
                h.includes("access_token=") || h.includes("session_id=") || h.includes("mfa_required=")) {
                setLoading(false);
                return;
            }
        }
        fetchMe();
    }, [fetchMe]);

    const login = (email, password) => runAuth(async (gen) => {
        const { data } = await api.post("/auth/login", {
            email: safeEmail(email),
            password: typeof password === "string" ? password.slice(0, 1024) : "",
        });
        if (!isRecord(data)) throw new Error("invalid_auth_response");
        if (safeGet(data, "mfa_required")) {
            const id = safeChallengeId(safeGet(data, "challenge_id"));
            if (id === null) throw new Error("invalid_mfa_challenge");
            const challenge = { id, expiresIn: safeExpiresIn(safeGet(data, "expires_in")) };
            if (gen === genRef.current && mountedRef.current) setMfaChallenge(challenge);
            return { mfaRequired: true, challenge };
        }
        return applyAuthData(data, gen);
    });
    // OAuth callbacks redirect with #mfa_required=1&challenge_id=…
    // (round 8: social login no longer bypasses MFA).
    const startMfaChallenge = useCallback((challengeId) => {
        const id = safeChallengeId(challengeId);
        if (id !== null) setMfaChallenge({ id, expiresIn: 300 });
    }, []);
    const verifyMfa = (code) => runAuth(async (gen) => {
        const challengeId = safeChallengeId(safeGet(mfaChallenge, "id"));
        if (challengeId === null) throw new Error("no_active_mfa_challenge");
        const cleanCode = safeCode(code);
        if (!cleanCode) throw new Error("invalid_mfa_code");
        const { data } = await api.post("/auth/mfa/login/verify",
            { challenge_id: challengeId, code: cleanCode });
        if (!isRecord(data)) throw new Error("invalid_auth_response");
        return applyAuthData(data, gen);
    });
    const register = (payload) => runAuth(async (gen) => {
        const isForm = typeof FormData !== "undefined" && payload instanceof FormData;
        const body = isForm ? payload : (sanitizeRecord(payload) || {});
        const { data } = await api.post("/auth/register", body);
        if (!isRecord(data)) throw new Error("invalid_auth_response");
        return applyAuthData(data, gen);
    });
    const updateUser = useCallback((patch) => {
        const clean = sanitizeRecord(patch);
        if (!clean) return;
        setUser((current) => (isRecord(current) ? { ...current, ...clean } : current));
    }, []);

    const logout = () => {
        if (logoutRef.current) return logoutRef.current;
        const promise = (async () => {
            genRef.current += 1;
            fetchSeqRef.current += 1;
            // Unregister web push first, while still authenticated, so this
            // browser stops receiving the previous account's notifications.
            try { await withTimeout(unsubscribeWebPush(), 3000); } catch (_) {}
            try { await withTimeout(api.post("/auth/logout"), 5000); } catch (_) {}
            try { tokenStore.clear(); } catch (_) {}
            if (mountedRef.current) {
                setUser(false);
                setMfaChallenge(null);
            }
        })();
        logoutRef.current = promise;
        const clear = () => {
            if (logoutRef.current === promise) logoutRef.current = null;
        };
        promise.then(clear, clear);
        return promise;
    };

    return (
        <AuthCtx.Provider value={{ user, loading, login, register, logout, updateUser, refresh: fetchMe, formatApiError, mfaChallenge, verifyMfa, startMfaChallenge, clearMfaChallenge: () => setMfaChallenge(null) }}>
            {children}
        </AuthCtx.Provider>
    );
}

const AUTH_FALLBACK = {
    user: false, loading: false,
    login: async () => false, register: async () => false,
    logout: async () => {}, updateUser: () => {},
    refresh: async () => false, formatApiError,
    mfaChallenge: null, verifyMfa: async () => false,
    startMfaChallenge: () => {}, clearMfaChallenge: () => {},
};
export const useAuth = () => useContext(AuthCtx) || AUTH_FALLBACK;
