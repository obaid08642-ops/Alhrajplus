import { useState, useEffect, useCallback, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Icon } from "../../components/ui";
import AdminLoadError from "@/components/admin/AdminLoadError";

// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const clampInt=(v,min,max,fb)=>{if(v===""||v==null||typeof v==="boolean")return fb;const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fb;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const isObj=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const errText=(e,fb)=>safeText(e?.response?.data?.detail,300)||fb;
const safeCountry=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{2}$/.test(s)?s:"";};
// safe-helpers-end

const MODES=["automatic","priority","manual"];
const safeProvider=(v)=>{const s=safeText(v,64).trim().toLowerCase();return /^[a-z0-9][a-z0-9_-]*$/.test(s)?s:"";};
const normOrder=(v)=>(Array.isArray(v)?v:[]).map(safeProvider).filter((x,i,a)=>x&&a.indexOf(x)===i).slice(0,20);
const parseOrder=(v)=>normOrder(String(v||"").split(","));
const normProviderCfg=(v)=>{const o=isObj(v)?v:{};const out={};if("daily_limit" in o)out.daily_limit=clampInt(o.daily_limit,0,1000000000,0);if("enabled" in o)out.enabled=o.enabled===true;if("weight" in o)out.weight=clampInt(o.weight,1,100,1);return out;};
const normConfig=(v)=>{const o=isObj(v)?v:{};const providers={};if(isObj(o.providers))for(const k of Object.keys(o.providers).slice(0,50)){const n=safeProvider(k);if(n)providers[n]=normProviderCfg(o.providers[k]);}return{mode:MODES.includes(o.mode)?o.mode:"automatic",primary:safeProvider(o.primary),rotation_enabled:o.rotation_enabled!==false,fallback_enabled:o.fallback_enabled!==false,max_attempts:clampInt(o.max_attempts,1,20,3),quota_threshold_pct:clampInt(o.quota_threshold_pct,0,100,90),cooldown_seconds:clampInt(o.cooldown_seconds,0,86400,60),order:normOrder(o.order),providers};};
const normRow=(r)=>{if(!isObj(r))return null;const name=safeProvider(r.name);if(!name)return null;return{name,model:safeText(r.model,128),configured:r.configured===true,enabled:r.enabled===true,last_status:safeText(r.last_status,64),requests:clampInt(r.requests,0,1000000000,0),total_tokens:clampInt(r.total_tokens,0,1000000000,0),errors:clampInt(r.errors,0,1000000000,0),failure_rate:safeNum(r.failure_rate,0,1),daily_limit:clampInt(r.daily_limit,0,1000000000,0),weight:clampInt(r.weight,1,100,1),last_error:safeText(r.last_error,500)};};
const normRows=(v)=>(Array.isArray(v)?v:[]).map(normRow).filter(Boolean).slice(0,50);
const normCost=(v)=>(typeof v==="number"&&Number.isFinite(v))?Math.min(1000000000,Math.max(0,v)):null;
const normUsageRow=(r,key)=>{if(!isObj(r))return null;const label=safeText(r[key],128);if(!label)return null;return{[key]:label,requests:clampInt(r.requests,0,1000000000,0),total_tokens:clampInt(r.total_tokens,0,1000000000,0),errors:clampInt(r.errors,0,1000000000,0),cost_usd:normCost(r.cost_usd)};};
const normUsageRows=(v,key)=>(Array.isArray(v)?v:[]).map((r)=>normUsageRow(r,key)).filter(Boolean).slice(0,31);
const normUsage=(v)=>{if(!isObj(v))return null;const t=isObj(v.totals)?v.totals:{};return{pricing_configured:v.pricing_configured===true,truncated:v.truncated===true,totals:{requests:clampInt(t.requests,0,1000000000,0),total_tokens:clampInt(t.total_tokens,0,1000000000,0),success_rate:(typeof t.success_rate==="number"&&Number.isFinite(t.success_rate))?Math.min(1,Math.max(0,t.success_rate)):null,cost_usd:normCost(t.cost_usd),partial_pricing:t.partial_pricing===true,priced_requests:clampInt(t.priced_requests,0,1000000000,0),zero_token_events:clampInt(t.zero_token_events,0,1000000000,0)},by_operation:normUsageRows(v.by_operation,"operation"),by_day:normUsageRows(v.by_day,"day"),by_model:normUsageRows(v.by_model,"provider_model")};};
const safeDays=(v)=>[7,30,90].includes(Number(v))?Number(v):30;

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
    const [usageError, setUsageError] = useState("");
    const loadSeq = useRef(0); const savingRef = useRef(false);
    const load = useCallback(async () => {
        const seq = ++loadSeq.current;
        setLoading(true); setError(""); setUsageError("");
        try {
            const [r, c, u] = await Promise.all([api.get("/ai/providers/status"), api.get("/admin/ai/config"), api.get(`/admin/ai/usage-report?days=${safeDays(usageDays)}`).catch((e) => { setUsageError(errText(e, tr("تعذر تحميل البيانات"))); return { data: null }; })]);
            if (seq !== loadSeq.current) return;
            setUsage(normUsage(u?.data));
            setRows(normRows(r.data?.providers));
            setRotation(safeText(r.data?.rotation, 300));
            setConfig(normConfig(c.data));
        } catch (e) {
            if (seq !== loadSeq.current) return;
            setRows([]); setError(errText(e, tr("تعذر تحميل حالة مزودي الذكاء الاصطناعي")));
        } finally { if (seq === loadSeq.current) setLoading(false); }
    }, [usageDays]);
    useEffect(() => { load(); }, [load]);
    const patchProvider = (name, patch) => { const n = safeProvider(name); if (!n || !isObj(patch)) return; const clean = {}; if ("daily_limit" in patch) clean.daily_limit = clampInt(patch.daily_limit, 0, 1000000000, 0); if ("enabled" in patch) clean.enabled = patch.enabled === true; if ("weight" in patch) clean.weight = clampInt(patch.weight, 1, 100, 1); setConfig((old) => { const base = normConfig(old); return { ...base, providers: { ...base.providers, [n]: { ...(base.providers[n] || {}), ...clean } } }; }); };
    const saveConfig = async () => { if (savingRef.current) return; savingRef.current = true; setSaving(true); setSaved(""); try { await api.put("/admin/ai/config", normConfig(config)); setSaved(tr("تم حفظ إعدادات AI")); await load(); } catch (e) { setError(errText(e, tr("تعذر حفظ إعدادات AI"))); } finally { savingRef.current = false; setSaving(false); } };
    return <div className="space-y-4" data-testid="admin-ai-providers-panel">
        <div className="flex items-center justify-between gap-3">
            <div><h2 className="font-arabic font-bold text-xl text-[var(--text)]">{tr("مزودو الذكاء الاصطناعي")}</h2><p className="text-xs text-[var(--text-muted)]">{tr("التدوير والاستخدام والأخطاء من الخادم")}</p></div>
            <button type="button" onClick={load} className="min-h-[48px] min-w-[48px] inline-flex items-center justify-center p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")} title={tr("تحديث")}><Icon name="refresh" className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /></button>
        </div>
        {error && <AdminLoadError message={error} onRetry={load} testId="ai-load-error" />}
        <div className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-sm space-y-3"><div className="flex flex-wrap items-center gap-2"><b>{tr("ترتيب التدوير")}</b><input aria-label={tr("ترتيب التدوير")} value={normOrder(config.order).join(", ")} onChange={(e) => setConfig({ ...config, order: parseOrder(e.target.value) })} placeholder={rotation || "gemini, grok"} className="flex-1 min-w-[220px] min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 font-mono text-xs" /></div><div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs"><label>{tr("الوضع")}<select value={config.mode || "automatic"} onChange={(e) => setConfig({ ...config, mode: MODES.includes(e.target.value) ? e.target.value : "automatic" })} className="block w-full mt-1 min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1"><option value="automatic">Automatic</option><option value="priority">Priority</option><option value="manual">Manual + fallback</option></select></label><label>{tr("المزود الأساسي")}<input value={config.primary || ""} onChange={(e) => setConfig({ ...config, primary: safeProvider(e.target.value) })} className="block w-full mt-1 min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1" /></label><label>{tr("أقصى محاولات") }<input type="number" inputMode="numeric" min="1" max="20" value={config.max_attempts ?? 3} onChange={(e) => setConfig({ ...config, max_attempts: clampInt(e.target.value, 1, 20, 3) })} className="block w-full mt-1 min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1 font-latin" /></label><label>{tr("عتبة الحصة %")}<input type="number" inputMode="numeric" min="0" max="100" value={config.quota_threshold_pct ?? 90} onChange={(e) => setConfig({ ...config, quota_threshold_pct: clampInt(e.target.value, 0, 100, 90) })} className="block w-full mt-1 min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1 font-latin" /></label></div><div className="flex flex-wrap gap-4 text-xs"><label className="inline-flex items-center gap-2 min-h-[48px]"><input type="checkbox" checked={config.rotation_enabled !== false} onChange={(e) => setConfig({ ...config, rotation_enabled: e.target.checked })} />{tr("التدوير التلقائي")}</label><label className="inline-flex items-center gap-2 min-h-[48px]"><input type="checkbox" checked={config.fallback_enabled !== false} onChange={(e) => setConfig({ ...config, fallback_enabled: e.target.checked })} />{tr("fallback عند الفشل")}</label></div><p className="text-xs text-[var(--text-muted)]">{tr("تحكم إداري غير سري؛ مفاتيح API تبقى في متغيرات الخادم ولا تُحفظ هنا")}</p><div className="flex items-center gap-2"><button type="button" onClick={saveConfig} disabled={saving} className="min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50">{saving ? tr("حفظ...") : tr("حفظ إعدادات AI")}</button>{saved && <span className="text-xs text-[var(--success)]">{saved}</span>}</div></div>
        <div className="grid gap-3">{!loading && !error && rows.length === 0 && <div className="p-8 text-center text-[var(--text-muted)] bg-[var(--surface)] border border-[var(--border)] rounded-2xl">{tr("لا يوجد مزود AI مفعّل")}</div>}{rows.map((r) => <article key={r.name} className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)]"><div className="flex items-start justify-between gap-3"><div><h3 className="font-bold text-[var(--text)]">{r.name} <span className="text-xs text-[var(--text-muted)]">{r.model || "—"}</span></h3><p className="text-xs text-[var(--text-muted)]">{r.configured ? tr("مهيأ") : tr("غير مهيأ")} · {r.enabled ? tr("مفعّل") : tr("متوقف")}</p></div><span className={`text-xs px-2 py-1 rounded-full ${r.last_status === "success" ? "bg-[var(--success)]/10 text-[var(--success)]" : "bg-[var(--warning)]/10 text-[var(--warning)]"}`}>{r.last_status || tr("لم يستخدم بعد")}</span></div><div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3 text-xs"><div><span className="text-[var(--text-muted)]">{tr("الطلبات")}</span><b className="block font-latin">{r.requests || 0}</b></div><div><span className="text-[var(--text-muted)]">{tr("التوكنات")}</span><b className="block font-latin">{r.total_tokens || 0}</b></div><div><span className="text-[var(--text-muted)]">{tr("الأخطاء")}</span><b className="block font-latin">{r.errors || 0} ({Math.round((r.failure_rate || 0) * 100)}%)</b></div><label><span className="text-[var(--text-muted)]">{tr("الحد اليومي")}</span><input type="number" inputMode="numeric" min="0" value={config.providers?.[r.name]?.daily_limit ?? r.daily_limit ?? ""} onChange={(e) => patchProvider(r.name, { daily_limit: clampInt(e.target.value, 0, 1000000000, 0) })} className="block w-full min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1 font-latin" /></label></div><div className="mt-3 flex flex-wrap items-center gap-3 text-xs"><label className="inline-flex items-center gap-2 min-h-[48px]"><input type="checkbox" checked={config.providers?.[r.name]?.enabled ?? r.enabled === true} onChange={(e) => patchProvider(r.name, { enabled: e.target.checked })} />{tr("تفعيل")}</label><label className="inline-flex items-center gap-2 min-h-[48px]">{tr("الوزن")}<input type="number" inputMode="numeric" min="1" max="100" value={config.providers?.[r.name]?.weight ?? r.weight ?? 1} onChange={(e) => patchProvider(r.name, { weight: clampInt(e.target.value, 1, 100, 1) })} className="w-16 min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1 font-latin" /></label></div>{r.last_error && <p className="text-xs text-[var(--danger)] mt-3 break-words">{r.last_error}</p>}</article>)}</div>
        <section className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] space-y-3" data-testid="admin-ai-usage-report">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-arabic font-black text-[var(--text)]">{tr("تقرير استخدام الذكاء الاصطناعي")}</h3>
                <select aria-label={tr("الفترة")} value={usageDays} onChange={(e) => setUsageDays(safeDays(e.target.value))} className="min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-2 py-1 text-xs">
                    <option value={7}>7</option><option value={30}>30</option><option value={90}>90</option>
                </select>
            </div>
            {usageError && !usage ? <AdminLoadError message={usageError} onRetry={load} testId="ai-usage-load-error" /> : !usage ? <p className="text-xs text-[var(--text-muted)]">{tr("لا توجد بيانات استخدام بعد")}</p> : <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div><span className="text-[var(--text-muted)]">{tr("الطلبات")}</span><b className="block font-latin">{usage.totals?.requests || 0}</b></div>
                    <div><span className="text-[var(--text-muted)]">{tr("التوكنات")}</span><b className="block font-latin">{usage.totals?.total_tokens || 0}</b></div>
                    <div><span className="text-[var(--text-muted)]">{tr("نسبة النجاح")}</span><b className="block font-latin">{usage.totals?.success_rate == null ? "—" : `${Math.round(usage.totals.success_rate * 100)}%`}</b></div>
                    <div><span className="text-[var(--text-muted)]">{tr("التكلفة التقديرية (دولار)")}</span><b className="block font-latin">{usage.totals?.cost_usd == null ? "—" : usage.totals.cost_usd.toFixed(4)}</b></div>
                </div>
                {!usage.pricing_configured && <p className="text-xs text-[var(--warning)]">{tr("أسعار التوكنات غير مضبوطة على الخادم؛ التكلفة غير محسوبة")}</p>}
                {usage.totals?.partial_pricing && <p className="text-xs text-[var(--warning)]">{tr("التكلفة جزئية: أسعار بعض المزودين غير مضبوطة، فالمبلغ المعروض يغطي جزءًا من الطلبات فقط")} <span className="font-latin">({usage.totals.priced_requests}/{usage.totals.requests})</span></p>}
                {usage.truncated && <p className="text-xs text-[var(--warning)]">{tr("البيانات مقتطعة: عدد الأحداث تجاوز حد التقرير، فالأرقام تخص أحدث الأحداث فقط")}</p>}
                {(usage.totals?.zero_token_events || 0) > 0 && <p className="text-xs text-[var(--text-muted)]">{tr("أحداث بلا عدد توكنات")}: <span className="font-latin">{usage.totals.zero_token_events}</span></p>}
                {[[tr("حسب الميزة"), usage.by_operation, "operation"], [tr("حسب اليوم"), usage.by_day, "day"], [tr("حسب النموذج"), usage.by_model, "provider_model"]].map(([title, list, key]) => (
                    <div key={key} className="overflow-x-auto">
                        <h4 className="text-xs font-bold text-[var(--text)] mb-1">{title}</h4>
                        <table className="w-full text-xs">
                            <thead><tr className="text-[var(--text-muted)]"><th className="text-start py-1">—</th><th>{tr("الطلبات")}</th><th>{tr("التوكنات")}</th><th>{tr("الأخطاء")}</th><th>{tr("التكلفة التقديرية (دولار)")}</th></tr></thead>
                            <tbody>{(Array.isArray(list) ? list : []).slice(0, 31).map((row, idx) => <tr key={`${row[key]}-${idx}`} className="border-t border-[var(--border)]"><td className="py-1 font-mono">{row[key]}</td><td className="text-center font-latin">{row.requests}</td><td className="text-center font-latin">{row.total_tokens}</td><td className="text-center font-latin">{row.errors}</td><td className="text-center font-latin">{row.cost_usd == null ? "—" : row.cost_usd.toFixed(4)}</td></tr>)}</tbody>
                        </table>
                    </div>
                ))}
            </>}
        </section>
    </div>;
}

