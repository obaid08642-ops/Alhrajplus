import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Link2, RefreshCw } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { ReportTimeline, useDateFmt } from "@/components/seller/SellerOpsBits";
import Pagination from "@/components/admin/Pagination";
import AdminLoadError from "@/components/admin/AdminLoadError";
import {
    REPORT_OUTCOMES_FOR, REPORT_OUTCOME_LABELS,
    REPORT_SEVERITY_LABELS, REPORT_STATUS_LABELS, isReportTerminal,
    labelKey,
} from "@/lib/sellerOps";
import {
    reportReasonLabelKey, reportStatusLabelKey, reportOutcomeLabelKey,
    cleanReportContext, reportContextPreview,
} from "@/lib/reportReasons";

// Batch 3 slice B: admin report queue with closed-loop transitions
// (POST /admin/reports/{id}/status). Every transition appends to the
// reporter's public timeline and notifies them; terminal statuses
// carry a compatible outcome code. The internal note never reaches
// the reporter.

const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-arabic font-bold";
const TRANSITIONS = ["reviewing", "actioned", "dismissed"];
const SLA_HOURS = { critical: 12, high: 24, medium: 72, low: 168 };

// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const clampInt=(v,min,max,fb)=>{if(v===""||v==null||typeof v==="boolean")return fb;const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fb;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const isObj=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const errText=(e,fb)=>{try{return safeText(formatApiError(e?.response?.data?.detail),300)||fb;}catch{return fb;}};
const safeCountry=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{2}$/.test(s)?s:"";};
const safeDate=(v)=>{if(typeof v==="number"&&Number.isFinite(v)){const d=new Date(v);return Number.isFinite(d.getTime())?d.toISOString():"";}const s=safeText(v,64).trim();return s&&Number.isFinite(Date.parse(s))?s:"";};
// safe-helpers-end

const SEVERITIES=["critical","high","medium","low"];
const deriveSeverity=(reason)=>reason==="scam"||reason==="prohibited_item"?"high":reason==="wrong_category"?"low":"medium";
const normReport=(r)=>{if(!isObj(r)||!safeId(r.id))return null;const sev=SEVERITIES.includes(r.severity)?r.severity:deriveSeverity(safeText(r.reason,64));const created=safeDate(r.created_at);const sla=safeDate(r.sla_due_at)||(created?new Date(new Date(created).getTime()+(SLA_HOURS[sev]||72)*3600000).toISOString():"");return{...r,id:safeId(r.id),target_type:["listing","user","comment","question","message"].includes(r.target_type)?r.target_type:"",target_id:safeId(r.target_id),reporter_id:safeText(r.reporter_id,128),status:safeText(r.status,32),review_status:safeText(r.review_status,32),category:safeText(r.category,64),severity:sev,outcome_code:safeText(r.outcome_code,64),outcome:safeText(r.outcome,64),reason:safeText(r.reason,2000),details:safeText(r.details,2000),context_snapshot:cleanReportContext(r.context_snapshot),created_at:created,sla_due_at:sla};};
const normReports=(data,headers,page)=>{const rows=(Array.isArray(data)?data:Array.isArray(data?.items)?data.items:[]).map(normReport).filter(Boolean).slice(0,1000);const raw=headers?.["x-total-count"];const headerTotal=(typeof raw==="string"&&raw.trim()!=="")||typeof raw==="number"?Number(raw):NaN;return{rows,total:Number.isFinite(headerTotal)?clampInt(headerTotal,0,1000000000,rows.length):clampInt(page,0,1000000,0)*PAGE_SIZE+rows.length};};
const safeReportParams=(country,status,page,limit=PAGE_SIZE)=>{const params={limit,skip:clampInt(page,0,1000000,0)*PAGE_SIZE};const cc=safeCountry(country);if(cc)params.country_code=cc;if(["open","reviewing","actioned","dismissed"].includes(status))params.status=status;return params;};
// UI filters are buckets over canonical statuses: open bucket =
// open+reviewing, closed bucket = actioned+dismissed. Fetching the
// canonical statuses (never status=closed) keeps the filter working
// against the server contract.
const FILTER_STATUSES={open:["open","reviewing"],closed:["actioned","dismissed"]};

function publicStatus(r) {
    const review = safeText(r?.review_status, 32);
    const status = safeText(r?.status, 32);
    for (const v of [status, review]) {
        if (Object.prototype.hasOwnProperty.call(REPORT_STATUS_LABELS, v)) return v;
    }
    return "open";
}

