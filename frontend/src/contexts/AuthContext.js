import { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from "react";
import api, { formatApiError, tokenStore, readSessionHint, writeSessionHint } from "@/lib/api";
import { syncProfileLanguage } from "@/contexts/I18nContext";
import { classifySessionError, readCachedUser, writeCachedUser, clearCachedUser } from "@/lib/authSession";

const isRecord = (v) => {
    try { return !!v && typeof v === "object" && !Array.isArray(v); }
    catch (_) { return false; }
};
const safeGet = (o, k) => { try { return o?.[k]; } catch (_) { return undefined; } };
// Only a plain record is a logged-in user; anything else is anonymous,
// never a truthy string/array consumers then dereference as a profile.
// Deep bounded getter-safe copy: a throwing nested getter in the profile
// (user.profile.name) must not crash every consumer that renders it.
const safeUser = (v) => (isRecord(v) ? (sanitizeRecord(v) || false) : false);
// Tokens are printable ASCII; bidi/format characters riding in a token
// would corrupt Authorization headers and any UI that echoes it.
const safeToken = (v) => (typeof v === "string" && v.length > 0
    && v.length <= 16384 && /^[!-~]+$/.test(v) ? v : null);
const safeChallengeId = (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v >= 0 ? v : null;
    return typeof v === "string" && v.length > 0 && v.length <= 256
        && /^[A-Za-z0-9._~-]+$/.test(v) ? v : null;
};
// Countdown consumers break on NaN/negative/huge expiry; clamp to sane bounds.
const safeExpiresIn = (v) => {
    // Strict decimal strings only: "0x10"/"1e3" must not become 16/1000.
    const n = typeof v === "number" ? v
        : (typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim())
            ? Number(v.trim()) : NaN);
    return Number.isFinite(n) && n > 0
        ? Math.min(3600, Math.max(30, Math.round(n))) : 300;
};
const safeLangTag = (v) => (typeof v === "string" && v.length <= 35
    && /^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8})*$/.test(v) ? v : null);
