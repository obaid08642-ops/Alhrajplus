import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { BellOff, Eye, EyeOff } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";

// Slice A (competitor gap): not-interested/hide listing +
// notification mutes per listing/seller/saved search.
// Backend: /hidden-listings + /notification-mutes (auth +
// country isolation; hidden listings leave only this user's
// search/discovery/recommended feeds in this market).

const errText = (e, fallback) =>
    (typeof e?.response?.data?.detail === "string"
        ? e.response.data.detail : fallback);

const detailBtnCls = (active) =>
    `w-full mb-2.5 rounded-xl py-2.5 px-4 font-bold text-xs flex items-center justify-center gap-2 font-arabic transition-all disabled:opacity-50 ${active
        ? "bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200 border border-amber-300/50"
        : "bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 text-[var(--text)]"}`;

/**
 * Hide ("not interested") toggle.
 * variant="card": compact eye-off over the cover; hiding calls
 * onHidden so the card removes itself, toast offers undo.
 * variant="detail": full-width toggle that first reads the
 * current hidden state (direct links still open when hidden).
 */
export function HideListingButton({ listing, variant = "detail", onHidden, onUnhidden }) {
    const { user } = useAuth();
    const nav = useNavigate();
    const [hidden, setHidden] = useState(false);
    const [busy, setBusy] = useState(false);
    const isOwner = user && listing?.user_id === user.id;

    useEffect(() => {
        let cancelled = false;
        if (variant !== "detail" || !user || !listing?.id || isOwner) {
            return undefined;
        }
        api.get(`/hidden-listings/${listing.id}/check`).then(({ data }) => {
            if (!cancelled) setHidden(!!data?.hidden);
        }).catch(() => { if (!cancelled) setHidden(false); });
        return () => { cancelled = true; };
    }, [variant, user, listing?.id, isOwner]);

    if (!listing?.id || isOwner) return null;
    if (variant === "card" && !user) return null;

    const unhide = async () => {
        await api.delete(`/hidden-listings/${listing.id}`);
        setHidden(false);
        onUnhidden?.();
    };

    const toggle = async (e) => {
        e?.preventDefault(); e?.stopPropagation();
        if (!user) return nav("/login");
        if (busy) return;
        setBusy(true);
        try {
            if (hidden) {
                await unhide();
                toast.success(tr("إظهار الإعلان"));
            } else {
                await api.post(`/hidden-listings/${listing.id}`);
                setHidden(true);
                onHidden?.();
                toast.success(tr("تم إخفاء الإعلان"), {
                    description: tr("لن يظهر هذا الإعلان في نتائجك بعد الآن"),
                    action: {
                        label: tr("تراجع"),
                        onClick: () => { unhide().catch(() => {}); },
                    },
                });
            }
        } catch (err) {
            toast.error(errText(err, tr("تعذر تنفيذ الإجراء")));
        } finally { setBusy(false); }
    };

    if (variant === "card") {
        return (
            <button onClick={toggle} disabled={busy}
                data-testid={`hide-btn-${listing.id}`}
                aria-label={tr("غير مهتم")} title={tr("غير مهتم")}
                className="absolute top-11 end-2 w-8 h-8 rounded-full bg-white/85 hover:bg-white flex items-center justify-center shadow-md backdrop-blur disabled:opacity-50">
                <EyeOff className="w-3.5 h-3.5 text-[var(--secondary)]" />
            </button>
        );
    }
    return (
        <button onClick={toggle} disabled={busy}
            data-testid={`hide-listing-btn-${variant}`}
            aria-pressed={hidden} className={detailBtnCls(hidden)}>
            {hidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            {hidden ? tr("إظهار الإعلان") : tr("غير مهتم")}
        </button>
    );
}

/**
 * Notification mute toggle for one listing / seller / saved
 * search. Pass initialMuted when the parent already fetched
 * /notification-mutes (saved-search list) to avoid N requests.
 */
export function MuteButton({ scope, targetId, label, unlabel, variant = "detail", initialMuted }) {
    const { user } = useAuth();
    const nav = useNavigate();
    const [muted, setMuted] = useState(!!initialMuted);
    const [busy, setBusy] = useState(false);

    useEffect(() => { setMuted(!!initialMuted); }, [initialMuted]);
    useEffect(() => {
        let cancelled = false;
        if (initialMuted !== undefined || !user || !targetId) {
            return undefined;
        }
        api.get(`/notification-mutes/${scope}/${targetId}`).then(({ data }) => {
            if (!cancelled) setMuted(!!data?.muted);
        }).catch(() => { if (!cancelled) setMuted(false); });
        return () => { cancelled = true; };
    }, [initialMuted, user, scope, targetId]);

    if (!targetId) return null;

    const toggle = async (e) => {
        e?.preventDefault(); e?.stopPropagation();
        if (!user) return nav("/login");
        if (busy) return;
        setBusy(true);
        try {
            if (muted) {
                await api.delete(`/notification-mutes/${scope}/${targetId}`);
                setMuted(false);
                toast.success(tr("تم إلغاء كتم الإشعارات"));
            } else {
                await api.post("/notification-mutes", { scope, target_id: targetId });
                setMuted(true);
                toast.success(tr("تم كتم الإشعارات"));
            }
        } catch (err) {
            toast.error(errText(err, tr("تعذر تنفيذ الإجراء")));
        } finally { setBusy(false); }
    };

    if (variant === "inline") {
        return (
            <button onClick={toggle} disabled={busy}
                data-testid={`mute-${scope}-${targetId}`}
                aria-pressed={muted}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold disabled:opacity-50 ${muted ? "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200" : "bg-[var(--primary)]/10 text-[var(--primary)]"}`}>
                <BellOff className="w-3.5 h-3.5" />{muted ? unlabel : label}
            </button>
        );
    }
    return (
        <button onClick={toggle} disabled={busy}
            data-testid={`mute-${scope}-btn-${variant}`}
            aria-pressed={muted} className={detailBtnCls(muted)}>
            <BellOff className="w-3.5 h-3.5" /> {muted ? unlabel : label}
        </button>
    );
}
