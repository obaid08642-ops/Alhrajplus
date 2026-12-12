import { useState, useEffect, useCallback } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { RefreshCw } from "lucide-react";

export default function AIProvidersPanel() {
    const [rows, setRows] = useState([]);
    const [rotation, setRotation] = useState("");
    const [config, setConfig] = useState({ mode: "automatic", primary: "", rotation_enabled: true, fallback_enabled: true, max_attempts: 3, quota_threshold_pct: 90, cooldown_seconds: 60, order: [], providers: {} });
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState("");
    const [error, setError] = useState("");
    const [usage, setUsage] = useState(null);
    const [usageDays, setUsageDays] = useState(30);
    const load = useCallback(async () => {
        setLoading(true); setError("");
        try {
            const [r, c, u] = await Promise.all([api.get("/ai/providers/status"), api.get("/admin/ai/config"), api.get(`/admin/ai/usage-report?days=${usageDays}`).catch(() => ({ data: null }))]);
            setUsage(u.data || null);
            setRows(Array.isArray(r.data?.providers) ? r.data.providers : []);
            setRotation(r.data?.rotation || "");
            setConfig(c.data || { mode: "automatic", primary: "", rotation_enabled: true, fallback_enabled: true, max_attempts: 3, quota_threshold_pct: 90, cooldown_seconds: 60, order: [], providers: {} });
        } catch (e) {
            setRows([]); setError(e?.response?.data?.detail || tr("تعذر تحميل حالة مزودي الذكاء الاصطناعي"));
        } finally { setLoading(false); }
    }, [usageDays]);
    useEffect(() => { load(); }, [load]);
    const patchProvider = (name, patch) => setConfig((old) => ({ ...old, providers: { ...old.providers, [name]: { ...(old.providers?.[name] || {}), ...patch } } }));
    const saveConfig = async () => { setSaving(true); setSaved(""); try { await api.put("/admin/ai/config", config); setSaved(tr("تم حفظ إعدادات AI")); await load(); } catch (e) { setError(e?.response?.data?.detail || tr("تعذر حفظ إعدادات AI")); } finally { setSaving(false); } };
    return <div className="space-y-4" data-testid="admin-ai-providers-panel">
        <div className="flex items-center justify-between gap-3">
            <div><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("مزودو الذكاء الاصطناعي")}</h2><p className="text-xs text-[var(--text-muted)]">{tr("التدوير والاستخدام والأخطاء من الخادم")}</p></div>
            <button onClick={load} className="p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" title={tr("تحديث")}><RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /></button>
        </div>
        {error && <div className="p-3 rounded-xl bg-red-500/10 text-red-600 text-sm">{error}</div>}
        <div className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-sm space-y-3"><div className="flex flex-wrap items-center gap-2"><b>{tr("ترتيب التدوير")}</b><input aria-label={tr("ترتيب التدوير")} value={(config.order || []).join(", ")} onChange={(e) => setConfig({ ...config, order: e.target.value.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean) })} placeholder={rotation || "gemini, grok"} className="flex-1 min-w-[220px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 font-mono text-xs" /></div><div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs"><label>{tr("الوضع")}<select value={config.mode || "automatic"} onChange={(e) => setConfig({ ...config, mode: e.target.value })} className="block w-full mt-1 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1"><option value="automatic">Automatic</option><option value="priority">Priority</option><option value="manual">Manual + fallback</option></select></label><label>{tr("المزود الأساسي")}<input value={config.primary || ""} onChange={(e) => setConfig({ ...config, primary: e.target.value.toLowerCase() })} className="block w-full mt-1 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1" /></label><label>{tr("أقصى محاولات") }<input type="number" min="1" max="20" value={config.max_attempts ?? 3} onChange={(e) => setConfig({ ...config, max_attempts: Number(e.target.value) })} className="block w-full mt-1 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1 font-latin" /></label><label>{tr("عتبة الحصة %")}<input type="number" min="0" max="100" value={config.quota_threshold_pct ?? 90} onChange={(e) => setConfig({ ...config, quota_threshold_pct: Number(e.target.value) })} className="block w-full mt-1 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1 font-latin" /></label></div><div className="flex flex-wrap gap-4 text-xs"><label className="inline-flex items-center gap-2"><input type="checkbox" checked={config.rotation_enabled !== false} onChange={(e) => setConfig({ ...config, rotation_enabled: e.target.checked })} />{tr("التدوير التلقائي")}</label><label className="inline-flex items-center gap-2"><input type="checkbox" checked={config.fallback_enabled !== false} onChange={(e) => setConfig({ ...config, fallback_enabled: e.target.checked })} />{tr("fallback عند الفشل")}</label></div><p className="text-xs text-[var(--text-muted)]">{tr("تحكم إداري غير سري؛ مفاتيح API تبقى في متغيرات الخادم ولا تُحفظ هنا")}</p><div className="flex items-center gap-2"><button onClick={saveConfig} disabled={saving} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50">{saving ? tr("حفظ...") : tr("حفظ إعدادات AI")}</button>{saved && <span className="text-xs text-emerald-600">{saved}</span>}</div></div>
        <div className="grid gap-3">{!loading && rows.length === 0 && <div className="p-8 text-center text-[var(--text-muted)] bg-[var(--surface)] border border-[var(--border)] rounded-2xl">{tr("لا يوجد مزود AI مفعّل")}</div>}{rows.map((r) => <article key={r.name} className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)]"><div className="flex items-start justify-between gap-3"><div><h3 className="font-bold text-[var(--text)]">{r.name} <span className="text-xs text-[var(--text-muted)]">{r.model || "—"}</span></h3><p className="text-xs text-[var(--text-muted)]">{r.configured ? tr("مهيأ") : tr("غير مهيأ")} · {r.enabled ? tr("مفعّل") : tr("متوقف")}</p></div><span className={`text-xs px-2 py-1 rounded-full ${r.last_status === "success" ? "bg-emerald-500/10 text-emerald-600" : "bg-amber-500/10 text-amber-700"}`}>{r.last_status || tr("لم يستخدم بعد")}</span></div><div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3 text-xs"><div><span className="text-[var(--text-muted)]">{tr("الطلبات")}</span><b className="block font-latin">{r.requests || 0}</b></div><div><span className="text-[var(--text-muted)]">{tr("التوكنات")}</span><b className="block font-latin">{r.total_tokens || 0}</b></div><div><span className="text-[var(--text-muted)]">{tr("الأخطاء")}</span><b className="block font-latin">{r.errors || 0} ({Math.round((r.failure_rate || 0) * 100)}%)</b></div><label><span className="text-[var(--text-muted)]">{tr("الحد اليومي")}</span><input type="number" min="0" value={config.providers?.[r.name]?.daily_limit ?? r.daily_limit ?? ""} onChange={(e) => patchProvider(r.name, { daily_limit: Number(e.target.value) })} className="block w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1 font-latin" /></label></div><div className="mt-3 flex flex-wrap items-center gap-3 text-xs"><label className="inline-flex items-center gap-2"><input type="checkbox" checked={config.providers?.[r.name]?.enabled ?? r.enabled} onChange={(e) => patchProvider(r.name, { enabled: e.target.checked })} />{tr("تفعيل")}</label><label className="inline-flex items-center gap-2">{tr("الوزن")}<input type="number" min="1" max="100" value={config.providers?.[r.name]?.weight ?? r.weight ?? 1} onChange={(e) => patchProvider(r.name, { weight: Number(e.target.value) })} className="w-16 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1 font-latin" /></label></div>{r.last_error && <p className="text-xs text-red-600 mt-3 break-words">{r.last_error}</p>}</article>)}</div>
        <section className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] space-y-3" data-testid="admin-ai-usage-report">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-arabic font-black text-[var(--text)]">{tr("تقرير استخدام الذكاء الاصطناعي")}</h3>
                <select aria-label={tr("الفترة")} value={usageDays} onChange={(e) => setUsageDays(Number(e.target.value))} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1 text-xs">
                    <option value={7}>7</option><option value={30}>30</option><option value={90}>90</option>
                </select>
            </div>
            {!usage ? <p className="text-xs text-[var(--text-muted)]">{tr("لا توجد بيانات استخدام بعد")}</p> : <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div><span className="text-[var(--text-muted)]">{tr("الطلبات")}</span><b className="block font-latin">{usage.totals?.requests || 0}</b></div>
                    <div><span className="text-[var(--text-muted)]">{tr("التوكنات")}</span><b className="block font-latin">{usage.totals?.total_tokens || 0}</b></div>
                    <div><span className="text-[var(--text-muted)]">{tr("نسبة النجاح")}</span><b className="block font-latin">{usage.totals?.success_rate == null ? "—" : `${Math.round(usage.totals.success_rate * 100)}%`}</b></div>
                    <div><span className="text-[var(--text-muted)]">{tr("التكلفة التقديرية (دولار)")}</span><b className="block font-latin">{usage.totals?.cost_usd == null ? "—" : usage.totals.cost_usd.toFixed(4)}</b></div>
                </div>
                {!usage.pricing_configured && <p className="text-xs text-amber-700">{tr("أسعار التوكنات غير مضبوطة على الخادم؛ التكلفة غير محسوبة")}</p>}
                {usage.totals?.partial_pricing && <p className="text-xs text-amber-700">{tr("التكلفة جزئية: أسعار بعض المزودين غير مضبوطة، فالمبلغ المعروض يغطي جزءًا من الطلبات فقط")} <span className="font-latin">({usage.totals.priced_requests}/{usage.totals.requests})</span></p>}
                {usage.truncated && <p className="text-xs text-amber-700">{tr("البيانات مقتطعة: عدد الأحداث تجاوز حد التقرير، فالأرقام تخص أحدث الأحداث فقط")}</p>}
                {(usage.totals?.zero_token_events || 0) > 0 && <p className="text-xs text-[var(--text-muted)]">{tr("أحداث بلا عدد توكنات")}: <span className="font-latin">{usage.totals.zero_token_events}</span></p>}
                {[[tr("حسب الميزة"), usage.by_operation, "operation"], [tr("حسب اليوم"), usage.by_day, "day"], [tr("حسب النموذج"), usage.by_model, "provider_model"]].map(([title, list, key]) => (
                    <div key={key} className="overflow-x-auto">
                        <h4 className="text-xs font-bold text-[var(--text)] mb-1">{title}</h4>
                        <table className="w-full text-xs">
                            <thead><tr className="text-[var(--text-muted)]"><th className="text-start py-1">—</th><th>{tr("الطلبات")}</th><th>{tr("التوكنات")}</th><th>{tr("الأخطاء")}</th><th>{tr("التكلفة التقديرية (دولار)")}</th></tr></thead>
                            <tbody>{(list || []).slice(0, 31).map((row) => <tr key={row[key]} className="border-t border-[var(--border)]"><td className="py-1 font-mono">{row[key]}</td><td className="text-center font-latin">{row.requests}</td><td className="text-center font-latin">{row.total_tokens}</td><td className="text-center font-latin">{row.errors}</td><td className="text-center font-latin">{row.cost_usd == null ? "—" : row.cost_usd.toFixed(4)}</td></tr>)}</tbody>
                        </table>
                    </div>
                ))}
            </>}
        </section>
    </div>;
}

