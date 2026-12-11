import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { tr } from "@/contexts/I18nContext";
import { consumeOAuthBinder } from "@/lib/oauthPending";

export default function XAuthCallback() {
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
            nav("/login?error=x", { replace: true });
            return;
        }
        // Login-CSRF gate: refuse a state this tab did not initiate;
        // present the stored binder so the backend can verify it.
        const browser_binder = consumeOAuthBinder("x", state);
        if (!browser_binder) {
            nav("/login?error=x", { replace: true });
            return;
        }
        (async () => {
            try {
                const { data } = await api.post("/auth/x/callback", { code, state, browser_binder });
                if (data?.mfa_required && data?.challenge_id) {
                    startMfaChallenge(data.challenge_id);
                    nav("/login", { replace: true });
                    return;
                }
                await refresh();
                nav("/", { replace: true });
            } catch {
                nav("/login?error=x", { replace: true });
            }
        })();
    }, [params, nav, refresh, startMfaChallenge]);

    return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)]" dir="rtl">
            <div className="text-center">
                <div className="w-16 h-16 mx-auto mb-4 rounded-full border-4 border-[var(--primary)] border-t-transparent animate-spin"></div>
                <p className="font-arabic font-bold text-[var(--text)]">{tr("جاري إتمام تسجيل الدخول بـ X...")}</p>
            </div>
        </div>
    );
}
