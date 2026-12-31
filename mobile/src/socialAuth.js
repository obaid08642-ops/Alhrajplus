import * as WebBrowser from "expo-web-browser";
import * as Linking from "expo-linking";
import * as AppleAuthentication from "expo-apple-authentication";
import { Platform } from "react-native";
import api, { saveToken, saveBanAppealToken, BACKEND_URL } from "./api";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { tr } from "./I18nContext";
import { markOAuthPending, consumeOAuthPending } from "./oauthPending";

try { WebBrowser.maybeCompleteAuthSession(); } catch (_) {}

/**
 * Universal OAuth helper for the mobile app.
 *
 * Flow:
 *   1. Build a deep-link return URL using the app scheme ("shaary://auth/callback").
 *   2. Hit /api/auth/<provider>/start?mobile_redirect=... to get the provider URL.
 *   3. openAuthSessionAsync opens an in-app browser. After the user authorizes,
 *      the backend exchanges the code, issues our JWT, then 302-redirects to
 *      the scheme URL with #access_token=...&refresh_token=...
 *   4. WebBrowser closes automatically as soon as it sees the scheme URL,
 *      returning it to us so we can parse the tokens.
 *
 * Returns: { access_token, refresh_token } on success; throws on cancel/error.
 */
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const validToken = (v) => typeof v === "string" && v.length > 0
    && v.length <= 8192 && !/\s/.test(v) && !UNSAFE_TEXT.test(v);
const validShortId = (v) => typeof v === "string" && v.length > 0
    && v.length <= 512 && !UNSAFE_TEXT.test(v);
// Double-tap opened two browser sessions and the second overwrote the
// pending state, so the first (legitimate) callback was rejected.
let oauthInFlight = null;
function runOAuth(provider) {
    if (oauthInFlight) {
        if (oauthInFlight.provider === provider) return oauthInFlight.promise;
        return Promise.reject(new Error(tr("تم إلغاء تسجيل الدخول")));
    }
    const promise = runOAuthImpl(provider).finally(() => {
        if (oauthInFlight && oauthInFlight.promise === promise) oauthInFlight = null;
    });
    oauthInFlight = { provider, promise };
    return promise;
}
async function runOAuthImpl(provider) {
    const returnUrl = Linking.createURL("/auth/callback"); // shaary://auth/callback
    // Ask backend for the provider consent URL with mobile_redirect set so the
    // backend's final redirect uses our custom scheme.
    let country = "SA";
    try {
        const stored = await AsyncStorage.getItem("hp_country");
        if (typeof stored === "string" && ["EG","SA","AE","KW","QA","BH","OM"].includes(stored)) country = stored;
    } catch (_) { country = "SA"; }
    const { data } = await api.get(`/auth/${provider}/start`, { params: { mobile_redirect: returnUrl, country } });
    const authUrl = data?.auth_url;
    if (!authUrl) throw new Error(tr("لم يستطع الخادم بدء جلسة OAuth"));
    // Only ever open an https provider URL: a malformed/compromised
    // start response must not send the user to http or a custom scheme.
    let parsedAuthUrl = null;
    try { parsedAuthUrl = new URL(authUrl); } catch (_) {}
    if (!parsedAuthUrl || parsedAuthUrl.protocol !== "https:"
        || typeof authUrl !== "string" || authUrl.length > 4096
        || parsedAuthUrl.username || parsedAuthUrl.password) {
        throw new Error(tr("لم يستطع الخادم بدء جلسة OAuth"));
    }

    // Login-CSRF binding: remember the exact state we initiated;
    // the deep-link result must echo it back (see oauthPending.js).
    const urlState = parsedAuthUrl.searchParams.get("state") || "";
    let expectedState = typeof data?.state === "string" ? data.state : "";
    if (expectedState && urlState && expectedState !== urlState) {
        throw new Error(tr("تم إلغاء تسجيل الدخول"));
    }
    if (!expectedState) expectedState = urlState;
    if (expectedState.length > 512 || UNSAFE_TEXT.test(expectedState)) {
        throw new Error(tr("تم إلغاء تسجيل الدخول"));
    }
    await markOAuthPending(provider, expectedState);

    const result = await WebBrowser.openAuthSessionAsync(authUrl, returnUrl, {
        showInRecents: false,
        preferEphemeralSession: true,
    });
    if (result.type !== "success" || !result.url) {
        throw new Error(tr("تم إلغاء تسجيل الدخول"));
    }
    // Tokens are accepted only from our own callback URL, never from
    // another scheme/host/path the browser session may surface.
    if (typeof result.url !== "string" || result.url.length > 16384
        || !(result.url === returnUrl
            || result.url.startsWith(returnUrl + "#")
            || result.url.startsWith(returnUrl + "?"))) {
        throw new Error(tr("تم إلغاء تسجيل الدخول"));
    }

    // Parse URL fragment or query for tokens / error
    const hashIdx = result.url.indexOf("#");
    const queryIdx = result.url.indexOf("?");
    const fragStr = hashIdx >= 0 ? result.url.slice(hashIdx + 1) : "";
    const queryStr = queryIdx >= 0 && (hashIdx < 0 || queryIdx < hashIdx) ? result.url.slice(queryIdx + 1, hashIdx >= 0 ? hashIdx : undefined) : "";

    const frag = new URLSearchParams(fragStr);
    const query = new URLSearchParams(queryStr);

    const rawErr = query.get("error") || frag.get("error");
    if (rawErr) {
        const errCode = rawErr.replace(UNSAFE_TEXT, "").slice(0, 64);
        throw new Error(`${tr("خطأ")}: ${errCode}`);
    }

    // Reject tokens for a flow this app did not initiate. On
    // mismatch the pending marker is kept, so the legitimate
    // callback (e.g. via the AuthContext deep-link handler) can
    // still complete.
    const echoedState = frag.get("state") || query.get("state") || "";
    if (!(await consumeOAuthPending(echoedState))) {
        throw new Error(tr("تم إلغاء تسجيل الدخول"));
    }

    if (frag.get("mfa_required") && validShortId(frag.get("challenge_id"))) {
        return { mfa_required: true, challenge_id: frag.get("challenge_id") };
    }
    const accessToken = frag.get("access_token");
    const refreshToken = frag.get("refresh_token");
    if (!validToken(accessToken)
        || (refreshToken !== null && refreshToken !== "" && !validToken(refreshToken))) {
        throw new Error(tr("لم نتلق رمز الوصول"));
    }

    await saveToken(accessToken, refreshToken || null);
    return { access_token: accessToken, refresh_token: refreshToken };
}

