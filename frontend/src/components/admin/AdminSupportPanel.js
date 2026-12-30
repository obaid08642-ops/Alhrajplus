import { useState, useEffect, useCallback, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { RefreshCw } from "lucide-react";
import { SupportTicketThread } from "@/components/account/AccountPanels";
import AdminLoadError from "@/components/admin/AdminLoadError";


const isRec=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,max=500)=>typeof v==="string"?v.slice(0,max):(typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"");
const safeId=(v)=>{const t=safeText(v,128).trim();return /^[A-Za-z0-9_-]{1,128}$/.test(t)?t:"";};
const safeStatus=(v)=>v==="closed"||v==="read"?v:"open";
const safeCount=(v)=>{const n=Number(v);return Number.isFinite(n)?Math.min(1000000000,Math.max(0,Math.floor(n))):0;};
const safeRows=(v)=>{if(!Array.isArray(v))return[];const seen=new Set();const out=[];for(const r of v.slice(0,500)){if(!isRec(r))continue;const id=safeId(r.id);if(!id||seen.has(id))continue;seen.add(id);out.push({id,subject:safeText(r.subject,300),message:safeText(r.message,4000),status:safeText(r.status,64),category:safeText(r.category,128),priority:safeText(r.priority,64)});if(out.length>=200)break;}return out;};
const safeItems=(v)=>{if(!Array.isArray(v))return[];const seen=new Set();const out=[];for(const m of v.slice(0,1000)){if(!isRec(m))continue;const id=safeId(m.id);if(!id||seen.has(id))continue;seen.add(id);out.push({id,subject:safeText(m.subject,300),message:safeText(m.message,4000),status:safeStatus(m.status),author_name:safeText(m.author_name,200),author_email:safeText(m.author_email,320),created_at:safeText(m.created_at,64)});if(out.length>=300)break;}return out;};
const safeContact=(d,prev,offset)=>{const rec=isRec(d)?d:{};const items=safeItems(rec.items);const merged=offset?safeItems([...(prev?.items||[]),...items]):items;const counts=isRec(rec.counts)?{open:safeCount(rec.counts.open),read:safeCount(rec.counts.read),closed:safeCount(rec.counts.closed)}:{};return{items:merged,counts,total:Math.max(merged.length,safeCount(rec.total))};};

