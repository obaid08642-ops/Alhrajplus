import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../../components/ui";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { confirmDialog } from "@/lib/appDialog";
import AdminLoadError from "@/components/admin/AdminLoadError";

// KYC identity-document review queue (Task D). Documents arrive masked
// (number tail only); images are fetched one at a time as authenticated
// blobs (never a public URL) and every view is audit-logged server-side.
// Approving claims ONLY that the document was reviewed and matched the
// account name — the green badge is not a platform guarantee.

const REASONS = [
    ["unreadable", "المستند غير مقروء"], // i18n-data: tr() key
    ["expired_document", "المستند منتهي الصلاحية"], // i18n-data: tr() key
    ["name_mismatch", "الاسم لا يطابق الحساب"], // i18n-data: tr() key
    ["document_mismatch", "المستند لا يطابق البيانات"], // i18n-data: tr() key
    ["suspected_forgery", "اشتباه تزوير"], // i18n-data: tr() key
    ["duplicate_account", "مستند مستخدم في حساب آخر"], // i18n-data: tr() key
    ["other", "سبب آخر"], // i18n-data: tr() key
];

// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const clampInt=(v,min,max,fb)=>{if(v===""||v==null||typeof v==="boolean")return fb;const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fb;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const isObj=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const errText=(e,fb)=>safeText(e?.response?.data?.detail,300)||fb;
const safeCountry=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{2}$/.test(s)?s:"";};
// safe-helpers-end

const KYC_STATUSES=["pending","approved","rejected"];
const errTextKyc=(e,fb)=>{try{return safeText(formatApiError(e?.response?.data?.detail),300)||fb;}catch{return fb;}};
const normKycItem=(v)=>{if(!isObj(v))return null;const id=safeId(v.id);if(!id)return null;return{id,user_id:safeId(v.user_id),user_name:safeText(v.user_name,200),country_code:safeCountry(v.country_code),document_type:safeText(v.document_type,64),document_number_masked:safeText(v.document_number_masked,64),duplicate_suspect:v.duplicate_suspect===true,docs_purged:v.docs_purged===true,has_back:v.has_back===true,status:KYC_STATUSES.includes(v.status)?v.status:"",doc_expires_on:typeof v.doc_expires_on==="string"?v.doc_expires_on.slice(0,10):""};};
const normKycItems=(v)=>(Array.isArray(v)?v:[]).map(normKycItem).filter(Boolean).slice(0,100);
const normDetail=(v)=>{if(!isObj(v))return null;return{status:safeText(v.status,64),created_at:typeof v.created_at==="string"?v.created_at.slice(0,10):"",decided_at:typeof v.decided_at==="string"?v.decided_at.slice(0,10):"",reason_code:safeText(v.reason_code,64)};};
const safeQueueParams=(status,country)=>{const params={status:KYC_STATUSES.includes(status)?status:"pending"};const cc=safeCountry(country);if(cc)params.country_code=cc;return params;};