export const signInWithGoogle   = () => runOAuth("google");
export const signInWithX        = () => runOAuth("x");
export const signInWithSnapchat = () => runOAuth("snapchat");

// Apple Sign-In:
//   * iOS  → use the native button (REQUIRED by App Store guidelines whenever
//     other third-party logins are present).
//   * Android / Web → fall back to the OAuth web flow.
export async function signInWithApple() {
    if (Platform.OS === "ios") {
        const available = await AppleAuthentication.isAvailableAsync();
        if (!available) throw new Error(tr("Apple Sign-In غير متوفر على هذا الجهاز"));
        const credential = await AppleAuthentication.signInAsync({
            requestedScopes: [
                AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
                AppleAuthentication.AppleAuthenticationScope.EMAIL,
            ],
        });
        if (!credential || !validToken(credential.identityToken)) {
            throw new Error(tr("لم نتلق رمز الوصول"));
        }
        const namePart = (v) => typeof v === "string" && !UNSAFE_TEXT.test(v)
            ? v.trim().slice(0, 128) : "";
        // A first-time Apple account is created in an explicit home
        // country; without it the backend answers country_required
        // and native sign-up can never complete. Same stored choice
        // (and SA default) as the OAuth providers above.
        let country = "SA";
        try {
            const stored = await AsyncStorage.getItem("hp_country");
            if (typeof stored === "string" && ["EG","SA","AE","KW","QA","BH","OM"].includes(stored)) country = stored;
        } catch (_) { country = "SA"; }
        // identityToken is the JWT signed by Apple — backend verifies it.
        const { data } = await api.post("/auth/apple/native", {
            country,
            identity_token: credential.identityToken,
            authorization_code: validShortId(credential.authorizationCode)
                ? credential.authorizationCode : null,
            user_id: validShortId(credential.user) ? credential.user : null,
            email: typeof credential.email === "string"
                && credential.email.length <= 320 && !UNSAFE_TEXT.test(credential.email)
                ? credential.email : null,
            full_name: credential.fullName && typeof credential.fullName === "object"
                ? [namePart(credential.fullName.givenName),
                   namePart(credential.fullName.familyName)].filter(Boolean).join(" ") || null
                : null,
        });
        if (data?.mfa_required && validShortId(data?.challenge_id)) {
            return { mfa_required: true, challenge_id: data.challenge_id };
        }
        const access = data?.access_token || data?.token;
        const refresh = data?.refresh_token || null;
        if (!validToken(access) || (refresh !== null && !validToken(refresh))) {
            throw new Error(tr("لم نتلق رمز الوصول"));
        }
        await saveToken(access, refresh);
        return { access_token: access, refresh_token: refresh };
    }
    return runOAuth("apple");
}

