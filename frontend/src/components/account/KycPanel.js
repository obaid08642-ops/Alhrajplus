import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, ShieldCheck } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// KYC identity-document badge (Task D). The backend feature flag is OFF
// by default pending owner legal sign-off: while disabled (and no prior
// submission exists) this panel renders nothing at all. The badge claim
// is deliberately narrow — a document was reviewed; it is NOT a
// platform guarantee of the seller or any deal.

const DOC_LABELS = {
    national_id: "بطاقة هوية وطنية", // i18n-data: tr() key
    iqama: "إقامة", // i18n-data: tr() key
    emirates_id: "هوية إماراتية", // i18n-data: tr() key
    civil_id: "بطاقة مدنية", // i18n-data: tr() key
    qid: "بطاقة قطرية", // i18n-data: tr() key
    cpr: "بطاقة هوية بحرينية", // i18n-data: tr() key
    passport: "جواز سفر", // i18n-data: tr() key
};

const STATUS_LABELS = {
    pending: "طلبك بانتظار المراجعة", // i18n-data: tr() key
    approved: "هوية موثّقة", // i18n-data: tr() key
    rejected: "لم يُعتمد المستند — يمكنك المحاولة مجددًا", // i18n-data: tr() key
    withdrawn: "تم سحب الطلب وحذف المستندات", // i18n-data: tr() key
    revoked: "تم إلغاء شارة التوثيق", // i18n-data: tr() key
    expired: "انتهت صلاحية الطلب — يمكنك التقديم مجددًا", // i18n-data: tr() key
};

function fileToBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

