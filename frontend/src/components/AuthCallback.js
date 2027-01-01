import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { tr, useI18n } from "@/contexts/I18nContext";
import { Icon } from "../components/ui";
import { tokenStore, plantSessionCookies } from "@/lib/api";
import { consumeOAuthPendingDestination } from "@/lib/oauthPending";
import { PENDING_ACTION_KEY, parsePendingAction, resolvePendingAction, loginUrlFor, sanitizeReturnTo } from "@/lib/guestGate";
import { callbackErrorKey } from "@/lib/authErrors";

/**
 * OAuth callback handler.
 *
 * Backend (Google/X/Snapchat) redirects here with tokens in the URL fragment:
 *   /auth/callback#access_token=...&refresh_token=...&login=google
 *
 * Steps:
 *   1. Capture tokens from window.location.hash IMMEDIATELY (before React Router rewrites)
 *   2. Save them to localStorage via tokenStore
 *   3. Trigger auth refresh
 *   4. Redirect to home OR show visible error
 */

// NOTE: no eager token capture. Tokens in the fragment are only
// accepted below, after the pending-flow marker check — capturing
// them at module load would let any crafted
// /auth/callback#access_token=<attacker's> link log the victim in
// as the attacker (login CSRF), bypassing the backend state cookie.

// The callback URL is attacker-craftable, so nothing from it renders or
// navigates unbounded: error codes are stripped of control/bidi chars
// and capped, explicit false flags ("0"/"false"/"no") never count as a
// credential, and a resumed destination must stay a same-site path.
const safeErrorCode = (v) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, 80)
    : "");
const isTruthyFlag = (v) => typeof v === "string" && v.trim() !== ""
    && !/^(0|false|no)$/i.test(v.trim());
// Central sanitizer, not a local regex: the old one accepted
// /login?returnTo=... and /%2f%2fevil as OAuth landings.
const safeDestination = (v) => sanitizeReturnTo(v) || "/";

