import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { BellRing } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Phase 4 slice 4W-web item 1: create a price alert with a chosen
// target price — POST /price-alerts/{listing_id} {target_price}.
// Distinct from the older watch toggle (/watches, target = current
// price): here the buyer picks the price they want to be notified at.
// List + delete live in the profile price-alerts panel.

const errText = (e, fallback) => (typeof e?.response?.data?.detail === "string" ? e.response.data.detail : fallback);

export async function createPriceAlert(listingId, targetPrice) {
    const { data } = await api.post(`/price-alerts/${listingId}`, { target_price: targetPrice });
    return data;
}

/** Inline form for the listing-detail seller block. */
export default function PriceAlertButton({ listing, variant = "main", watching = false, onToggleWatch = null }) {
    const { user } = useAuth();
    const nav = useNavigate();
    const [open, setOpen] = useState(false);
    const [target, setTarget] = useState("");
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState(false);

    const submit = async (e) => {
        e.preventDefault();
        const value = Number(target);
        if (!Number.isFinite(value) || value <= 0) { toast.error(tr("أدخل سعراً مستهدفاً صحيحاً")); return; }
        setBusy(true);
        try {
            await createPriceAlert(listing.id, value);
            setDone(true); setOpen(false);
            toast.success(tr("تم إنشاء تنبيه السعر"));
        } catch (err) { toast.error(errText(err, tr("تعذر إنشاء التنبيه"))); }
        finally { setBusy(false); }
    };

    if (!open) {
        return (
            <button data-testid={`price-alert-btn-${variant}`}
                onClick={() => { if (!user) return nav("/login"); setTarget(listing.price ? String(listing.price) : ""); setOpen(true); }}
                className="w-full mb-2.5 rounded-xl py-2.5 px-4 font-bold text-xs flex items-center justify-center gap-2 font-arabic transition-all bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 text-[var(--text)]">
                <BellRing className="w-3.5 h-3.5" /> {done || watching ? tr("تنبيه السعر مفعّل") : tr("نبّهني عند انخفاض السعر")}
            </button>
        );
    }
    return (
        <form onSubmit={submit} className="mb-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 space-y-2" data-testid={`price-alert-form-${variant}`}>
            <label className="block text-xs font-arabic font-bold text-[var(--text)]">{tr("السعر المستهدف")}</label>
            <div className="flex gap-2">
                <input aria-label={tr("السعر المستهدف")} type="number" min="1" step="any" required autoFocus value={target} onChange={(e) => setTarget(e.target.value)}
                    data-testid={`price-alert-target-${variant}`}
                    className="flex-1 min-w-0 rounded-xl bg-[var(--surface)] border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                <button disabled={busy} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-3 py-2 text-xs font-arabic font-bold disabled:opacity-50" data-testid={`price-alert-submit-${variant}`}>
                    {busy ? tr("جاري التحميل...") : tr("إنشاء تنبيه")}
                </button>
                <button type="button" onClick={() => setOpen(false)} className="rounded-xl px-3 py-2 text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)]">{tr("إلغاء")}</button>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] font-arabic-body">{tr("سننبهك عندما ينخفض السعر إلى السعر المستهدف أو أقل. اتركه على السعر الحالي لتنبيه عند أي تخفيض.")}</p>
            {watching && onToggleWatch && (
                <button type="button" data-testid={`watch-price-cancel-${variant}`}
                    onClick={() => { onToggleWatch(); setOpen(false); }}
                    className="text-[11px] font-arabic font-bold text-[var(--danger)] hover:underline">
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
    const onClick = async (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!user) return nav("/login");
        const proposed = await promptDialog(tr("السعر المستهدف"), listing.price ? String(listing.price) : "");
        if (proposed == null) return;
        const value = Number(proposed);
        if (!Number.isFinite(value) || value <= 0) { toast.error(tr("أدخل سعراً مستهدفاً صحيحاً")); return; }
        try {
            await createPriceAlert(listing.id, value);
            setDone(true);
            toast.success(tr("تم إنشاء تنبيه السعر"));
        } catch (err) { toast.error(errText(err, tr("تعذر إنشاء التنبيه"))); }
    };
    return (
        <button onClick={onClick} data-testid={`price-alert-card-${listing.id}`} aria-label={tr("تنبيه سعر بسعر مستهدف")}
            className="absolute top-2 end-12 w-8 h-8 rounded-full bg-white/85 hover:bg-white flex items-center justify-center shadow-md backdrop-blur">
            <BellRing className={`w-3.5 h-3.5 ${done ? "text-amber-600" : "text-[var(--secondary)]"}`} />
        </button>
    );
}
