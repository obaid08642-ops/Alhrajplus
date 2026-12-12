import { useState, useEffect, useCallback } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { RefreshCw, Download } from "lucide-react";

export default function ReferralsPanel() {
    const [rows, setRows] = useState([]);
    const [config, setConfig] = useState({ reward_points: 100, enabled: true });
    const [status, setStatus] = useState("");
    const [busy, setBusy] = useState(false);
    const load = useCallback(async () => {
        try { const [r, c] = await Promise.all([api.get("/admin/referrals", { params: { status, limit: 300 } }), api.get("/admin/referrals/config")]); setRows(r.data || []); setConfig(c.data || { reward_points: 100, enabled: true }); } catch (_) { setRows([]); }
    }, [status]);
    useEffect(() => { load(); }, [load]);
    const save = async () => { setBusy(true); try { await api.put("/admin/referrals/config", { reward_points: Number(config.reward_points), enabled: !!config.enabled }); await load(); } finally { setBusy(false); } };
    const qualified = rows.filter((r) => ["qualified", "rewarded"].includes(r.status)).length;
    return (
        <div className="space-y-4" data-testid="admin-referrals-panel">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("الإحالات والنمو")}</h2><p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("المكافأة لا تُحتسب إلا بعد التحقق بالبريد، مع سجل قابل للتدقيق")}</p></div><button onClick={load} className="p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}><RefreshCw className="w-4 h-4" /></button></div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3"><FinanceCard label={tr("السجلات") } value={rows.length} /><FinanceCard label={tr("إحالات مؤهلة")} value={qualified} /><FinanceCard label={tr("النقاط في العرض")} value={rows.reduce((n, r) => n + Number(r.reward_points || 0), 0)} /><FinanceCard label={tr("الحالة")} value={config.enabled ? tr("مفعلة") : tr("متوقفة")} /></div>
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 flex flex-wrap items-end gap-3"><label className="text-sm font-arabic font-bold">{tr("نقاط الدعوة المؤهلة")}<input type="number" min="0" max="100000" value={config.reward_points} onChange={(e) => setConfig({ ...config, reward_points: e.target.value })} className="block mt-1 w-40 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 font-latin" /></label><label className="flex items-center gap-2 text-sm font-arabic"><input type="checkbox" checked={!!config.enabled} onChange={(e) => setConfig({ ...config, enabled: e.target.checked })} /> {tr("تفعيل البرنامج")}</label><button onClick={save} disabled={busy} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl font-arabic font-bold disabled:opacity-50">{busy ? tr("حفظ...") : tr("حفظ الإعدادات")}</button></div>
            <div className="flex gap-2"><select aria-label={tr("الحالة")} value={status} onChange={(e) => setStatus(e.target.value)} className="bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm"><option value="">كل الحالات</option><option value="pending">معلق</option><option value="qualified">مؤهل</option><option value="rewarded">مكافأ</option><option value="rejected">مرفوض</option></select><button onClick={() => { const csv = ["id,inviter_code,invitee_id,status,reward_points,created_at", ...rows.map((r) => [r.id, r.inviter_code, r.invitee_id, r.status, r.reward_points, r.created_at].map((x) => `"${String(x ?? "").replaceAll('"', '""')}"`).join(","))].join("\n"); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })); a.download = "referrals.csv"; a.click(); URL.revokeObjectURL(a.href); }} className="flex items-center gap-2 px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-sm font-arabic"><Download className="w-4 h-4" />{tr("تصدير CSV")}</button></div>
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden"><div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="text-[var(--text-muted)] border-b border-[var(--border)]"><th className="p-3 text-start">ID</th><th className="p-3 text-start">{tr("كود الداعي")}</th><th className="p-3 text-start">{tr("المدعو")}</th><th className="p-3 text-start">{tr("الحالة")}</th><th className="p-3 text-start">{tr("النقاط")}</th><th className="p-3 text-start">{tr("التاريخ")}</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id} className="border-b border-[var(--border)]/50"><td className="p-3 font-mono">{String(r.id).slice(0, 8)}</td><td className="p-3 font-mono">{r.inviter_code}</td><td className="p-3 font-mono">{String(r.invitee_id).slice(0, 8)}</td><td className="p-3">{r.status}</td><td className="p-3 font-latin">{r.reward_points || 0}</td><td className="p-3 font-latin">{r.created_at ? new Date(r.created_at).toLocaleDateString() : "—"}</td></tr>)}{rows.length === 0 && <tr><td colSpan="6" className="p-8 text-center text-[var(--text-muted)]">{tr("لا توجد إحالات بعد")}</td></tr>}</tbody></table></div></div>
        </div>
    );
}

