import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import api, { tokenStore } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { tr } from "@/contexts/I18nContext";
import { consumeOAuthBinder, consumeOAuthPendingDestination } from "@/lib/oauthPending";

export default function SnapAuthCallback() {
    const nav = useNavigate();
    const [params] = useSearchParams();
    const { refresh, startMfaChallenge } = useAuth();
    const processed = useRef(false);

    useEffect(() => {
        if (processed.current) return;
        processed.current = true;
        const code = params.get("code");
        const state = params.get("state");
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
                if (data?.mfa_required && data?.challenge_id) {
                    startMfaChallenge(data.challenge_id);
                    nav("/login", { replace: true });
                    return;
                }
                // Presented-binder completion returns body tokens
                // with no auth cookies; gate passed above, so save
                // them via tokenStore before refresh (see X).
                if (data?.access_token || data?.refresh_token) {
                    tokenStore.save({ access_token: data.access_token, refresh_token: data.refresh_token });
                }
                await refresh();
                nav(consumeOAuthPendingDestination("snapchat") || "/", { replace: true });
            } catch {
                nav("/login?error=snap", { replace: true });
            }
        })();
    }, [params, nav, refresh, startMfaChallenge]);

    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)]" dir="rtl">
            <div className="text-center">
                <div className="w-16 h-16 mx-auto mb-4 rounded-full border-4 border-yellow-400 border-t-transparent animate-spin"></div>
                <p className="font-arabic font-bold text-[var(--text)]">{tr("جاري إتمام تسجيل الدخول بـ Snapchat...")}</p>
            </div>
        </div>
    );
}