export default function AdminSupportPanel() {
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [openTicket, setOpenTicket] = useState(null);
    const [loadError, setLoadError] = useState("");
    const loadSeq = useRef(0); const contactSeq = useRef(0); const busyRef = useRef(new Set()); const [, setBusyTick] = useState(0);
    const load = useCallback(async () => { const seq = ++loadSeq.current; setLoading(true); setLoadError(""); try { const r = await api.get("/support/tickets"); if (seq === loadSeq.current) setRows(safeRows(r?.data)); } catch (e) { if (seq === loadSeq.current) { setRows([]); setLoadError(safeText(e?.response?.data?.detail, 300) || tr("تعذر تحميل البيانات")); } } finally { if (seq === loadSeq.current) setLoading(false); } }, []);
    useEffect(() => { load(); }, [load]);
    const [contact, setContact] = useState({ items: [], counts: {}, total: 0 });
    const [cFilter, setCFilter] = useState("");
    const [cError, setCError] = useState(false);
    const loadContact = useCallback(async (offset = 0) => { const seq = ++contactSeq.current; const safeOffset = safeCount(offset); setCError(false); try { const r = await api.get("/admin/contact-messages", { params: { ...(["open","read","closed"].includes(cFilter) ? { status: cFilter } : {}), offset: safeOffset } }); if (seq !== contactSeq.current) return; setContact((prev) => safeContact(r?.data, prev, safeOffset)); } catch (_) { if (seq === contactSeq.current) setCError(true); } }, [cFilter]);
    useEffect(() => { loadContact(); }, [loadContact]);
    const setContactStatus = async (id, status) => { const safe = safeId(id); if (!safe || !["open","read","closed"].includes(status) || busyRef.current.has(safe)) return; busyRef.current.add(safe); setBusyTick((x) => x + 1); try { await api.patch(`/admin/contact-messages/${encodeURIComponent(safe)}`, { status }); loadContact(); } catch (_) { setCError(true); } finally { busyRef.current.delete(safe); setBusyTick((x) => x + 1); } };
    const statusLabel = (st) => st === "closed" ? tr("مغلقة") : st === "read" ? tr("مقروءة") : tr("مفتوحة");
    return <div className="space-y-3" data-testid="admin-support-panel"><div className="flex items-center justify-between"><div><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("تذاكر الدعم")}</h2><p className="text-xs text-[var(--text-muted)]">{tr("متابعة البلاغات والأسئلة مع سجل الرسائل")}</p></div><button type="button" onClick={load} className="min-h-[48px] min-w-[48px] inline-flex items-center justify-center p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}><RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /></button></div><div className="grid gap-3">{loadError && !loading && <AdminLoadError message={loadError} onRetry={load} testId="support-load-error" />}{!loading && !loadError && rows.length === 0 && <div className="p-8 text-center text-[var(--text-muted)] bg-[var(--surface)] border border-[var(--border)] rounded-2xl">{tr("لا توجد بيانات بعد")}</div>}{rows.map((r) => <article key={r.id} className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)]"><div className="flex justify-between gap-3"><h3 className="font-arabic font-bold text-[var(--text)]">{r.subject}</h3><span className="text-xs text-[var(--primary)]">{r.status}</span></div><p className="text-sm text-[var(--text-muted)] mt-1">{r.message}</p><div className="text-xs text-[var(--text-muted)] mt-2">{r.category} · {r.priority} · {r.id}</div><div className="mt-3"><button type="button" onClick={() => setOpenTicket(openTicket === r.id ? null : r.id)} className="min-h-[48px] inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]" data-testid={`admin-support-open-${r.id}`}>{openTicket === r.id ? tr("إخفاء الردود") : tr("عرض الردود والرد")}</button>{openTicket === r.id && <SupportTicketThread ticketId={r.id} onReplied={load} />}</div></article>)}</div>
        <section className="space-y-3 pt-4" data-testid="admin-contact-messages">
            <div className="flex items-center justify-between"><div><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("رسائل التواصل")}</h2><p className="text-xs text-[var(--text-muted)]">{tr("رسائل نموذج التواصل العامة")}</p></div>
            <div className="flex gap-1">{[["", tr("الكل")], ["open", `${tr("مفتوحة")} (${contact.counts.open || 0})`], ["read", tr("مقروءة")], ["closed", tr("مغلقة")]].map(([v, label]) => <button type="button" key={v || "all"} onClick={() => setCFilter(["open","read","closed"].includes(v) ? v : "")} className={`min-h-[48px] px-2.5 py-1.5 rounded-lg text-xs font-arabic font-bold border ${cFilter === v ? "bg-[var(--primary)] text-white border-transparent" : "border-[var(--border)] text-[var(--text-muted)]"}`}>{label}</button>)}</div></div>
            {cError && <div className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)] text-sm text-[var(--text)]">{tr("تعذر التحميل")} <button type="button" onClick={() => loadContact()} className="min-h-[48px] px-2 font-bold text-[var(--primary)]">{tr("إعادة المحاولة")}</button></div>}
            {!cError && contact.items.length === 0 && <div className="p-8 text-center text-[var(--text-muted)] bg-[var(--surface)] border border-[var(--border)] rounded-2xl">{tr("لا توجد بيانات بعد")}</div>}
            {contact.items.map((m) => <article key={m.id} className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)]">
                <div className="flex justify-between gap-3"><h3 className="font-arabic font-bold text-[var(--text)]">{m.subject}</h3><span className="text-xs text-[var(--primary)]">{statusLabel(m.status)}</span></div>
                <p className="text-sm text-[var(--text-muted)] mt-1 whitespace-pre-wrap">{m.message}</p>
                <div className="text-xs text-[var(--text-muted)] mt-2">{m.author_name || ""} · {m.author_email || ""} · {(m.created_at || "").slice(0, 16).replace("T", " ")}</div>
                <div className="flex gap-2 mt-3">
                    {m.status === "open" && <button type="button" disabled={busyRef.current.has(m.id)} onClick={() => setContactStatus(m.id, "read")} className="min-h-[48px] px-3 py-2 rounded-xl text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]">{tr("تحديد كمقروءة")}</button>}
                    {m.status !== "closed" && <button type="button" disabled={busyRef.current.has(m.id)} onClick={() => setContactStatus(m.id, "closed")} className="min-h-[48px] px-3 py-2 rounded-xl text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]">{tr("إغلاق")}</button>}
                    {m.status === "closed" && <button type="button" disabled={busyRef.current.has(m.id)} onClick={() => setContactStatus(m.id, "open")} className="min-h-[48px] px-3 py-2 rounded-xl text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]">{tr("إعادة فتح")}</button>}
                </div>
            </article>)}
            {contact.items.length < contact.total && <button type="button" onClick={() => loadContact(contact.items.length)} className="min-h-[48px] px-3 py-2 rounded-xl text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]" data-testid="admin-contact-more">{tr("عرض المزيد")}</button>}
        </section>
    </div>;
}

