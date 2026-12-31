import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../../components/ui";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import { kycLockState, KYC_LOCKED_TITLE_KEY, KYC_LOCKED_REASON_KEY, IDENTITY_BLOCKED_MEANING_KEY } from "@/lib/trust";

// KYC identity-document badge (Task D). The backend feature flag is OFF
// by default pending owner legal sign-off: while locked (S09) the panel
// stays visible, explains the legal closure honestly, and offers NO
// document/selfie upload at all. The badge claim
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

// Malformed-payload guards: the KYC status payload is not a trusted
// shape; a string/array status must not render a phantom panel,
// truthy strings must not act as enabled/badge flags, object masked
// numbers crash React render, and document_types must be a clean
// list of known kinds before it reaches the select.
const isRecord=(v)=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,cap)=>{const t=typeof v==="string"?v:(typeof v==="number"&&Number.isFinite(v)?String(v):"");return t.slice(0,cap);};
const safeDateText=(v)=>{if(typeof v!=="string"&&typeof v!=="number")return "";
    const d=new Date(v);return Number.isNaN(d.getTime())?"":d.toLocaleDateString();};
const DOC_KINDS=["national_id","iqama","emirates_id","civil_id","qid","cpr","passport"];
const normDocTypes=(v)=>{
    if(!Array.isArray(v))return[];
    const out=[];
    for(const d of v.slice(0,20)){
        if(typeof d==="string"&&DOC_KINDS.includes(d)&&!out.includes(d))out.push(d);
    }
    return out;};
const normKycStatus=(data)=>{
    if(!isRecord(data))return null;
    return {enabled:data.enabled===true,
        status:safeText(data.status,32)||"none",
        badge_active:data.badge_active===true,
        document_types:normDocTypes(data.document_types),
        document_number_masked:safeText(data.document_number_masked,64),
        badge_expires_at:safeDateText(data.badge_expires_at),
        consent_version:typeof data.consent_version==="string"
            ? safeText(data.consent_version,64)||undefined
            : (typeof data.consent_version==="number"
                &&Number.isFinite(data.consent_version)
                ? data.consent_version:undefined)};};
const errText=(err,fb)=>{let t="";
    try{t=formatApiError(err?.response?.data?.detail);}catch(_){t="";}
    return typeof t==="string"&&t.trim()?t.slice(0,300):fb;};
