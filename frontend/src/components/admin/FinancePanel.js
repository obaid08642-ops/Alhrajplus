import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { DollarSign } from "lucide-react";

export default function FinancePanel() {
    const [finance, setFinance] = useState(null);
    useEffect(() => {
        api.get("/admin/finance/summary").then(({ data }) => setFinance(data)).catch(() => setFinance({}));
    }, []);
    return (
        <div className="space-y-4">
            <div className="bg-gradient-to-br from-emerald-50 to-amber-50 dark:from-emerald-900/20 dark:to-amber-900/20 rounded-2xl p-5 border border-[var(--border)]">
                <h3 className="font-arabic font-black text-lg text-[var(--text)] mb-3 flex items-center gap-2"><DollarSign className="w-5 h-5 text-emerald-600" /> {tr("ملخص المالية")}</h3>
                {finance === null ? <div className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div> : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <FinanceCard label={tr("إجمالي العمولات")} value={finance.total_commission || 0} suffix="ر.س" />
                        <FinanceCard label={tr("معاملات هذا الشهر")} value={finance.this_month_count || 0} />
                        <FinanceCard label={tr("محافظ المستخدمين")} value={finance.total_wallets || 0} suffix="ر.س" />
                        <FinanceCard label={tr("سحوبات معلقة")} value={finance.pending_withdrawals || 0} />
                    </div>
                )}
            </div>
            <div className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)]">
                <h4 className="font-arabic font-bold text-base text-[var(--text)] mb-3">{tr("أعلى البائعين")}</h4>
                <div className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("ستظهر هنا عند تفعيل المعاملات والبائعين الموثقين.")}</div>
            </div>
            <div className="bg-amber-50 dark:bg-amber-900/20 rounded-2xl p-4 border border-amber-300/40 text-sm font-arabic-body text-amber-900 dark:text-amber-200">
                {tr("ℹ️ نظام العمولات والمحافظ سيُفعّل بعد ربط بوابة الدفع (Stripe). حالياً جميع المعاملات بين البائع والمشتري مباشرة وبدون رسوم.")}
            </div>
        </div>
    );
}

function FinanceCard({ label, value, suffix }) {
    return (
        <div className="bg-[var(--surface)] rounded-xl p-3 border border-[var(--border)]">
            <div className="text-xs font-arabic-body text-[var(--text-muted)]">{label}</div>
            <div className="font-latin font-black text-xl text-[var(--text)] mt-1">{Number(value).toLocaleString()} {suffix && <span className="text-xs text-[var(--text-muted)]">{suffix}</span>}</div>
        </div>
    );
}

