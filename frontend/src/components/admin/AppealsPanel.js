import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../components/ui";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useDateFmt } from "@/components/seller/SellerOpsBits";
import { confirmDialog } from "@/lib/appDialog";
import AdminLoadError from "@/components/admin/AdminLoadError";
import {
    APPEAL_DENY_CODES, APPEAL_DENY_LABELS, APPEAL_STATUS_LABELS,
    REJECTION_REASON_LABELS, labelKey,
} from "@/lib/sellerOps";

// Batch 3 slice B: admin appeal queue (GET /admin/listings/appeals +
// POST .../decide). Approving sends the listing back to pending
// re-review — it never auto-publishes; denying requires a reason code.


// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const clampInt=(v,min,max,fb)=>{if(v===""||v==null||typeof v==="boolean")return fb;const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fb;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const isObj=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const safeList=(v,max=50)=>Array.isArray(v)?v.filter((x)=>isObj(x)).slice(0,max):[];
const safeCodes=(v)=>Array.isArray(v)?v.map((x)=>safeText(x,64)).filter(Boolean).slice(0,20):[];
const errText=(e,fb)=>safeText(e?.response?.data?.detail,300)||fb;
const safeUrl=(v)=>{const t=typeof v==="string"?v.trim():"";if(!t||t.length>1000||t.includes("\\")||/[\u0000-\u0020]/.test(t))return "";if(/^\/[A-Za-z0-9._~%/-]*(\?[A-Za-z0-9._~%&=+-]*)?$/.test(t)&&!t.startsWith("//"))return t;try{const u=new URL(t);return u.protocol==="https:"&&!u.username&&!u.password?t:"";}catch{return "";}};
const safeCountry=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{2}$/.test(s)?s:"";};
// safe-helpers-end

const APPEAL_STATUSES=["pending","approved","rejected","denied","superseded"];
const safeDate=(v)=>typeof v==="string"?v.slice(0,64):"";
const normAppeal=(a)=>{if(!isObj(a))return null;const id=safeId(a.id);if(!id)return null;const l=isObj(a.listing)?a.listing:{};return{id,listing_id:safeId(a.listing_id),status:APPEAL_STATUSES.includes(a.status)?a.status:"",country_code:safeCountry(a.country_code)||safeCountry(l.country_code),created_at:safeDate(a.created_at),decided_at:safeDate(a.decided_at),message:safeText(a.message,2000)||safeText(a.reason,2000),decision_note:safeText(a.decision_note,500)||safeText(a.decision_reason,500),user_id:safeText(a.user_id,128),rejection_reason_code:safeText(a.rejection_reason_code,64),listing:{title:safeText(l.title,200),images:Array.isArray(l.images)?l.images.map(safeUrl).filter(Boolean).slice(0,10):[],country_code:safeCountry(l.country_code),rejection_reason_code:safeText(l.rejection_reason_code,64),rejection_reason_note:safeText(l.rejection_reason_note,500)}};};
const normAppeals=(d)=>({items:(Array.isArray(d?.items)?d.items:[]).map(normAppeal).filter(Boolean).slice(0,100),total:clampInt(d?.total,0,1000000000,0)});
const safeCountryParam=(v)=>v==="ALL"?"ALL":safeCountry(v);

const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-arabic font-bold";
const STATUSES = ["pending", "approved", "rejected", ""];

