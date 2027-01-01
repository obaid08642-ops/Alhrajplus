import { useEffect, useRef, useState } from "react";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { COUNTRIES, useCountry } from "@/contexts/CountryContext";
import { Icon } from "../components/ui";

/**
 * Verify-a-seller by phone (batch 5): a buyer about to meet a stranger can
 * check whether the phone number belongs to a registered, phone-verified
 * account. The backend answer is deliberately coarse (status, member
 * year, active listings) — no identities are exposed.
 */

const UNSAFE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]|[\u{d800}-\u{dbff}](?![\u{dc00}-\u{dfff}])|(?<![\u{d800}-\u{dbff}])[\u{dc00}-\u{dfff}]|[\u{e0000}-\u{e007f}]/gu;
const cleanText = (v, max = 500) => {
    const s = typeof v === "string" ? v : (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
    return s.replace(UNSAFE_TEXT, "").slice(0, max).replace(UNSAFE_TEXT, "").trim();
};
const getField = (o, k) => { try { return o && typeof o === "object" ? o[k] : undefined; } catch (_) { return undefined; } };
const isRecord = (v) => { try { return Boolean(v) && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } };
const safeDetail = (e, fallback) => cleanText(getField(getField(getField(e, "response"), "data"), "detail"), 500) || fallback;

const cleanPhone = (v) => {
    if (typeof v !== "string") return "";
    const phone = v.trim();
    if (phone.length < 5 || phone.length > 32 || /[^\d+\s().-]/.test(phone)) return "";
    const digits = phone.replace(/\D/g, "");
    return digits.length >= 5 && digits.length <= 15 ? phone : "";
};
const safeCountry = (v) => { const c = cleanText(v, 16); return /^[A-Za-z]{2,3}$/.test(c) ? c : undefined; };
const sanitizeResult = (data) => {
    if (!isRecord(data)) return null;
    return {
        found: getField(data, "found") === true,
        phone_verified: getField(data, "phone_verified") === true,
        member_since: cleanText(getField(data, "member_since"), 32),
        country_code: cleanText(getField(data, "country_code"), 16),
    };
};

export default function VerifySellerPage() {
    const { t } = useI18n();
    const { country } = useCountry();
    const [phone, setPhone] = useState("");
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState("");
    const busyRef = useRef(false);
    const seqRef = useRef(0);
    const current = COUNTRIES.find((c) => c.code === safeCountry(country));
    // A verdict belongs to the exact number+country checked: editing
    // the number or switching browsing country must not leave the old
    // result attached to the new input.
    useEffect(() => { seqRef.current += 1; busyRef.current = false; setBusy(false); setResult(null); setError(""); },
        [phone, country]);

    const check = async (e) => {
        try { e?.preventDefault?.(); } catch (_) {}
        const fallback = t("تعذر تحميل البيانات");
        if (busyRef.current) return;
        const clean = cleanPhone(phone);
        if (!clean) { setResult(null); setError(t("أدخل رقم جوال صحيحًا")); return; }
        busyRef.current = true;
        const seq = ++seqRef.current;
        setBusy(true); setError(""); setResult(null);
        try {
            const res = await api.get("/verify/phone", { params: { phone: clean, country_code: safeCountry(country) } });
            if (seq !== seqRef.current) return;
            const result = sanitizeResult(getField(res, "data"));
            if (!result) setError(fallback); else setResult(result);
        } catch (err) {
            if (seq === seqRef.current) setError(safeDetail(err, fallback));
        } finally { if (seq === seqRef.current) { busyRef.current = false; setBusy(false); } }
    };

    return (
        <main className="max-w-2xl mx-auto px-3 sm:px-6 py-6 pb-28">
            <div className="flex items-center gap-3 mb-2">
                <div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary-text)] flex items-center justify-center">
                    <Icon name="shield" className="w-5 h-5" />
                </div>
                <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)]">{t("التحقق من البائع")}</h1>
            </div>
            <p className="text-sm text-[var(--text-muted)] font-arabic-body mb-5">{t("أدخل رقم جوال البائع للتحقق من حسابه قبل التعامل معه")}</p>

            <form onSubmit={check} className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4 sm:p-6 space-y-3">
                <input
                    aria-label={t("رقم الجوال")} required dir="ltr" type="tel" inputMode="tel" value={phone}
                    maxLength={32} autoComplete="tel" onChange={(e) => setPhone(typeof e?.target?.value === "string" ? e.target.value.slice(0, 32) : "")}
                    placeholder={current ? `${current.dial}xxxxxxxxx` : "+xxxxxxxxxxxx"}
                    className="field text-left"
                />
                <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 font-arabic font-bold disabled:opacity-50">
                    <Icon name="search" className="w-4 h-4" />{busy ? t("loading") : t("تحقق الآن")}
                </button>
            </form>

            {error && <div className="mt-4 p-3 rounded-xl bg-[var(--danger-bg)] text-[var(--danger)] text-sm font-arabic-body">{error}</div>}

            {result && (result.found ? (
                <div data-testid="verify-result-found" className="mt-5 rounded-3xl border border-[var(--success)]/40 bg-[var(--success)]/10 p-5">
                    <div className="flex items-center gap-2 font-arabic font-black text-[var(--text)]">
                        <Icon name="shield" className="w-5 h-5 text-[var(--success)]" />
                        {result.phone_verified ? t("حساب مسجل وموثّق") : t("حساب مسجل — الجوال غير موثّق")}
                    </div>
                    <div className="mt-3 text-sm text-[var(--text-muted)] font-arabic-body flex flex-wrap gap-x-4 gap-y-1">
                        {result.member_since && <span>{t("عضو منذ")} {result.member_since}</span>}
                        {result.country_code && <span>{COUNTRIES.find((c) => c.code === result.country_code)?.name_ar || result.country_code}</span>}
                    </div>
                </div>
            ) : (
                <div data-testid="verify-result-missing" className="mt-5 rounded-3xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 p-5">
                    <div className="flex items-center gap-2 font-arabic font-black text-[var(--text)]">
                        <Icon name="shieldAlert" className="w-5 h-5 text-[var(--warning)]" />
                        {t("لا يوجد حساب مسجل بهذا الرقم")}
                    </div>
                    <p className="mt-2 text-sm text-[var(--text-muted)] font-arabic-body">{t("disclaimer_text")}</p>
                </div>
            ))}
        </main>
    );
}
