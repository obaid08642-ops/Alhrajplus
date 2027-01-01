import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../../components/ui";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { LICENCE_TYPE_LABELS, labelOf } from "@/lib/trustSweep";
import { confirmDialog } from "@/lib/appDialog";
import AdminLoadError from "@/components/admin/AdminLoadError";

// Licence verification review queue (GET /admin/licence-verifications
// + PUT /admin/users/{id}/licence-verification). Numbers arrive
// MASKED only — the full number is never stored server-side, so
// there is nothing here to unmask. Approving records that the team
// checked the declared licence with the issuing authority
// off-platform; rejecting keeps the level "declared", never a badge.

const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-arabic font-bold";
const STATUSES = ["pending", "approved", "rejected", "all"];
const STATUS_LABELS = {
    pending: "بانتظار المراجعة", // i18n-data: tr() key
    approved: "معتمد", // i18n-data: tr() key
    rejected: "مرفوض", // i18n-data: tr() key
    all: "الكل", // i18n-data: tr() key
};


// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const safeList=(v,max=50)=>Array.isArray(v)?v.filter((x)=>x&&typeof x==="object"&&!Array.isArray(x)).slice(0,max):[];
const safeCodes=(v)=>Array.isArray(v)?v.map((x)=>safeText(x,64)).filter(Boolean).slice(0,20):[];
const errText=(e,fb)=>safeText(e?.response?.data?.detail,300)||fb;
// safe-helpers-end

