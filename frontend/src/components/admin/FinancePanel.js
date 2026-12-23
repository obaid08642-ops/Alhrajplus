import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { DollarSign } from "lucide-react";

// The summary payload is server-controlled: an object/array total_listings
// rendered "NaN", a huge number (1e308) rendered an unbounded digit string,
// and a negative/fractional count rendered raw. Counts are now finite
// integers in [0, 999999999]; anything else reads as 0. Label/suffix are
// string-only so an object prop can never crash React.
const cleanText = (v, max) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim().slice(0, max)
    : "");
const safeCount = (v) => {
    const n = typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN;
    return Number.isFinite(n) && n >= 0 && n <= 999999999 ? Math.floor(n) : 0;
};

export default function FinancePanel() {
    const [finance, setFinance] = useState(null);
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const r = await api.get("/admin/finance/summary");
                const data = r && typeof r === "object" ? r.data : null;
                if (!cancelled) setFinance(data && typeof data === "object" && !Array.isArray(data) ? data : {});
            } catch (_) {
                if (!cancelled) setFinance({});
            }
        })();
        return () => { cancelled = true; };
    }, []);
    return (
        <div className="space-y-4">
            <div className="bg-gradient-to-br from-emerald-50 to-amber-50 dark:from-emerald-900/20 dark:to-amber-900/20 rounded-2xl p-5 border border-[var(--border)]">
                <h3 className="font-arabic font-black text-lg text-[var(--text)] mb-3 flex items-center gap-2"><DollarSign aria-hidden="true" className="w-5 h-5 text-emerald-600" /> {tr("ملخص المالية")}</h3>
                {finance === null ? <div className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div> : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        {/* Points-only platform: no commissions, cash
                            wallets or withdrawals exist to report. */}
                        <FinanceCard label={tr("إجمالي الإعلانات")} value={finance.total_listings} />
                    </div>
                )}
            </div>
            <div className="bg-amber-50 dark:bg-amber-900/20 rounded-2xl p-4 border border-amber-300/40 text-sm font-arabic-body text-amber-900 dark:text-amber-200">
                {tr("ℹ️ المنصة لا تحتفظ بأموال الصفقات ولا تحجزها؛ جميع المعاملات والدفع بين البائع والمشتري مباشرة وبدون رسوم منصة.")} {tr("Coins تُكسب فقط ولا تُشترى — النشر والتجديد مجانيان دائماً.")}
            </div>
        </div>
    );
}

function FinanceCard({ label, value, suffix }) {
    const safeSuffix = cleanText(suffix, 32);
    return (
        <div className="bg-[var(--surface)] rounded-xl p-3 border border-[var(--border)]">
            <div className="text-xs font-arabic-body text-[var(--text-muted)]">{cleanText(label, 120)}</div>
            <div className="font-latin font-black text-xl text-[var(--text)] mt-1">{safeCount(value).toLocaleString()} {safeSuffix && <span className="text-xs text-[var(--text-muted)]">{safeSuffix}</span>}</div>
        </div>
    );
}