function TransitionForm({ report, onDone }) {
    const [status, setStatus] = useState("reviewing");
    const [outcome, setOutcome] = useState("");
    const [severity, setSeverity] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const outcomes = (Array.isArray(REPORT_OUTCOMES_FOR[status]) ? REPORT_OUTCOMES_FOR[status] : []).filter((c) => typeof c === "string" && c);
    const busyRef = useRef(false);
    const apply = async () => {
        if (!TRANSITIONS.includes(status) || !safeId(report?.id) || busyRef.current) return;
        if (outcome && !outcomes.includes(outcome)) return;
        if (severity && !SEVERITIES.includes(severity)) return;
        busyRef.current = true;
        setBusy(true); setError("");
        try {
            await api.post(`/admin/reports/${encodeURIComponent(report.id)}/status`, {
                status,
                outcome_code: outcome || undefined,
                severity: severity || undefined,
                note: note.trim().slice(0, 500) || undefined,
                reason: note.trim().slice(0, 500) || undefined,
            });
            try { onDone?.(); } catch { /* reload handles its own errors */ }
        } catch (e) {
            const detail = e.response?.data?.detail;
            setError(detail === "invalid_outcome_code"
                ? tr("اختر نتيجة متوافقة مع الحالة")
                : errText(e, tr("تعذر تنفيذ الإجراء")));
        } finally { busyRef.current = false; setBusy(false); }
    };
    const selectCls = "rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 min-h-[48px] text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]";
    return (
        <div data-testid={`report-transition-${report.id}`} className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <select data-testid={`report-status-${report.id}`} value={status}
                    aria-label={tr("الحالة")}
                    onChange={(e) => { setStatus(TRANSITIONS.includes(e.target.value) ? e.target.value : "reviewing"); setOutcome(""); }}
                    className={selectCls}>
                    {TRANSITIONS.map((s) => (
                        <option key={s} value={s}>{tr(REPORT_STATUS_LABELS[s] || s)}</option>
                    ))}
                </select>
                <select data-testid={`report-outcome-${report.id}`} value={outcome}
                    aria-label={tr("النتيجة")} disabled={outcomes.length === 0}
                    onChange={(e) => setOutcome(outcomes.includes(e.target.value) ? e.target.value : "")} className={selectCls}>
                    <option value="">{tr("النتيجة")}</option>
                    {outcomes.map((code) => (
                        <option key={code} value={code}>{tr(REPORT_OUTCOME_LABELS[code] || code)}</option>
                    ))}
                </select>
                <select data-testid={`report-severity-${report.id}`} value={severity}
                    aria-label={tr("الخطورة")}
                    onChange={(e) => setSeverity(SEVERITIES.includes(e.target.value) ? e.target.value : "")}
                    className={selectCls}>
                    <option value="">{tr("الخطورة")}</option>
                    {Object.keys(REPORT_SEVERITY_LABELS).filter((code) => SEVERITIES.includes(code)).map((code) => (
                        <option key={code} value={code}>{tr(REPORT_SEVERITY_LABELS[code] || code)}</option>
                    ))}
                </select>
                <input aria-label={tr("ملاحظة داخلية (لا تظهر للمُبلِّغ)")} data-testid={`report-note-${report.id}`} value={note}
                    onChange={(e) => setNote(e.target.value.slice(0, 500))} maxLength={500}
                    placeholder={tr("ملاحظة داخلية (لا تظهر للمُبلِّغ)")}
                    className={selectCls} />
            </div>
            <button type="button" data-testid={`report-apply-${report.id}`}
                disabled={busy} onClick={apply}
                className="rounded-full bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 min-h-[48px] text-xs font-arabic font-bold disabled:opacity-50">
                {busy ? tr("جاري التحميل...") : tr("تحديث حالة البلاغ")}
            </button>
            {error && <p className="text-xs font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
        </div>
    );
}

const PAGE_SIZE = 50;

export default function ReportsPanel({ country = "ALL" }) {
    const fmt = useDateFmt();
    const [reports, setReports] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(0);
    const [statusFilter, setStatusFilter] = useState("");
    const [expanded, setExpanded] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    useEffect(() => { setPage(0); }, [country, statusFilter]);
    const loadSeq = useRef(0);
    const reload = useCallback(async () => {
        const seq = ++loadSeq.current;
        setLoading(true); setError("");
        try {
            const statuses = FILTER_STATUSES[statusFilter] || [""];
            // Bucket filters fetch each canonical status with enough
            // rows to fill the requested page, then merge by date.
            const fetchLimit = statuses.length > 1
                ? PAGE_SIZE * (clampInt(page, 0, 1000, 0) + 1) : PAGE_SIZE;
            const pages = await Promise.all(statuses.map((st) =>
                api.get("/admin/reports", {
                    params: safeReportParams(country, st,
                        statuses.length > 1 ? 0 : page, fetchLimit),
                })));
            if (seq !== loadSeq.current) return;
            if (statuses.length === 1) {
                const norm = normReports(pages[0].data, pages[0].headers, page);
                // Server total may ride in the body instead of a header.
                const bodyTotal = clampInt(pages[0].data?.total, 0, 1000000000, -1);
                setReports(norm.rows);
                setTotal(bodyTotal >= 0 ? bodyTotal : norm.total);
            } else {
                const merged = pages.flatMap(({ data }) =>
                    normReports(data, {}, 0).rows)
                    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
                const start = clampInt(page, 0, 1000000, 0) * PAGE_SIZE;
                const totals = pages.map(({ data, headers }) => {
                    const bodyTotal = clampInt(data?.total, 0, 1000000000, -1);
                    return bodyTotal >= 0 ? bodyTotal
                        : normReports(data, headers, 0).total;
                });
                setReports(merged.slice(start, start + PAGE_SIZE));
                setTotal(Math.max(merged.length,
                    totals.reduce((a, b) => a + b, 0)));
            }
        } catch (e) {
            if (seq !== loadSeq.current) return;
            setReports([]); setTotal(0);
            setError(errText(e, tr("تعذر تحميل البيانات")));
        } finally { if (seq === loadSeq.current) setLoading(false); }
    }, [country, page, statusFilter]);
    useEffect(() => { reload(); }, [reload]);
    // A transition can empty the last page (e.g. closing the final
    // open report): step back instead of stranding on a blank page.
    useEffect(() => {
        if (!loading && reports.length === 0 && page > 0 && total > 0) {
            setPage(page - 1);
        }
    }, [loading, reports.length, page, total]);

    return (
        <div className="space-y-2" data-testid="admin-reports-panel">
            <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-latin text-[var(--text-muted)]">{total}</span>
                <select value={statusFilter} aria-label={tr("الحالة")}
                    data-testid="reports-status-filter"
                    onChange={(e) => setStatusFilter(["open", "closed"].includes(e.target.value) ? e.target.value : "")}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 min-h-[48px] text-xs font-arabic font-bold text-[var(--text)] outline-none">
                    <option value="">{tr("الكل")}</option>
                    <option value="open">{tr("مفتوح")}</option>
                    <option value="closed">{tr("مغلق")}</option>
                </select>
                <button type="button" onClick={reload} aria-label={tr("تحديث")}
                    className="ms-auto p-2 min-h-[48px] min-w-[48px] rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
                    <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </button>
            </div>
            {error && <AdminLoadError message={error} onRetry={reload} testId="reports-load-error" />}
            {loading && reports.length === 0 ? (
                <div className="p-8 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div>
            ) : error ? null : reports.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)] text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بلاغات")}</div>
            ) : reports.map((r) => {
                const isOpen = expanded === r.id;
                const status = publicStatus(r);
                const terminal = isReportTerminal(status);
                const overdue = !terminal && r.sla_due_at
                    && new Date(r.sla_due_at).getTime() < Date.now();
                const statusKey = labelKey(REPORT_STATUS_LABELS, status);
                const categoryKey = reportReasonLabelKey(r.reason);
                const severityKey = labelKey(REPORT_SEVERITY_LABELS, r.severity);
                const outcomeKey = reportOutcomeLabelKey(r);
                const timelineReport = {
                    ...r, status, overdue,
                    sla_target_hours: SEVERITIES.includes(r.severity) ? SLA_HOURS[r.severity] : 72,
                };
                return (
                    <div key={r.id} data-testid={`admin-report-${r.id}`}
                        className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                        <div className="p-4 flex flex-wrap items-center gap-3">
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <span className={`${chip} ${r.target_type === "listing" ? "bg-[var(--primary)]/15 text-[var(--primary-text)]" : "bg-[var(--accent)]/15 text-[var(--accent-text)]"}`}>
                                        {r.target_type === "listing" ? tr("إعلان") : r.target_type === "user" ? tr("مستخدم") : r.target_type === "comment" ? tr("تعليق") : r.target_type === "question" ? tr("سؤال") : r.target_type === "message" ? tr("رسالة") : tr("بلاغ")}
                                    </span>
                                    <span className={`${chip} ${terminal ? "bg-[var(--success)]/15 text-[var(--success)]" : "bg-[var(--warning)]/15 text-[var(--warning)]"}`}>
                                        {statusKey ? tr(statusKey) : status}
                                    </span>
                                    {categoryKey && <span className={`${chip} bg-[var(--surface-elevated)] text-[var(--text-muted)]`}>{tr(categoryKey)}</span>}
                                    {severityKey && (
                                        <span className={`${chip} bg-[var(--surface-elevated)] text-[var(--text-muted)]`}>
                                            {tr("الخطورة")}: {tr(severityKey)}
                                        </span>
                                    )}
                                    {r.sla_due_at && (
                                        <span className={`${chip} bg-[var(--surface-elevated)] text-[var(--text-muted)]`} data-testid={`admin-report-sla-${r.id}`}>
                                            {tr("الموعد المستهدف")}: {fmt(r.sla_due_at, true)}
                                        </span>
                                    )}
                                    {overdue && (
                                        <span className={`${chip} bg-[var(--danger)]/15 text-[var(--danger)]`} data-testid={`admin-report-overdue-${r.id}`}>
                                            {tr("تجاوز الموعد المستهدف")}
                                        </span>
                                    )}
                                    <span className="font-arabic font-bold text-sm text-[var(--text)]">#{String(r.target_id || "").slice(0, 8)}</span>
                                    <span className="text-xs text-[var(--text-muted)] font-arabic-body">{fmt(r.created_at, true)}</span>
                                </div>
                                <div className="text-xs text-[var(--text)] font-arabic-body mt-1 line-clamp-1">{tr("السبب")}: {categoryKey ? tr(categoryKey) : "—"}{r.details ? ` — ${r.details}` : ""}</div>
                                {outcomeKey && (
                                    <div className="text-xs font-arabic font-bold text-[var(--text)] mt-0.5">{tr("النتيجة")}: {tr(outcomeKey)}</div>
                                )}
                            </div>
                            <button type="button" onClick={() => setExpanded(isOpen ? null : r.id)}
                                className="bg-[var(--surface-elevated)] text-[var(--text)] px-3 py-1.5 min-h-[48px] rounded-full text-xs font-arabic font-bold">
                                {isOpen ? tr("إخفاء") : tr("تفاصيل")}
                            </button>
                        </div>
                        {isOpen && (
                            <div className="px-4 pb-4 pt-3 border-t border-[var(--border)] space-y-3 text-xs font-arabic-body bg-[var(--surface-elevated)]">
                                <div><b>{tr("السبب الكامل:")}</b> {categoryKey ? tr(categoryKey) : "—"}{r.details ? ` — ${r.details}` : ""}</div>
                                <div><b>{tr("المُبلِّغ ID:")}</b> {String(r.reporter_id || "").slice(0, 12)}…</div>
                                <div><b>{tr("الهدف ID:")}</b> {r.target_id}</div>
                                {reportContextPreview(r.context_snapshot) && (
                                    <div data-testid={`admin-report-context-${r.id}`}
                                        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                                        <b>{tr("لقطة سياق البلاغ")}:</b>{" "}
                                        <span className="whitespace-pre-wrap break-words">
                                            {reportContextPreview(r.context_snapshot)}
                                        </span>
                                        {r.context_snapshot?.listing_title
                                            && r.context_snapshot.listing_title !== reportContextPreview(r.context_snapshot) && (
                                            <div className="text-[var(--text-muted)] mt-1">
                                                {tr("الإعلان")}: {r.context_snapshot.listing_title}
                                            </div>
                                        )}
                                        {r.context_snapshot?.author_name && (
                                            <div className="text-[var(--text-muted)] mt-1">
                                                {tr("صاحب المحتوى")}: {r.context_snapshot.author_name}
                                            </div>
                                        )}
                                    </div>
                                )}
                                <ReportTimeline report={timelineReport} />
                                {r.target_type === "listing" && r.target_id && (
                                    <Link to={`/listing/${encodeURIComponent(r.target_id)}`} target="_blank" rel="noopener noreferrer"
                                        className="inline-flex items-center min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 rounded-full text-xs font-arabic font-bold">
                                        <Link2 className="w-3.5 h-3.5 inline-block align-[-2px]" /> {tr("فتح الإعلان")}
                                    </Link>
                                )}
                                {!terminal && <TransitionForm report={r} onDone={reload} />}
                            </div>
                        )}
                    </div>
                );
            })}
            <Pagination page={page} total={total} pageSize={PAGE_SIZE}
                onPage={(p) => setPage(clampInt(p, 0, 1000000, 0))} testId="reports-pagination" />
        </div>
    );
}
