import { useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../components/ui";
import { useAuth } from "@/contexts/AuthContext";
import { tr } from "@/contexts/I18nContext";

// S10 tri-state session: shown when /auth/me could not be verified
// (offline/5xx). This is NOT a guest state — no sign-in invitation
// as if signed out, just an honest retry. Browsing stays available.
export default function SessionUnknownCard() {
    const { refresh } = useAuth();
    const [busy, setBusy] = useState(false);
    const retry = async () => {
        if (busy) return;
        setBusy(true);
        try { await refresh(); } catch (_) { /* stays unknown */ }
        finally { setBusy(false); }
    };
    return (
        <div data-testid="session-unknown" className="max-w-xl mx-auto px-3 sm:px-6 py-10">
            <div className="bg-[var(--surface)] rounded-[20px] p-6 sm:p-8 border border-[var(--border)] text-center">
                <Icon name="wifiOff" className="w-10 h-10 mx-auto text-[var(--warning)]" />
                <h1 className="font-arabic font-black text-xl text-[var(--text)] mt-4">
                    {tr("تعذر التحقق من جلستك")}
                </h1>
                <p className="text-sm text-[var(--text-muted)] font-arabic-body mt-2">
                    {tr("يبدو أن الاتصال غير متاح حالياً. لم يتم تسجيل خروجك؛ تحقق من اتصالك ثم حاول مجدداً.")}
                </p>
                <div className="flex items-center justify-center gap-2.5 mt-5">
                    <button
                        type="button"
                        data-testid="session-unknown-retry"
                        disabled={busy}
                        onClick={retry}
                        className="bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm disabled:opacity-50"
                    >
                        {busy ? tr("جاري التحميل...") : tr("إعادة المحاولة")}
                    </button>
                    <Link
                        to="/"
                        data-testid="session-unknown-browse"
                        className="border border-[var(--border)] text-[var(--text)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm"
                    >
                        {tr("متابعة التصفح")}
                    </Link>
                </div>
            </div>
        </div>
    );
}
