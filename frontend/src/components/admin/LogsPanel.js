import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";

export default function LogsPanel() {
    const [logs, setLogs] = useState([]);
    const [loading, setLoading] = useState(true);
    useEffect(() => {
        api.get("/admin/logs", { params: { limit: 200 } }).then(({ data }) => setLogs(data || [])).finally(() => setLoading(false));
    }, []);
    if (loading) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    return (
        <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
            <div className="grid grid-cols-12 gap-2 px-3 py-2 text-[11px] font-arabic font-bold text-[var(--text-muted)] border-b border-[var(--border)] bg-[var(--surface-elevated)]">
                <div className="col-span-3">{tr("الإجراء")}</div>
                <div className="col-span-3">{tr("الأدمن")}</div>
                <div className="col-span-3">{tr("الهدف")}</div>
                <div className="col-span-3">{tr("التاريخ")}</div>
            </div>
            {logs.length === 0 ? (
                <div className="p-6 text-center text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد سجلات")}</div>
            ) : logs.map((l) => (
                <div key={l.id} className="grid grid-cols-12 gap-2 px-3 py-2 text-xs border-b border-[var(--border)]/40 font-latin" data-testid={`admin-log-${l.id}`}>
                    <div className="col-span-3 font-arabic font-bold text-[var(--text)] truncate">{l.action}</div>
                    <div className="col-span-3 text-[var(--text-muted)] truncate">{l.admin_id?.slice(0, 8)}</div>
                    <div className="col-span-3 text-[var(--text-muted)] truncate">{l.target_id?.slice(0, 12) || "-"}</div>
                    <div className="col-span-3 text-[var(--text-muted)]">{new Date(l.ts).toLocaleString()}</div>
                </div>
            ))}
        </div>
    );
}

