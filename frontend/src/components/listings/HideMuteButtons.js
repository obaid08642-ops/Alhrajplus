import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Icon } from "../../components/ui";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
import { toast } from "sonner";

// Slice A (competitor gap): not-interested/hide listing +
// notification mutes per listing/seller/saved search.
// Backend: /hidden-listings + /notification-mutes (auth +
// country isolation; hidden listings leave only this user's
// search/discovery/recommended feeds in this market).

const cleanText = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max) : "");
const errText = (e, fallback) => cleanText(e?.response?.data?.detail, 200) || fallback;
const safeId = (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? String(v) : "";
    const s = cleanText(v, 128);
    return s && !/[\s/?#\\]/.test(s) ? s : "";
};
const safeScope = (v) => (/^[a-z][a-z0-9_]{0,31}$/.test(typeof v === "string" ? v : "") ? v : "");

const detailBtnCls = (active) =>
    `w-full min-h-[48px] mb-2.5 rounded-xl py-2.5 px-4 font-bold text-xs flex items-center justify-center gap-2 font-arabic transition-all disabled:opacity-50 ${active
        ? "bg-[var(--warning)]/10 text-[var(--warning)] border border-[var(--warning)]/50"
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
    const listingId = safeId(listing?.id);
    const isOwner = !!(user && listing?.user_id != null && user.id != null && String(listing.user_id) === String(user.id));

    useEffect(() => {
        let cancelled = false;
        if (variant !== "detail" || !user || !listingId || isOwner) {
            return undefined;
        }
        api.get(`/hidden-listings/${encodeURIComponent(listingId)}/check`).then(({ data }) => {
            if (!cancelled) setHidden(data?.hidden === true);
        }).catch(() => { if (!cancelled) setHidden(false); });
        return () => { cancelled = true; };
    }, [variant, user, listingId, isOwner]);

    if (!listingId || isOwner) return null;
    if (variant === "card" && !user) return null;

    const unhide = async () => {
        await api.delete(`/hidden-listings/${encodeURIComponent(listingId)}`);
        setHidden(false);
        if (typeof onUnhidden === "function") onUnhidden();
    };

    const toggle = async (e) => {
        e?.preventDefault(); e?.stopPropagation();
        if (!user) return nav(loginUrlFor(`/listing/${listingId}`));
        if (busy) return;
        setBusy(true);
        try {
            if (hidden) {
                await unhide();
                toast.success(tr("إظهار الإعلان"));
            } else {
                const { data } = await api.post(`/hidden-listings/${encodeURIComponent(listingId)}/toggle`);
                setHidden(data?.hidden !== false);
                if (typeof onHidden === "function") onHidden();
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
            <button type="button" onClick={toggle} disabled={busy}
                data-testid={`hide-btn-${listingId}`}
                aria-label={tr("غير مهتم")} title={tr("غير مهتم")}
                className="absolute z-[2] top-16 end-2 w-12 h-12 rounded-full bg-[var(--surface)]/85 hover:bg-[var(--surface)] flex items-center justify-center shadow-md backdrop-blur disabled:opacity-50">
                <Icon name="eyeOff" aria-hidden="true" className="w-4 h-4 text-[var(--secondary)]" />
            </button>
        );
    }
    return (
        <button type="button" onClick={toggle} disabled={busy}
            data-testid={`hide-listing-btn-${variant === "card" ? "card" : "detail"}`}
            aria-pressed={hidden} className={detailBtnCls(hidden)}>
            {hidden ? <Icon name="eye" aria-hidden="true" className="w-3.5 h-3.5" /> : <Icon name="eyeOff" aria-hidden="true" className="w-3.5 h-3.5" />}
            {hidden ? tr("إظهار الإعلان") : tr("غير مهتم")}
        </button>
    );
}

/**
 * Notification mute toggle for one listing / seller / saved
 * search. Pass initialMuted when the parent already fetched
 * /notification-mutes (saved-search list) to avoid N requests.
 */
export function MuteButton({ scope: rawScope, targetId: rawTargetId, label, unlabel, variant = "detail", initialMuted }) {
    const scope = safeScope(rawScope);
    const targetId = safeId(rawTargetId);
    const safeLabel = cleanText(label, 120);
    const safeUnlabel = cleanText(unlabel, 120);
    const { user } = useAuth();
    const nav = useNavigate();
    const [muted, setMuted] = useState(initialMuted === true);
    const [busy, setBusy] = useState(false);

    useEffect(() => { setMuted(initialMuted === true); }, [initialMuted]);
    useEffect(() => {
        let cancelled = false;
        if (initialMuted !== undefined || !user || !targetId || !scope) {
            return undefined;
        }
        api.get(`/notification-mutes/${encodeURIComponent(scope)}/${encodeURIComponent(targetId)}`).then(({ data }) => {
            if (!cancelled) setMuted(data?.muted === true);
        }).catch(() => { if (!cancelled) setMuted(false); });
        return () => { cancelled = true; };
    }, [initialMuted, user, scope, targetId]);

    if (!targetId || !scope) return null;

    const toggle = async (e) => {
        e?.preventDefault(); e?.stopPropagation();
        if (!user) return nav(loginUrlFor(scope === "listing" && targetId ? `/listing/${targetId}` : "/"));
        if (busy) return;
        setBusy(true);
        try {
            if (muted) {
                await api.delete(`/notification-mutes/${encodeURIComponent(scope)}/${encodeURIComponent(targetId)}`);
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
            <button type="button" onClick={toggle} disabled={busy}
                data-testid={`mute-${scope}-${targetId}`}
                aria-pressed={muted} aria-label={muted ? safeUnlabel : safeLabel}
                className={`inline-flex min-h-[48px] items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold disabled:opacity-50 ${muted ? "bg-[var(--warning)]/10 text-[var(--warning)] " : "bg-[var(--primary)]/10 text-[var(--primary-text)]"}`}>
                <Icon name="bellOff" aria-hidden="true" className="w-3.5 h-3.5" />{muted ? safeUnlabel : safeLabel}
            </button>
        );
    }
    return (
        <button type="button" onClick={toggle} disabled={busy}
            data-testid={`mute-${scope}-btn-${variant === "inline" ? "inline" : "detail"}`}
            aria-pressed={muted} aria-label={muted ? safeUnlabel : safeLabel} className={detailBtnCls(muted)}>
            <Icon name="bellOff" aria-hidden="true" className="w-3.5 h-3.5" /> {muted ? safeUnlabel : safeLabel}
        </button>
    );
}
