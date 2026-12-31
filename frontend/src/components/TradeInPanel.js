import { useState } from "react";
import { toast } from "sonner";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { currencyExponent, formatMajor } from "@/lib/currency";

// S17 trade-in, wired into car listing detail (was ReauditGaps-only).
// The declared value is the BUYER's own number: the difference is an
// estimate from declared numbers, never a platform valuation -- the
// server label says so and we show it verbatim.
export default function TradeInPanel({ listing, user, onLogin }) {
    const { tr } = useI18n();
    const [open, setOpen] = useState(false);
    const [title, setTitle] = useState("");
    const [value, setValue] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    if (!listing || listing.category !== "cars") return null;
    const currency = listing.currency_code || listing.currency
        || listing.country_code || "";
    const exp = currencyExponent(currency) ?? 2;
    const step = exp === 3 ? "0.001" : exp === 0 ? "1" : "0.01";

    const submit = async (e) => {
        e.preventDefault();
        if (!user) { if (onLogin) onLogin(); return; }
        const declared = Number(value);
        if (!title.trim() || !Number.isFinite(declared) || declared < 0) {
            toast.error(tr("أدخل سيارتك وقيمتها كما تقدّرها"));
            return;
        }
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${listing.id}/trade-in`,
                {
                    trade_in_title: title.trim().slice(0, 120),
                    trade_in_value: declared,
                    message: message.trim().slice(0, 1000),
                    country_code: listing.country_code || undefined,
                });
            setResult(data && typeof data === "object" ? data : {});
            toast.success(tr("تم إرسال طلب الاستبدال للبائع"));
        } catch (_) {
            toast.error(tr("تعذر إرسال طلب الاستبدال"));
        } finally { setBusy(false); }
    };

    const diff = result && typeof result === "object"
        ? (result.estimate || result.difference || result) : null;

    return (
        <div data-testid="trade-in-panel" className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
            <div className="flex items-center justify-between gap-3">
                <div>
                    <h2 className="font-arabic font-bold text-lg text-[var(--text)]">{tr("استبدل سيارتك")}</h2>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">
                        {tr("اعرض سيارتك الحالية كجزء من الثمن. القيمة كما تصرّح بها أنت، والتقييم النهائي عند المعاينة.")}
                    </p>
                </div>
                {!open && (
                    <button type="button" data-testid="trade-in-open" onClick={() => setOpen(true)}
                        className="shrink-0 bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-xs font-bold font-arabic">
                        {tr("طلب استبدال")}
                    </button>
                )}
            </div>
            {open && !result && (
                <form onSubmit={submit} className="mt-4 space-y-3">
                    <input data-testid="trade-in-title" value={title}
                        onChange={(e) => setTitle(e.target.value.slice(0, 120))}
                        aria-label={tr("سيارتك الحالية (الماركة والموديل والسنة)")}
                        placeholder={tr("سيارتك الحالية (الماركة والموديل والسنة)")}
                        className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                    <input data-testid="trade-in-value" value={value} type="number"
                        min="0" step={step} inputMode="decimal"
                        onChange={(e) => setValue(e.target.value)}
                        aria-label={tr("القيمة التي تقدّرها لسيارتك")}
                        placeholder={tr("القيمة التي تقدّرها لسيارتك")}
                        className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                    <textarea data-testid="trade-in-message" value={message} rows={2}
                        onChange={(e) => setMessage(e.target.value.slice(0, 1000))}
                        aria-label={tr("رسالة اختيارية للبائع")}
                        placeholder={tr("رسالة اختيارية للبائع")}
                        className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                    <button type="submit" data-testid="trade-in-submit" disabled={busy}
                        className="w-full bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 font-arabic font-bold text-sm disabled:opacity-50">
                        {busy ? tr("جارٍ الإرسال...") : tr("إرسال طلب الاستبدال")}
                    </button>
                </form>
            )}
            {result && (
                <div data-testid="trade-in-result" className="mt-4 rounded-2xl bg-[var(--surface-elevated)] p-4 text-sm font-arabic-body text-[var(--text)] space-y-1">
                    {diff && typeof diff.estimated_difference === "number" && (
                        <p>{tr("الفرق التقديري")}: <b>{formatMajor(diff.estimated_difference, currency)}</b></p>
                    )}
                    {diff && typeof diff.label === "string" && (
                        <p className="text-xs text-[var(--text-muted)]">{diff.label}</p>
                    )}
                    <p className="text-xs text-[var(--text-muted)]">{tr("سيتواصل معك البائع إن قبل العرض مبدئياً.")}</p>
                </div>
            )}
        </div>
    );
}