function AppealRow({ appeal, onDone }) {
    const fmt = useDateFmt();
    const [denyCode, setDenyCode] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const busyRef = useRef(false);
    const a = normAppeal(appeal);
    if (!a) return null;
    const listing = a.listing;
    const reasonKey = labelKey(REJECTION_REASON_LABELS,
        a.rejection_reason_code || listing.rejection_reason_code);
    const statusKey = labelKey(APPEAL_STATUS_LABELS, a.status);
    const decide = async (decision) => {
        if (busyRef.current || (decision !== "approve" && decision !== "reject")) return;
        if (decision === "reject" && !APPEAL_DENY_CODES.includes(denyCode)) {
            setError(tr("اختر سبب رفض الاستئناف"));
            return;
        }
        // Server contract (S08): decision approve|reject + required
        // reason; S07: explicit confirmation naming listing + reason.
        const reason = ([decision === "reject"
            ? tr(APPEAL_DENY_LABELS[denyCode] || denyCode) : "",
            note.trim().slice(0, 500)].filter(Boolean).join(" — ")
            || tr("قبول وإعادة المراجعة")).slice(0, 500);
        let confirmed = false;
        try {
            confirmed = await confirmDialog(
                `${decision === "approve" ? tr("تأكيد قبول الاستئناف") : tr("تأكيد رفض الاستئناف")} — ${listing.title || a.listing_id || a.id}\n${tr("السبب")}: ${reason}`);
        } catch (_) { return; }
        if (!confirmed || busyRef.current) return;
        busyRef.current = true;
        setBusy(decision); setError("");
        try {
            await api.post(`/admin/listings/appeals/${encodeURIComponent(a.id)}/decide`, {
                decision,
                reason,
                reason_code: decision === "reject" ? denyCode : undefined,
                note: note.trim().slice(0, 500) || undefined,
            });
            onDone?.();
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || tr("تعذر تنفيذ الإجراء"));
        } finally { busyRef.current = false; setBusy(""); }
    };
    return (
        <div data-testid={`appeal-row-${a.id}`}
            className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 space-y-3">
            <div className="flex flex-col sm:flex-row gap-3">
                {listing.images?.[0] && (
                    <img src={listing.images[0]} alt={listing.title || ""} loading="lazy"
                        decoding="async" width={80} height={80}
                        className="w-20 h-20 rounded-xl object-cover shrink-0" />
                )}
                <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        {statusKey && (
                            <span className={`${chip} ${a.status === "pending" ? "bg-[var(--warning)]/15 text-[var(--warning)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>
                                {tr(statusKey)}
                            </span>
                        )}
                        <span className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {a.country_code || listing.country_code || ""} · {fmt(a.created_at, true)}
                        </span>
                    </div>
                    {a.listing_id ? (
                        <Link to={`/listing/${encodeURIComponent(a.listing_id)}`} target="_blank" rel="noopener noreferrer"
                            className="font-arabic font-bold text-sm text-[var(--text)] hover:text-[var(--primary-text)] flex items-center min-h-12 truncate">
                            {listing.title || a.listing_id}
                        </Link>
                    ) : (
                        <span className="font-arabic font-bold text-sm text-[var(--text)] block truncate">
                            {listing.title || tr("إعلان غير متاح")}
                        </span>
                    )}
                    {reasonKey && (
                        <p className="text-xs font-arabic-body text-[var(--text)]">
                            <span className="font-arabic font-bold">{tr("سبب الرفض")}: </span>{tr(reasonKey)}
                            {listing.rejection_reason_note ? ` — ${listing.rejection_reason_note}` : ""}
                        </p>
                    )}
                    <p className="text-xs font-arabic-body text-[var(--text-muted)] whitespace-pre-wrap">
                        <span className="font-arabic font-bold text-[var(--text)]">{tr("رسالة الاستئناف")}: </span>
                        {a.message}
                    </p>
                    {a.status !== "pending" && a.decided_at && (
                        <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                            {tr("تم البت")}: {fmt(a.decided_at, true)}
                            {a.decision_note ? ` — ${a.decision_note}` : ""}
                        </p>
                    )}
                </div>
            </div>
            {a.status === "pending" && (
                <div className="space-y-2 border-t border-[var(--border)] pt-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <select data-testid={`appeal-deny-code-${a.id}`} value={denyCode}
                            onChange={(e) => setDenyCode(e.target.value)}
                            aria-label={tr("سبب رفض الاستئناف")}
                            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 min-h-12 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]">
                            <option value="">{tr("سبب رفض الاستئناف")}</option>
                            {APPEAL_DENY_CODES.map((code) => (
                                <option key={code} value={code}>{tr(APPEAL_DENY_LABELS[code])}</option>
                            ))}
                        </select>
                        <input aria-label={tr("ملاحظة القرار (اختيارية)")} data-testid={`appeal-note-${a.id}`} value={note}
                            onChange={(e) => setNote(e.target.value)} maxLength={500}
                            placeholder={tr("ملاحظة القرار (اختيارية)")}
                            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 min-h-12 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <button type="button" data-testid={`appeal-approve-${a.id}`}
                            disabled={!!busy} onClick={() => decide("approve")}
                            className="rounded-full bg-[var(--success)] text-[var(--on-success)] px-3 py-1.5 min-h-12 text-xs font-arabic font-bold flex items-center gap-1 disabled:opacity-50">
                            <Icon name="check" className="w-3.5 h-3.5" />{tr("قبول وإعادة المراجعة")}
                        </button>
                        <button type="button" data-testid={`appeal-deny-${a.id}`}
                            disabled={!!busy || !denyCode} onClick={() => decide("reject")}
                            className="rounded-full bg-[var(--danger)] text-[var(--on-danger)] px-3 py-1.5 min-h-12 text-xs font-arabic font-bold flex items-center gap-1 disabled:opacity-50">
                            <Icon name="close" className="w-3.5 h-3.5" />{tr("رفض الاستئناف")}
                        </button>
                    </div>
                    <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                        {tr("القبول يعيد الإعلان إلى قائمة المراجعة ولا ينشره مباشرة.")}
                    </p>
                    {error && <p className="text-xs font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
                </div>
            )}
        </div>
    );
}


// S08-C: chat-block appeals queue. Expected server contract:
//   GET  /api/admin/chat-appeals            -> {items:[{id, user_id,
//        blocked_codes, appeal_note|note|text, status|appeal_status,
//        created_at}], total}
//   POST /api/admin/chat-appeals/{id}/decide {decision, reason}
//   (task brief named /resolve; the server slice in this worktree
//   implemented /decide, so the client calls the real route)
//        decision = "approve" | "reject"
const CHAT_APPEAL_STATUSES = ["pending", "approved", "rejected"];
const normChatAppeal = (a) => {
    if (!isObj(a) || !safeId(a.id)) return null;
    const status = safeText(a.appeal_status || a.status, 32);
    return {
        id: safeId(a.id),
        user_id: safeText(a.user_id || a.sender_id, 128),
        status: CHAT_APPEAL_STATUSES.includes(status) ? status : "pending",
        codes: safeCodes(a.blocked_codes || a.codes),
        note: safeText(a.appeal_note || a.note || a.text, 1000),
        created_at: safeDate(a.appealed_at || a.created_at),
    };
};

function ChatAppealRow({ appeal, onDone }) {
    const fmt = useDateFmt();
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const busyRef = useRef(false);
    const a = normChatAppeal(appeal);
    if (!a) return null;
    const resolve = async (decision) => {
        if (busyRef.current || !["approve", "reject"].includes(decision)) return;
        if (!reason.trim()) { setError(tr("سبب القرار مطلوب")); return; }
        let confirmed = false;
        try {
            confirmed = await confirmDialog(
                `${decision === "approve" ? tr("تأكيد قبول الاستئناف") : tr("تأكيد رفض الاستئناف")}\n${tr("السبب")}: ${reason.trim().slice(0, 500)}`);
        } catch (_) { return; }
        if (!confirmed || busyRef.current) return;
        busyRef.current = true;
        setBusy(decision); setError("");
        try {
            await api.post(
                `/admin/chat-appeals/${encodeURIComponent(a.id)}/decide`,
                { decision, reason: reason.trim().slice(0, 500) });
            onDone?.();
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail)
                || tr("تعذر تنفيذ الإجراء"));
        } finally { busyRef.current = false; setBusy(""); }
    };
    return (
        <div data-testid={`chat-appeal-row-${a.id}`}
            className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <span className={`${chip} bg-[var(--warning)]/15 text-[var(--warning)]`}>
                    {tr(APPEAL_STATUS_LABELS[a.status] || a.status)}
                </span>
                <span className="text-xs text-[var(--text-muted)] font-arabic-body">
                    {a.user_id ? `${a.user_id.slice(0, 12)}… · ` : ""}{fmt(a.created_at, true)}
                </span>
                {a.codes.map((code) => (
                    <span key={code} className={`${chip} bg-[var(--surface-elevated)] text-[var(--text-muted)]`}>
                        {code === "external_link" ? tr("رابط خارجي")
                            : code === "phone_number" ? tr("رقم هاتف")
                            : code === "otp_code" ? tr("رمز تحقق") : tr("محتوى محظور")}
                    </span>
                ))}
            </div>
            {a.note && (
                <p className="text-xs font-arabic-body text-[var(--text)] whitespace-pre-wrap">
                    <span className="font-arabic font-bold">{tr("رسالة الاستئناف")}: </span>{a.note}
                </p>
            )}
            {a.status === "pending" && (
                <div className="space-y-2 border-t border-[var(--border)] pt-3">
                    <input aria-label={tr("سبب القرار")} data-testid={`chat-appeal-reason-${a.id}`}
                        value={reason} maxLength={500}
                        onChange={(e) => setReason(e.target.value.slice(0, 500))}
                        placeholder={tr("سبب القرار")}
                        className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 min-h-12 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <div className="flex flex-wrap gap-2">
                        <button type="button" data-testid={`chat-appeal-approve-${a.id}`}
                            disabled={!!busy} onClick={() => resolve("approve")}
                            className="rounded-full bg-[var(--success)] text-[var(--on-success)] px-3 py-1.5 min-h-12 text-xs font-arabic font-bold flex items-center gap-1 disabled:opacity-50">
                            <Icon name="check" className="w-3.5 h-3.5" />{tr("قبول الاستئناف")}
                        </button>
                        <button type="button" data-testid={`chat-appeal-reject-${a.id}`}
                            disabled={!!busy} onClick={() => resolve("reject")}
                            className="rounded-full bg-[var(--danger)] text-[var(--on-danger)] px-3 py-1.5 min-h-12 text-xs font-arabic font-bold flex items-center gap-1 disabled:opacity-50">
                            <Icon name="close" className="w-3.5 h-3.5" />{tr("رفض الاستئناف")}
                        </button>
                    </div>
                    {error && <p className="text-xs font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
                </div>
            )}
        </div>
    );
}

function ChatAppealsSection({ country }) {
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const loadSeq = useRef(0);
    const load = useCallback(() => {
        const seq = ++loadSeq.current;
        setLoading(true); setError("");
        const params = { limit: 100, status: "pending" };
        const cc = safeCountryParam(country);
        if (cc && cc !== "ALL") params.country_code = cc;
        api.get("/admin/chat-appeals", { params })
            .then(({ data }) => {
                if (seq !== loadSeq.current) return;
                const items = (Array.isArray(data?.items) ? data.items
                    : Array.isArray(data) ? data : [])
                    .map(normChatAppeal).filter(Boolean).slice(0, 100);
                setRows(items);
            })
            .catch((e) => {
                if (seq !== loadSeq.current) return;
                setRows([]);
                setError(formatApiError(e.response?.data?.detail)
                    || tr("تعذر تحميل البيانات"));
            })
            .finally(() => { if (seq === loadSeq.current) setLoading(false); });
    }, [country]);
    useEffect(() => { load(); }, [load]);
    return (
        <div className="space-y-3" data-testid="chat-appeals-panel">
            <div className="flex items-center gap-2">
                <span className="text-xs font-latin text-[var(--text-muted)]">{rows.length}</span>
                <button type="button" onClick={load} aria-label={tr("تحديث")}
                    className="ms-auto p-2 min-w-12 min-h-12 flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
                    <Icon name="refresh" className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </button>
            </div>
            {error && <AdminLoadError message={error} onRetry={load} testId="chat-appeals-load-error" />}
            {loading && rows.length === 0 ? (
                <div className="p-8 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div>
            ) : error ? null : rows.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)] text-[var(--text-muted)] font-arabic-body" data-testid="chat-appeals-empty">
                    {tr("لا استئنافات في هذه الحالة")}
                </div>
            ) : rows.map((a) => <ChatAppealRow key={a.id} appeal={a} onDone={load} />)}
        </div>
    );
}

function AppealsTabs({ tab, setTab }) {
    return (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={tr("الاستئنافات")}>
            {[["listings", tr("استئنافات الإعلانات")], ["chat", tr("استئنافات حظر الشات")]].map(([key, label]) => (
                <button key={key} type="button" data-testid={`appeals-tab-${key}`}
                    onClick={() => setTab(key)}
                    className={`rounded-full px-3 py-1.5 min-h-12 text-xs font-arabic font-bold border ${tab === key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>
                    {label}
                </button>
            ))}
        </div>
    );
}