const safeDate=(v)=>{const t=safeText(v,40);return /^\d{4}-\d{2}-\d{2}/.test(t)?t.slice(0,10):"";};
const normItem=(i)=>({user_id:safeId(i.user_id),name:safeText(i.name,120),status:["pending","approved","rejected"].includes(i.status)?i.status:"",country_code:/^[A-Z]{2}$/.test(safeText(i.country_code,2))?safeText(i.country_code,2):"",licence_type:safeText(i.licence_type,64),number_masked:safeText(i.number_masked,64),declared_at:safeDate(i.declared_at),declared_expires_at:safeDate(i.declared_expires_at),review:{note:safeText(i.review&&typeof i.review==="object"?i.review.note:"",300)}});
function LicenceRow({ item, onDone }) {
    const [note, setNote] = useState("");
    const [expiresDays, setExpiresDays] = useState(365);
    const [evidenceRef, setEvidenceRef] = useState("");
    const [secondReviewer, setSecondReviewer] = useState("");
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const busyRef = useRef(false);
    const decide = async (verified) => {
        const uid = safeId(item.user_id);
        if (!uid || busyRef.current) return;
        if (!verified) {
            let ok = false;
            try { ok = await confirmDialog(`${tr("تأكيد رفض توثيق ترخيص")} ${item.name || uid}؟${note.trim() ? `\n${tr("ملاحظة المراجعة")}: ${note.trim().slice(0, 300)}` : ""}`); } catch (_) { return; }
            if (!ok || busyRef.current) return;
        }
        busyRef.current = true;
        setBusy(verified ? "approve" : "reject"); setError("");
        try {
            const days = Math.min(366, Math.max(1, Math.floor(Number(expiresDays)) || 365));
            await api.put(
                `/admin/users/${encodeURIComponent(uid)}/licence-verification`,
                { status: verified ? "approved" : "rejected",
                  reason: note.trim().slice(0, 300) || (verified ? "licence evidence reviewed" : "licence rejected"),
                  evidence_ref: evidenceRef.trim().slice(0, 200) || undefined,
                  second_reviewer_id: secondReviewer.trim().slice(0, 128) || undefined,
                  expires_at: Date.now() + days * 86400000 });
            onDone?.();
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail)
                || tr("تعذر تنفيذ الإجراء"));
        } finally { busyRef.current = false; setBusy(""); }
    };
    const typeKey = labelOf(LICENCE_TYPE_LABELS, item.licence_type);
    const statusKey = labelOf(STATUS_LABELS, item.status);
    return (
        <div data-testid={`licence-row-${item.user_id}`}
            className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <span className="font-arabic font-bold text-sm text-[var(--text)]">
                    {item.name || item.user_id}
                </span>
                {statusKey && (
                    <span className={`${chip} ${item.status === "pending" ? "bg-[var(--warning)]/15 text-[var(--warning)]" : item.status === "approved" ? "bg-[var(--success)]/15 text-[var(--success)]" : "bg-[var(--danger)]/15 text-[var(--danger)]"}`}>
                        {tr(statusKey)}
                    </span>
                )}
                <span className={`${chip} bg-[var(--surface-elevated)] text-[var(--text-muted)]`}>
                    {item.country_code || ""}
                </span>
            </div>
            <div className="text-sm text-[var(--text-muted)] font-arabic space-y-1">
                <div>
                    {tr("نوع الترخيص")}{": "}
                    <b className="text-[var(--text)]">
                        {typeKey ? tr(typeKey) : item.licence_type}
                    </b>
                </div>
                <div>
                    {tr("رقم الترخيص (مقنّع)")}{": "}
                    <b className="text-[var(--text)]" dir="ltr">
                        {item.number_masked || "—"}
                    </b>
                </div>
                {item.declared_at && (
                    <div>{tr("تاريخ الإعلان")}{": "}{item.declared_at}</div>
                )}
                {item.declared_expires_at && (
                    <div>{tr("انتهاء الترخيص المُعلن")}{": "}{item.declared_expires_at}</div>
                )}
                {item.review?.note && (
                    <div>{tr("ملاحظة المراجعة")}{": "}{item.review.note}</div>
                )}
            </div>
            <p className="text-xs text-[var(--text-muted)] font-arabic">
                {tr("تحقق من الترخيص لدى جهة الإصدار خارج المنصة قبل الاعتماد — الرقم الكامل غير محفوظ لدينا.")}
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
                <input aria-label={tr("ملاحظة المراجعة (اختيارية)")} value={note} onChange={(e) => setNote(e.target.value)}
                    maxLength={300} placeholder={tr("ملاحظة المراجعة (اختيارية)")}
                    className="flex-1 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none font-arabic text-sm" />
                <label className="flex items-center gap-2 text-xs font-arabic text-[var(--text-muted)]">
                    {tr("صلاحية التوثيق (يوم)")}
                    <input type="number" inputMode="numeric" min={1} max={366} value={expiresDays}
                        onChange={(e) => setExpiresDays(e.target.value)}
                        className="w-24 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none text-sm" />
                </label>
            </div>
            {error && <AdminLoadError message={error} onRetry={load} testId="licence-load-error" />}
            <div className="flex flex-col sm:flex-row gap-2">
                <input aria-label={tr("مرجع إثبات الترخيص")} value={evidenceRef} onChange={(e) => setEvidenceRef(e.target.value)}
                    maxLength={200} placeholder={tr("مرجع إثبات الترخيص")}
                    className="flex-1 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none font-arabic text-sm" />
                <input aria-label={tr("معرّف المراجع الثاني")} value={secondReviewer} onChange={(e) => setSecondReviewer(e.target.value)}
                    maxLength={128} placeholder={tr("معرّف المراجع الثاني")}
                    className="flex-1 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none font-arabic text-sm" />
            </div>
            <p className="text-xs text-[var(--text-muted)] font-arabic">{tr("الاعتماد يتطلب مرجع إثبات ومراجعًا ثانيًا مختلفًا وانتهاءً خلال سنة كحد أقصى.")}</p>
            {error && <p className="text-sm text-[var(--danger)] font-arabic">{error}</p>}
            <div className="flex gap-2">
                <button type="button" disabled={!!busy} onClick={() => decide(true)}
                    data-testid={`licence-approve-${item.user_id}`}
                    className="flex items-center gap-1.5 bg-[var(--success)] text-[var(--on-success)] rounded-xl px-4 py-2.5 font-arabic font-bold text-sm disabled:opacity-60 min-h-[48px]">
                    <Icon name="badgeCheck" className="w-4 h-4" /> {tr("اعتماد التوثيق")}
                </button>
                <button type="button" disabled={!!busy} onClick={() => decide(false)}
                    data-testid={`licence-reject-${item.user_id}`}
                    className="flex items-center gap-1.5 bg-[var(--surface-elevated)] text-[var(--danger)] border border-[var(--border)] rounded-xl px-4 py-2.5 font-arabic font-bold text-sm disabled:opacity-60 min-h-[48px]">
                    <Icon name="close" className="w-4 h-4" /> {tr("رفض")}
                </button>
            </div>
        </div>
    );
}

