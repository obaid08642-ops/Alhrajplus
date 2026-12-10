import { useState, useEffect, useCallback } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { RefreshCw } from "lucide-react";
import { SupportTicketThread } from "@/components/account/AccountPanels";

export default function AdminSupportPanel() {
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [openTicket, setOpenTicket] = useState(null);
    const load = useCallback(async () => { setLoading(true); try { const r = await api.get("/support/tickets"); setRows(Array.isArray(r.data) ? r.data : []); } catch (_) { setRows([]); } finally { setLoading(false); } }, []);
    useEffect(() => { load(); }, [load]);
    return <div className="space-y-3" data-testid="admin-support-panel"><div className="flex items-center justify-between"><div><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("تذاكر الدعم")}</h2><p className="text-xs text-[var(--text-muted)]">{tr("متابعة البلاغات والأسئلة مع سجل الرسائل")}</p></div><button onClick={load} className="p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}><RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /></button></div><div className="grid gap-3">{!loading && rows.length === 0 && <div className="p-8 text-center text-[var(--text-muted)] bg-[var(--surface)] border border-[var(--border)] rounded-2xl">{tr("لا توجد بيانات بعد")}</div>}{rows.map((r) => <article key={r.id} className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)]"><div className="flex justify-between gap-3"><h3 className="font-arabic font-bold text-[var(--text)]">{r.subject}</h3><span className="text-xs text-[var(--primary)]">{r.status}</span></div><p className="text-sm text-[var(--text-muted)] mt-1">{r.message}</p><div className="text-xs text-[var(--text-muted)] mt-2">{r.category} · {r.priority} · {r.id}</div><div className="mt-3"><button onClick={() => setOpenTicket(openTicket === r.id ? null : r.id)} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]" data-testid={`admin-support-open-${r.id}`}>{openTicket === r.id ? tr("إخفاء الردود") : tr("عرض الردود والرد")}</button>{openTicket === r.id && <SupportTicketThread ticketId={r.id} onReplied={load} />}</div></article>)}</div></div>;
}