function KycRow({ item, onDone }) {
    const [reason, setReason] = useState("unreadable");
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [imageUrl, setImageUrl] = useState("");
    const [detail, setDetail] = useState(null);
    const busyRef = useRef(false); const imageRef = useRef("");
    useEffect(() => () => { if (imageRef.current) URL.revokeObjectURL(imageRef.current); }, []);

    // Phase1 audit: wire the admin detail endpoint (queue rows are a
    // summary; detail carries decision/retention state).
    const loadDetail = async () => {
        if (busyRef.current || !safeId(item.id)) return;
        busyRef.current = true;
        setBusy("detail"); setError("");
        try {
            const { data } = await api.get(`/admin/kyc/${encodeURIComponent(item.id)}`);
            setDetail(normDetail(data));
        } catch (e) {
            setError(errTextKyc(e, tr("تعذر تحميل البيانات")));
        } finally { busyRef.current = false; setBusy(""); }
    };

    const view = async (side) => {
        if (busyRef.current || !safeId(item.id) || (side !== "front" && side !== "back")) return;
        busyRef.current = true;
        setBusy(side); setError("");
        try {
            const { data } = await api.get(
                `/admin/kyc/${encodeURIComponent(item.id)}/document/${side}`,
                { responseType: "blob" });
            if (!(data instanceof Blob) || !String(data.type || "").startsWith("image/")) throw new Error("not-image");
            if (imageRef.current) URL.revokeObjectURL(imageRef.current);
            imageRef.current = URL.createObjectURL(data);
            setImageUrl(imageRef.current);
        } catch (e) {
            setError(errTextKyc(e, tr("تعذر تحميل المستند")));
        } finally { busyRef.current = false; setBusy(""); }
    };

    const decide = async (decision) => {
        if (busyRef.current || !safeId(item.id) || (decision !== "approve" && decision !== "reject")) return;
        if (decision === "reject" && !REASONS.some(([code]) => code === reason)) return;
        if (decision === "reject") {
            const label = REASONS.find(([code]) => code === reason)?.[1] || reason;
            let ok = false;
            try { ok = await confirmDialog(`${tr("تأكيد رفض توثيق هوية")} ${item.user_name || item.user_id}؟\n${tr("السبب")}: ${tr(label)}`); } catch (_) { return; }
            if (!ok || busyRef.current) return;
        }
        busyRef.current = true;
        setBusy(decision); setError("");
        try {
            await api.post(`/admin/kyc/${encodeURIComponent(item.id)}/decision`, {
                decision,
                reason_code: decision === "reject" ? reason : undefined,
            });
            onDone?.();
        } catch (e) {
            setError(errTextKyc(e, tr("تعذر تنفيذ الإجراء")));
        } finally { busyRef.current = false; setBusy(""); }
    };

    const revoke = async () => {
        if (busyRef.current || !safeId(item.user_id)) return;
        let ok = false;
        try { ok = await confirmDialog(`${tr("تأكيد إلغاء شارة توثيق")} ${item.user_name || item.user_id}؟`); } catch (_) { return; }
        if (!ok || busyRef.current) return;
        busyRef.current = true;
        setBusy("revoke"); setError("");
        try {
            await api.post(`/admin/kyc/users/${encodeURIComponent(item.user_id)}/revoke`);
            onDone?.();
        } catch (e) {
            setError(errTextKyc(e, tr("تعذر تنفيذ الإجراء")));
        } finally { busyRef.current = false; setBusy(""); }
    };

    return (
        <div data-testid={`kyc-row-${item.id}`}
            className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <span className="font-arabic font-bold text-sm text-[var(--text)]">
                    {item.user_name || item.user_id}
                </span>
                <span className="rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] px-2 py-0.5 text-xs font-arabic font-bold">
                    {item.country_code} · {item.document_type} · <span dir="ltr">{item.document_number_masked}</span>
                </span>
                {item.duplicate_suspect && (
                    <span className="rounded-full bg-[var(--danger)]/15 text-[var(--danger)] px-2 py-0.5 text-xs font-arabic font-bold">
                        {tr("مستند مكرر محتمل")}
                    </span>
                )}
                {item.docs_purged && (
                    <span className="rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] px-2 py-0.5 text-xs font-arabic font-bold">
                        {tr("حُذفت صور المستند")}
                    </span>
                )}
            </div>
            <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                {tr("تحقق أن صورة المستند واضحة وسارية وأن الاسم يطابق اسم الحساب. الاعتماد يعني مراجعة المستند فقط، وليس ضمانًا للبائع.")}
                {item.doc_expires_on ? ` · ${tr("انتهاء المستند")}: ${item.doc_expires_on}` : ""}
            </p>
            {imageUrl && (
                <img src={imageUrl} alt={tr("صورة مستند الهوية")} loading="lazy" decoding="async" width={640} height={400}
                    className="max-h-80 w-auto rounded-xl border border-[var(--border)]" />
            )}
            {detail && (
                <p data-testid={`kyc-detail-${item.id}`}
                    className="text-xs text-[var(--text-muted)] font-arabic-body">
                    {tr("الحالة")}: {detail.status}
                    {detail.created_at ? ` · ${detail.created_at}` : ""}
                    {detail.decided_at ? ` · ${detail.decided_at}` : ""}
                    {detail.reason_code ? ` · ${detail.reason_code}` : ""}
                </p>
            )}
            {error && <div role="alert" className="text-sm text-[var(--danger)] font-arabic-body">{error}</div>}
            <div className="flex flex-wrap gap-2">
                <button type="button" onClick={loadDetail} disabled={!!busy}
                    data-testid={`kyc-detail-btn-${item.id}`}
                    className="rounded-xl bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50 min-h-[48px]">
                    {tr("التفاصيل")}
                </button>
                {!item.docs_purged && (
                    <>
                        <button type="button" onClick={() => view("front")} disabled={!!busy}
                            data-testid={`kyc-view-front-${item.id}`}
                            className="rounded-xl bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50 min-h-[48px]">
                            {tr("عرض وجه المستند")}
                        </button>
                        {item.has_back && (
                            <button type="button" onClick={() => view("back")} disabled={!!busy}
                                data-testid={`kyc-view-back-${item.id}`}
                                className="rounded-xl bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50 min-h-[48px]">
                                {tr("عرض ظهر المستند")}
                            </button>
                        )}
                    </>
                )}
                {item.status === "pending" && (
                    <>
                        <button type="button" onClick={() => decide("approve")} disabled={!!busy}
                            data-testid={`kyc-approve-${item.id}`}
                            className="inline-flex items-center gap-1 rounded-xl bg-[var(--success)] text-[var(--on-success)] px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50 min-h-[48px]">
                            <Icon name="badgeCheck" className="w-4 h-4" />{tr("اعتماد التوثيق")}
                        </button>
                        <select aria-label={tr("سبب الرفض")} value={reason}
                            onChange={(e) => setReason(REASONS.some(([code]) => code === e.target.value) ? e.target.value : "unreadable")}
                            className="rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text)] px-3 py-2 font-arabic text-xs min-h-[48px]">
                            {REASONS.map(([code, label]) => (
                                <option key={code} value={code}>{tr(label)}</option>
                            ))}
                        </select>
                        <button type="button" onClick={() => decide("reject")} disabled={!!busy}
                            data-testid={`kyc-reject-${item.id}`}
                            className="inline-flex items-center gap-1 rounded-xl bg-[var(--danger)] text-[var(--on-danger)] px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50 min-h-[48px]">
                            <Icon name="close" className="w-4 h-4" />{tr("رفض")}
                        </button>
                    </>
                )}
                {item.status === "approved" && (
                    <button type="button" onClick={revoke} disabled={!!busy}
                        data-testid={`kyc-revoke-${item.id}`}
                        className="rounded-xl bg-[var(--danger)] text-[var(--on-danger)] px-4 py-2 font-arabic font-bold text-xs disabled:opacity-50 min-h-[48px]">
                        {tr("إلغاء شارة التوثيق")}
                    </button>
                )}
            </div>
        </div>
    );
}

