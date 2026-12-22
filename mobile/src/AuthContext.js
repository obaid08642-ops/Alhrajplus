import { createContext, useContext, useEffect, useState, useCallback } from "react";
import * as Linking from "expo-linking";
import api, { saveToken, clearToken, syncProfileLanguage, hasStoredSession } from "./api";
import { currentLang } from "./I18nContext";
import { unregisterForNotifications } from "./notifications";
import { consumeOAuthPending } from "./oauthPending";

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
    const [user, setUser] = useState(null);
    const [loading, setLoading] = useState(true);
    const [mfaChallenge, setMfaChallenge] = useState(null);

    // D1: after any login path (password, MFA, register, social/deep-link
    // refresh, restored session) push the device language to the profile so
    // notifications/emails follow the pick. Skipped when already in sync.
    const syncLanguageIfNeeded = useCallback((profile) => {
        const lang = currentLang();
        if (profile && lang && profile.language !== lang) {
            syncProfileLanguage(lang);
        }
    }, []);

    const fetchMe = useCallback(async () => {
        try {
            // Guest fast path: no stored credential => no session to
            // restore, so never block first frame on the network.
            if (!(await hasStoredSession())) {
                setUser(false);
                return false;
            }
            const { data } = await api.get("/auth/me");
            setUser(data);
            syncLanguageIfNeeded(data);
            return data;
        } catch {
            setUser(false);
            return false;
        } finally {
            setLoading(false);
        }
    }, [syncLanguageIfNeeded]);

    useEffect(() => { fetchMe(); }, [fetchMe]);

    // Capture tokens from a deep-link if the user returns to the app via
    // harajplus://auth/callback#access_token=... while the app was already open
    // (cold-launch case). Hot-launch is handled inline by socialAuth.js, but
    // some Android variants resume the existing activity instead.
    useEffect(() => {
        const handle = async (url) => {
            if (!url || !url.includes("auth/callback")) return;
            const hashIdx = url.indexOf("#");
            if (hashIdx < 0) return;
            const frag = new URLSearchParams(url.slice(hashIdx + 1));
            const token = frag.get("access_token");
            const refresh = frag.get("refresh_token");
            // Login-CSRF gate: only accept tokens/challenges echoing
            // the state this app initiated (see oauthPending.js).
            // A duplicate delivery after socialAuth already consumed
            // the marker is ignored — tokens are already saved.
            if ((token || (frag.get("mfa_required") && frag.get("challenge_id")))
                    && !(await consumeOAuthPending(frag.get("state") || ""))) {
                return;
            }
            if (frag.get("mfa_required") && frag.get("challenge_id")) {
                setMfaChallenge({ id: frag.get("challenge_id"), expiresIn: 300 });
                return;
            }
            if (token) {
                await saveToken(token, refresh);
                fetchMe();
            }
        };
        const sub = Linking.addEventListener("url", (e) => { handle(e.url).catch(() => {}); });
        Linking.getInitialURL().then(handle).catch(() => {});
        return () => sub.remove();
    }, [fetchMe]);

    const login = async (email, password) => {
        const { data } = await api.post("/auth/login", { email, password });
        if (data.mfa_required) {
            const challenge = { id: data.challenge_id, expiresIn: data.expires_in || 300 };
            setMfaChallenge(challenge);
            return { mfaRequired: true, challenge };
        }
        if (data.access_token) await saveToken(data.access_token, data.refresh_token);
        setUser(data.user);
        setMfaChallenge(null);
        syncLanguageIfNeeded(data.user);
        return data.user;
    };
    const startMfaChallenge = useCallback((challengeId) => {
        if (challengeId) setMfaChallenge({ id: challengeId, expiresIn: 300 });
    }, []);
    const verifyMfa = async (code) => {
        if (!mfaChallenge?.id) throw new Error("لا يوجد طلب تحقق ثنائي نشط");
        const { data } = await api.post("/auth/mfa/login/verify", { challenge_id: mfaChallenge.id, code });
        if (data.access_token) await saveToken(data.access_token, data.refresh_token);
        setUser(data.user);
        setMfaChallenge(null);
        syncLanguageIfNeeded(data.user);
        return data.user;
    };
    const register = async (payload) => {
        const { data } = await api.post("/auth/register", payload);
        if (data.access_token) await saveToken(data.access_token, data.refresh_token);
        setUser(data.user);
        syncLanguageIfNeeded(data.user);
        return data.user;
    };
    const logout = async () => {
        // Unregister push + revoke the server session BEFORE dropping the
        // local tokens; both calls need the Authorization header.
        await unregisterForNotifications();
        try { await api.post("/auth/logout"); } catch (_) {}
        await clearToken();
        setUser(false);
        setMfaChallenge(null);
    };

    return (
        <AuthCtx.Provider value={{ user, loading, login, register, logout, refresh: fetchMe, mfaChallenge, verifyMfa, startMfaChallenge, clearMfaChallenge: () => setMfaChallenge(null) }}>
            {children}
        </AuthCtx.Provider>
    );
}
export const useAuth = () => useContext(AuthCtx);
