import { useState, useEffect, useCallback, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { RefreshCw, Download } from "lucide-react";

const cleanText = (value, max = 120) => (typeof value === "string" || typeof value === "number" ? String(value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max) : "");
const safeCount = (value) => { const n = typeof value === "number" || typeof value === "string" ? Number(value) : NaN; return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 1000000000) : 0; };
const safeStatus = (value) => (["pending", "qualified", "rewarded", "rejected"].includes(value) ? value : "");
const safeRows = (value) => {
    if (!Array.isArray(value)) return [];
    const seen = new Set(); const out = [];
    for (const row of value.slice(0, 600)) {
        if (!row || typeof row !== "object") continue;
        const id = cleanText(row.id, 80); if (!id || seen.has(id)) continue; seen.add(id);
        out.push({ id, inviter_code: cleanText(row.inviter_code, 40), invitee_id: cleanText(row.invitee_id, 80), status: safeStatus(row.status), reward_points: Math.min(safeCount(row.reward_points), 100000), created_at: cleanText(row.created_at, 40) });
        if (out.length >= 300) break;
    }
    return out;
};
const safeConfig = (value) => {
    const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return { reward_points: Math.min(safeCount(source.reward_points ?? 100), 100000), enabled: source.enabled !== false };
};
const csvCell = (value) => { let text = cleanText(value, 200); if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; return `"${text.replaceAll('"', '""')}"`; };
function FinanceCard({ label, value }) {
    const shown = typeof value === "number" ? safeCount(value).toLocaleString() : cleanText(value, 40);
    return <div className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5"><div className="font-latin font-black text-xl text-[var(--primary)]">{shown}</div><div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{label}</div></div>;
}

export default function ReferralsPanel() {
    const [rows, setRows] = useState([]);
    const [config, setConfig] = useState({ reward_points: 100, enabled: true });
    const [status, setStatus] = useState("");
    const [busy, setBusy] = useState(false);
    const seqRef = useRef(0); const busyRef = useRef(false);
    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        try { const [r, c] = await Promise.all([api.get("/admin/referrals", { params: { status: safeStatus(status), limit: 300 } }), api.get("/admin/referrals/config")]); if (seq !== seqRef.current) return; setRows(safeRows(r?.data)); setConfig(safeConfig(c?.data)); } catch (_) { if (seq === seqRef.current) setRows([]); }
    }, [status]);
    useEffect(() => { load(); return () => { seqRef.current++; }; }, [load]);
    const save = async () => {
        if (busyRef.current) return; busyRef.current = true; setBusy(true);
        try { const next = safeConfig(config); await api.put("/admin/referrals/config", next); setConfig(next); await load(); } catch (_) { /* keep current values visible */ } finally { busyRef.current = false; setBusy(false); }
    };
    const qualified = rows.filter((r) => ["qualified", "rewarded"].includes(r.status)).length;
    const points = Math.min(rows.reduce((n, r) => n + r.reward_points, 0), 1000000000);
    const formatDate = (value) => { const date = value ? new Date(value) : null; return date && Number.isFinite(date.getTime()) ? date.toLocaleDateString() : "—"; };
    const exportCsv = () => {
        const csv = ["id,inviter_code,invitee_id,status,reward_points,created_at", ...rows.map((r) => [r.id, r.inviter_code, r.invitee_id, r.status, r.reward_points, r.created_at].map(csvCell).join(","))].join("\n");
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        const a = document.createElement("a"); a.href = url; a.download = "referrals.csv"; a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 0);
    };
    return (
        <div className="space-y-4" data-testid="admin-referrals-panel">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("الإحالات والنمو")}</h2><p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("المكافأة لا تُحتسب إلا بعد التحقق بالبريد، مع سجل قابل للتدقيق")}</p></div><button type="button" onClick={load} className="min-h-[48px] min-w-[48px] p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}><RefreshCw className="w-4 h-4" /></button></div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3"><FinanceCard label={tr("السجلات")} value={rows.length} /><FinanceCard label={tr("إحالات مؤهلة")} value={qualified} /><FinanceCard label={tr("النقاط في العرض")} value={points} /><FinanceCard label={tr("الحالة")} value={config.enabled ? tr("مفعلة") : tr("متوقفة")} /></div>
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 flex flex-wrap items-end gap-3"><label className="text-sm font-arabic font-bold">{tr("نقاط الدعوة المؤهلة")}<input type="number" min="0" max="100000" value={config.reward_points} onChange={(e) => setConfig((prev) => ({ ...prev, reward_points: e.target.value }))} className="block mt-1 w-40 min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 font-latin" /></label><label className="flex items-center gap-2 text-sm font-arabic min-h-[48px]"><input type="checkbox" checked={!!config.enabled} onChange={(e) => setConfig((prev) => ({ ...prev, enabled: e.target.checked }))} /> {tr("تفعيل البرنامج")}</label><button type="button" onClick={save} disabled={busy} className="min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl font-arabic font-bold disabled:opacity-50">{busy ? tr("حفظ...") : tr("حفظ الإعدادات")}</button></div>
            <div className="flex gap-2"><select aria-label={tr("الحالة")} value={status} onChange={(e) => setStatus(safeStatus(e.target.value))} className="min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm"><option value="">{tr("كل الحالات")}</option><option value="pending">{tr("معلق")}</option><option value="qualified">{tr("مؤهل")}</option><option value="rewarded">{tr("مكافأ")}</option><option value="rejected">{tr("مرفوض")}</option></select><button type="button" onClick={exportCsv} className="min-h-[48px] flex items-center gap-2 px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-sm font-arabic"><Download className="w-4 h-4" />{tr("تصدير CSV")}</button></div>
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden"><div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="text-[var(--text-muted)] border-b border-[var(--border)]"><th className="p-3 text-start">ID</th><th className="p-3 text-start">{tr("كود الداعي")}</th><th className="p-3 text-start">{tr("المدعو")}</th><th className="p-3 text-start">{tr("الحالة")}</th><th className="p-3 text-start">{tr("النقاط")}</th><th className="p-3 text-start">{tr("التاريخ")}</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id} className="border-b border-[var(--border)]/50"><td className="p-3 font-mono">{r.id.slice(0, 8)}</td><td className="p-3 font-mono">{r.inviter_code}</td><td className="p-3 font-mono">{r.invitee_id.slice(0, 8)}</td><td className="p-3">{r.status}</td><td className="p-3 font-latin">{r.reward_points}</td><td className="p-3 font-latin">{formatDate(r.created_at)}</td></tr>)}{rows.length === 0 && <tr><td colSpan="6" className="p-8 text-center text-[var(--text-muted)]">{tr("لا توجد إحالات بعد")}</td></tr>}</tbody></table></div></div>
        </div>
    );
}
