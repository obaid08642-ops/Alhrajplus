import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { Bell, Sparkles, CheckCircle2, Clock, Target, X } from "lucide-react";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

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
    const [templateName, setTemplateName] = useState("");
    const [editingTemplateId, setEditingTemplateId] = useState(null);
    const [editingScheduleId, setEditingScheduleId] = useState(null);
    const [preview, setPreview] = useState(null);

    // Clean payload: omit empty optionals so the backend's
    // fail-closed audience validation sees exactly what was chosen.
    const payload = () => {
        const out = { title: form.title, body: form.body, target: form.target };
        if (form.country_code) out.country_code = form.country_code;
        if (form.target === "category" && form.category) out.category = form.category;
        if (form.target === "inactive") out.inactive_days = form.inactive_days || 14;
        if (form.target === "user" && form.user_id) out.user_id = form.user_id;
        if (form.url) out.url = form.url;
        if (form.image) out.image = form.image;
        return out;
    };
    const resetForm = () => {
        setForm({ title: "", body: "", target: "all", country_code: "", category: "", inactive_days: 14, user_id: "", url: "", image: "" });
        setRecurrence("none"); setEditingScheduleId(null);
        setEditingTemplateId(null); setTemplateName(""); setPreview(null);
    };
    const loadTemplates = async () => {
        try {
            const { data } = await api.get("/admin/notifications/templates");
            setTemplates(data.templates || []);
        } catch (_) { setTemplates([]); }
    };
    const applyTemplate = (t) => {
        setForm({ title: t.title || "", body: t.body || "", target: t.target || "all",
            country_code: t.country_code || "", category: t.category || "",
            inactive_days: t.inactive_days || 14, user_id: t.user_id || "",
            url: t.url || "", image: t.image || "" });
        setRecurrence(t.recurrence || "none");
        setTemplateName(t.builtin ? "" : (t.name || ""));
        setEditingTemplateId(t.builtin ? null : t.id);
        setEditingScheduleId(null); setPreview(null);
        toast.success(tr("تم تطبيق القالب — راجع ثم أرسل أو جدوِل"));
    };
    const saveTemplate = async () => {
        if (!form.title || !form.body) { toast.error(tr("املأ العنوان والنص")); return; }
        const name = templateName.trim() || form.title.slice(0, 80);
        try {
            const body = { ...payload(), name, recurrence };
            if (editingTemplateId) await api.put(`/admin/notifications/templates/${editingTemplateId}`, body);
            else await api.post("/admin/notifications/templates", body);
            await loadTemplates();
            toast.success(tr("تم حفظ القالب ✅"));
        } catch (e) { toast.error(e.response?.data?.detail || tr("تعذر حفظ القالب")); }
    };
    const deleteTemplate = async (t) => {
        if (!await confirmDialog(`${tr("حذف القالب؟")} ${t.name}`)) return;
        try {
            await api.delete(`/admin/notifications/templates/${t.id}`);
            if (editingTemplateId === t.id) resetForm();
            await loadTemplates();
        } catch (e) { toast.error(e.response?.data?.detail || tr("تعذر حذف القالب")); }
    };
    const previewAudience = async () => {
        try {
            const { title, body, url, image, ...audience } = payload();
            const { data } = await api.post("/admin/notifications/audience-preview", audience);
            setPreview(data);
        } catch (e) { toast.error(e.response?.data?.detail || tr("تعذرت معاينة الجمهور")); }
    };
    const editSchedule = (sch) => {
        setForm({ title: sch.title || "", body: sch.body || "", target: sch.target || "all",
            country_code: sch.country_code || "", category: sch.category || "",
            inactive_days: sch.inactive_days || 14, user_id: sch.user_id || "",
            url: sch.url || "", image: sch.image || "" });
        setRecurrence(sch.recurrence || "none");
        const d = new Date(sch.send_at);
        const pad = (n) => String(n).padStart(2, "0");
        setSchedAt(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
        setEditingScheduleId(sch.id); setPreview(null);
        toast.success(tr("عدّل ثم اضغط حفظ التعديل"));
    };

    const loadSchedules = async () => {
        try {
            const { data } = await api.get("/admin/notifications/schedule");
            setSchedules(data || []);
        } catch (_) { setSchedules([]); }
    };
    useEffect(() => { loadSchedules(); loadTemplates(); }, []);

    const scheduleSend = async () => {
        if (!form.title || !form.body) { toast.error(tr("املأ العنوان والنص")); return; }
        if (!schedAt) { toast.error(tr("اختر تاريخ ووقت الإرسال")); return; }
        const sendDate = new Date(schedAt);
        if (Number.isNaN(sendDate.getTime()) || sendDate <= new Date()) {
            toast.error(tr("اختر وقتاً مستقبلياً")); return;
        }
        setSchedBusy(true);
        try {
            if (editingScheduleId) {
                await api.patch(`/admin/notifications/schedule/${editingScheduleId}`, {
                    ...payload(), send_at: sendDate.toISOString(), recurrence,
                });
                toast.success(tr("تم حفظ تعديل الإشعار المجدول ✅"));
            } else {
                await api.post("/admin/notifications/schedule", {
                    ...payload(),
                    send_at: sendDate.toISOString(),
                    recurrence,
                    idempotency_key: `sched-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
                });
                toast.success(tr("تم جدولة الإشعار ✅"));
            }
            setSchedAt("");
            resetForm();
            await loadSchedules();
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذرت الجدولة"));
        } finally { setSchedBusy(false); }
    };

    const cancelSchedule = async (sid) => {
        if (!await confirmDialog(tr("إلغاء هذا الإشعار المجدول؟"))) return;
        try {
            await api.delete(`/admin/notifications/schedule/${sid}`);
            await loadSchedules();
        } catch (_) { toast.error(tr("فشل الإلغاء")); }
    };

    const send = async () => {
        if (!form.title || !form.body) { toast.error(tr("املأ العنوان والنص")); return; }
        if (!await confirmDialog(`${tr("سيتم إرسال هذا الإشعار للمستخدمين")} (${form.target}). ${tr("متابعة؟")}`)) return;
        setBusy(true);
        try {
            const { data } = await api.post("/admin/notifications/broadcast", { ...payload(), idempotency_key: `bcast-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` });
            setResult(data);
            resetForm();
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر الإرسال"));
        } finally { setBusy(false); }
    };

    const suggest = async () => {
        setSuggesting(true);
        try {
            const { data } = await api.get("/admin/notifications/ai-suggest");
            setSuggestions(data.suggestions || []);
            if (!data.suggestions?.length) toast.error(tr("لم يتم توليد اقتراحات"));
        } catch (_) {
            toast.error(tr("تعذر توليد الاقتراحات"));
        } finally { setSuggesting(false); }
    };

    const [testing, setTesting] = useState(false);
    const sendTest = async () => {
        setTesting(true);
        try {
            const { data } = await api.post("/admin/notifications/test");
            toast.success(`${tr("✅ تم إرسال الإشعار التجريبي إلى حسابك")}\n\nExpo: ${data?.push?.expo ?? 0}  •  Web: ${data?.push?.web ?? 0}`);
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر إرسال الإشعار التجريبي"));
        } finally { setTesting(false); }
    };

    return (
        <div className="space-y-4">
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <div className="flex items-center gap-2 mb-3">
                    <Bell className="w-5 h-5 text-[var(--primary)]" />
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
                        <input aria-label={tr("🔥 عرض اليوم!")} data-testid="notif-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={100} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" placeholder={tr("🔥 عرض اليوم!")} />
                    </div>
                    <div>
                        <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("النص")}</label>
                        <textarea aria-label={tr("اكتشف صفقات حصرية على الإعلانات الجديدة!")} data-testid="notif-body" rows={3} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} maxLength={500} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" placeholder={tr("اكتشف صفقات حصرية على الإعلانات الجديدة!")} />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("رابط الفتح (Deep Link)")}</label>
                            <input aria-label={tr("رابط الفتح (Deep Link)")} data-testid="notif-url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} maxLength={300} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)] font-latin" placeholder="/listing/abc123  •  /auctions  •  https://..." />
                            <p className="text-[10px] text-[var(--text-muted)] font-arabic-body mt-1">{tr("اتركه فارغاً ليُفتح التطبيق على الرئيسية")}</p>
                        </div>
                        <div>
                            <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("صورة (اختياري)")}</label>
                            <input aria-label={tr("صورة (اختياري)")} data-testid="notif-image" type="url" value={form.image} onChange={(e) => setForm({ ...form, image: e.target.value })} maxLength={400} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)] font-latin" placeholder="https://res.cloudinary.com/.../image.jpg" />
                            {form.image && <img src={form.image} alt={form.title || ""} loading="lazy" decoding="async" className="mt-2 max-h-24 rounded-xl border border-[var(--border)]" onError={(e) => { e.currentTarget.style.display = "none"; }} />}
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("الجمهور المستهدف")}</label>
                            <select aria-label={tr("الجمهور المستهدف")} data-testid="notif-target" value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]">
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
                                <input aria-label={tr("رمز الدولة")} value={form.country_code} onChange={(e) => setForm({ ...form, country_code: e.target.value.toUpperCase() })} maxLength={2} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" placeholder="SA / AE / KW..." />
                            </div>
                        )}
                        {form.target === "category" && (
                            <div>
                                <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("التصنيف")}</label>
                                <input aria-label={tr("التصنيف")} data-testid="notif-category" value={form.category || ""} onChange={(e) => setForm({ ...form, category: e.target.value })} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" placeholder="cars / electronics ..." />
                            </div>
                        )}
                        {form.target === "inactive" && (
                            <div>
                                <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("غير نشطين منذ (أيام)")}</label>
                                <input aria-label={tr("غير نشطين منذ (أيام)")} data-testid="notif-inactive-days" type="number" min="1" max="365" value={form.inactive_days || 14} onChange={(e) => setForm({ ...form, inactive_days: parseInt(e.target.value || "14", 10) })} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" />
                            </div>
                        )}
                        {form.target === "user" && (
                            <div>
                                <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("معرّف المستخدم")}</label>
                                <input aria-label={tr("معرّف المستخدم")} data-testid="notif-user-id" value={form.user_id || ""} onChange={(e) => setForm({ ...form, user_id: e.target.value })} maxLength={100} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] outline-none focus:border-[var(--primary)] text-[var(--text)]" placeholder="user_id" />
                            </div>
                        )}
                    </div>
                    <div className="flex gap-2 flex-wrap">
                        <button data-testid="notif-send" onClick={send} disabled={busy} className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center gap-2 disabled:opacity-50">
                            <Bell className="w-4 h-4" /> {busy ? tr("جاري الإرسال...") : tr("إرسال للجميع")}
                        </button>
                        <button data-testid="notif-ai-suggest" onClick={suggest} disabled={suggesting} className="bg-gradient-to-r from-[var(--primary)] to-[var(--accent)] text-white px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center gap-2 disabled:opacity-50">
                            <Sparkles className="w-4 h-4" /> {suggesting ? tr("AI يفكر...") : tr("اقتراحات AI")}
                        </button>
                        <button data-testid="notif-test-btn" onClick={sendTest} disabled={testing} className="bg-[var(--success)] text-white px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center gap-2 disabled:opacity-50" title={tr("إرسال إشعار تجريبي لحسابك فقط")}>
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
                            <select aria-label={tr("التكرار")} data-testid="notif-recurrence" value={recurrence} onChange={(e) => setRecurrence(e.target.value)} className="bg-[var(--surface-elevated)] rounded-xl px-2 py-2 text-xs border border-[var(--border)] outline-none text-[var(--text)]">
                                <option value="none">{tr("بدون تكرار")}</option>
                                <option value="daily">{tr("يومي")}</option>
                                <option value="weekly">{tr("أسبوعي")}</option>
                            </select>
                            <button data-testid="notif-schedule-btn" onClick={scheduleSend} disabled={schedBusy} className="bg-amber-500 text-white px-4 py-2 rounded-full font-arabic font-bold text-xs flex items-center gap-1.5 disabled:opacity-50">
                                <Clock className="w-3.5 h-3.5 inline-block align-[-2px]" /> {schedBusy ? tr("جاري...") : editingScheduleId ? tr("حفظ التعديل") : tr("جدولة")}
                            </button>
                            {editingScheduleId && (
                                <button data-testid="notif-edit-cancel" onClick={() => { resetForm(); setSchedAt(""); }} className="px-3 py-2 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-bold text-[var(--text)]">{tr("إلغاء التعديل")}</button>
                            )}
                        </div>
                    </div>
                    <div className="flex gap-2 flex-wrap items-center">
                        <button data-testid="notif-preview-btn" onClick={previewAudience} className="px-4 py-2 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-bold text-[var(--text)] flex items-center gap-1.5">
                            <Target className="w-3.5 h-3.5" /> {tr("معاينة الجمهور")}
                        </button>
                        {preview && (
                            <span data-testid="notif-preview-result" className="text-xs font-arabic-body text-[var(--text-muted)]">
                                {tr("سيصل إلى")} {preview.will_receive} {tr("مستخدم")} • {tr("أجهزة الدفع")} {preview.push_devices}
                                {preview.skipped_optout ? ` • ${tr("مستبعد لإيقاف الإشعارات")} ${preview.skipped_optout}` : ""}
                            </span>
                        )}
                        <div className="flex items-center gap-2 ms-auto">
                            <input aria-label={tr("اسم القالب")} data-testid="notif-template-name" value={templateName} onChange={(e) => setTemplateName(e.target.value)} maxLength={80} placeholder={tr("اسم القالب")} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-xs border border-[var(--border)] outline-none text-[var(--text)]" />
                            <button data-testid="notif-template-save" onClick={saveTemplate} className="px-4 py-2 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-bold text-[var(--text)]">
                                {editingTemplateId ? tr("حفظ تعديل القالب") : tr("حفظ كقالب")}
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            {suggestions.length > 0 && (
                <div className="bg-gradient-to-br from-[var(--primary)]/10 to-[var(--accent)]/10 rounded-2xl p-4 border border-[var(--primary)]/30">
                    <h3 className="font-arabic font-black text-base text-[var(--text)] mb-2 flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-[var(--primary)]" /> {tr("اقتراحات الذكاء الاصطناعي")}
                    </h3>
                    <div className="space-y-2">
                        {suggestions.map((s, i) => (
                            <div key={i} className="bg-[var(--surface)] rounded-xl p-3 border border-[var(--border)]">
                                <div className="font-arabic font-bold text-sm text-[var(--text)] mb-1">{s.title}</div>
                                <div className="text-xs text-[var(--text-muted)] font-arabic-body mb-2">{s.body}</div>
                                <button onClick={() => setForm({ ...form, title: s.title, body: s.body })} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1 rounded-full text-xs font-bold font-arabic">{tr("استخدم هذا")}</button>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Saved + builtin templates */}
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <div className="flex items-center justify-between mb-3">
                    <h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("قوالب الإشعارات")} <span className="text-xs text-[var(--text-muted)]">({templates.length})</span></h3>
                    <button onClick={loadTemplates} className="text-xs text-[var(--primary)] font-arabic font-bold hover:underline">{tr("تحديث")}</button>
                </div>
                {templates.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body text-center py-3">{tr("لا توجد قوالب محفوظة بعد.")}</p>
                ) : (
                    <div className="space-y-2">
                        {templates.map((t) => (
                            <div key={t.id} data-testid={`template-${t.id}`} className="bg-[var(--surface-elevated)] rounded-xl p-3 border border-[var(--border)] flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{t.name}</div>
                                    <div className="text-xs text-[var(--text-muted)] font-arabic-body line-clamp-2 mt-0.5">{t.title} — {t.body}</div>
                                    <div className="flex items-center gap-2 mt-2 flex-wrap text-[10px] font-arabic-body">
                                        <span className="bg-[var(--primary)]/15 text-[var(--primary)] px-2 py-0.5 rounded-full font-bold">{t.target}{t.country_code ? ` • ${t.country_code}` : ""}</span>
                                        {t.recurrence && t.recurrence !== "none" && <span className="bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full font-bold">{t.recurrence === "daily" ? tr("يومي") : tr("أسبوعي")}</span>}
                                        {t.builtin && <span className="bg-[var(--surface)] px-2 py-0.5 rounded-full font-bold text-[var(--text-muted)]">{tr("جاهز")}</span>}
                                    </div>
                                </div>
                                <div className="flex gap-1 shrink-0">
                                    <button data-testid={`template-apply-${t.id}`} onClick={() => applyTemplate(t)} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1 rounded-full text-xs font-bold font-arabic">{tr("استخدم هذا")}</button>
                                    {!t.builtin && (
                                        <button data-testid={`template-delete-${t.id}`} onClick={() => deleteTemplate(t)} className="text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 p-1.5 rounded-lg" title={tr("حذف")}><X className="w-4 h-4" /></button>
                                    )}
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
                    <button onClick={loadSchedules} className="text-xs text-[var(--primary)] font-arabic font-bold hover:underline">{tr("تحديث")}</button>
                </div>
                {schedules.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body text-center py-3">{tr("لا توجد إشعارات مجدولة حالياً.")}</p>
                ) : (
                    <div className="space-y-2">
                        {schedules.map((s) => (
                            <div key={s.id} data-testid={`scheduled-${s.id}`} className="bg-[var(--surface-elevated)] rounded-xl p-3 border border-[var(--border)] flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{s.title}</div>
                                    <div className="text-xs text-[var(--text-muted)] font-arabic-body line-clamp-2 mt-0.5">{s.body}</div>
                                    <div className="flex items-center gap-2 mt-2 flex-wrap text-[10px] font-arabic-body">
                                        <span className="bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full font-bold"><Clock className="w-3 h-3 inline-block align-[-1px]" /> {new Date(s.send_at).toLocaleString("ar")}</span>
                                        <span className="bg-[var(--primary)]/15 text-[var(--primary)] px-2 py-0.5 rounded-full font-bold"><Target className="w-3 h-3 inline-block align-[-1px]" /> {s.target}{s.country_code ? ` • ${s.country_code}` : ""}</span>
                                        {s.recurrence && s.recurrence !== "none" && <span className="bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full font-bold">{s.recurrence === "daily" ? tr("يومي") : tr("أسبوعي")}</span>}
                                    </div>
                                </div>
                                <div className="flex gap-1 shrink-0">
                                    <button data-testid={`edit-scheduled-${s.id}`} onClick={() => editSchedule(s)} className="bg-[var(--surface)] border border-[var(--border)] px-3 py-1 rounded-full text-xs font-bold font-arabic text-[var(--text)]">{tr("تعديل")}</button>
                                    <button data-testid={`cancel-scheduled-${s.id}`} onClick={() => cancelSchedule(s.id)} className="text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 p-1.5 rounded-lg" title={tr("إلغاء")}><X className="w-4 h-4" /></button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