// Telegram one-tap (owner seamless rule, web parity): mint a nonce,
// open the bot deep link, poll until the Start press approves —
// no code typed anywhere. Returns the same shape as the OAuth
// helpers ({access_token, refresh_token} or an MFA challenge).
export async function signInWithTelegram() {
    if (oauthInFlight) {
        if (oauthInFlight.provider === "telegram") return oauthInFlight.promise;
        throw new Error(tr("تم إلغاء تسجيل الدخول"));
    }
    const promise = signInWithTelegramImpl().finally(() => {
        if (oauthInFlight && oauthInFlight.promise === promise) oauthInFlight = null;
    });
    oauthInFlight = { provider: "telegram", promise };
    return promise;
}
async function signInWithTelegramImpl() {
    let country = "";
    try {
        const stored = await AsyncStorage.getItem("hp_country");
        // Supported markets only: a stale unsupported stored code
        // would 400 country_unsupported and strand the sign-in.
        if (typeof stored === "string"
            && ["EG","SA","AE","KW","QA","BH","OM"].includes(stored)) country = stored;
    } catch (_) { country = ""; }
    const { data } = await api.post("/auth/telegram/start",
        country ? { country } : {});
    const nonce = data?.nonce;
    // Split-secret claim binding: the nonce travels through Telegram,
    // so the server only completes sign-in for the client presenting
    // this poll token (web holds it in memory + HttpOnly cookie;
    // mobile has no cookie jar, so it must ride the status body).
    // Without it every poll answers 400 invalid_nonce.
    const pollToken = data?.poll_token;
    const botUrl = data?.bot_url;
    let parsedBot = null;
    try { parsedBot = new URL(botUrl); } catch (_) { parsedBot = null; }
    if (typeof nonce !== "string" || !/^[A-Za-z0-9_-]{32,64}$/.test(nonce)
        || typeof pollToken !== "string"
        || !/^[A-Za-z0-9_-]{32,64}$/.test(pollToken)
        || !parsedBot || parsedBot.protocol !== "https:"
        || parsedBot.hostname !== "t.me" || parsedBot.username
        || parsedBot.password) {
        throw new Error(tr("تعذر بدء تسجيل الدخول بتيليجرام"));
    }
    await Linking.openURL(botUrl);
    const ttlSeconds = typeof data?.expires_in_seconds === "number"
        && data.expires_in_seconds > 0
        ? Math.min(600, Math.max(30, data.expires_in_seconds)) : 300;
    const deadline = Date.now() + ttlSeconds * 1000;
    const platform = Platform.OS === "ios" ? "ios" : "android";
    for (;;) {
        await new Promise((resolve) => { setTimeout(resolve, 2500); });
        let statusData = null;
        try {
            const res = await api.post("/auth/telegram/status",
                { nonce, poll_token: pollToken, platform });
            statusData = res?.data;
        } catch (e) {
            const code = e?.response?.status;
            if (code === 403) {
                // Banned/suspended: identity proven, server issued an
                // appeal-scoped token. Keep only that (secure
                // storage), never a session — same as email OTP.
                const appealToken = e?.response?.data?.appeal_token;
                if (typeof appealToken === "string"
                    && appealToken.length <= 4096
                    && await saveBanAppealToken(appealToken)) {
                    const err = new Error("account_not_active");
                    err.appealUrl = "/ban-appeal";
                    throw err;
                }
                throw e;
            }
            if (code === 400 || code === 409 || code === 410) throw e;
            if (Date.now() >= deadline) throw new Error(tr("انتهت مهلة تسجيل الدخول بتيليجرام، حاول مرة أخرى"));
            continue; // transient poll failure: keep waiting
        }
        if (!statusData || typeof statusData !== "object") {
            throw new Error(tr("تعذر بدء تسجيل الدخول بتيليجرام"));
        }
        if (statusData.status === "pending") {
            if (Date.now() >= deadline) throw new Error(tr("انتهت مهلة تسجيل الدخول بتيليجرام، حاول مرة أخرى"));
            continue;
        }
        if (statusData.mfa_required && validShortId(statusData.challenge_id)) {
            return { mfa_required: true, challenge_id: statusData.challenge_id };
        }
        const access = statusData.access_token || statusData.token;
        const refresh = statusData.refresh_token || null;
        if (!validToken(access) || (refresh !== null && !validToken(refresh))) {
            throw new Error(tr("لم نتلق رمز الوصول"));
        }
        await saveToken(access, refresh);
        return { access_token: access, refresh_token: refresh };
    }
}

// Convenience: fetch /auth/me after OAuth so callers can update their context.
export async function fetchMe() {
    const { data } = await api.get("/auth/me");
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error(tr("خطأ"));
    }
    return data;
}
