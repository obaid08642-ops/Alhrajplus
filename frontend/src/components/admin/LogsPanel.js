import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { filterAuditLogs, auditSummary, toCsv, downloadCsv } from "@/lib/adminCrm";
import AdminLoadError from "@/components/admin/AdminLoadError";

// Log rows are server-controlled: a non-array payload crashed .map, a null
// row or numeric admin_id/target_id crashed .slice, an object field crashed
// React, and a bad ts rendered "Invalid Date". There was also no catch, so
// a failed request was an unhandled rejection. Everything rendered is now
// string-only, bounded, control/bidi stripped, capped at 200 rows.
const cleanText = (v, max) => (typeof v === "string" || (typeof v === "number" && Number.isFinite(v))
    ? String(v).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim().slice(0, max)
    : "");
const safeLogs = (v) => (Array.isArray(v)
    ? v.filter((l) => l && typeof l === "object" && !Array.isArray(l)).slice(0, 200)
    : []);
const safeDate = (v) => {
    const n = typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN;
    const d = Number.isFinite(n) && n > 0 && n <= 4102444800000 ? new Date(n)
        : typeof v === "string" ? new Date(v) : null;
    return d && Number.isFinite(d.getTime()) && d.getTime() > 0 && d.getTime() <= 4102444800000
        ? d.toLocaleString() : "-";
};
const rowKey = (l, i) => {
    const id = cleanText(l.id, 128);
    return id && !/\s/.test(id) ? `${id}-${i}` : `row-${i}`;
};

export default function LogsPanel() {
    const [logs, setLogs] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const [reloadTick, setReloadTick] = useState(0);
    const [query, setQuery] = useState("");
    useEffect(() => {
        let cancelled = false;
        setLoading(true); setLoadError("");
        (async () => {
            try {
                const r = await api.get("/admin/logs", { params: { limit: 200 } });
                if (!cancelled) setLogs(safeLogs(r && typeof r === "object" ? r.data : null));
            } catch (e) {
                if (!cancelled) { setLogs([]); setLoadError(cleanText(e?.response?.data?.detail, 300) || tr("تعذر تحميل البيانات")); }
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [reloadTick]);
    if (loading) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    const visible = filterAuditLogs(logs, query);
    return (
        <div className="space-y-3">
        {loadError && <AdminLoadError message={loadError} onRetry={() => setReloadTick((t) => t + 1)} testId="logs-load-error" />}
        <div className="flex flex-wrap items-center gap-2">
            <input aria-label={tr("بحث في السجلات")} data-testid="logs-filter" value={query} onChange={(e) => setQuery(e.target.value.slice(0, 80))} placeholder={tr("بحث بالإجراء أو الأدمن أو الهدف...")} className="flex-1 min-w-[220px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 min-h-[48px] text-sm font-arabic-body text-[var(--text)]" />
            <button type="button" data-testid="logs-export-csv" onClick={() => downloadCsv("admin-audit-logs.csv", toCsv(["action", "admin_id", "target_id", "ts"], visible.map((l) => [cleanText(l.action, 120), cleanText(l.admin_id, 128), cleanText(l.target_id, 128), cleanText(l.ts, 64)])))} className="min-h-[48px] px-3 rounded-xl text-xs font-arabic font-bold bg-[var(--surface)] border border-[var(--border)] text-[var(--text)]">CSV</button>
            <span className="text-[12px] font-arabic-body text-[var(--text-muted)]">{visible.length}/{logs.length}</span>
        </div>
        {auditSummary(logs).length > 0 && (
            <div className="flex flex-wrap gap-1.5" data-testid="logs-summary">
                {auditSummary(logs).map((r) => <button key={r.action} type="button" onClick={() => setQuery(r.action)} className="px-2.5 min-h-[44px] rounded-full bg-[var(--surface-elevated)] text-[12px] font-latin font-bold text-[var(--text-muted)]">{r.action} · {r.count}</button>)}
            </div>
        )}
        <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
            <div className="grid grid-cols-12 gap-2 px-3 py-2 text-xs font-arabic font-bold text-[var(--text-muted)] border-b border-[var(--border)] bg-[var(--surface-elevated)]">
                <div className="col-span-3">{tr("الإجراء")}</div>
                <div className="col-span-3">{tr("الأدمن")}</div>
                <div className="col-span-3">{tr("الهدف")}</div>
                <div className="col-span-3">{tr("التاريخ")}</div>
            </div>
            {visible.length === 0 && !loadError ? (
                <div className="p-6 text-center text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد سجلات")}</div>
            ) : visible.map((l, i) => (
                <div key={rowKey(l, i)} className="grid grid-cols-12 gap-2 px-3 py-2 text-xs border-b border-[var(--border)]/40 font-latin" data-testid={`admin-log-${rowKey(l, i)}`}>
                    <div className="col-span-3 font-arabic font-bold text-[var(--text)] truncate">{cleanText(l.action, 120)}</div>
                    <div className="col-span-3 text-[var(--text-muted)] truncate">{cleanText(l.admin_id, 8)}</div>
                    <div className="col-span-3 text-[var(--text-muted)] truncate">{cleanText(l.target_id, 12) || "-"}</div>
                    <div className="col-span-3 text-[var(--text-muted)]">{safeDate(l.ts)}</div>
                </div>
            ))}
        </div>
        </div>
    );
}