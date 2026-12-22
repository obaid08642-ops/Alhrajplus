import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Check, RefreshCw, X } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useDateFmt } from "@/components/seller/SellerOpsBits";
import {
    APPEAL_DENY_CODES, APPEAL_DENY_LABELS, APPEAL_STATUS_LABELS,
    REJECTION_REASON_LABELS, labelKey,
} from "@/lib/sellerOps";

// Batch 3 slice B: admin appeal queue (GET /admin/listings/appeals +
// POST .../decide). Approving sends the listing back to pending
// re-review — it never auto-publishes; denying requires a reason code.

const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-arabic font-bold";
const STATUSES = ["pending", "approved", "denied", "superseded", ""];

function AppealRow({ appeal, onDone }) {
    const fmt = useDateFmt();
    const [denyCode, setDenyCode] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const listing = appeal.listing || {};
    const reasonKey = labelKey(REJECTION_REASON_LABELS,
        appeal.rejection_reason_code || listing.rejection_reason_code);
    const statusKey = labelKey(APPEAL_STATUS_LABELS, appeal.status);
    const decide = async (decision) => {
        if (decision === "deny" && !APPEAL_DENY_CODES.includes(denyCode)) {
            setError(tr("اختر سبب رفض الاستئناف"));
            return;
        }
        setBusy(decision); setError("");
        try {
            await api.post(`/admin/listings/appeals/${appeal.id}/decide`, {
                decision,
                reason_code: decision === "deny" ? denyCode : undefined,
                note: note.trim() || undefined,
            });
            onDone?.();
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(""); }
    };
    return (
        <div data-testid={`appeal-row-${appeal.id}`}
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
                            <span className={`${chip} ${appeal.status === "pending" ? "bg-[var(--warning)]/15 text-[var(--warning)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>
                                {tr(statusKey)}
                            </span>
                        )}
                        <span className="text-[11px] text-[var(--text-muted)] font-arabic-body">
                            {appeal.country_code || listing.country_code || ""} · {fmt(appeal.created_at, true)}
                        </span>
                    </div>
                    {appeal.listing_id ? (
                        <Link to={`/listing/${appeal.listing_id}`} target="_blank" rel="noopener noreferrer"
                            className="font-arabic font-bold text-sm text-[var(--text)] hover:text-[var(--primary)] block truncate">
                            {listing.title || appeal.listing_id}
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
                        {appeal.message}
                    </p>
                    {appeal.status !== "pending" && appeal.decided_at && (
                        <p className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                            {tr("تم البت")}: {fmt(appeal.decided_at, true)}
                            {appeal.decision_note ? ` — ${appeal.decision_note}` : ""}
                        </p>
                    )}
                </div>
            </div>
            {appeal.status === "pending" && (
                <div className="space-y-2 border-t border-[var(--border)] pt-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <select data-testid={`appeal-deny-code-${appeal.id}`} value={denyCode}
                            onChange={(e) => setDenyCode(e.target.value)}
                            aria-label={tr("سبب رفض الاستئناف")}
                            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]">
                            <option value="">{tr("سبب رفض الاستئناف")}</option>
                            {APPEAL_DENY_CODES.map((code) => (
                                <option key={code} value={code}>{tr(APPEAL_DENY_LABELS[code])}</option>
                            ))}
                        </select>
                        <input aria-label={tr("ملاحظة القرار (اختيارية)")} data-testid={`appeal-note-${appeal.id}`} value={note}
                            onChange={(e) => setNote(e.target.value)} maxLength={500}
                            placeholder={tr("ملاحظة القرار (اختيارية)")}
                            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <button type="button" data-testid={`appeal-approve-${appeal.id}`}
                            disabled={!!busy} onClick={() => decide("approve")}
                            className="rounded-full bg-[var(--success)] text-white px-3 py-1.5 text-xs font-arabic font-bold flex items-center gap-1 disabled:opacity-50">
                            <Check className="w-3 h-3" />{tr("قبول وإعادة المراجعة")}
                        </button>
                        <button type="button" data-testid={`appeal-deny-${appeal.id}`}
                            disabled={!!busy || !denyCode} onClick={() => decide("deny")}
                            className="rounded-full bg-[var(--danger)] text-white px-3 py-1.5 text-xs font-arabic font-bold flex items-center gap-1 disabled:opacity-50">
                            <X className="w-3 h-3" />{tr("رفض الاستئناف")}
                        </button>
                    </div>
                    <p className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                        {tr("القبول يعيد الإعلان إلى قائمة المراجعة ولا ينشره مباشرة.")}
                    </p>
                    {error && <p className="text-xs font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
                </div>
            )}
        </div>
    );
}

export default function AppealsPanel({ country = "ALL" }) {
    const [status, setStatus] = useState("pending");
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const load = useCallback(() => {
        setLoading(true); setError("");
        // status="" is the explicit all-statuses filter; omitting it
        // would fall back to the backend default (pending only).
        const params = { limit: 100, status };
        if (country && country !== "ALL") params.country_code = country;
        api.get("/admin/listings/appeals", { params })
            .then(({ data }) => {
                setRows(Array.isArray(data?.items) ? data.items : []);
                setTotal(Number(data?.total || 0));
            })
            .catch((e) => {
                setRows([]);
                setError(formatApiError(e.response?.data?.detail) || tr("تعذر تحميل البيانات"));
            })
            .finally(() => setLoading(false));
    }, [status, country]);
    useEffect(() => { load(); }, [load]);

    return (
        <div className="space-y-3" data-testid="appeals-panel">
            <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={tr("الحالة")}>
                    {STATUSES.map((s) => (
                        <button key={s || "all"} type="button" data-testid={`appeals-filter-${s || "all"}`}
                            onClick={() => setStatus(s)}
                            className={`rounded-full px-3 py-1.5 text-xs font-arabic font-bold border ${status === s ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>
                            {s ? tr(APPEAL_STATUS_LABELS[s]) : tr("الكل")}
                        </button>
                    ))}
                </div>
                <span className="text-xs font-latin text-[var(--text-muted)]">{total}</span>
                <button type="button" onClick={load} aria-label={tr("تحديث")}
                    className="ms-auto p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
                    <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </button>
            </div>
            {error && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
            {loading && rows.length === 0 ? (
                <div className="p-8 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div>
            ) : rows.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)] text-[var(--text-muted)] font-arabic-body" data-testid="appeals-empty">
                    {tr("لا استئنافات في هذه الحالة")}
                </div>
            ) : rows.map((a) => <AppealRow key={a.id} appeal={a} onDone={load} />)}
        </div>
    );
}