export default function AppealsPanel({ country = "ALL" }) {
    const [tab, setTab] = useState("listings");
    const [status, setStatus] = useState("pending");
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const loadSeq = useRef(0);
    const load = useCallback(() => {
        const seq = ++loadSeq.current;
        setLoading(true); setError("");
        // status="" is the explicit all-statuses filter; omitting it
        // would fall back to the backend default (pending only).
        const params = { limit: 100, status: STATUSES.includes(status) ? status : "pending" };
        const cc = safeCountryParam(country);
        if (cc && cc !== "ALL") params.country_code = cc;
        api.get("/admin/listings/appeals", { params })
            .then(({ data }) => {
                if (seq !== loadSeq.current) return;
                const norm = normAppeals(data);
                setRows(norm.items);
                setTotal(norm.total);
            })
            .catch((e) => {
                if (seq !== loadSeq.current) return;
                setRows([]); setTotal(0);
                setError(formatApiError(e.response?.data?.detail) || tr("تعذر تحميل البيانات"));
            })
            .finally(() => { if (seq === loadSeq.current) setLoading(false); });
    }, [status, country]);
    useEffect(() => { load(); }, [load]);

    if (tab === "chat") {
        return (
            <div className="space-y-3" data-testid="appeals-panel">
                <AppealsTabs tab={tab} setTab={setTab} />
                <ChatAppealsSection country={country} />
            </div>
        );
    }
    return (
        <div className="space-y-3" data-testid="appeals-panel">
            <AppealsTabs tab={tab} setTab={setTab} />
            <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={tr("الحالة")}>
                    {STATUSES.map((s) => (
                        <button key={s || "all"} type="button" data-testid={`appeals-filter-${s || "all"}`}
                            onClick={() => setStatus(s)}
                            className={`rounded-full px-3 py-1.5 min-h-12 text-xs font-arabic font-bold border ${status === s ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>
                            {s ? tr(APPEAL_STATUS_LABELS[s]) : tr("الكل")}
                        </button>
                    ))}
                </div>
                <span className="text-xs font-latin text-[var(--text-muted)]">{total}</span>
                <button type="button" onClick={load} aria-label={tr("تحديث")}
                    className="ms-auto p-2 min-w-12 min-h-12 flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
                    <Icon name="refresh" className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </button>
            </div>
            {error && <AdminLoadError message={error} onRetry={load} testId="appeals-load-error" />}
            {loading && rows.length === 0 ? (
                <div className="p-8 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div>
            ) : error ? null : rows.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)] text-[var(--text-muted)] font-arabic-body" data-testid="appeals-empty">
                    {tr("لا استئنافات في هذه الحالة")}
                </div>
            ) : rows.map((a) => <AppealRow key={a.id} appeal={a} onDone={load} />)}
        </div>
    );
}