const MAX_DOC_BYTES=8*1024*1024;
const DOC_MIME=["image/jpeg","image/png","image/webp"];
const validDocFile=(f)=>Boolean(f)&&typeof f==="object"
    &&typeof f.size==="number"&&Number.isFinite(f.size)
    &&f.size>0&&f.size<=MAX_DOC_BYTES&&DOC_MIME.includes(f.type);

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

    const busyRef = useRef(false);
    const seqRef = useRef(0);
    const load = useCallback(() => {
        const seq = ++seqRef.current;
        api.get("/users/me/kyc").then(({ data }) => {
            if (seqRef.current !== seq) return;
            const next = normKycStatus(data);
            setStatus(next);
            if (next?.document_types?.length) {
                setDocType((cur) => (next.document_types.includes(cur)
                    ? cur : next.document_types[0]));
            }
        }).catch(() => { if (seqRef.current === seq) setStatus(null); });
    }, []);
    useEffect(() => { load(); }, [load]);

    if (!status) return null;
    const lock = kycLockState(status);

    const submit = async (e) => {
        e.preventDefault();
        // S09 hard guard: never upload a document/selfie while locked,
        // even if a stale form is somehow on screen.
        if (busyRef.current || !kycLockState(status).canUpload) return;
        const failMsg = tr("تعذر إرسال طلب التوثيق");
        if (!DOC_KINDS.includes(docType) || !validDocFile(front)
            || (back && !validDocFile(back)) || consent !== true) {
            setError(failMsg);
            return;
        }
        busyRef.current = true; setBusy(true); setError("");
        try {
            const { data } = await api.post("/users/me/kyc", {
                document_type: docType,
                document_number: safeText(docNumber.trim(), 40),
                doc_expires_on: /^\d{4}-\d{2}-\d{2}$/.test(docExpiry)
                    ? docExpiry : undefined,
                front_image_base64: await fileToBase64(front),
                back_image_base64: back ? await fileToBase64(back) : undefined,
                consent: true,
                consent_version: status.consent_version,
            });
            setStatus(normKycStatus(data));
            setDocNumber(""); setFront(null); setBack(null); setConsent(false);
        } catch (err) {
            setError(errText(err, failMsg));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const withdraw = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        let confirmed = false;
        try { confirmed = await confirmDialog(tr("سحب الموافقة يحذف مستنداتك ويلغي الشارة. متابعة؟")); } catch (_) { confirmed = false; }
        if (!confirmed) { busyRef.current = false; return; }
        setBusy(true); setError("");
        try {
            const { data } = await api.delete("/users/me/kyc");
            setStatus(normKycStatus(data));
        } catch (err) {
            setError(errText(err, tr("تعذر تنفيذ الإجراء")));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const canSubmit = lock.canUpload;
    const inputCls = "w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none font-arabic text-sm min-h-12";

    return (
        <section data-testid="kyc-panel" className="bg-[var(--surface)] rounded-[20px] p-5 border border-[var(--border)] mb-6">
            <div className="flex items-center gap-3 mb-2">
                <Icon name="shield" className="w-6 h-6 text-[var(--success)]" />
                <h3 className="font-arabic font-black text-base text-[var(--text)]">
                    {tr("توثيق الهوية بالمستند")}
                </h3>
                {status.badge_active && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success)]/15 text-[var(--success)]  px-2.5 py-1 text-xs font-arabic font-bold">
                        <Icon name="badgeCheck" className="w-3.5 h-3.5" />
                        {tr("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")}
                    </span>
                )}
            </div>
            <p className="text-xs leading-6 text-[var(--text-muted)] font-arabic-body mb-3">
                {tr("الشارة الخضراء تعني أن فريق المنصة راجع مستند هوية يطابق اسم الحساب وقت المراجعة فقط، وليست ضمانًا للبائع أو لأي تعامل. تُحذف صور المستند بعد ٣٠ يومًا من القرار، ولا يُحفظ رقم المستند كاملًا.")}
            </p>
            {lock.locked && (
                <div data-testid="kyc-locked" role="note" className="mb-3 rounded-2xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 p-3">
                    <p className="text-sm font-arabic font-bold text-[var(--text)]">{tr(KYC_LOCKED_TITLE_KEY)}</p>
                    <p className="text-xs leading-6 font-arabic-body text-[var(--text-muted)] mt-1">{tr(KYC_LOCKED_REASON_KEY)}</p>
                    <p className="text-xs leading-6 font-arabic-body text-[var(--text-muted)] mt-1">{tr(IDENTITY_BLOCKED_MEANING_KEY)}</p>
                </div>
            )}
            {STATUS_LABELS[status.status] && (
                <p data-testid="kyc-status" className="text-sm font-arabic font-bold text-[var(--text)] mb-3">
                    {tr(STATUS_LABELS[status.status])}
                    {status.document_number_masked ? ` · ${status.document_number_masked}` : ""}
                    {status.badge_expires_at ? ` · ${tr("سارٍ حتى")} ${status.badge_expires_at}` : ""}
                </p>
            )}
            {error && <div role="alert" className="mb-3 p-3 rounded-xl bg-[var(--danger)]/10  text-[var(--danger)]  text-sm font-arabic-body">{safeText(error, 300)}</div>}
            {canSubmit && (
                <form onSubmit={submit} className="space-y-3">
                    <div className="grid sm:grid-cols-2 gap-3">
                        <label className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                            {tr("نوع المستند")}
                            <select aria-label={tr("نوع المستند")} value={docType}
                                onChange={(e) => setDocType(e.target.value)}
                                className={inputCls} data-testid="kyc-doc-type">
                                {status.document_types.map((d) => (
                                    <option key={d} value={d}>{tr(DOC_LABELS[d])}</option>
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
                    <label className="flex items-start gap-2 text-xs leading-6 font-arabic-body text-[var(--text-muted)] min-h-12">
                        <input type="checkbox" required checked={consent}
                            onChange={(e) => setConsent(e.target.checked)}
                            className="mt-1 w-6 h-6 shrink-0" data-testid="kyc-consent" />
                        <span>{tr("أوافق صراحةً على معالجة صورة مستند هويتي ورقمه لغرض مراجعة التوثيق فقط، وأعلم أنه يمكنني سحب الموافقة وحذف المستندات في أي وقت.")}</span>
                    </label>
                    <button type="submit" disabled={busy || !front || !consent} data-testid="kyc-submit"
                        className="rounded-xl bg-[var(--success)] text-[var(--on-success)] px-5 py-2.5 font-arabic font-bold text-sm disabled:opacity-50 min-h-12">
                        {busy ? tr("جاري التحميل...") : tr("إرسال للمراجعة")}
                    </button>
                </form>
            )}
            {(status.status === "pending" || status.badge_active) && (
                <button type="button" onClick={withdraw} disabled={busy} data-testid="kyc-withdraw"
                    className="mt-3 text-xs font-arabic font-bold text-[var(--danger)] hover:underline disabled:opacity-50 min-h-12 inline-flex items-center">
                    {tr("سحب الموافقة وحذف المستندات")}
                </button>
            )}
        </section>
    );
}
