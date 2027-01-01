import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Icon } from "../components/ui";
import { tr } from "@/contexts/I18nContext";
import { compareIds, onCompareChange, setCompareIds, syncCompareFromAccount } from "@/lib/compareStore";
import { useAuth } from "@/contexts/AuthContext";
import { barePathOf } from "@/lib/barePath";

// S15 compare tray: appears once 1+ listings are picked, links to
// the table at 2-4, clears in one tap. Hidden on /compare itself.
export default function CompareBar() {
    const [ids, setIds] = useState(() => compareIds());
    const location = useLocation();
    const { user } = useAuth();
    const userId = user?.id;
    useEffect(() => onCompareChange(setIds), []);
    // Sign-in merges the guest-local set with the account set.
    useEffect(() => {
        if (userId) syncCompareFromAccount().catch(() => {});
    }, [userId]);
    // Hide where a sticky CTA/composer owns the bottom edge (listing,
    // chat thread, posting, reels) — the tray covered those actions.
    const bare = barePathOf(location.pathname);
    if (!ids.length || bare.startsWith("/compare")
        || bare.startsWith("/listing/")
        || bare.startsWith("/chat")
        || bare.startsWith("/post")
        || bare.startsWith("/reels")) return null;
    const ready = ids.length >= 2;
    // Bar stacks ABOVE the AI FAB (reserve 132px + 56px tall mobile,
    // 16+56 desktop): at 124px the FAB sat on its text/actions.
    return (
        <div data-testid="compare-bar"
            className="fixed bottom-[calc(196px+env(safe-area-inset-bottom))] lg:bottom-24 inset-x-3 sm:inset-x-auto sm:end-6 z-40 flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-xl px-3 py-2">
            <Icon name="scale" className="w-4 h-4 text-[var(--primary-text)]" />
            <span className="text-xs font-arabic font-bold text-[var(--text)]">
                {tr("المقارنة")} ({ids.length}/4)
            </span>
            {ready ? (
                <Link to={`/compare?ids=${ids.join(",")}`}
                    className="min-h-11 inline-flex items-center rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 text-xs font-arabic font-bold">
                    {tr("قارن الآن")}
                </Link>
            ) : (
                <span className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("اختر إعلانًا آخر للمقارنة")}
                </span>
            )}
            <button type="button" aria-label={tr("مسح المقارنة")}
                onClick={() => setCompareIds([])}
                className="min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text)]">
                <Icon name="close" className="w-4 h-4" />
            </button>
        </div>
    );
}
