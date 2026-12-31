import { useEffect, useState } from "react";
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
    const [brand, setBrand] = useState("");
    const [model, setModel] = useState("");
    const [year, setYear] = useState("");
    const [brands, setBrands] = useState([]);
    const [models, setModels] = useState([]);
    const cleanCatalog = (data) => {
        const rows = Array.isArray(data?.entries) ? data.entries : [];
        const seen = new Set(); const out = [];
        for (const r of rows.slice(0, 500)) {
            const key = typeof r?.key === "string" ? r.key.slice(0, 100) : "";
            const label = typeof r?.label === "string" ? r.label.slice(0, 100) : key;
            if (!key || seen.has(key)) continue;
            seen.add(key); out.push({ key, label });
        }
        return out;
    };
    useEffect(() => {
        if (!open) return undefined;
        let cancelled = false;
        api.get("/meta/catalog/cars")
            .then(({ data }) => { if (!cancelled) setBrands(cleanCatalog(data)); })
            .catch(() => { if (!cancelled) setBrands([]); });
        return () => { cancelled = true; };
    }, [open]);
    useEffect(() => {
        if (!brand) { setModels([]); return undefined; }
        let cancelled = false;
        api.get("/meta/catalog/cars", { params: { brand } })
            .then(({ data }) => { if (!cancelled) setModels(cleanCatalog(data)); })
            .catch(() => { if (!cancelled) setModels([]); });
        return () => { cancelled = true; };
    }, [brand]);
    const years = Array.from({ length: new Date().getFullYear() + 1 - 1980 + 1 },
        (_, i) => String(new Date().getFullYear() + 1 - i));
    const title = [brands.find((b) => b.key === brand)?.label || brand,
        models.find((m) => m.key === model)?.label || model, year]
        .filter(Boolean).join(" ");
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
                        className="shrink-0 min-h-12 bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-sm font-bold font-arabic">
                        {tr("طلب استبدال")}
                    </button>
                )}
            </div>
            {open && !result && (
                <form onSubmit={submit} className="mt-4 space-y-3">
                    <div className="grid grid-cols-3 gap-2">
                        <select data-testid="trade-in-brand" value={brand}
                            onChange={(e) => { setBrand(e.target.value); setModel(""); }}
                            aria-label={tr("الماركة")}
                            className="w-full min-h-12 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body">
                            <option value="">{tr("الماركة")}</option>
                            {brands.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                        </select>
                        <select data-testid="trade-in-model" value={model} disabled={!brand}
                            onChange={(e) => setModel(e.target.value)}
                            aria-label={tr("الموديل")}
                            className="w-full min-h-12 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body disabled:opacity-50">
                            <option value="">{tr("الموديل")}</option>
                            {models.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                        </select>
                        <select data-testid="trade-in-year" value={year}
                            onChange={(e) => setYear(e.target.value)}
                            aria-label={tr("سنة الصنع")}
                            className="w-full min-h-12 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body">
                            <option value="">{tr("سنة الصنع")}</option>
                            {years.map((y) => <option key={y} value={y}>{y}</option>)}
                        </select>
                    </div>
                    <input data-testid="trade-in-value" value={value} type="number"
                        min="0" step={step} inputMode="decimal"
                        onChange={(e) => setValue(e.target.value)}
                        aria-label={tr("القيمة التي تقدّرها لسيارتك")}
                        placeholder={tr("القيمة التي تقدّرها لسيارتك")}
                        className="w-full min-h-12 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                    <textarea data-testid="trade-in-message" value={message} rows={2}
                        onChange={(e) => setMessage(e.target.value.slice(0, 1000))}
                        aria-label={tr("رسالة اختيارية للبائع")}
                        placeholder={tr("رسالة اختيارية للبائع")}
                        className="w-full min-h-12 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                    <button type="submit" data-testid="trade-in-submit" disabled={busy || !brand || !model || !value}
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
