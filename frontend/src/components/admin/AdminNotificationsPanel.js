import { useState, useEffect, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { Bell, Sparkles, CheckCircle2, Clock, Target, X } from "lucide-react";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import AdminLoadError from "@/components/admin/AdminLoadError";


// Malformed-payload guards: template/schedule/suggestion rows and form
// values (templates bypass input maxLength) are not trusted shapes.
const isRecord=(v)=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,cap)=>{const t=typeof v==="string"?v:(typeof v==="number"&&Number.isFinite(v)?String(v):"");return t.slice(0,cap);};
const safeId=(v)=>{const t=safeText(v,128).trim();return t;};
const clampInt=(v,lo,hi,fb)=>{const n=typeof v==="string"&&v.trim()?Number(v):v;return typeof n==="number"&&Number.isFinite(n)?Math.min(hi,Math.max(lo,Math.floor(n))):fb;};
const errText=(e,fb)=>{const d=e?.response?.data?.detail;return typeof d==="string"&&d.trim()?d.slice(0,300):fb;};
const TARGETS=["all","verified","unverified","country","category","inactive","user"];
const RECURRENCES=["none","daily","weekly"];
const normTarget=(v)=>TARGETS.includes(v)?v:"all";
const normRecurrence=(v)=>RECURRENCES.includes(v)?v:"none";
const normCountry=(v)=>{const t=safeText(v,2).toUpperCase();return /^[A-Z]{2}$/.test(t)?t:"";};
const normForm=(src)=>{const r=isRecord(src)?src:{};return{title:safeText(r.title,100),body:safeText(r.body,500),target:normTarget(r.target),country_code:normCountry(r.country_code),category:safeText(r.category_slug||r.category,64).trim(),inactive_days:clampInt(r.inactive_days,1,365,14),user_id:safeText(r.user_id,128).trim(),url:safeText(r.url,300).trim(),image:safeText(r.image,400).trim()};};
const normRows=(list,cap,map)=>{if(!Array.isArray(list))return[];const seen=new Set(),out=[];for(const row of list){if(out.length>=cap)break;if(!isRecord(row))continue;const id=safeId(row.id);if(!id||seen.has(id))continue;seen.add(id);out.push(map(row,id));}return out;};
// Stored notification templates (kind overlays): {id,key,locale,
// category,title,body,active}. The old broadcast-preset shape
// {name,target,recurrence} never matched the server contract, so
// "save as template" 400'd on every save (post-768 audit).
const TEMPLATE_LOCALES=["ar","en","ur","hi","bn","fr"];
const normTemplates=(list)=>normRows(list,100,(t,id)=>({id,key:safeText(t.key,100).trim(),locale:TEMPLATE_LOCALES.includes(t.locale)?t.locale:"ar",title:safeText(t.title,200),body:safeText(t.body,1000),active:t.active===1||t.active===true})).filter((t)=>t.key);
const normBuiltinKeys=(list)=>{if(!Array.isArray(list))return[];const out=[];for(const t of list){if(isRecord(t)&&t.builtin===true){const k=safeText(t.key,100).trim();if(k&&!out.includes(k))out.push(k);}}return out.slice(0,100);};
const normSchedules=(list)=>normRows(list,100,(t,id)=>({...normForm(t),id,send_at:(typeof t.send_at==="string"||typeof t.send_at==="number")&&!Number.isNaN(new Date(t.send_at).getTime())?t.send_at:"",recurrence:normRecurrence(t.recurrence)}));
const normSuggestions=(list)=>{if(!Array.isArray(list))return[];return list.filter(isRecord).slice(0,20).map((x)=>({title:safeText(x.title,100),body:safeText(x.body,500)}));};
const normPreview=(d)=>isRecord(d)?{will_receive:clampInt(d.will_receive,0,1000000000,0),push_devices:clampInt(d.push_devices,0,1000000000,0),skipped_optout:clampInt(d.skipped_optout,0,1000000000,0)}:null;
const normResult=(d)=>isRecord(d)?{sent:clampInt(d.sent,0,1000000000,0),target:normTarget(d.target)}:null;