export default function LicenceReviewPanel({ country }) {
    const [status, setStatus] = useState("pending");
    const [items, setItems] = useState(null);
    const [total, setTotal] = useState(0);
    const [error, setError] = useState("");
    const seqRef = useRef(0);
    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setError("");
        try {
            const params = { status: STATUSES.includes(status) ? status : "pending", limit: 50 };
            if (/^[A-Z]{2}$/.test(country || "")) params.country_code = country;
            const r = await api.get("/admin/licence-verifications", { params });
            if (seq !== seqRef.current) return;
            const d = r.data && typeof r.data === "object" && !Array.isArray(r.data) ? r.data : {};
            setItems(safeList(d.items, 50).map(normItem).filter((i) => i.user_id));
            setTotal(safeNum(d.total));
        } catch (e) {
            if (seq !== seqRef.current) return;
            setItems([]);
            setError(safeText(formatApiError(e.response?.data?.detail), 300)
                || tr("تعذر تحميل طابور مراجعة التراخيص"));
        }
    }, [status, country]);
    useEffect(() => { load(); }, [load]);
    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-arabic font-black text-lg text-[var(--text)]">
                    {tr("مراجعة توثيق التراخيص")}
                </h2>
                <span className={`${chip} bg-[var(--surface-elevated)] text-[var(--text-muted)]`}>
                    {total}
                </span>
                <button type="button" onClick={load} aria-label={tr("تحديث")}
                    className="ms-auto flex items-center gap-1.5 text-sm font-arabic font-bold text-[var(--text-muted)] min-h-[48px] px-2">
                    <Icon name="refresh" className="w-4 h-4" /> {tr("تحديث")}
                </button>
            </div>
            <div className="flex flex-wrap gap-2">
                {STATUSES.map((s) => (
                    <button type="button" key={s} onClick={() => setStatus(s)}
                        data-testid={`licence-status-${s}`}
                        className={`rounded-full px-3 py-1.5 text-xs font-arabic font-bold min-h-[48px] ${status === s ? "bg-[var(--lime)] text-[var(--brand-black)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>
                        {tr(STATUS_LABELS[s])}
                    </button>
                ))}
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
                <input aria-label={tr("مرجع إثبات الترخيص")} value={evidenceRef} onChange={(e) => setEvidenceRef(e.target.value)}
                    maxLength={200} placeholder={tr("مرجع إثبات الترخيص")}
                    className="flex-1 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none font-arabic text-sm" />
                <input aria-label={tr("معرّف المراجع الثاني")} value={secondReviewer} onChange={(e) => setSecondReviewer(e.target.value)}
                    maxLength={128} placeholder={tr("معرّف المراجع الثاني")}
                    className="flex-1 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none font-arabic text-sm" />
            </div>
            <p className="text-xs text-[var(--text-muted)] font-arabic">{tr("الاعتماد يتطلب مرجع إثبات ومراجعًا ثانيًا مختلفًا وانتهاءً خلال سنة كحد أقصى.")}</p>
            {error && <p className="text-sm text-[var(--danger)] font-arabic">{error}</p>}
            {items === null && (
                <p className="font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</p>
            )}
            {items?.length === 0 && !error && (
                <p className="font-arabic text-[var(--text-muted)]">
                    {tr("لا توجد تراخيص في هذا الطابور.")}
                </p>
            )}
            {(items || []).map((item) => (
                <LicenceRow key={item.user_id} item={item} onDone={load} />
            ))}
        </div>
    );
}
