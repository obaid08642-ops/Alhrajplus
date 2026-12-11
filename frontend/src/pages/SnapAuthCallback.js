import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { tr } from "@/contexts/I18nContext";
import { consumeOAuthBinder } from "@/lib/oauthPending";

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
        // callback): present the stored binder if this tab started
        // the flow; the backend cookie check applies either way.
        const browser_binder = consumeOAuthBinder("snapchat", state);
        (async () => {
            try {
                const { data } = await api.post("/auth/snapchat/callback", { code, state, browser_binder });
                if (data?.mfa_required && data?.challenge_id) {
                    startMfaChallenge(data.challenge_id);
                    nav("/login", { replace: true });
                    return;
                }
                await refresh();
                nav("/", { replace: true });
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