export default function AdminNotificationsPanel() {
    const [form, setForm] = useState({ title: "", body: "", target: "all", country_code: "", category: "", inactive_days: 14, user_id: "", url: "", image: "" });
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [suggesting, setSuggesting] = useState(false);
    const [suggestions, setSuggestions] = useState([]);
    const [schedules, setSchedules] = useState([]);
    const [schedAt, setSchedAt] = useState(""); // ISO local datetime
    const [schedBusy, setSchedBusy] = useState(false);
    const [recurrence, setRecurrence] = useState("none");
    const [templates, setTemplates] = useState([]);
    const [templatesError, setTemplatesError] = useState("");
    const [schedulesError, setSchedulesError] = useState("");
    const [templateKey, setTemplateKey] = useState("");
    const [templateLocale, setTemplateLocale] = useState("ar");
    const [builtinKeys, setBuiltinKeys] = useState([]);
    const [editingTemplateId, setEditingTemplateId] = useState(null);
    const [editingScheduleId, setEditingScheduleId] = useState(null);
    const [preview, setPreview] = useState(null);
    const guardRef = useRef(new Set());
    const loadSeqRef = useRef({ templates: 0, schedules: 0 });
    const acquire = (key) => { if (guardRef.current.has(key)) return false; guardRef.current.add(key); return true; };
    const release = (key) => guardRef.current.delete(key);

    // Clean payload: omit empty optionals so the backend's
    // fail-closed audience validation sees exactly what was chosen.
    const payload = () => {
        const f = normForm(form);
        const out = { title: f.title, body: f.body, target: f.target };
        if (f.country_code) out.country_code = f.country_code;
        if (f.target === "category" && f.category) out.category = f.category;
        if (f.target === "inactive") out.inactive_days = f.inactive_days;
        if (f.target === "user" && f.user_id) out.user_id = f.user_id;
        if (f.url) out.url = f.url;
        if (f.image) out.image = f.image;
        return out;
    };
    const resetForm = () => {
        setForm({ title: "", body: "", target: "all", country_code: "", category: "", inactive_days: 14, user_id: "", url: "", image: "" });
        setRecurrence("none"); setEditingScheduleId(null);
        setEditingTemplateId(null); setTemplateKey(""); setTemplateLocale("ar"); setPreview(null);
    };
    const loadTemplates = async () => {
        const seq = ++loadSeqRef.current.templates;
        setTemplatesError("");
        try {
            const { data } = await api.get("/admin/notifications/templates");
            if (seq === loadSeqRef.current.templates) {
                setTemplates(normTemplates(isRecord(data) ? data.items : null));
                setBuiltinKeys(normBuiltinKeys(isRecord(data) ? data.templates : null));
            }
        } catch (e) { if (seq === loadSeqRef.current.templates) { setTemplates([]); setTemplatesError(errText(e, tr("تعذر تحميل البيانات"))); } }
    };
    const applyTemplate = (raw) => {
        if (!isRecord(raw)) return;
        const t = normTemplates([raw])[0];
        if (!t) return;
        setForm((f) => ({ ...f, title: safeText(t.title, 100), body: safeText(t.body, 500) }));
        setTemplateKey(t.key);
        setTemplateLocale(t.locale);
        setEditingTemplateId(t.id);
        setEditingScheduleId(null); setPreview(null);
        toast.success(tr("تم تطبيق القالب — راجع ثم أرسل أو جدوِل"));
    };
    const saveTemplate = async () => {
        if (!form.title || !form.body) { toast.error(tr("املأ العنوان والنص")); return; }
        const key = safeText(templateKey, 100).trim();
        if (!key) { toast.error(tr("تعذر حفظ القالب")); return; }
        if (!acquire("save-template")) return;
        try {
            const editId = safeId(editingTemplateId);
            if (editId) {
                await api.put(`/admin/notifications/templates/${encodeURIComponent(editId)}`,
                    { title: safeText(form.title, 200), body: safeText(form.body, 1000) });
            } else {
                await api.post("/admin/notifications/templates", {
                    key, locale: TEMPLATE_LOCALES.includes(templateLocale) ? templateLocale : "ar",
                    title: safeText(form.title, 200), body: safeText(form.body, 1000),
                    category: "broadcast",
                });
            }
            await loadTemplates();
            toast.success(tr("تم حفظ القالب"));
        } catch (e) { toast.error(errText(e, tr("تعذر حفظ القالب"))); }
        finally { release("save-template"); }
    };
    const toggleTemplateActive = async (t) => {
        const id = isRecord(t) ? safeId(t.id) : "";
        if (!id || !acquire(`toggle-template-${id}`)) return;
        try {
            await api.put(`/admin/notifications/templates/${encodeURIComponent(id)}`,
                { active: !t.active });
            await loadTemplates();
        } catch (e) { toast.error(errText(e, tr("تعذر حفظ القالب"))); }
        finally { release(`toggle-template-${id}`); }
    };
    const deleteTemplate = async (t) => {
        const id = isRecord(t) ? safeId(t.id) : "";
        if (!id || !acquire(`delete-template-${id}`)) return;
        try {
            if (!await confirmDialog(`${tr("حذف القالب؟")} ${safeText(t.key, 100)}`)) return;
            await api.delete(`/admin/notifications/templates/${encodeURIComponent(id)}`);
            if (editingTemplateId === id) resetForm();
            await loadTemplates();
        } catch (e) { toast.error(errText(e, tr("تعذر حذف القالب"))); }
        finally { release(`delete-template-${id}`); }
    };
    const previewAudience = async () => {
        if (!acquire("preview")) return;
        try {
            const { title, body, url, image, ...audience } = payload();
            const { data } = await api.post("/admin/notifications/audience-preview", audience);
            setPreview(normPreview(data));
        } catch (e) { toast.error(errText(e, tr("تعذرت معاينة الجمهور"))); }
        finally { release("preview"); }
    };
    const editSchedule = (raw) => {
        if (!isRecord(raw)) return;
        const sch = { ...normForm(raw), id: safeId(raw.id), recurrence: normRecurrence(raw.recurrence) };
        setForm(normForm(sch));
        setRecurrence(sch.recurrence);
        const d = (typeof raw.send_at === "string" || typeof raw.send_at === "number") ? new Date(raw.send_at) : new Date(NaN);
        if (!Number.isNaN(d.getTime())) {
            const pad = (n) => String(n).padStart(2, "0");
            setSchedAt(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
        } else setSchedAt("");
        setEditingScheduleId(sch.id || null); setPreview(null);
        toast.success(tr("عدّل ثم اضغط حفظ التعديل"));
    };

    const loadSchedules = async () => {
        const seq = ++loadSeqRef.current.schedules;
        setSchedulesError("");
        try {
            const { data } = await api.get("/admin/notifications/schedule");
            if (seq === loadSeqRef.current.schedules) setSchedules(normSchedules(data));
        } catch (e) { if (seq === loadSeqRef.current.schedules) { setSchedules([]); setSchedulesError(errText(e, tr("تعذر تحميل البيانات"))); } }
    };
    useEffect(() => { loadSchedules(); loadTemplates(); }, []);

    const scheduleSend = async () => {
        if (!form.title || !form.body) { toast.error(tr("املأ العنوان والنص")); return; }
        if (!schedAt) { toast.error(tr("اختر تاريخ ووقت الإرسال")); return; }
        const sendDate = new Date(schedAt);
        if (Number.isNaN(sendDate.getTime()) || sendDate <= new Date()) {
            toast.error(tr("اختر وقتاً مستقبلياً")); return;
        }
        if (!acquire("schedule")) return;
        setSchedBusy(true);
        try {
            const editId = safeId(editingScheduleId);
            if (editId) {
                await api.patch(`/admin/notifications/schedule/${encodeURIComponent(editId)}`, {
                    ...payload(), send_at: sendDate.toISOString(), recurrence: normRecurrence(recurrence),
                });
                toast.success(tr("تم حفظ تعديل الإشعار المجدول"));
            } else {
                await api.post("/admin/notifications/schedule", {
                    ...payload(),
                    send_at: sendDate.toISOString(),
                    recurrence: normRecurrence(recurrence),
                    idempotency_key: `sched-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
                });
                toast.success(tr("تم جدولة الإشعار"));
            }
            setSchedAt("");
            resetForm();
            await loadSchedules();
        } catch (e) {
            toast.error(errText(e, tr("تعذرت الجدولة")));
        } finally { setSchedBusy(false); release("schedule"); }
    };

    const cancelSchedule = async (rawId) => {
        const sid = safeId(rawId);
        if (!sid || !acquire(`cancel-schedule-${sid}`)) return;
        try {
            if (!await confirmDialog(tr("إلغاء هذا الإشعار المجدول؟"))) return;
            await api.delete(`/admin/notifications/schedule/${encodeURIComponent(sid)}`);
            await loadSchedules();
        } catch (_) { toast.error(tr("فشل الإلغاء")); }
        finally { release(`cancel-schedule-${sid}`); }
    };

    const send = async () => {
        if (!form.title || !form.body) { toast.error(tr("املأ العنوان والنص")); return; }
        if (!acquire("send")) return;
        try {
            if (!await confirmDialog(`${tr("سيتم إرسال هذا الإشعار للمستخدمين")} (${normTarget(form.target)}). ${tr("متابعة؟")}`)) return;
            setBusy(true);
            const { data } = await api.post("/admin/notifications/broadcast", { ...payload(), idempotency_key: `bcast-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` });
            setResult(normResult(data));
            resetForm();
        } catch (e) {
            toast.error(errText(e, tr("تعذر الإرسال")));
        } finally { setBusy(false); release("send"); }
    };

    const suggest = async () => {
        if (!acquire("suggest")) return;
        setSuggesting(true);
        try {
            const { data } = await api.get("/admin/notifications/ai-suggest");
            const list = normSuggestions(isRecord(data) ? data.suggestions : null);
            setSuggestions(list);
            if (!list.length) toast.error(tr("لم يتم توليد اقتراحات"));
        } catch (_) {
            toast.error(tr("تعذر توليد الاقتراحات"));
        } finally { setSuggesting(false); release("suggest"); }
    };

    const [testing, setTesting] = useState(false);
    const sendTest = async () => {
        if (!acquire("send-test")) return;
        setTesting(true);
        try {
            const { data } = await api.post("/admin/notifications/test");
            const push = isRecord(data) && isRecord(data.push) ? data.push : {};
            toast.success(`${tr("تم إرسال الإشعار التجريبي إلى حسابك")}\n\nExpo: ${clampInt(push.expo, 0, 1000000, 0)}  •  Web: ${clampInt(push.web, 0, 1000000, 0)}`);
        } catch (e) {
            toast.error(errText(e, tr("تعذر إرسال الإشعار التجريبي")));
        } finally { setTesting(false); release("send-test"); }
    };

    return (
        <div className="space-y-4">
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <div className="flex items-center gap-2 mb-3">
                    <Bell className="w-5 h-5 text-[var(--primary-text)]" />
                    <h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("إرسال إشعار جماعي")}</h3>
                </div>
                {result && (
                    <div className="bg-[var(--success)]/10 text-[var(--success)] rounded-xl p-3 text-sm font-arabic-body mb-3">
                        <CheckCircle2 className="w-4 h-4 inline-block align-[-2px]" /> {tr("تم إرسال الإشعار إلى")} {result.sent} {tr("مستخدم")} ({result.target})
                    </div>
                )}
                <div className="space-y-3">
                    <div>
                        <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("العنوان")}</label>
                        <input aria-label={tr("عرض اليوم!")} data-testid="notif-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value.slice(0, 100) })} maxLength={100} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" placeholder={tr("عرض اليوم!")} />
                    </div>
                    <div>
                        <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("النص")}</label>
                        <textarea aria-label={tr("اكتشف صفقات حصرية على الإعلانات الجديدة!")} data-testid="notif-body" rows={3} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value.slice(0, 500) })} maxLength={500} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" placeholder={tr("اكتشف صفقات حصرية على الإعلانات الجديدة!")} />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("رابط الفتح (Deep Link)")}</label>
                            <input aria-label={tr("رابط الفتح (Deep Link)")} data-testid="notif-url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value.slice(0, 300) })} maxLength={300} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)] font-latin" placeholder="/listing/abc123  •  /auctions  •  https://..." />
                            <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{tr("اتركه فارغاً ليُفتح التطبيق على الرئيسية")}</p>
                        </div>
                        <div>
                            <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("صورة (اختياري)")}</label>
                            <input aria-label={tr("صورة (اختياري)")} data-testid="notif-image" type="url" value={form.image} onChange={(e) => setForm({ ...form, image: e.target.value.slice(0, 400) })} maxLength={400} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)] font-latin" placeholder="https://res.cloudinary.com/.../image.jpg" />
                            {form.image && <img src={form.image} alt={form.title || ""} loading="lazy" decoding="async" width={384} height={192} className="mt-2 max-h-24 rounded-xl border border-[var(--border)]" onError={(e) => { e.currentTarget.style.display = "none"; }} />}
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("الجمهور المستهدف")}</label>
                            <select aria-label={tr("الجمهور المستهدف")} data-testid="notif-target" value={form.target} onChange={(e) => setForm({ ...form, target: normTarget(e.target.value) })} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]">
                                <option value="all">{tr("جميع المستخدمين")}</option>
                                <option value="verified">{tr("الموثقون فقط")}</option>
                                <option value="unverified">{tr("غير الموثقين")}</option>
                                <option value="country">{tr("حسب الدولة")}</option>
                                <option value="category">{tr("حسب التصنيف")}</option>
                                <option value="inactive">{tr("غير النشطين")}</option>
                                <option value="user">{tr("شخص واحد")}</option>
                            </select>
                        </div>
                        {(
                            <div>
                                <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{(form.target === "country" || form.target === "category") ? tr("رمز الدولة") : tr("رمز الدولة (اختياري — لحصر الإرسال في دولة)")}</label>
                                <input aria-label={tr("رمز الدولة")} value={form.country_code} onChange={(e) => setForm({ ...form, country_code: e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2) })} maxLength={2} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" placeholder="SA / AE / KW..." />
                            </div>
                        )}
                        {form.target === "category" && (
                            <div>
                                <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("التصنيف")}</label>
                                <input aria-label={tr("التصنيف")} data-testid="notif-category" value={form.category || ""} onChange={(e) => setForm({ ...form, category: e.target.value.slice(0, 64) })} maxLength={64} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" placeholder="cars / electronics ..." />
                            </div>
                        )}
                        {form.target === "inactive" && (
                            <div>
                                <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("غير نشطين منذ (أيام)")}</label>
                                <input aria-label={tr("غير نشطين منذ (أيام)")} data-testid="notif-inactive-days" type="number" inputMode="numeric" min="1" max="365" value={form.inactive_days || 14} onChange={(e) => setForm({ ...form, inactive_days: clampInt(parseInt(e.target.value || "14", 10), 1, 365, 14) })} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" />
                            </div>
                        )}
                        {form.target === "user" && (
                            <div>
                                <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("معرّف المستخدم")}</label>
                                <input aria-label={tr("معرّف المستخدم")} data-testid="notif-user-id" value={form.user_id || ""} onChange={(e) => setForm({ ...form, user_id: e.target.value.slice(0, 128) })} maxLength={128} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" placeholder="user_id" />
                            </div>
                        )}
                    </div>
                    <div className="flex gap-2 flex-wrap">
                        <button type="button" data-testid="notif-send" onClick={send} disabled={busy} className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 min-h-[48px] rounded-full font-arabic font-bold text-sm flex items-center gap-2 disabled:opacity-50">
                            <Bell className="w-4 h-4" /> {busy ? tr("جاري الإرسال...") : tr("إرسال للجميع")}
                        </button>
                        <button type="button" data-testid="notif-ai-suggest" onClick={suggest} disabled={suggesting} className="bg-[var(--primary)] text-[var(--on-primary)] px-5 py-2.5 min-h-[48px] rounded-full font-arabic font-bold text-sm flex items-center gap-2 disabled:opacity-50">
                            <Sparkles className="w-4 h-4" /> {suggesting ? tr("AI يفكر...") : tr("اقتراحات AI")}
                        </button>
                        <button type="button" data-testid="notif-test-btn" onClick={sendTest} disabled={testing} className="bg-[var(--success)] text-[var(--on-success)] px-5 py-2.5 min-h-[48px] rounded-full font-arabic font-bold text-sm flex items-center gap-2 disabled:opacity-50" title={tr("إرسال إشعار تجريبي لحسابك فقط")}>
                            <Bell className="w-4 h-4" /> {testing ? tr("جاري...") : tr("إشعار تجريبي")}
                        </button>
                        <div className="flex items-center gap-2 ms-auto">
                            <input
                                aria-label={tr("موعد الإرسال")} data-testid="notif-schedule-at"
                                type="datetime-local"
                                value={schedAt}
                                onChange={(e) => setSchedAt(e.target.value)}
                                className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-xs border border-[var(--border)] outline-none text-[var(--text)] font-arabic-body"
                            />
                            <select aria-label={tr("التكرار")} data-testid="notif-recurrence" value={recurrence} onChange={(e) => setRecurrence(normRecurrence(e.target.value))} className="bg-[var(--surface-elevated)] rounded-xl px-2 py-2 text-xs border border-[var(--border)] outline-none text-[var(--text)]">
                                <option value="none">{tr("بدون تكرار")}</option>
                                <option value="daily">{tr("يومي")}</option>
                                <option value="weekly">{tr("أسبوعي")}</option>
                            </select>
                            <button type="button" data-testid="notif-schedule-btn" onClick={scheduleSend} disabled={schedBusy} className="bg-[var(--warning)] text-[var(--on-warning)] px-4 py-2 min-h-[48px] rounded-full font-arabic font-bold text-xs flex items-center gap-1.5 disabled:opacity-50">
                                <Clock className="w-4 h-4 inline-block align-[-2px]" /> {schedBusy ? tr("جاري...") : editingScheduleId ? tr("حفظ التعديل") : tr("جدولة")}
                            </button>
                            {editingScheduleId && (
                                <button type="button" data-testid="notif-edit-cancel" onClick={() => { resetForm(); setSchedAt(""); }} className="px-3 py-2 min-h-[48px] rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-bold text-[var(--text)]">{tr("إلغاء التعديل")}</button>
                            )}
                        </div>
                    </div>
                    <div className="flex gap-2 flex-wrap items-center">
                        <button type="button" data-testid="notif-preview-btn" onClick={previewAudience} className="px-4 py-2 min-h-[48px] rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-bold text-[var(--text)] flex items-center gap-1.5">
                            <Target className="w-4 h-4" /> {tr("معاينة الجمهور")}
                        </button>
                        {preview && (
                            <span data-testid="notif-preview-result" className="text-xs font-arabic-body text-[var(--text-muted)]">
                                {tr("سيصل إلى")} {preview.will_receive} {tr("مستخدم")} • {tr("أجهزة الدفع")} {preview.push_devices}
                                {preview.skipped_optout ? ` • ${tr("مستبعد لإيقاف الإشعارات")} ${preview.skipped_optout}` : ""}
                            </span>
                        )}
                        <div className="flex items-center gap-2 ms-auto">
                            <select aria-label={tr("قوالب الإشعارات")} data-testid="notif-template-key" dir="ltr" value={templateKey} onChange={(e) => { setTemplateKey(e.target.value); setEditingTemplateId(null); }} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-xs border border-[var(--border)] outline-none text-[var(--text)]">
                                <option value="">{tr("قوالب الإشعارات")}</option>
                                {builtinKeys.map((k) => <option key={k} value={k}>{k}</option>)}
                            </select>
                            <select aria-label="locale" data-testid="notif-template-locale" dir="ltr" value={templateLocale} onChange={(e) => { setTemplateLocale(e.target.value); setEditingTemplateId(null); }} className="bg-[var(--surface-elevated)] rounded-xl px-2 py-2 text-xs border border-[var(--border)] outline-none text-[var(--text)]">
                                {TEMPLATE_LOCALES.map((l) => <option key={l} value={l}>{l}</option>)}
                            </select>
                            <button type="button" data-testid="notif-template-save" onClick={saveTemplate} className="px-4 py-2 min-h-[48px] rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-bold text-[var(--text)]">
                                {editingTemplateId ? tr("حفظ تعديل القالب") : tr("حفظ كقالب")}
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            {suggestions.length > 0 && (
                <div className="bg-[var(--primary)] rounded-2xl p-4 border border-[var(--primary)]/30">
                    <h3 className="font-arabic font-black text-base text-[var(--text)] mb-2 flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-[var(--primary-text)]" /> {tr("اقتراحات الذكاء الاصطناعي")}
                    </h3>
                    <div className="space-y-2">
                        {suggestions.map((s, i) => (
                            <div key={i} className="bg-[var(--surface)] rounded-xl p-3 border border-[var(--border)]">
                                <div className="font-arabic font-bold text-sm text-[var(--text)] mb-1">{s.title}</div>
                                <div className="text-xs text-[var(--text-muted)] font-arabic-body mb-2">{s.body}</div>
                                <button type="button" onClick={() => setForm({ ...form, title: safeText(s.title, 100), body: safeText(s.body, 500) })} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1 min-h-[48px] rounded-full text-xs font-bold font-arabic">{tr("استخدم هذا")}</button>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Saved + builtin templates */}
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <div className="flex items-center justify-between mb-3">
                    <h3 className="font-arabic font-bold text-base text-[var(--text)]">{tr("قوالب الإشعارات")} <span className="text-xs text-[var(--text-muted)]">({templates.length})</span></h3>
                    <button type="button" onClick={loadTemplates} className="text-xs text-[var(--primary-text)] font-arabic font-bold hover:underline min-h-[48px] min-w-[48px] px-2">{tr("تحديث")}</button>
                </div>
                {templatesError ? (
                    <AdminLoadError message={templatesError} onRetry={loadTemplates} testId="templates-load-error" />
                ) : templates.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body text-center py-3">{tr("لا توجد قوالب محفوظة بعد.")}</p>
                ) : (
                    <div className="space-y-2">
                        {templates.map((t) => (
                            <div key={t.id} data-testid={`template-${t.id}`} className="bg-[var(--surface-elevated)] rounded-xl p-3 border border-[var(--border)] flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                    <div className="font-bold text-sm text-[var(--text)] truncate" dir="ltr">{t.key} • {t.locale}</div>
                                    <div className="text-xs text-[var(--text-muted)] font-arabic-body line-clamp-2 mt-0.5">{t.title} — {t.body}</div>
                                    <div className="flex items-center gap-2 mt-2 flex-wrap text-xs font-arabic-body">
                                        <span className="bg-[var(--primary)]/15 text-[var(--primary-text)] px-2 py-0.5 rounded-full font-bold">{t.active ? tr("مفعّل") : tr("معطّل")}</span>
                                    </div>
                                </div>
                                <div className="flex gap-1 shrink-0">
                                    <button type="button" data-testid={`template-apply-${t.id}`} onClick={() => applyTemplate(t)} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1 min-h-[48px] rounded-full text-xs font-bold font-arabic">{tr("استخدم هذا")}</button>
                                    <button type="button" data-testid={`template-toggle-${t.id}`} onClick={() => toggleTemplateActive(t)} className="bg-[var(--surface)] border border-[var(--border)] px-3 py-1 min-h-[48px] rounded-full text-xs font-bold font-arabic text-[var(--text)]">{t.active ? tr("إيقاف") : tr("تفعيل")}</button>
                                    <button type="button" data-testid={`template-delete-${t.id}`} onClick={() => deleteTemplate(t)} className="text-[var(--danger)] hover:bg-[var(--danger-bg)] hover:bg-[var(--danger)]/20 p-1.5 rounded-lg min-h-[48px] min-w-[48px] inline-flex items-center justify-center" title={tr("حذف")}><X className="w-4 h-4" /></button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* Scheduled broadcasts list (queue) */}
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <div className="flex items-center justify-between mb-3">
                    <h3 className="font-arabic font-black text-base text-[var(--text)] flex items-center gap-2">
                        <Clock className="w-4 h-4 inline-block align-[-2px]" /> {tr("الإشعارات المجدولة")} <span className="text-xs text-[var(--text-muted)]">({schedules.length})</span>
                    </h3>
                    <button type="button" onClick={loadSchedules} className="text-xs text-[var(--primary-text)] font-arabic font-bold hover:underline min-h-[48px] min-w-[48px] px-2">{tr("تحديث")}</button>
                </div>
                {schedulesError ? (
                    <AdminLoadError message={schedulesError} onRetry={loadSchedules} testId="schedules-load-error" />
                ) : schedules.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body text-center py-3">{tr("لا توجد إشعارات مجدولة حالياً.")}</p>
                ) : (
                    <div className="space-y-2">
                        {schedules.map((s) => (
                            <div key={s.id} data-testid={`scheduled-${s.id}`} className="bg-[var(--surface-elevated)] rounded-xl p-3 border border-[var(--border)] flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{s.title}</div>
                                    <div className="text-xs text-[var(--text-muted)] font-arabic-body line-clamp-2 mt-0.5">{s.body}</div>
                                    <div className="flex items-center gap-2 mt-2 flex-wrap text-xs font-arabic-body">
                                        <span className="bg-[var(--warning)]/15 text-[var(--warning)] px-2 py-0.5 rounded-full font-bold"><Clock className="w-3.5 h-3.5 inline-block align-[-1px]" /> {s.send_at ? new Date(s.send_at).toLocaleString("ar") : ""}</span>
                                        <span className="bg-[var(--primary)]/15 text-[var(--primary-text)] px-2 py-0.5 rounded-full font-bold"><Target className="w-3.5 h-3.5 inline-block align-[-1px]" /> {s.target}{s.country_code ? ` • ${s.country_code}` : ""}</span>
                                        {s.recurrence && s.recurrence !== "none" && <span className="bg-[var(--warning)]/15 text-[var(--warning)] px-2 py-0.5 rounded-full font-bold">{s.recurrence === "daily" ? tr("يومي") : tr("أسبوعي")}</span>}
                                    </div>
                                </div>
                                <div className="flex gap-1 shrink-0">
                                    <button type="button" data-testid={`edit-scheduled-${s.id}`} onClick={() => editSchedule(s)} className="bg-[var(--surface)] border border-[var(--border)] px-3 py-1 min-h-[48px] rounded-full text-xs font-bold font-arabic text-[var(--text)]">{tr("تعديل")}</button>
                                    <button type="button" data-testid={`cancel-scheduled-${s.id}`} onClick={() => cancelSchedule(s.id)} className="text-[var(--danger)] hover:bg-[var(--danger-bg)] hover:bg-[var(--danger)]/20 p-1.5 rounded-lg min-h-[48px] min-w-[48px] inline-flex items-center justify-center" title={tr("إلغاء")}><X className="w-4 h-4" /></button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

