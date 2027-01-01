import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import api, { tokenStore, plantSessionCookies } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { tr, useI18n } from "@/contexts/I18nContext";
import { consumeOAuthBinder, consumeOAuthPendingDestination } from "@/lib/oauthPending";
import { loginUrlFor } from "@/lib/guestGate";


// Hostile-input guards: OAuth params / backend fields are untrusted.
// Control, whitespace and bidi-override characters never appear in a
// legitimate code, state, challenge id or token, and a post-login
// destination must stay a same-site path (no "//host", backslash or
// scheme smuggling) even if the pending-destination store is poisoned.
const BAD_CHARS = /[\u0000-\u0020\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
const field = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const cleanParam = (v, max) => (typeof v === "string" && v.length > 0
    && v.length <= max && !BAD_CHARS.test(v) ? v : null);
const cleanChallengeId = (v) => (typeof v === "number"
    ? (Number.isSafeInteger(v) && v >= 0 ? v : null)
    : cleanParam(v, 256));
const cleanDestination = (v) => (typeof v === "string" && v.length > 0
    && v.length <= 2048 && v.startsWith("/") && !v.startsWith("//")
    && !v.includes("\\") && !BAD_CHARS.test(v) ? v : "/");

export default function SnapAuthCallback() {
    const nav = useNavigate();
    const { isRTL } = useI18n();
    const [params] = useSearchParams();
    const { refresh, startMfaChallenge } = useAuth();
    const processed = useRef(false);

    useEffect(() => {
        if (processed.current) return;
        processed.current = true;
        const code = cleanParam(params.get("code"), 2048);
        const state = cleanParam(params.get("state"), 512);
        const err = params.get("error");
        if (err || !code || !state) {
            nav("/login?error=snap", { replace: true });
            return;
        }
        // Legacy POST finish (the live flow uses the backend GET
        // callback). Round16-D sessionStorage gate (same as X):
        // refuse a state this tab did not initiate — without the
        // stored binder the body tokens must never be saved.
        const browser_binder = consumeOAuthBinder("snapchat", state);
        if (!browser_binder) {
            nav("/login?error=snap", { replace: true });
            return;
        }
        (async () => {
            try {
                const { data } = await api.post("/auth/snapchat/callback", { code, state, browser_binder });
                // MFA gate first: when the backend demands MFA the
                // body tokens (if any) must never be saved and the
                // user must never land on the pending destination,
                // even if challenge_id is missing or malformed.
                if (field(data, "mfa_required")) {
                    const challengeId = cleanChallengeId(field(data, "challenge_id"));
                    if (challengeId === null) {
                        nav("/login?error=snap", { replace: true });
                        return;
                    }
                    startMfaChallenge(challengeId);
                    let mfaDest = "/";
                    try { mfaDest = cleanDestination(consumeOAuthPendingDestination("snapchat")); } catch { mfaDest = "/"; }
                    nav(loginUrlFor(mfaDest), { replace: true });
                    return;
                }
                // Web completion is cookie-mode: the router moves
                // tokens into HttpOnly cookies and strips the body
                // (token_type "cookie"), so a token-free 200 IS the
                // login. A body-token 200 (legacy backend) must
                // exchange its refresh token to plant those cookies,
                // or tokenStore keeps only the 1h memory access and
                // the session dies at expiry/reload. A 200 with
                // neither is a failure, not a login.
                const accessToken = cleanParam(field(data, "access_token"), 8192);
                const refreshToken = cleanParam(field(data, "refresh_token"), 8192);
                // ok:true is the same completed login on surfaces
                // that do not stamp token_type; refresh() below
                // confirms either via /auth/me before navigating.
                const cookieSession = field(data, "token_type") === "cookie"
                    || field(data, "ok") === true;
                if (!accessToken && !refreshToken && !cookieSession) {
                    nav("/login?error=snap", { replace: true });
                    return;
                }
                if (accessToken) {
                    tokenStore.save({ access_token: accessToken });
                }
                if (refreshToken) {
                    await plantSessionCookies(refreshToken);
                }
                // refresh() resolves false when /auth/me rejects the
                // session; only a confirmed user may continue.
                const me = await refresh();
                if (!me) {
                    nav("/login?error=snap", { replace: true });
                    return;
                }
                let destination = "/";
                try { destination = cleanDestination(consumeOAuthPendingDestination("snapchat")); } catch { destination = "/"; }
                nav(destination, { replace: true });
            } catch {
                nav("/login?error=snap", { replace: true });
            }
        })();
    }, [params, nav, refresh, startMfaChallenge]);

    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)]" dir={isRTL ? "rtl" : "ltr"}>
            <div className="text-center">
                <div className="w-16 h-16 mx-auto mb-4 rounded-full border-4 border-[var(--warning)] border-t-transparent animate-spin"></div>
                <p className="font-arabic font-bold text-[var(--text)]">{tr("جاري إتمام تسجيل الدخول بـ Snapchat...")}</p>
            </div>
        </div>
    );
}
