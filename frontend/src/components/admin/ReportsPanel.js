import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Link2, RefreshCw } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { ReportTimeline, useDateFmt } from "@/components/seller/SellerOpsBits";
import Pagination from "@/components/admin/Pagination";
import {
    REPORT_CATEGORY_LABELS, REPORT_OUTCOMES_FOR, REPORT_OUTCOME_LABELS,
    REPORT_SEVERITY_LABELS, REPORT_STATUS_LABELS, isReportTerminal,
    labelKey,
} from "@/lib/sellerOps";

// Batch 3 slice B: admin report queue with closed-loop transitions
// (POST /admin/reports/{id}/status). Every transition appends to the
// reporter's public timeline and notifies them; terminal statuses
// carry a compatible outcome code. The internal note never reaches
// the reporter.

const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-arabic font-bold";
const TRANSITIONS = ["under_review", "action_taken", "no_violation"];
const SLA_HOURS = { critical: 12, high: 24, medium: 72, low: 120 };

function publicStatus(r) {
    // Mirror backend report_public_status: a bare close (status
    // closed, non-terminal review_status) is closed, not received.
    if (["action_taken", "no_violation"].includes(r.review_status)) {
        return r.review_status;
    }
    if (r.status === "closed" || r.review_status === "closed") return "closed";
    return REPORT_STATUS_LABELS[r.review_status] ? r.review_status : "received";
}

