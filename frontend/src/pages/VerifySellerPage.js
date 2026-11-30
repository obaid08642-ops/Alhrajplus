import { useState } from "react";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { ShieldCheck, ShieldAlert, Search } from "lucide-react";

/**
 * Verify-a-seller by phone (batch 5): a buyer about to meet a stranger can
 * check whether the phone number belongs to a registered, phone-verified
 * account. The backend answer is deliberately coarse (status, member
 * year, active listings) — no identities are exposed.
 */
export default function VerifySellerPage() {
    const { t } = useI18n();
    const { country } = useCountry();
    const [phone, setPhone] = useState("");
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState("");

    const check = async (e) => {
        e.preventDefault();
        setBusy(true); setError(""); setResult(null);
        try {
            const { data } = await api.get("/verify/phone", { params: { phone, country_code: country } });
            setResult(data);
        } catch (err) {
            setError(err?.response?.data?.detail || t("تعذر تحميل البيانات"));
        } finally { setBusy(false); }
    };

    return (
        <main className="max-w-2xl mx-auto px-3 sm:px-6 py-6 pb-28">
            <div className="flex items-center gap-3 mb-2">
                <div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center">
                    <ShieldCheck className="w-5 h-5" />
                </div>
                <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)]">{t("التحقق من البائع")}</h1>
            </div>
            <p className="text-sm text-[var(--text-muted)] font-arabic-body mb-5">{t("أدخل رقم جوال البائع للتحقق من حسابه قبل التعامل معه")}</p>

            <form onSubmit={check} className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4 sm:p-6 space-y-3">
                <input
                    required dir="ltr" inputMode="tel" value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+9665xxxxxxxx"
                    className="field text-left"
                />
                <button disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 font-arabic font-bold disabled:opacity-50">
                    <Search className="w-4 h-4" />{busy ? t("loading") : t("تحقق الآن")}
                </button>
            </form>

            {error && <div className="mt-4 p-3 rounded-xl bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-sm font-arabic-body">{error}</div>}

            {result && (result.found ? (
                <div data-testid="verify-result-found" className="mt-5 rounded-3xl border border-emerald-500/40 bg-emerald-500/10 p-5">
                    <div className="flex items-center gap-2 font-arabic font-black text-[var(--text)]">
                        <ShieldCheck className="w-5 h-5 text-emerald-600" />
                        {result.phone_verified ? t("حساب مسجل وموثّق") : t("حساب مسجل — الجوال غير موثّق")}
                    </div>
                    <div className="mt-3 text-sm text-[var(--text-muted)] font-arabic-body flex flex-wrap gap-x-4 gap-y-1">
                        {result.member_since && <span>{t("عضو منذ")} {result.member_since}</span>}
                        <span>{result.active_listings} {t("إعلانات نشطة حاليًا")}</span>
                        {result.country_code && <span>{result.country_code}</span>}
                    </div>
                </div>
            ) : (
                <div data-testid="verify-result-missing" className="mt-5 rounded-3xl border border-amber-500/40 bg-amber-500/10 p-5">
                    <div className="flex items-center gap-2 font-arabic font-black text-[var(--text)]">
                        <ShieldAlert className="w-5 h-5 text-amber-600" />
                        {t("لا يوجد حساب مسجل بهذا الرقم")}
                    </div>
                    <p className="mt-2 text-sm text-[var(--text-muted)] font-arabic-body">{t("disclaimer_text")}</p>
                </div>
            ))}
        </main>
    );
}