// Never silently truncate an email into a different account, and never
// send bidi/control/whitespace-poisoned addresses to the login endpoint.
const safeEmail = (v) => {
    if (typeof v !== "string") return "";
    const t = v.trim();
    if (!t || t.length > 320 || /[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(t)) return "";
    const at = t.indexOf("@");
    return at > 0 && at === t.lastIndexOf("@") && at < t.length - 1 ? t : "";
};
const safeCode = (v) => {
    // Fold Arabic-Indic/Eastern/fullwidth digits: an Arabic keyboard
    // must not turn a correctly typed OTP into invalid_otp_code.
    const folded = typeof v === "string"
        ? v.replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/g, (c) => {
            const cp = c.codePointAt(0);
            const zero = cp >= 0xff10 ? 0xff10 : cp >= 0x06f0 ? 0x06f0 : 0x0660;
            return String(cp - zero);
        })
        : v;
    const t = typeof folded === "string" ? folded.trim()
        : (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? String(v) : "");
    if (!t || t.length > 64
        || /[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(t)) return "";
    return t;
};
// Getter-safe bounded copy: a throwing getter or __proto__ key in a patch
// or register payload must not crash the merge or pollute the profile.
function sanitizeValue(v, depth) {
    if (v === null || typeof v !== "object") return v;
    if (depth <= 0) return null;
    if (Array.isArray(v)) {
        const out = [];
        try {
            for (const item of v.slice(0, 100)) {
                try { out.push(sanitizeValue(item, depth - 1)); } catch (_) { out.push(null); }
            }
        } catch (_) { return null; }
        return out;
    }
    // Plain records are copied getter-safely; class instances (File etc.)
    // pass through by reference so register payloads keep working.
    let proto = null;
    try { proto = Object.getPrototypeOf(v); } catch (_) { return null; }
    if (proto !== Object.prototype && proto !== null) return v;
    return sanitizeRecord(v, 100, depth);
}
function sanitizeRecord(v, maxKeys = 100, depth = 3) {
    if (!isRecord(v)) return null;
    const out = {};
    let n = 0;
    try {
        for (const k of Object.keys(v)) {
            if (n >= maxKeys) break;
            if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
            try { out[k] = sanitizeValue(v[k], depth - 1); n += 1; } catch (_) { /* skip throwing getter */ }
        }
    } catch (_) { return null; }
    return out;
}
// A hung push-unsubscribe/logout request must not hang logout forever.
const withTimeout = (p, ms) => {
    let timer = null;
    return Promise.race([
        Promise.resolve(p),
        new Promise((resolve) => { timer = setTimeout(resolve, ms); }),
    ]).finally(() => { if (timer !== null) clearTimeout(timer); });
};

const syncUiLanguage = () => {
    try {
        const tag = safeLangTag(localStorage.getItem("hp_lang"));
        if (tag) syncProfileLanguage(tag);
    } catch (_) {}
};

const sessionStore = () => {
    try { return window.sessionStorage; } catch (_) { return null; }
};

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
    const [user, setUser] = useState(null); // null = checking/unknown, false = anonymous (401 only), object = logged
    const [loading, setLoading] = useState(true);
    // Tri-state session (S10): checking | authenticated | guest | unknown.
    // Only a real 401 is "guest"; offline/5xx is "unknown" and must
    // never render as a guest with a sign-in invitation.
    const [sessionState, setSessionState] = useState("checking");
    const userRef = useRef(null);
    const applyUser = useCallback((next, state) => {
        userRef.current = next;
        setUser(next);
        if (state) setSessionState(state);
    }, []);
    const [mfaChallenge, setMfaChallenge] = useState(null);
    const genRef = useRef(0);
    const fetchSeqRef = useRef(0);
    const flightRef = useRef(null);
    const logoutRef = useRef(null);
    // Ref mirror so verifyMfa works in the same tick as startMfaChallenge
    // (OAuth callback) instead of reading a stale state closure.
    const mfaRef = useRef(null);
    const setChallenge = useCallback((challenge) => {
        mfaRef.current = challenge;
        setMfaChallenge(challenge);
    }, []);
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
            if (fresh()) {
                if (next) {
                    writeSessionHint(true);
                    writeCachedUser(sessionStore(), next);
                    applyUser(next, "authenticated");
                } else {
                    // A 200 without a user record is not proof of a
                    // session, but it is not a 401 either: unknown.
                    applyUser(userRef.current || readCachedUser(sessionStore()) || null, "unknown");
                }
            }
            return next;
        } catch (err) {
            if (classifySessionError(err) === "guest") {
                writeSessionHint(false);
                clearCachedUser(sessionStore());
                if (fresh()) applyUser(false, "guest");
                return false;
            }
            // Offline / 5xx / timeout: keep the known account (or the
            // session-tab cache) and mark the session unverified.
            const known = isRecord(userRef.current) ? userRef.current
                : readCachedUser(sessionStore());
            if (fresh()) applyUser(known || null, "unknown");
            return known || null;
        } finally {
            if (fresh()) setLoading(false);
        }
    }, [applyUser]);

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
        if (next) {
            writeSessionHint(true);
            writeCachedUser(sessionStore(), next);
            applyUser(next, "authenticated");
        }
        setChallenge(null);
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
            if (p.startsWith("/auth/callback") || p.startsWith("/auth/google/callback") || p.startsWith("/auth/x/callback") || p.startsWith("/auth/snapchat/callback") ||
                h.includes("access_token=") || h.includes("session_id=") || h.includes("mfa_required=")) {
                setLoading(false);
                return;
            }
        }
        // Proven guest (hint "0", no cached profile in this tab):
        // skip /auth/me entirely -- mobile parity guest fast path.
        // Absent hint always probes (legacy cookie sessions), and a
        // cached profile always probes (it may be a live session).
        if (readSessionHint() === "0" && !readCachedUser(sessionStore())) {
            applyUser(false, "guest");
            setLoading(false);
        } else {
            fetchMe();
        }
        // Connectivity returning re-verifies an unknown session
        // without any sign-in detour.
        const onOnline = () => {
            // A proven guest has nothing to re-verify on reconnect.
            if (readSessionHint() === "0" && !userRef.current) return;
            fetchMe();
        };
        window.addEventListener("online", onOnline);
        return () => window.removeEventListener("online", onOnline);
    }, [fetchMe, applyUser]);

    const login = useCallback((email, password) => runAuth(async (gen) => {
        const { data } = await api.post("/auth/login", {
            email: safeEmail(email),
            password: typeof password === "string" ? password.slice(0, 1024) : "",
        });
        if (!isRecord(data)) throw new Error("invalid_auth_response");
        // Strict flag: the string "false" must not force an MFA detour,
        // while true/1/"true"/"1" still fail closed into MFA.
        const mfaFlag = safeGet(data, "mfa_required");
        if (mfaFlag === true || mfaFlag === 1 || mfaFlag === "true" || mfaFlag === "1") {
            const id = safeChallengeId(safeGet(data, "challenge_id"));
            if (id === null) throw new Error("invalid_mfa_challenge");
            const challenge = { id, expiresIn: safeExpiresIn(safeGet(data, "expires_in")) };
            if (gen === genRef.current && mountedRef.current) setChallenge(challenge);
            return { mfaRequired: true, challenge };
        }
        return applyAuthData(data, gen);
    }), []); // eslint-disable-line react-hooks/exhaustive-deps
    // OAuth callbacks redirect with #mfa_required=1&challenge_id=…
    // (round 8: social login no longer bypasses MFA).
    const startMfaChallenge = useCallback((challengeId) => {
        const id = safeChallengeId(challengeId);
        if (id !== null && mountedRef.current) setChallenge({ id, expiresIn: 300 });
    }, [setChallenge]);
    const verifyMfa = useCallback((code) => runAuth(async (gen) => {
        const challengeId = safeChallengeId(safeGet(mfaRef.current, "id"));
        if (challengeId === null) throw new Error("no_active_mfa_challenge");
        const cleanCode = safeCode(code);
        if (!cleanCode) throw new Error("invalid_mfa_code");
        const { data } = await api.post("/auth/mfa/login/verify",
            { challenge_id: challengeId, code: cleanCode });
        if (!isRecord(data)) throw new Error("invalid_auth_response");
        return applyAuthData(data, gen);
    }), []); // eslint-disable-line react-hooks/exhaustive-deps
    // Email OTP is the primary sign-in while password auth is
    // otp_only on the Worker (password routes answer 503). Request
    // mints no session; verify returns the same session shape as
    // login (including a possible MFA challenge) and auto-creates
    // the account for a first-time email in the chosen country.
    const requestEmailOtp = useCallback(async (email, country) => {
        const cleanEmail = safeEmail(email);
        if (!cleanEmail) throw new Error("invalid_email");
        const cc = typeof country === "string" && /^[A-Z]{2}$/.test(country)
            ? country : "EG";
        const { data } = await api.post("/auth/otp/request", {
            channel: "email", identifier: cleanEmail, country: cc,
            purpose: "login",
        });
        if (!isRecord(data) || safeGet(data, "ok") !== true) {
            throw new Error("invalid_otp_response");
        }
        return data;
    }, []);
    const captureBanAppealError = (e) => {
        const appealToken = e?.response?.data?.appeal_token;
        if (typeof appealToken !== "string" || !appealToken
            || appealToken.length > 4096) return null;
        try { sessionStorage.setItem(
            "shaary_ban_appeal_token", appealToken); } catch (_) {}
        const err = new Error("account_not_active");
        err.appealUrl = "/ban-appeal";
        return err;
    };
    const verifyEmailOtp = useCallback((email, code, country) => runAuth(async (gen) => {
        const cleanEmail = safeEmail(email);
        const cleanCode = safeCode(code);
        if (!cleanEmail || !cleanCode) throw new Error("invalid_otp_code");
        const cc = typeof country === "string" && /^[A-Z]{2}$/.test(country)
            ? country : "EG";
        let data;
        try {
            ({ data } = await api.post("/auth/otp/verify", {
                channel: "email", identifier: cleanEmail, code: cleanCode,
                country: cc, purpose: "login", platform: "web",
            }));
        } catch (e) {
            // S13: banned/suspended account — identity was proven, so
            // the server issued an appeal-scoped token. Keep it only
            // in sessionStorage for /ban-appeal; never a session.
            throw captureBanAppealError(e) || e;
        }
        if (!isRecord(data)) throw new Error("invalid_auth_response");
        const mfaFlag = safeGet(data, "mfa_required");
        if (mfaFlag === true || mfaFlag === 1 || mfaFlag === "true" || mfaFlag === "1") {
            const id = safeChallengeId(safeGet(data, "challenge_id"));
            if (id === null) throw new Error("invalid_mfa_challenge");
            const challenge = { id, expiresIn: safeExpiresIn(safeGet(data, "expires_in")) };
            if (gen === genRef.current && mountedRef.current) setChallenge(challenge);
            return { mfaRequired: true, challenge };
        }
        return applyAuthData(data, gen);
    }), []); // eslint-disable-line react-hooks/exhaustive-deps
    // Staging-only test sign-in: the form renders only when the
    // server flag staging_test_login is true (hard staging guard
    // server-side; always false in production). Same session shape
    // as OTP verify, applied identically. The test secret is sent
    // once over TLS and never stored client-side.
    const stagingLogin = useCallback((email, secret) => runAuth(async (gen) => {
        const cleanEmail = safeEmail(email);
        const cleanSecret = typeof secret === "string" ? secret.trim() : "";
        if (!cleanEmail || cleanSecret.length < 32 || cleanSecret.length > 512) {
            throw new Error("invalid_credentials");
        }
        const { data } = await api.post("/auth/staging/login", {
            email: cleanEmail, secret: cleanSecret, platform: "web",
        });
        if (!isRecord(data)) throw new Error("invalid_auth_response");
        return applyAuthData(data, gen);
    }), []); // eslint-disable-line react-hooks/exhaustive-deps
    // Telegram one-tap (owner seamless rule): mint a nonce, hand the
    // t.me deep link to the caller to open, then poll until the bot
    // Start press approves it — no code is typed anywhere. The
    // completion response is the exact OTP-verify session shape
    // (including a possible MFA challenge), applied identically.
    const loginWithTelegram = useCallback((country, onBotUrl) => runAuth(async (gen) => {
        const cc = typeof country === "string" && /^[A-Z]{2}$/.test(country)
            ? country : "EG";
        const { data } = await api.post("/auth/telegram/start", { country: cc });
        const nonce = safeGet(data, "nonce");
        // Poll token: the split secret that binds this browser to the
        // flow (the nonce itself travels through Telegram). Held in
        // memory for this loop only, never persisted; the server also
        // sets it as an HttpOnly cookie, so a missing field still polls.
        const pollToken = safeGet(data, "poll_token");
        const botUrl = safeGet(data, "bot_url");
        let parsedBot = null;
        try { parsedBot = new URL(botUrl); } catch (_) { parsedBot = null; }
        if (!isRecord(data) || typeof nonce !== "string"
            || !/^[A-Za-z0-9_-]{32,64}$/.test(nonce)
            || (pollToken !== undefined
                && (typeof pollToken !== "string"
                    || !/^[A-Za-z0-9_-]{32,64}$/.test(pollToken)))
            || !parsedBot || parsedBot.protocol !== "https:"
            || parsedBot.hostname !== "t.me" || parsedBot.username
            || parsedBot.password) {
            throw new Error("invalid_telegram_response");
        }
        if (typeof onBotUrl === "function") onBotUrl(botUrl);
        const ttlMs = safeExpiresIn(safeGet(data, "expires_in_seconds")) * 1000;
        const deadline = Date.now() + ttlMs;
        for (;;) {
            if (gen !== genRef.current) throw new Error("telegram_cancelled");
            await new Promise((resolve) => { setTimeout(resolve, 2500); });
            let statusData = null;
            try {
                const res = await api.post("/auth/telegram/status",
                    pollToken
                        ? { nonce, poll_token: pollToken, platform: "web" }
                        : { nonce, platform: "web" });
                statusData = safeGet(res, "data");
            } catch (e) {
                const code = safeGet(safeGet(e, "response"), "status");
                if (code === 400 || code === 403 || code === 409
                    || code === 410) throw captureBanAppealError(e) || e;
                if (Date.now() >= deadline) throw new Error("telegram_expired");
                continue; // transient poll failure: keep waiting
            }
            if (!isRecord(statusData)) throw new Error("invalid_telegram_response");
            if (safeGet(statusData, "status") === "pending") {
                if (Date.now() >= deadline) throw new Error("telegram_expired");
                continue;
            }
            const mfaFlag = safeGet(statusData, "mfa_required");
            if (mfaFlag === true || mfaFlag === 1 || mfaFlag === "true" || mfaFlag === "1") {
                const id = safeChallengeId(safeGet(statusData, "challenge_id"));
                if (id === null) throw new Error("invalid_mfa_challenge");
                const challenge = { id, expiresIn: safeExpiresIn(safeGet(statusData, "expires_in")) };
                if (gen === genRef.current && mountedRef.current) setChallenge(challenge);
                return { mfaRequired: true, challenge };
            }
            return applyAuthData(statusData, gen);
        }
    }), []); // eslint-disable-line react-hooks/exhaustive-deps
    const register = useCallback((payload) => runAuth(async (gen) => {
        const isForm = typeof FormData !== "undefined" && payload instanceof FormData;
        const body = isForm ? payload : (sanitizeRecord(payload) || {});
        const { data } = await api.post("/auth/register", body);
        if (!isRecord(data)) throw new Error("invalid_auth_response");
        return applyAuthData(data, gen);
    }), []); // eslint-disable-line react-hooks/exhaustive-deps
    const updateUser = useCallback((patch) => {
        const clean = sanitizeRecord(patch);
        if (!clean) return;
        // A local profile patch must never mint privilege/verification
        // state that client gates trust (admin, verified phone/email...).
        for (const k of ["id", "role", "roles", "is_admin", "is_staff",
            "is_superuser", "permissions", "phone_verified", "email_verified",
            "verified", "is_verified", "kyc_status", "kyc_verified"]) {
            delete clean[k];
        }
        setUser((current) => {
            const next = isRecord(current) ? { ...current, ...clean } : current;
            userRef.current = next;
            return next;
        });
    }, []);

    const logout = useCallback(() => {
        if (logoutRef.current) return logoutRef.current;
        const promise = (async () => {
            genRef.current += 1;
            fetchSeqRef.current += 1;
            // Web-push + sync-engine chunks load on demand (logout
            // only) so they stay out of the guest entry bundle.
            // Unregister web push first, while still authenticated, so this
            // browser stops receiving the previous account's notifications.
            try { await withTimeout(import("@/lib/webPush").then((m) => m.unsubscribeWebPush()), 3000); } catch (_) {}
            try { await withTimeout(api.post("/auth/logout"), 5000); } catch (_) {}
            try { tokenStore.clear(); } catch (_) {}
            clearCachedUser(sessionStore());
            // S21 shared device: outbox/dead/chat queues/draft
            // snapshots/media blobs must not survive logout.
            try { await withTimeout(import("@/lib/syncWiring").then((m) => m.purgePrivateDataOnLogout()), 3000); } catch (_) {}
            // In-memory account caches must not survive into the
            // next account on this device.
            try { (await import("@/lib/favoriteBatcher")).clearFavoriteCache(); } catch (_) {}
            try { (await import("@/lib/compareStore")).resetCompareLocal(); } catch (_) {}
            // Invalidate any auth flight started DURING this logout too:
            // its late response must not resurrect a session (or a token)
            // after logout has already cleared both.
            genRef.current += 1;
            fetchSeqRef.current += 1;
            mfaRef.current = null;
            userRef.current = false;
            if (mountedRef.current) {
                setUser(false);
                setSessionState("guest");
                setMfaChallenge(null);
            }
        })();
        logoutRef.current = promise;
        const clear = () => {
            if (logoutRef.current === promise) logoutRef.current = null;
        };
        promise.then(clear, clear);
        return promise;
    }, []);
    const clearMfaChallenge = useCallback(() => setChallenge(null), [setChallenge]);
    // Memoized value: a fresh object every render re-renders every
    // consumer of the auth context on any provider render.
    const value = useMemo(() => ({
        user, loading, sessionState, login, register, requestEmailOtp, verifyEmailOtp, stagingLogin, loginWithTelegram, logout, updateUser, refresh: fetchMe,
        formatApiError, mfaChallenge, verifyMfa, startMfaChallenge, clearMfaChallenge,
    }), [user, loading, sessionState, login, register, requestEmailOtp, verifyEmailOtp, stagingLogin, loginWithTelegram, logout, updateUser, fetchMe,
        mfaChallenge, verifyMfa, startMfaChallenge, clearMfaChallenge]);

    return (
        <AuthCtx.Provider value={value}>
            {children}
        </AuthCtx.Provider>
    );
}