function TransitionForm({ report, onDone }) {
    const [status, setStatus] = useState("under_review");
    const [outcome, setOutcome] = useState("");
    const [severity, setSeverity] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const outcomes = REPORT_OUTCOMES_FOR[status] || [];
    const apply = async () => {
        setBusy(true); setError("");
        try {
            await api.post(`/admin/reports/${report.id}/status`, {
                status,
                outcome_code: outcome || undefined,
                severity: severity || undefined,
                note: note.trim() || undefined,
            });
            onDone?.();
        } catch (e) {
            const detail = e.response?.data?.detail;
            setError(detail === "invalid_outcome_code"
                ? tr("اختر نتيجة متوافقة مع الحالة")
                : formatApiError(detail) || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(false); }
    };
    const selectCls = "rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]";
    return (
        <div data-testid={`report-transition-${report.id}`} className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <select data-testid={`report-status-${report.id}`} value={status}
                    aria-label={tr("الحالة")}
                    onChange={(e) => { setStatus(e.target.value); setOutcome(""); }}
                    className={selectCls}>
                    {TRANSITIONS.map((s) => (
                        <option key={s} value={s}>{tr(REPORT_STATUS_LABELS[s])}</option>
                    ))}
                </select>
                <select data-testid={`report-outcome-${report.id}`} value={outcome}
                    aria-label={tr("النتيجة")} disabled={outcomes.length === 0}
                    onChange={(e) => setOutcome(e.target.value)} className={selectCls}>
                    <option value="">{tr("النتيجة")}</option>
                    {outcomes.map((code) => (
                        <option key={code} value={code}>{tr(REPORT_OUTCOME_LABELS[code])}</option>
                    ))}
                </select>
                <select data-testid={`report-severity-${report.id}`} value={severity}
                    aria-label={tr("الخطورة")}
                    onChange={(e) => setSeverity(e.target.value)}
                    className={selectCls}>
                    <option value="">{tr("الخطورة")}</option>
                    {Object.keys(REPORT_SEVERITY_LABELS).map((code) => (
                        <option key={code} value={code}>{tr(REPORT_SEVERITY_LABELS[code])}</option>
                    ))}
                </select>
                <input aria-label={tr("ملاحظة داخلية (لا تظهر للمُبلِّغ)")} data-testid={`report-note-${report.id}`} value={note}
                    onChange={(e) => setNote(e.target.value)} maxLength={500}
                    placeholder={tr("ملاحظة داخلية (لا تظهر للمُبلِّغ)")}
                    className={selectCls} />
            </div>
            <button type="button" data-testid={`report-apply-${report.id}`}
                disabled={busy} onClick={apply}
                className="rounded-full bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 text-xs font-arabic font-bold disabled:opacity-50">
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
    const reload = useCallback(() => {
        setLoading(true); setError("");
        const params = { limit: PAGE_SIZE, skip: page * PAGE_SIZE };
        if (country && country !== "ALL") params.country_code = country;
        if (statusFilter) params.status = statusFilter;
        api.get("/admin/reports", { params })
            .then(({ data, headers }) => {
                const rows = Array.isArray(data) ? data
                    : (Array.isArray(data?.items) ? data.items : []);
                setReports(rows);
                // Honest total from the server header; page length
                // is only a fallback for an older backend.
                const headerTotal = Number(headers?.["x-total-count"]);
                setTotal(Number.isFinite(headerTotal)
                    ? headerTotal : page * PAGE_SIZE + rows.length);
            })
            .catch((e) => {
                setReports([]); setTotal(0);
                setError(formatApiError(e.response?.data?.detail) || tr("تعذر تحميل البيانات"));
            })
            .finally(() => setLoading(false));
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
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-arabic font-bold text-[var(--text)] outline-none">
                    <option value="">{tr("الكل")}</option>
                    <option value="open">{tr("مفتوح")}</option>
                    <option value="closed">{tr("مغلق")}</option>
                </select>
                <button type="button" onClick={reload} aria-label={tr("تحديث")}
                    className="ms-auto p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
                    <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </button>
            </div>
            {error && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
            {loading && reports.length === 0 ? (
                <div className="p-8 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div>
            ) : reports.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)] text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بلاغات")}</div>
            ) : reports.map((r) => {
                const isOpen = expanded === r.id;
                const status = publicStatus(r);
                const terminal = isReportTerminal(status);
                const overdue = !terminal && r.sla_due_at
                    && new Date(r.sla_due_at).getTime() < Date.now();
                const statusKey = labelKey(REPORT_STATUS_LABELS, status);
                const categoryKey = labelKey(REPORT_CATEGORY_LABELS, r.category);
                const severityKey = labelKey(REPORT_SEVERITY_LABELS, r.severity);
                const outcomeKey = labelKey(REPORT_OUTCOME_LABELS, r.outcome_code);
                const timelineReport = {
                    ...r, status, overdue,
                    sla_target_hours: SLA_HOURS[r.severity] || 72,
                };
                return (
                    <div key={r.id} data-testid={`admin-report-${r.id}`}
                        className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                        <div className="p-4 flex flex-wrap items-center gap-3">
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <span className={`${chip} ${r.target_type === "listing" ? "bg-[var(--primary)]/15 text-[var(--primary)]" : "bg-[var(--accent)]/15 text-[var(--accent)]"}`}>
                                        {r.target_type === "listing" ? tr("إعلان") : r.target_type === "user" ? tr("مستخدم") : r.target_type}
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
                                    {overdue && (
                                        <span className={`${chip} bg-[var(--danger)]/15 text-[var(--danger)]`} data-testid={`admin-report-overdue-${r.id}`}>
                                            {tr("تجاوز الموعد المستهدف")}
                                        </span>
                                    )}
                                    <span className="font-arabic font-bold text-sm text-[var(--text)]">#{String(r.target_id || "").slice(0, 8)}</span>
                                    <span className="text-[10px] text-[var(--text-muted)] font-arabic-body">{fmt(r.created_at, true)}</span>
                                </div>
                                <div className="text-xs text-[var(--text)] font-arabic-body mt-1 line-clamp-1">{tr("السبب")}: {r.reason || "—"}</div>
                                {outcomeKey && (
                                    <div className="text-xs font-arabic font-bold text-[var(--text)] mt-0.5">{tr("النتيجة")}: {tr(outcomeKey)}</div>
                                )}
                            </div>
                            <button type="button" onClick={() => setExpanded(isOpen ? null : r.id)}
                                className="bg-[var(--surface-elevated)] text-[var(--text)] px-3 py-1.5 rounded-full text-xs font-arabic font-bold">
                                {isOpen ? tr("إخفاء") : tr("تفاصيل")}
                            </button>
                        </div>
                        {isOpen && (
                            <div className="px-4 pb-4 pt-3 border-t border-[var(--border)] space-y-3 text-xs font-arabic-body bg-[var(--surface-elevated)]">
                                <div><b>{tr("السبب الكامل:")}</b> {r.reason || "—"}</div>
                                <div><b>{tr("المُبلِّغ ID:")}</b> {String(r.reporter_id || "").slice(0, 12)}…</div>
                                <div><b>{tr("الهدف ID:")}</b> {r.target_id}</div>
                                <ReportTimeline report={timelineReport} />
                                {r.target_type === "listing" && r.target_id && (
                                    <Link to={`/listing/${r.target_id}`} target="_blank" rel="noopener noreferrer"
                                        className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 rounded-full text-xs font-arabic font-bold">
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
                onPage={setPage} testId="reports-pagination" />
        </div>
    );
}
