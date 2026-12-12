import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { Bell, Sparkles, CheckCircle2, Clock, Target, X } from "lucide-react";

export default function AdminNotificationsPanel() {
    const [form, setForm] = useState({ title: "", body: "", target: "all", country_code: "", category: "", inactive_days: 14, url: "", image: "" });
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [suggesting, setSuggesting] = useState(false);
    const [suggestions, setSuggestions] = useState([]);
    const [schedules, setSchedules] = useState([]);
    const [schedAt, setSchedAt] = useState(""); // ISO local datetime
    const [schedBusy, setSchedBusy] = useState(false);

    const loadSchedules = async () => {
        try {
            const { data } = await api.get("/admin/notifications/schedule");
            setSchedules(data || []);
        } catch (_) { setSchedules([]); }
    };
    useEffect(() => { loadSchedules(); }, []);

    const scheduleSend = async () => {
        if (!form.title || !form.body) { toast.error(tr("املأ العنوان والنص")); return; }
        if (!schedAt) { toast.error(tr("اختر تاريخ ووقت الإرسال")); return; }
        const sendDate = new Date(schedAt);
        if (Number.isNaN(sendDate.getTime()) || sendDate <= new Date()) {
            toast.error(tr("اختر وقتاً مستقبلياً")); return;
        }
        setSchedBusy(true);
        try {
            await api.post("/admin/notifications/schedule", {
                ...form,
                send_at: sendDate.toISOString(),
            });
            setSchedAt("");
            setForm({ title: "", body: "", target: "all", country_code: "", category: "", inactive_days: 14, url: "", image: "" });
            await loadSchedules();
            toast.success(tr("تم جدولة الإشعار ✅"));
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذرت الجدولة"));
        } finally { setSchedBusy(false); }
    };

    const cancelSchedule = async (sid) => {
        if (!window.confirm(tr("إلغاء هذا الإشعار المجدول؟"))) return;
        try {
            await api.delete(`/admin/notifications/schedule/${sid}`);
            await loadSchedules();
        } catch (_) { toast.error(tr("فشل الإلغاء")); }
    };

    const send = async () => {
        if (!form.title || !form.body) { toast.error(tr("املأ العنوان والنص")); return; }
        if (!window.confirm(`${tr("سيتم إرسال هذا الإشعار للمستخدمين")} (${form.target}). ${tr("متابعة؟")}`)) return;
        setBusy(true);
        try {
            const { data } = await api.post("/admin/notifications/broadcast", { ...form, idempotency_key: `bcast-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` });
            setResult(data);
            setForm({ title: "", body: "", target: "all", country_code: "", category: "", inactive_days: 14, url: "", image: "" });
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
                            </select>
                        </div>
                        {(form.target === "country" || form.target === "category") && (
                            <div>
                                <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1">{tr("رمز الدولة")}</label>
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
                            <button data-testid="notif-schedule-btn" onClick={scheduleSend} disabled={schedBusy} className="bg-amber-500 text-white px-4 py-2 rounded-full font-arabic font-bold text-xs flex items-center gap-1.5 disabled:opacity-50">
                                <Clock className="w-3.5 h-3.5 inline-block align-[-2px]" /> {schedBusy ? tr("جاري...") : tr("جدولة")}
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
                                        <span className="bg-[var(--primary)]/15 text-[var(--primary)] px-2 py-0.5 rounded-full font-bold"><Target className="w-3 h-3 inline-block align-[-1px]" /> {s.target}</span>
                                    </div>
                                </div>
                                <button data-testid={`cancel-scheduled-${s.id}`} onClick={() => cancelSchedule(s.id)} className="text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 p-1.5 rounded-lg shrink-0" title={tr("إلغاء")}><X className="w-4 h-4" /></button>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

