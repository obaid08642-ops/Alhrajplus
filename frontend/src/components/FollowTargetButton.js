import { useEffect, useState } from "react";
import { BellRing, BellOff } from "lucide-react";
import api from "@/lib/api";
import { toast } from "sonner";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";

// S15 follow a category or a location (city/region): new listings
// alert the follower once. Guests go to login and return here.
export default function FollowTargetButton({ kind, target, label }) {
    const { user } = useAuth();
    const [following, setFollowing] = useState(false);
    const [followers, setFollowers] = useState(null);
    const [busy, setBusy] = useState(false);
    const base = kind === "location"
        ? `/follow/location/${encodeURIComponent(target)}`
        : `/follow/category/${encodeURIComponent(target)}`;
    useEffect(() => {
        if (!user || !target) { setFollowing(false); return undefined; }
        let cancelled = false;
        (kind === "location"
            ? api.get(`/follow/location/${encodeURIComponent(target)}/status`)
            : api.get(`/follow/category/${encodeURIComponent(target)}/status`))
            .then(({ data }) => {
                if (cancelled) return;
                setFollowing(data?.following === true);
                if (typeof data?.followers === "number") setFollowers(data.followers);
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [user, target, base, kind]);
    if (!target) return null;
    const toggle = async () => {
        if (busy) return;
        if (!user) {
            window.location.href = loginUrlFor(window.location.pathname + window.location.search);
            return;
        }
        setBusy(true);
        try {
            const { data } = following
                ? await api.delete(base)
                : await api.post(base); // base is the literal follow path above
            setFollowing(data?.following === true);
            if (typeof data?.followers === "number") setFollowers(data.followers);
        } catch (_) { /* state stays honest, failure is shown */ toast.error(tr("تعذر تنفيذ الإجراء")); } finally { setBusy(false); }
    };
    return (
        <button type="button" onClick={toggle} disabled={busy}
            data-testid={`follow-${kind}-${target}`}
            aria-pressed={following}
            className={`flex min-h-11 shrink-0 whitespace-nowrap items-center gap-1.5 px-3 sm:px-4 py-2 rounded-full text-xs sm:text-sm font-bold border transition-all font-arabic disabled:opacity-50 ${following
                ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]"
                : "bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/15 text-[var(--text)] border-[var(--border)]"}`}>
            {following ? <BellOff className="w-4 h-4" /> : <BellRing className="w-4 h-4" />}
            {following ? tr("متابَع — إلغاء") : (label || tr("متابعة جديدها"))}
            {followers !== null && <span>({followers})</span>}
        </button>
    );
}
