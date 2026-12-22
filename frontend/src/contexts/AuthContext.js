import { createContext, useContext, useEffect, useState, useCallback } from "react";
import api, { formatApiError, tokenStore } from "@/lib/api";
import { unsubscribeWebPush } from "@/lib/webPush";
import { syncProfileLanguage } from "@/contexts/I18nContext";

const syncUiLanguage = () => {
    try { syncProfileLanguage(localStorage.getItem("hp_lang")); } catch (_) {}
};

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
    const [user, setUser] = useState(null); // null = checking, false = anonymous, object = logged
    const [loading, setLoading] = useState(true);
    const [mfaChallenge, setMfaChallenge] = useState(null);

    const fetchMe = useCallback(async () => {
        try {
            const { data } = await api.get("/auth/me");
            setUser(data);
            return data;
        } catch {
            setUser(false);
            return false;
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        // OAuth callback page handles its own token capture; skip /me here.
        if (typeof window !== "undefined") {
            const p = window.location.pathname || "";
            const h = window.location.hash || "";
            if (p.startsWith("/auth/callback") || p.startsWith("/auth/google/callback") ||
                h.includes("access_token=") || h.includes("session_id=") || h.includes("mfa_required=")) {
                setLoading(false);
                return;
            }
        }
        fetchMe();
    }, [fetchMe]);

    const login = async (email, password) => {
        const { data } = await api.post("/auth/login", { email, password });
        if (data.mfa_required) {
            const challenge = { id: data.challenge_id, expiresIn: data.expires_in || 300 };
            setMfaChallenge(challenge);
            return { mfaRequired: true, challenge };
        }
        if (data.access_token) tokenStore.save({ access_token: data.access_token, refresh_token: data.refresh_token });
        setUser(data.user);
        setMfaChallenge(null);
        syncUiLanguage();
        return data.user;
    };
    // OAuth callbacks redirect with #mfa_required=1&challenge_id=…
    // (round 8: social login no longer bypasses MFA).
    const startMfaChallenge = useCallback((challengeId) => {
        if (challengeId) setMfaChallenge({ id: challengeId, expiresIn: 300 });
    }, []);
    const verifyMfa = async (code) => {
        if (!mfaChallenge?.id) throw new Error("لا يوجد طلب تحقق ثنائي نشط");
        const { data } = await api.post("/auth/mfa/login/verify", { challenge_id: mfaChallenge.id, code });
        if (data.access_token) tokenStore.save({ access_token: data.access_token, refresh_token: data.refresh_token });
        setUser(data.user);
        setMfaChallenge(null);
        syncUiLanguage();
        return data.user;
    };
    const register = async (payload) => {
        const { data } = await api.post("/auth/register", payload);
        if (data.access_token) tokenStore.save({ access_token: data.access_token, refresh_token: data.refresh_token });
        setUser(data.user);
        syncUiLanguage();
        return data.user;
    };
    const updateUser = useCallback((patch) => {
        setUser((current) => current && current !== false ? { ...current, ...patch } : current);
    }, []);

    const logout = async () => {
        // Unregister web push first, while still authenticated, so this
        // browser stops receiving the previous account's notifications.
        try { await unsubscribeWebPush(); } catch (_) {}
        try { await api.post("/auth/logout"); } catch (_) {}
        tokenStore.clear();
        setUser(false);
        setMfaChallenge(null);
    };

    return (
        <AuthCtx.Provider value={{ user, loading, login, register, logout, updateUser, refresh: fetchMe, formatApiError, mfaChallenge, verifyMfa, startMfaChallenge, clearMfaChallenge: () => setMfaChallenge(null) }}>
            {children}
        </AuthCtx.Provider>
    );
}

export const useAuth = () => useContext(AuthCtx);
