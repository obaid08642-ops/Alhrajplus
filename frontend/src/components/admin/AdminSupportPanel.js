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
    const [contact, setContact] = useState({ items: [], counts: {}, total: 0 });
    const [cFilter, setCFilter] = useState("");
    const [cError, setCError] = useState(false);
    const loadContact = useCallback(async (offset = 0) => { setCError(false); try { const r = await api.get("/admin/contact-messages", { params: { ...(cFilter ? { status: cFilter } : {}), offset } }); const d = r.data || {}; const items = Array.isArray(d.items) ? d.items : []; setContact((prev) => ({ items: offset ? [...prev.items, ...items] : items, counts: d.counts || {}, total: typeof d.total === "number" ? d.total : items.length })); } catch (_) { setCError(true); } }, [cFilter]);
    useEffect(() => { loadContact(); }, [loadContact]);
    const setContactStatus = async (id, status) => { try { await api.patch(`/admin/contact-messages/${id}`, { status }); loadContact(); } catch (_) { setCError(true); } };
    const statusLabel = (st) => st === "closed" ? tr("مغلقة") : st === "read" ? tr("مقروءة") : tr("مفتوحة");
    return <div className="space-y-3" data-testid="admin-support-panel"><div className="flex items-center justify-between"><div><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("تذاكر الدعم")}</h2><p className="text-xs text-[var(--text-muted)]">{tr("متابعة البلاغات والأسئلة مع سجل الرسائل")}</p></div><button onClick={load} className="p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}><RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /></button></div><div className="grid gap-3">{!loading && rows.length === 0 && <div className="p-8 text-center text-[var(--text-muted)] bg-[var(--surface)] border border-[var(--border)] rounded-2xl">{tr("لا توجد بيانات بعد")}</div>}{rows.map((r) => <article key={r.id} className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)]"><div className="flex justify-between gap-3"><h3 className="font-arabic font-bold text-[var(--text)]">{r.subject}</h3><span className="text-xs text-[var(--primary)]">{r.status}</span></div><p className="text-sm text-[var(--text-muted)] mt-1">{r.message}</p><div className="text-xs text-[var(--text-muted)] mt-2">{r.category} · {r.priority} · {r.id}</div><div className="mt-3"><button onClick={() => setOpenTicket(openTicket === r.id ? null : r.id)} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]" data-testid={`admin-support-open-${r.id}`}>{openTicket === r.id ? tr("إخفاء الردود") : tr("عرض الردود والرد")}</button>{openTicket === r.id && <SupportTicketThread ticketId={r.id} onReplied={load} />}</div></article>)}</div>
        <section className="space-y-3 pt-4" data-testid="admin-contact-messages">
            <div className="flex items-center justify-between"><div><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("رسائل التواصل")}</h2><p className="text-xs text-[var(--text-muted)]">{tr("رسائل نموذج التواصل العامة")}</p></div>
            <div className="flex gap-1">{[["", tr("الكل")], ["open", `${tr("مفتوحة")} (${contact.counts.open || 0})`], ["read", tr("مقروءة")], ["closed", tr("مغلقة")]].map(([v, label]) => <button key={v || "all"} onClick={() => setCFilter(v)} className={`px-2.5 py-1.5 rounded-lg text-xs font-arabic font-bold border ${cFilter === v ? "bg-[var(--primary)] text-white border-transparent" : "border-[var(--border)] text-[var(--text-muted)]"}`}>{label}</button>)}</div></div>
            {cError && <div className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)] text-sm text-[var(--text)]">{tr("تعذر التحميل")} <button onClick={() => loadContact()} className="font-bold text-[var(--primary)]">{tr("إعادة المحاولة")}</button></div>}
            {!cError && contact.items.length === 0 && <div className="p-8 text-center text-[var(--text-muted)] bg-[var(--surface)] border border-[var(--border)] rounded-2xl">{tr("لا توجد بيانات بعد")}</div>}
            {contact.items.map((m) => <article key={m.id} className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)]">
                <div className="flex justify-between gap-3"><h3 className="font-arabic font-bold text-[var(--text)]">{m.subject}</h3><span className="text-xs text-[var(--primary)]">{statusLabel(m.status)}</span></div>
                <p className="text-sm text-[var(--text-muted)] mt-1 whitespace-pre-wrap">{m.message}</p>
                <div className="text-xs text-[var(--text-muted)] mt-2">{m.author_name || ""} · {m.author_email || ""} · {(m.created_at || "").slice(0, 16).replace("T", " ")}</div>
                <div className="flex gap-2 mt-3">
                    {m.status === "open" && <button onClick={() => setContactStatus(m.id, "read")} className="px-3 py-2 rounded-xl text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]">{tr("تحديد كمقروءة")}</button>}
                    {m.status !== "closed" && <button onClick={() => setContactStatus(m.id, "closed")} className="px-3 py-2 rounded-xl text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]">{tr("إغلاق")}</button>}
                    {m.status === "closed" && <button onClick={() => setContactStatus(m.id, "open")} className="px-3 py-2 rounded-xl text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]">{tr("إعادة فتح")}</button>}
                </div>
            </article>)}
            {contact.items.length < contact.total && <button onClick={() => loadContact(contact.items.length)} className="px-3 py-2 rounded-xl text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]" data-testid="admin-contact-more">{tr("عرض المزيد")}</button>}
        </section>
    </div>;
}

