import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { BellRing } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
import { toast } from "sonner";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import useFocusOnMount from "@/hooks/useFocusOnMount";

// Phase 4 slice 4W-web item 1: create a price alert with a chosen
// target price — POST /price-alerts/{listing_id} {target_price}.
// Distinct from the older watch toggle (/watches, target = current
// price): here the buyer picks the price they want to be notified at.
// List + delete live in the profile price-alerts panel.

const cleanText = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max) : "");
const errText = (e, fallback) => cleanText(e?.response?.data?.detail, 200) || fallback;
const safeId = (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? String(v) : "";
    const s = cleanText(v, 128);
    return s && !/[\s/?#\\]/.test(s) ? s : "";
};
const safePrice = (v) => {
    const n = typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 && n <= 999999999999 ? n : null;
};
const safeVariant = (v) => (/^[a-z0-9_-]{1,32}$/i.test(typeof v === "string" ? v : "") ? v : "main");

export async function createPriceAlert(listingId, targetPrice) {
    const id = safeId(listingId);
    const price = safePrice(targetPrice);
    if (!id || price === null) throw new Error("invalid price alert");
    const { data } = await api.post(`/price-alerts/${encodeURIComponent(id)}`, { target_price: price });
    // Never claim success for an alert the server did not store.
    if (!data || data.stored !== true) throw new Error(tr("تعذر إنشاء التنبيه"));
    return data;
}

/** Inline form for the listing-detail seller block. */
export default function PriceAlertButton({ listing, variant: rawVariant = "main", watching = false, onToggleWatch = null }) {
    const variant = safeVariant(rawVariant);
    const listingId = safeId(listing?.id);
    const currentPrice = safePrice(listing?.price);
    const { user } = useAuth();
    const nav = useNavigate();
    const [open, setOpen] = useState(false);
    const [target, setTarget] = useState("");
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState(false);
    const targetRef = useFocusOnMount(open);

    const submit = async (e) => {
        e.preventDefault();
        const value = safePrice(target);
        if (value === null || busy) { if (value === null) toast.error(tr("أدخل سعراً مستهدفاً صحيحاً")); return; }
        setBusy(true);
        try {
            await createPriceAlert(listingId, value);
            setDone(true); setOpen(false);
            toast.success(tr("تم إنشاء تنبيه السعر"));
        } catch (err) { toast.error(errText(err, tr("تعذر إنشاء التنبيه"))); }
        finally { setBusy(false); }
    };

    if (!open) {
        return (
            <button type="button" disabled={!listingId} data-testid={`price-alert-btn-${variant}`}
                onClick={() => { if (!user) return nav(loginUrlFor(listingId ? `/listing/${listingId}` : "/")); setTarget(currentPrice !== null ? String(currentPrice) : ""); setOpen(true); }}
                className="w-full min-h-[48px] mb-2.5 rounded-xl py-2.5 px-4 font-bold text-xs disabled:opacity-50 flex items-center justify-center gap-2 font-arabic transition-all bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 text-[var(--text)]">
                <BellRing aria-hidden="true" className="w-4 h-4" /> {done || watching === true ? tr("تنبيه السعر مفعّل") : tr("نبّهني عند انخفاض السعر")}
            </button>
        );
    }
    return (
        <form onSubmit={submit} className="mb-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 space-y-2" data-testid={`price-alert-form-${variant}`}>
            <label htmlFor={`price-alert-target-${variant}`} className="block text-xs font-arabic font-bold text-[var(--text)]">{tr("السعر المستهدف")}</label>
            <div className="flex gap-2">
                <input id={`price-alert-target-${variant}`} aria-label={tr("السعر المستهدف")} type="number" inputMode="decimal" min="0.01" max="999999999999" step="any" required ref={targetRef} value={target} onChange={(e) => setTarget(e.target.value)}
                    data-testid={`price-alert-target-${variant}`}
                    className="flex-1 min-w-0 min-h-[48px] rounded-xl bg-[var(--surface)] border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                <button type="submit" disabled={busy} className="min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-3 py-2 text-xs font-arabic font-bold disabled:opacity-50" data-testid={`price-alert-submit-${variant}`}>
                    {busy ? tr("جاري التحميل...") : tr("إنشاء تنبيه")}
                </button>
                <button type="button" onClick={() => setOpen(false)} className="min-h-[48px] rounded-xl px-3 py-2 text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)]">{tr("إلغاء")}</button>
            </div>
            <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("سننبهك عندما ينخفض السعر إلى السعر المستهدف أو أقل. اتركه على السعر الحالي لتنبيه عند أي تخفيض.")}</p>
            {watching === true && typeof onToggleWatch === "function" && (
                <button type="button" data-testid={`watch-price-cancel-${variant}`}
                    onClick={() => { onToggleWatch(); setOpen(false); }}
                    className="inline-flex min-h-[48px] items-center text-xs font-arabic font-bold text-[var(--danger)] hover:underline">
                    {tr("إلغاء تنبيه السعر")}
                </button>
            )}
        </form>
    );
}

/** Compact bell for search-result cards (prompt pattern, like offers). */
export function PriceAlertCardButton({ listing }) {
    const { user } = useAuth();
    const nav = useNavigate();
    const [done, setDone] = useState(false);
    const [busy, setBusy] = useState(false);
    const listingId = safeId(listing?.id);
    const currentPrice = safePrice(listing?.price);
    const onClick = async (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!user) return nav(loginUrlFor(listingId ? `/listing/${listingId}` : "/"));
        if (busy || !listingId) return;
        const proposed = await promptDialog(tr("السعر المستهدف"), currentPrice !== null ? String(currentPrice) : "");
        if (proposed == null) return;
        const value = safePrice(proposed);
        if (value === null) { toast.error(tr("أدخل سعراً مستهدفاً صحيحاً")); return; }
        setBusy(true);
        try {
            await createPriceAlert(listingId, value);
            setDone(true);
            toast.success(tr("تم إنشاء تنبيه السعر"));
        } catch (err) { toast.error(errText(err, tr("تعذر إنشاء التنبيه"))); }
        finally { setBusy(false); }
    };
    if (!listingId) return null;
    return (
        <button type="button" disabled={busy} onClick={onClick} data-testid={`price-alert-card-${listingId}`} aria-label={tr("تنبيه سعر بسعر مستهدف")}
            className="absolute z-[2] top-16 end-16 w-12 h-12 rounded-full bg-[var(--surface)]/85 hover:bg-[var(--surface)] flex items-center justify-center shadow-md backdrop-blur disabled:opacity-50">
            <BellRing aria-hidden="true" className={`w-4 h-4 ${done ? "text-[var(--warning)]" : "text-[var(--secondary)]"}`} />
        </button>
    );
}