export default function KycReviewPanel({ country }) {
    const [items, setItems] = useState([]);
    const [status, setStatus] = useState("pending");
    const [enabled, setEnabled] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const loadSeq = useRef(0);
    const load = useCallback(() => {
        const seq = ++loadSeq.current;
        setLoading(true); setError("");
        api.get("/admin/kyc/queue", {
            params: safeQueueParams(status, country),
        }).then(({ data }) => {
            if (seq !== loadSeq.current) return;
            setItems(normKycItems(data?.items));
            setEnabled(typeof data?.enabled === "boolean" ? data.enabled : null);
        }).catch((e) => {
            if (seq !== loadSeq.current) return;
            setError(errTextKyc(e, tr("تعذر تحميل البيانات")));
        }).finally(() => { if (seq === loadSeq.current) setLoading(false); });
    }, [status, country]);
    useEffect(() => { load(); }, [load]);

    return (
        <section data-testid="kyc-review-panel" className="space-y-3">
            {enabled === false && (
                <div className="rounded-2xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 p-4 text-sm font-arabic-body text-[var(--text)]">
                    {tr("ميزة توثيق الهوية بالمستند مغلقة حاليًا بانتظار الاعتماد القانوني من المالك.")}
                </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
                {["pending", "approved", "rejected"].map((s) => (
                    <button type="button" key={s} onClick={() => setStatus(s)}
                        data-testid={`kyc-queue-${s}`}
                        className={`rounded-full px-4 py-2 min-h-[48px] font-arabic font-bold text-xs ${status === s ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface)] text-[var(--text-muted)] border border-[var(--border)]"}`}>
                        {tr(s === "pending" ? "بانتظار المراجعة" : s === "approved" ? "معتمد" : "مرفوض")}
                    </button>
                ))}
                <button type="button" onClick={load} aria-label={tr("إعادة المحاولة")}
                    className="ms-auto rounded-full bg-[var(--surface)] border border-[var(--border)] p-2 text-[var(--text-muted)] min-h-[48px] min-w-[48px] inline-flex items-center justify-center">
                    <Icon name="refresh" className="w-4 h-4" />
                </button>
            </div>
            {loading && <p className="font-arabic text-sm text-[var(--text-muted)]">{tr("جاري التحميل...")}</p>}
            {error && <AdminLoadError message={error} onRetry={load} testId="kyc-load-error" />}
            {!loading && !error && items.length === 0 && (
                <p className="font-arabic-body text-sm text-[var(--text-muted)]">{tr("لا توجد طلبات")}</p>
            )}
            {items.map((item) => <KycRow key={item.id} item={item} onDone={load} />)}
        </section>
    );
}