const AUTH_FALLBACK = {
    user: false, loading: false, sessionState: "guest",
    login: async () => false, register: async () => false,
    requestEmailOtp: async () => false, verifyEmailOtp: async () => false,
    stagingLogin: async () => false,
    loginWithTelegram: async () => false,
    logout: async () => {}, updateUser: () => {},
    refresh: async () => false, formatApiError,
    mfaChallenge: null, verifyMfa: async () => false,
    startMfaChallenge: () => {}, clearMfaChallenge: () => {},
};
// A poisoned/hand-rolled context value must never read as logged in:
// only false/null or a plain record is a user, loading is a real boolean,
// and every action is a real function. Clean values keep identity.
export const useAuth = () => {
    const ctx = useContext(AuthCtx);
    try {
        if (!ctx || typeof ctx !== "object" || Array.isArray(ctx)) return AUTH_FALLBACK;
        const fns = ["login", "register", "requestEmailOtp", "verifyEmailOtp", "stagingLogin", "loginWithTelegram", "logout", "updateUser", "refresh",
            "verifyMfa", "startMfaChallenge", "clearMfaChallenge"];
        const userOk = ctx.user === false || ctx.user === null || isRecord(ctx.user);
        const stateOk = ["checking", "authenticated", "guest", "unknown"].includes(ctx.sessionState);
        if (userOk && typeof ctx.loading === "boolean" && stateOk
            && fns.every((k) => typeof ctx[k] === "function")) return ctx;
        const repaired = { ...AUTH_FALLBACK };
        if (userOk) repaired.user = isRecord(ctx.user) ? safeUser(ctx.user) : ctx.user;
        if (typeof ctx.loading === "boolean") repaired.loading = ctx.loading;
        repaired.sessionState = stateOk ? ctx.sessionState
            : (isRecord(ctx.user) ? "authenticated" : ctx.user === false ? "guest" : "unknown");
        for (const k of fns) {
            if (typeof ctx[k] === "function") repaired[k] = ctx[k];
        }
        const challenge = isRecord(ctx.mfaChallenge)
            ? { id: safeChallengeId(safeGet(ctx.mfaChallenge, "id")),
                expiresIn: safeExpiresIn(safeGet(ctx.mfaChallenge, "expiresIn")) }
            : null;
        repaired.mfaChallenge = challenge && challenge.id !== null ? challenge : null;
        return repaired;
    } catch (_) { return AUTH_FALLBACK; }
};