export default function AuthCallback() {
    const nav = useNavigate();
    const { isRTL } = useI18n();
    const { refresh, startMfaChallenge } = useAuth();
    const [searchParams] = useSearchParams();
    const processed = useRef(false);
    const [status, setStatus] = useState("loading"); // loading | error
    const [errorMsg, setErrorMsg] = useState("");

    useEffect(() => {
        if (processed.current) return;
        processed.current = true;

        // 1. Check for explicit error from backend
        const queryError = searchParams.get("error");
        const hashRaw = (window.location.hash || "").replace(/^#/, "");
        const hashParams = new URLSearchParams(hashRaw);
        const hashError = hashParams.get("error");

        if (queryError || hashError) {
            setErrorMsg(safeErrorCode(queryError) || safeErrorCode(hashError) || "unknown");
            setStatus("error");
            return;
        }

        // 1a. Login-CSRF gate: only accept tokens/challenges for a
        // flow this tab started (pending marker set in Auth.js).
        const loginProvider = hashParams.get("login") || undefined;
        const hasCredential = !!(hashParams.get("access_token")
            || (isTruthyFlag(hashParams.get("mfa_required")) && hashParams.get("challenge_id")));
        // Capture the returnTo stashed at flow start before the
        // marker is consumed; only trusted after the gate below.
        const oauthReturnTo = hasCredential
            ? consumeOAuthPendingDestination(loginProvider) : null;
        if (hasCredential && !oauthReturnTo) {
            try { window.history.replaceState({}, "", "/login"); } catch (_) {}
            setErrorMsg("invalid_state");
            setStatus("error");
            return;
        }

        // 1b. MFA-enrolled account: backend issued a challenge, not
        // tokens. Hand it to AuthContext and show the login MFA form.
        if (isTruthyFlag(hashParams.get("mfa_required")) && hashParams.get("challenge_id")) {
            try {
                if (typeof startMfaChallenge !== "function") throw new Error("mfa_unavailable");
                startMfaChallenge(hashParams.get("challenge_id"));
            } catch (_) {
                try { window.history.replaceState({}, "", "/login"); } catch (_) {}
                setErrorMsg("unknown");
                setStatus("error");
                return;
            }
            nav(loginUrlFor(oauthReturnTo), { replace: true });
            return;
        }

        // 2. Re-capture tokens (in case the early IIFE missed due to timing)
        const at = hashParams.get("access_token");
        const rt = hashParams.get("refresh_token");
        if (at) {
            try {
            tokenStore.save({ access_token: at, refresh_token: rt || undefined });
            } catch (_) {
                // Storage blocked/full: without saved tokens this is not
                // a completed login; show the error instead of spinning.
                setErrorMsg("unknown");
                setStatus("error");
                return;
            }
        } else {
            // No tokens in the fragment — backend redirected without
            // them. A pre-existing hp_access is NOT proof this flow
            // succeeded, so never treat it as a completed login.
            setErrorMsg("no_tokens");
            setStatus("error");
            return;
        }

        // 3. Clean URL — strip hash and query so refresh button doesn't re-trigger
        try {
            window.history.replaceState({}, "", "/");
        } catch (_) {}

        // 4. Plant the session cookies on THIS origin: the OAuth
        // callback ran on api.shaary.net, so its cookies are host-only
        // there and the refresh token in the fragment was discarded —
        // the session died on reload / after the 1h access token and
        // Messages answered error + reconnecting forever. Exchanging
        // the refresh token through the same-origin /api proxy sets
        // HttpOnly cookies the site can actually send.
        // 5. Fetch user profile to confirm token works, then redirect
        (async () => {
            try {
                if (rt) {
                    // Failure leaves only the 1h memory access; the
                    // helper retries the concurrent-rotation case
                    // cookie-only instead of swallowing it silently.
                    await plantSessionCookies(rt);
                }
                const signedIn = await refresh();
                // Resume a stashed guest action (chat contact etc.)
                // exactly once; expired/malformed stashes land home.
                let destination = "/";
                try {
                    const pending = parsePendingAction(
                        window.localStorage.getItem(PENDING_ACTION_KEY));
                    window.localStorage.removeItem(PENDING_ACTION_KEY);
                    destination = safeDestination(
                        resolvePendingAction(pending, signedIn)?.returnTo
                        || oauthReturnTo);
                } catch (_) {}
                // Small delay so the user sees the success state briefly
                setTimeout(() => nav(destination, { replace: true }), 250);
            } catch (e) {
                // Tokens saved but /me failed — could be cold start.
                // Still navigate home; AuthContext will retry there.
                console.warn("[AuthCallback] /auth/me failed, navigating home anyway:", e?.message || e);
                nav("/", { replace: true });
            }
        })();
    }, [nav, refresh, searchParams, startMfaChallenge]);

    if (status === "error") {
        return (
            <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] px-4" dir={isRTL ? "rtl" : "ltr"} data-testid="auth-callback-error">
                <div className="max-w-md w-full text-center bg-[var(--surface)] border border-[var(--border)] rounded-[20px] p-6">
                    <Icon name="triangleAlert" className="w-12 h-12 mx-auto mb-3 text-[var(--warning)]" />
                    <h1 className="font-arabic font-bold text-xl text-[var(--text)] mb-2">
                        {tr("تعذر إتمام تسجيل الدخول")}
                    </h1>
                    <p className="font-arabic-body text-sm text-[var(--text-muted)] mb-4">
                        {tr(callbackErrorKey(errorMsg))}
                    </p>
                    <button type="button"
                        onClick={() => nav("/login", { replace: true })}
                        data-testid="auth-callback-retry"
                        className="w-full py-3 rounded-2xl bg-[var(--primary)] text-[var(--on-primary)] font-bold font-arabic"
                    >
                        {tr("العودة لتسجيل الدخول")}
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)]" dir={isRTL ? "rtl" : "ltr"} data-testid="auth-callback-loading">
            <div className="text-center">
                <div className="w-16 h-16 mx-auto mb-4 rounded-full border-4 border-[var(--primary)] border-t-transparent animate-spin"></div>
                <p className="font-arabic font-bold text-[var(--text)]">{tr("جاري إتمام تسجيل الدخول...")}</p>
                <p className="font-arabic-body text-xs text-[var(--text-muted)] mt-1">{tr("لحظة واحدة من فضلك")}</p>
            </div>
        </div>
    );
}
