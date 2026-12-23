import { useCallback, useEffect, useState } from "react";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { useAuth } from "@/contexts/AuthContext";
import { LifeBuoy, Plus, RefreshCw, Send, ShoppingBag } from "lucide-react";
import LocationPicker from "@/components/LocationPicker";
import { selectionToIds, selectionNames } from "@/lib/locationSelection";
import { SupportTicketThread } from "@/components/account/AccountPanels";
import { WantedMatches } from "@/components/NovelBits";

export default function WorkflowPage({ kind = "buy" }) {
  const { t } = useI18n();
  const { country } = useCountry();
  const { user } = useAuth();
  const [tab, setTab] = useState("board");
  const isBuy = kind === "buy";
  const [rows, setRows] = useState([]);
  const [form, setForm] = useState(isBuy ? { title: "", category: "", subcategory: "", keywords: "", condition: "any", alerts_enabled: true, description: "", budget_min: "", budget_max: "", city: "" } : { subject: "", message: "", category: "general", priority: "normal" });
  const [location, setLocation] = useState({});
  useEffect(() => { setLocation({}); }, [country]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [openTicket, setOpenTicket] = useState(null);
  const [respondRow, setRespondRow] = useState(null);
  const [respondText, setRespondText] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setMessage("");
    const path = isBuy ? (tab === "mine" ? "/buy-requests/mine" : "/buy-requests") : "/support/tickets";
    try { const r = await api.get(path, { params: { country_code: country } }); setRows(Array.isArray(r.data) ? r.data : []); }
    catch (e) { setRows([]); setMessage(e?.response?.data?.detail || t("تعذر تحميل البيانات")); }
    finally { setLoading(false); }
  }, [country, isBuy, t, tab]);
  useEffect(() => { load(); }, [load]);

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setMessage("");
    try { await api.post(isBuy ? "/buy-requests" : "/support/tickets", { ...form, ...(isBuy ? { country_code: country, ...selectionToIds(location), city: selectionNames(location).city || form.city || "", budget_min: form.budget_min === "" ? null : Number(form.budget_min), budget_max: form.budget_max === "" ? null : Number(form.budget_max), keywords: String(form.keywords || "").split(/[,،]/).map((k) => k.trim()).filter(Boolean), subcategory: form.subcategory || null } : {}) }); setMessage(t("تم الحفظ بنجاح")); setForm(isBuy ? { title: "", category: "", subcategory: "", keywords: "", condition: "any", alerts_enabled: true, description: "", budget_min: "", budget_max: "", city: "" } : { subject: "", message: "", category: "general", priority: "normal" }); setLocation({}); await load(); }
    catch (e2) { setMessage(e2?.response?.data?.detail || t("تعذر حفظ البيانات")); }
    finally { setBusy(false); }
  };
  const set = (key, value) => setForm((x) => ({ ...x, [key]: value }));
  // In-app dialog instead of window.prompt (last native prompt in the
  // web app; #406 replaced the rest via lib/appDialog, which this page
  // cannot import until that PR merges, so the dialog lives here).
  const respond = (row) => { setRespondText(""); setRespondRow(row); };
  const submitRespond = async (e) => {
    e.preventDefault();
    const text = respondText.trim();
    if (!respondRow || !text) return;
    try { await api.post(`/buy-requests/${respondRow.id}/respond`, { message: text }); setMessage(t("تم إرسال ردك")); setRespondRow(null); }
    catch (e2) { setMessage(e2?.response?.data?.detail || t("تعذر حفظ البيانات")); }
  };
  return <main className="max-w-5xl mx-auto px-3 sm:px-6 py-5 pb-28">
    <div className="flex items-center justify-between gap-3 mb-5"><div className="flex items-center gap-3"><div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center">{isBuy ? <ShoppingBag className="w-5 h-5" /> : <LifeBuoy className="w-5 h-5" />}</div><div><h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)]">{t(isBuy ? "طلبات الشراء" : "الدعم والمساعدة")}</h1><p className="text-xs text-[var(--text-muted)]">{t(isBuy ? "اطلب منتجًا أو خدمة من البائعين في الدولة المختارة" : "أنشئ تذكرة وتابع حالتها مع فريق الدعم")}</p></div></div><button onClick={load} className="p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={t("تحديث")}><RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /></button></div>
    {message && <div className="mb-4 p-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-sm font-arabic-body">{message}</div>}
    <form onSubmit={submit} className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4 sm:p-6 mb-6 space-y-3">
      {isBuy ? <><input aria-label={t("عنوان الطلب")} required minLength={3} value={form.title} onChange={e => set("title", e.target.value)} placeholder={t("عنوان الطلب")} className="field" /><div className="grid sm:grid-cols-2 gap-3"><input aria-label={t("الفئة")} required value={form.category} onChange={e => set("category", e.target.value)} placeholder={t("الفئة")} className="field" /><span className="text-xs font-arabic-body text-[var(--text-muted)] self-center">{t("اختر المدينة من القائمة بالأسفل")}</span></div><div className="grid sm:grid-cols-2 gap-3"><input aria-label={t("الميزانية من")} type="number" min="0" value={form.budget_min} onChange={e => set("budget_min", e.target.value)} placeholder={t("الميزانية من")} className="field" /><input aria-label={t("الميزانية إلى")} type="number" min="0" value={form.budget_max} onChange={e => set("budget_max", e.target.value)} placeholder={t("الميزانية إلى")} className="field" /></div><div className="grid sm:grid-cols-2 gap-3"><input aria-label={t("كلمات مفتاحية للمطابقة")} value={form.keywords} onChange={e => set("keywords", e.target.value)} placeholder={t("كلمات مفتاحية للمطابقة (افصل بفاصلة)")} className="field" /><select aria-label={t("حالة السلعة المطلوبة")} value={form.condition} onChange={e => set("condition", e.target.value)} className="field"><option value="any">{t("أي حالة")}</option><option value="new">{t("جديد")}</option><option value="used">{t("مستعمل")}</option></select></div><label className="flex items-center gap-2 text-sm font-arabic-body text-[var(--text)]"><input type="checkbox" checked={!!form.alerts_enabled} onChange={e => set("alerts_enabled", e.target.checked)} />{t("نبّهني عند ظهور إعلان مطابق لطلبي")}</label>{country ? <LocationPicker country={country} value={location} onChange={setLocation} /> : null}<textarea aria-label={t("وصف الطلب")} required value={form.description} onChange={e => set("description", e.target.value)} placeholder={t("وصف الطلب")} className="field min-h-28" /></> : <><input aria-label={t("موضوع التذكرة")} required minLength={3} value={form.subject} onChange={e => set("subject", e.target.value)} placeholder={t("موضوع التذكرة")} className="field" /><div className="grid sm:grid-cols-2 gap-3"><select aria-label={t("الفئة")} value={form.category} onChange={e => set("category", e.target.value)} className="field"><option value="general">{t("عام")}</option><option value="account">{t("الحساب")}</option><option value="listing">{t("إعلان")}</option><option value="payment">{t("الدفع")}</option><option value="report">{t("بلاغ")}</option></select><select aria-label={t("الأولوية")} value={form.priority} onChange={e => set("priority", e.target.value)} className="field"><option value="normal">{t("عادي")}</option><option value="high">{t("مرتفع")}</option><option value="urgent">{t("عاجل")}</option></select></div><textarea aria-label={t("اكتب رسالتك")} required value={form.message} onChange={e => set("message", e.target.value)} placeholder={t("اكتب رسالتك")} className="field min-h-28" /></>}
      <button disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 font-arabic font-bold disabled:opacity-50"><Send className="w-4 h-4" />{busy ? t("جاري الحفظ...") : t(isBuy ? "نشر طلب الشراء" : "إرسال التذكرة")}</button>
    </form>
    {isBuy && <div className="flex gap-2 mb-4"><button onClick={() => setTab("board")} className={`rounded-xl px-4 py-2 text-sm font-arabic font-bold border ${tab === "board" ? "bg-[var(--primary)] text-[var(--primary-fg)] border-transparent" : "bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"}`}>{t("طلبات السوق")}</button><button onClick={() => setTab("mine")} className={`rounded-xl px-4 py-2 text-sm font-arabic font-bold border ${tab === "mine" ? "bg-[var(--primary)] text-[var(--primary-fg)] border-transparent" : "bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"}`}>{t("طلباتي")}</button></div>}
    <div className="space-y-3">{!loading && rows.length === 0 && <div className="text-center py-10 text-[var(--text-muted)] font-arabic-body">{t("لا توجد بيانات بعد")}</div>}{rows.map((row) => <article key={row.id} className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4"><div className="flex items-start justify-between gap-3"><div><h2 className="font-arabic font-bold text-[var(--text)]">{row.title || row.subject}</h2><p className="text-sm text-[var(--text-muted)] mt-1">{row.description || row.message}</p></div><span className="text-xs rounded-full px-2.5 py-1 bg-[var(--primary)]/10 text-[var(--primary)]">{row.status}</span></div><div className="mt-3 text-xs text-[var(--text-muted)]">{row.country_code || row.category || ""} · {row.created_at ? new Date(row.created_at).toLocaleString() : ""}</div>{!isBuy && <div className="mt-3"><button onClick={() => setOpenTicket(openTicket === row.id ? null : row.id)} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]" data-testid={`support-open-${row.id}`}>{openTicket === row.id ? t("إخفاء الردود") : t("عرض الردود والرد")}</button>{openTicket === row.id && <SupportTicketThread ticketId={row.id} onReplied={load} />}</div>}{isBuy && tab === "mine" && row.user_id === user?.id && <WantedMatches request={row} onChanged={load} />}{isBuy && tab === "board" && row.user_id !== user?.id && <div className="mt-3"><button onClick={() => respond(row)} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]"><Send className="w-3.5 h-3.5" />{t("رد على الطلب")}</button></div>}</article>)}</div>
    {respondRow && <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-3" role="dialog" aria-modal="true" aria-label={t("اكتب ردك للبائع أو المشتري")}>
      <form onSubmit={submitRespond} className="w-full max-w-md rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-3">
        <label htmlFor="workflow-respond-text" className="font-arabic font-bold text-[var(--text)]">{t("اكتب ردك للبائع أو المشتري")}</label>
        <textarea id="workflow-respond-text" autoFocus required maxLength={2000} value={respondText} onChange={e => setRespondText(e.target.value)} className="field min-h-28 w-full" data-testid="workflow-respond-input" />
        <div className="flex gap-2">
          <button type="submit" disabled={!respondText.trim()} className="flex-1 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2.5 font-arabic font-bold disabled:opacity-50" data-testid="workflow-respond-send">{t("إرسال")}</button>
          <button type="button" onClick={() => setRespondRow(null)} className="flex-1 rounded-xl border border-[var(--border)] px-4 py-2.5 font-arabic font-bold text-[var(--text)]">{t("إلغاء")}</button>
        </div>
      </form>
    </div>}
  </main>;
}