export default function KycPanel() {
    const [status, setStatus] = useState(null);
    const [docType, setDocType] = useState("");
    const [docNumber, setDocNumber] = useState("");
    const [docExpiry, setDocExpiry] = useState("");
    const [front, setFront] = useState(null);
    const [back, setBack] = useState(null);
    const [consent, setConsent] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const load = useCallback(() => {
        api.get("/users/me/kyc").then(({ data }) => {
            setStatus(data);
            if (!docType && data?.document_types?.length) {
                setDocType(data.document_types[0]);
            }
        }).catch(() => setStatus(null));
    }, [docType]);
    useEffect(() => { load(); }, [load]);

    if (!status) return null;
    if (!status.enabled && status.status === "none" && !status.badge_active) {
        return null; // flag off: feature is invisible, not a teaser
    }

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true); setError("");
        try {
            const { data } = await api.post("/users/me/kyc", {
                document_type: docType,
                document_number: docNumber.trim(),
                doc_expires_on: docExpiry || undefined,
                front_image_base64: await fileToBase64(front),
                back_image_base64: back ? await fileToBase64(back) : undefined,
                consent,
                consent_version: status.consent_version,
            });
            setStatus(data);
            setDocNumber(""); setFront(null); setBack(null); setConsent(false);
        } catch (err) {
            setError(formatApiError(err.response?.data?.detail)
                || tr("تعذر إرسال طلب التوثيق"));
        } finally { setBusy(false); }
    };

    const withdraw = async () => {
        if (!await confirmDialog(tr("سحب الموافقة يحذف مستنداتك ويلغي الشارة. متابعة؟"))) return;
        setBusy(true); setError("");
        try {
            const { data } = await api.delete("/users/me/kyc");
            setStatus(data);
        } catch (err) {
            setError(formatApiError(err.response?.data?.detail)
                || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(false); }
    };

    const canSubmit = status.enabled && !status.badge_active
        && status.status !== "pending";
    const inputCls = "w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none font-arabic text-sm";

    return (
        <section data-testid="kyc-panel" className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)] mb-6">
            <div className="flex items-center gap-3 mb-2">
                <ShieldCheck className="w-6 h-6 text-emerald-600" />
                <h3 className="font-arabic font-black text-base text-[var(--text)]">
                    {tr("توثيق الهوية بالمستند")}
                </h3>
                {status.badge_active && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-2.5 py-1 text-[11px] font-arabic font-black">
                        <BadgeCheck className="w-3.5 h-3.5" />
                        {tr("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")}
                    </span>
                )}
            </div>
            <p className="text-xs leading-6 text-[var(--text-muted)] font-arabic-body mb-3">
                {tr("الشارة الخضراء تعني أن فريق المنصة راجع مستند هوية يطابق اسم الحساب وقت المراجعة فقط، وليست ضمانًا للبائع أو لأي تعامل. تُحذف صور المستند بعد ٣٠ يومًا من القرار، ولا يُحفظ رقم المستند كاملًا.")}
            </p>
            {STATUS_LABELS[status.status] && (
                <p data-testid="kyc-status" className="text-sm font-arabic font-bold text-[var(--text)] mb-3">
                    {tr(STATUS_LABELS[status.status])}
                    {status.document_number_masked ? ` · ${status.document_number_masked}` : ""}
                    {status.badge_expires_at ? ` · ${tr("سارٍ حتى")} ${new Date(status.badge_expires_at).toLocaleDateString()}` : ""}
                </p>
            )}
            {error && <div role="alert" className="mb-3 p-3 rounded-xl bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-sm font-arabic-body">{error}</div>}
            {canSubmit && (
                <form onSubmit={submit} className="space-y-3">
                    <div className="grid sm:grid-cols-2 gap-3">
                        <label className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                            {tr("نوع المستند")}
                            <select aria-label={tr("نوع المستند")} value={docType}
                                onChange={(e) => setDocType(e.target.value)}
                                className={inputCls} data-testid="kyc-doc-type">
                                {(status.document_types || []).map((d) => (
                                    <option key={d} value={d}>{tr(DOC_LABELS[d] || d)}</option>
                                ))}
                            </select>
                        </label>
                        <label className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                            {tr("رقم المستند")}
                            <input aria-label={tr("رقم المستند")} required dir="ltr"
                                value={docNumber} maxLength={40}
                                onChange={(e) => setDocNumber(e.target.value)}
                                className={`${inputCls} text-left`} data-testid="kyc-doc-number" />
                        </label>
                        <label className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                            {tr("تاريخ انتهاء المستند")}
                            <input aria-label={tr("تاريخ انتهاء المستند")} type="date"
                                value={docExpiry} onChange={(e) => setDocExpiry(e.target.value)}
                                className={inputCls} data-testid="kyc-doc-expiry" />
                        </label>
                    </div>
                    <div className="grid sm:grid-cols-2 gap-3">
                        <label className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                            {tr("صورة وجه المستند")}
                            <input aria-label={tr("صورة وجه المستند")} type="file" required
                                accept="image/jpeg,image/png,image/webp"
                                onChange={(e) => setFront(e.target.files?.[0] || null)}
                                className={inputCls} data-testid="kyc-front" />
                        </label>
                        <label className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                            {tr("صورة ظهر المستند (اختياري)")}
                            <input aria-label={tr("صورة ظهر المستند (اختياري)")} type="file"
                                accept="image/jpeg,image/png,image/webp"
                                onChange={(e) => setBack(e.target.files?.[0] || null)}
                                className={inputCls} data-testid="kyc-back" />
                        </label>
                    </div>
                    <label className="flex items-start gap-2 text-xs leading-6 font-arabic-body text-[var(--text-muted)]">
                        <input type="checkbox" required checked={consent}
                            onChange={(e) => setConsent(e.target.checked)}
                            className="mt-1" data-testid="kyc-consent" />
                        <span>{tr("أوافق صراحةً على معالجة صورة مستند هويتي ورقمه لغرض مراجعة التوثيق فقط، وأعلم أنه يمكنني سحب الموافقة وحذف المستندات في أي وقت.")}</span>
                    </label>
                    <button disabled={busy || !front || !consent} data-testid="kyc-submit"
                        className="rounded-xl bg-emerald-600 text-white px-5 py-2.5 font-arabic font-bold text-sm disabled:opacity-50">
                        {busy ? tr("جاري التحميل...") : tr("إرسال للمراجعة")}
                    </button>
                </form>
            )}
            {(status.status === "pending" || status.badge_active) && (
                <button onClick={withdraw} disabled={busy} data-testid="kyc-withdraw"
                    className="mt-3 text-xs font-arabic font-bold text-red-600 hover:underline disabled:opacity-50">
                    {tr("سحب الموافقة وحذف المستندات")}
                </button>
            )}
        </section>
    );
}
