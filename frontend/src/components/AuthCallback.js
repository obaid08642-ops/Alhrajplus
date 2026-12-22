import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { tr } from "@/contexts/I18nContext";
import { TriangleAlert } from "lucide-react";
import { tokenStore } from "@/lib/api";
import { consumeOAuthPending } from "@/lib/oauthPending";
import { PENDING_ACTION_KEY, parsePendingAction, resolvePendingAction } from "@/lib/guestGate";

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

export default function AuthCallback() {
    const nav = useNavigate();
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
            setErrorMsg(queryError || hashError || "unknown");
            setStatus("error");
            return;
        }

        // 1a. Login-CSRF gate: only accept tokens/challenges for a
        // flow this tab started (pending marker set in Auth.js).
        const loginProvider = hashParams.get("login") || undefined;
        const hasCredential = !!(hashParams.get("access_token")
            || (hashParams.get("mfa_required") && hashParams.get("challenge_id")));
        if (hasCredential && !consumeOAuthPending(loginProvider)) {
            try { window.history.replaceState({}, "", "/login"); } catch (_) {}
            setErrorMsg("invalid_state");
            setStatus("error");
            return;
        }

        // 1b. MFA-enrolled account: backend issued a challenge, not
        // tokens. Hand it to AuthContext and show the login MFA form.
        if (hashParams.get("mfa_required") && hashParams.get("challenge_id")) {
            startMfaChallenge(hashParams.get("challenge_id"));
            try { window.history.replaceState({}, "", "/login"); } catch (_) {}
            nav("/login", { replace: true });
            return;
        }

        // 2. Re-capture tokens (in case the early IIFE missed due to timing)
        const at = hashParams.get("access_token");
        const rt = hashParams.get("refresh_token");
        if (at) {
            tokenStore.save({ access_token: at, refresh_token: rt || undefined });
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

        // 4. Fetch user profile to confirm token works, then redirect
        (async () => {
            try {
                const signedIn = await refresh();
                // Resume a stashed guest action (chat contact etc.)
                // exactly once; expired/malformed stashes land home.
                let destination = "/";
                try {
                    const pending = parsePendingAction(
                        window.localStorage.getItem(PENDING_ACTION_KEY));
                    window.localStorage.removeItem(PENDING_ACTION_KEY);
                    destination = resolvePendingAction(pending, signedIn)?.returnTo || "/";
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
            <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] px-4" dir="rtl" data-testid="auth-callback-error">
                <div className="max-w-md w-full text-center bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-6">
                    <TriangleAlert className="w-12 h-12 mx-auto mb-3 text-amber-500" />
                    <h1 className="font-arabic font-bold text-xl text-[var(--text)] mb-2">
                        {tr("تعذر إتمام تسجيل الدخول")}
                    </h1>
                    <p className="font-arabic-body text-sm text-[var(--text-muted)] mb-4">
                        {errorMsg === "no_tokens"
                            ? tr("لم نستلم رمز الدخول من الخادم")
                            : errorMsg === "invalid_state"
                            ? tr("انتهت صلاحية جلسة الدخول. حاول مرة أخرى.")
                            : errorMsg === "banned"
                            ? tr("هذا الحساب محظور")
                            : `${tr("سبب الخطأ")}: ${errorMsg}`}
                    </p>
                    <button
                        onClick={() => nav("/login", { replace: true })}
                        data-testid="auth-callback-retry"
                        className="w-full py-3 rounded-2xl bg-[var(--primary)] text-white font-bold font-arabic"
                    >
                        {tr("العودة لتسجيل الدخول")}
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)]" dir="rtl" data-testid="auth-callback-loading">
            <div className="text-center">
                <div className="w-16 h-16 mx-auto mb-4 rounded-full border-4 border-[var(--primary)] border-t-transparent animate-spin"></div>
                <p className="font-arabic font-bold text-[var(--text)]">{tr("جاري إتمام تسجيل الدخول...")}</p>
                <p className="font-arabic-body text-xs text-[var(--text-muted)] mt-1">{tr("لحظة واحدة من فضلك")}</p>
            </div>
        </div>
    );
}
