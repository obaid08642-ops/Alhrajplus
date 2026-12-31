import { useState, useEffect, useCallback, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { COUNTRIES } from "@/contexts/CountryContext";
import { Icon } from "../../components/ui";
import AdminLoadError from "@/components/admin/AdminLoadError";


const isRec=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,max=200)=>typeof v==="string"?v.slice(0,max):(typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"");
const safeCount=(v)=>{const n=Number(v);return Number.isFinite(n)?Math.min(1000000000,Math.max(0,n)):0;};
const safeDuration=(v)=>{const n=Number(v);return Number.isFinite(n)?Math.min(86400000,Math.max(0,n)):0;};
const safeTime=(v)=>{const t=typeof v==="string"||typeof v==="number"?new Date(v).getTime():NaN;return Number.isFinite(t)&&t>0&&t<=Date.now()+300000?t:0;};
const safeSessions=(v)=>{if(!Array.isArray(v))return[];const seen=new Set();const out=[];for(const r of v.slice(0,1000)){if(!isRec(r))continue;const id=safeText(r.session_id,128).trim();const key=id||`${safeText(r.last_path,300)}-${out.length}`;if(seen.has(key))continue;seen.add(key);out.push({session_id:key,last_seen:safeTime(r.last_seen),last_path:safeText(r.last_path,500),device_type:safeText(r.device_type,64),os:safeText(r.os,128),browser:safeText(r.browser,128),country_code:safeText(r.country_code,8),source:safeText(r.source,128),duration_ms:safeDuration(r.duration_ms)});if(out.length>=200)break;}return out;};
const safeRows=(v)=>{if(!Array.isArray(v))return[];const seen=new Set();const out=[];for(const r of v.slice(0,500)){if(!isRec(r))continue;const key=safeText(r.key||r.path||r.device_type,500).trim();if(!key||seen.has(key))continue;seen.add(key);out.push({key,count:safeCount(r.count??r.events)});if(out.length>=50)break;}return out.sort((a,b)=>b.count-a.count);};
function StatCard({ label, value, suffix }) { return <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]"><div className="text-xs text-[var(--text-muted)] font-arabic-body">{safeText(label,200)}</div><div className="font-latin font-bold text-xl text-[var(--text)] mt-1">{safeCount(value).toLocaleString()}{suffix ? ` ${safeText(suffix,64)}` : ""}</div></div>; }

export default function VisitorsPanel() {
    const [days, setDays] = useState(7);
    const [device, setDevice] = useState("");
    const [country, setCountry] = useState("");
    const [sessions, setSessions] = useState([]);
    const [breakdown, setBreakdown] = useState([]);
    const [topPaths, setTopPaths] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const loadSeq = useRef(0);
    const load = useCallback(async () => {
        const seq = ++loadSeq.current;
        const safeDays = [1,7,30,90].includes(days) ? days : 7;
        const safeDevice = ["mobile","tablet","desktop"].includes(device) ? device : "";
        const safeCountry = /^[A-Z]{2}$/.test(country) ? country : "";
        setLoading(true); setLoadError("");
        try {
            const [visitors, devices, paths] = await Promise.all([
                api.get("/admin/analytics/visitors", { params: { days: safeDays, limit: 200, device_type: safeDevice, country_code: safeCountry } }),
                api.get("/admin/analytics/breakdown", { params: { days: safeDays, dimension: "device_type" } }),
                api.get("/admin/analytics/breakdown", { params: { days: safeDays, dimension: "path" } }),
            ]);
            if (seq !== loadSeq.current) return;
            setSessions(safeSessions(visitors?.data?.sessions));
            setBreakdown(safeRows(devices?.data?.rows));
            setTopPaths(safeRows(paths?.data?.rows));
        } catch (e) {
            if (seq !== loadSeq.current) return;
            setSessions([]); setBreakdown([]); setTopPaths([]);
            setLoadError(safeText(e?.response?.data?.detail, 300) || tr("تعذر تحميل البيانات"));
        } finally { if (seq === loadSeq.current) setLoading(false); }
    }, [days, device, country]);
    useEffect(() => { load(); }, [load]);
    const now = Date.now(); const active = sessions.filter((s) => s.last_seen && now - s.last_seen >= 0 && now - s.last_seen < 120000).length;
    const avgDuration = sessions.length ? Math.round(sessions.reduce((sum, s) => sum + safeDuration(s.duration_ms), 0) / sessions.length / 1000) : 0;
    return (
        <div className="space-y-4" data-testid="admin-visitors-panel">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div><h2 className="font-arabic font-bold text-xl text-[var(--text)]">{tr("الزوار والجلسات المباشرة")}</h2><p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("بيانات مجمعة، بدون تخزين IP أو محتوى خاص")}</p></div>
                <div className="flex gap-2 items-center"><select aria-label={tr("الفترة")} value={days} onChange={(e) => { const v = Number(e.target.value); setDays([1,7,30,90].includes(v) ? v : 7); }} className="min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm"><option value={1}>{tr("24 ساعة")}</option><option value={7}>{tr("7 أيام")}</option><option value={30}>{tr("30 يومًا")}</option><option value={90}>{tr("90 يومًا")}</option></select><button type="button" onClick={load} aria-label={tr("تحديث")} className="min-h-[48px] min-w-[48px] inline-flex items-center justify-center p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" title={tr("تحديث")}><Icon name="refresh" className="w-4 h-4" /></button></div>
            </div>
            {loadError && !loading && <AdminLoadError message={loadError} onRetry={load} testId="visitors-load-error" />}
            {!loadError && <div className="grid grid-cols-2 sm:grid-cols-4 gap-3"><StatCard label={tr("الجلسات المعروضة")} value={sessions.length} /><StatCard label={tr("نشطون آخر دقيقتين")} value={active} /><StatCard label={tr("متوسط مدة الجلسة")} value={avgDuration} suffix={tr("ثانية")} /><StatCard label={tr("الأجهزة المسجلة")} value={breakdown.length} /></div>}
            <div className="flex flex-wrap gap-2"><select aria-label={tr("الجهاز")} value={device} onChange={(e) => setDevice(["mobile","tablet","desktop"].includes(e.target.value) ? e.target.value : "")} className="min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm"><option value="">{tr("كل الأجهزة")}</option><option value="mobile">{tr("جوال")}</option><option value="tablet">{tr("جهاز لوحي")}</option><option value="desktop">{tr("كمبيوتر")}</option></select><select aria-label={tr("الدولة")} value={COUNTRIES.some((c) => c.code === country) ? country : ""} onChange={(e) => setCountry(COUNTRIES.some((c) => c.code === e.target.value) ? e.target.value : "")} className="min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm"><option value="">{tr("كل الدول")}</option>{COUNTRIES.map((c) => <option key={c.code} value={c.code}>{tr(c.name_ar)}</option>)}</select></div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4"><div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden"><div className="p-4 border-b border-[var(--border)]"><h3 className="font-arabic font-bold">{tr("أكثر الشاشات زيارة")}</h3></div><div className="divide-y divide-[var(--border)]">{topPaths.slice(0, 10).map((r) => <div key={r.key} className="p-3 flex justify-between gap-3 text-xs"><span className="font-mono truncate">{r.key || "—"}</span><b className="font-latin">{r.count.toLocaleString()}</b></div>)}{!loadError && topPaths.length === 0 && <div className="p-5 text-center text-xs text-[var(--text-muted)]">{tr("لا توجد بيانات بعد")}</div>}</div></div><div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden"><div className="p-4 border-b border-[var(--border)]"><h3 className="font-arabic font-bold">{tr("توزيع الأجهزة")}</h3></div><div className="divide-y divide-[var(--border)]">{breakdown.slice(0, 10).map((r) => <div key={r.key} className="p-3 flex justify-between gap-3 text-xs"><span>{r.key || "—"}</span><b className="font-latin">{r.count.toLocaleString()}</b></div>)}{!loadError && breakdown.length === 0 && <div className="p-5 text-center text-xs text-[var(--text-muted)]">{tr("لا توجد بيانات بعد")}</div>}</div></div></div>
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden"><div className="p-4 border-b border-[var(--border)] flex items-center justify-between"><h3 className="font-arabic font-bold">{tr("آخر الجلسات")}</h3><span className="text-xs text-[var(--text-muted)]">{loading ? tr("جاري التحميل...") : `${sessions.length} ${tr("جلسة")}`}</span></div><div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="text-start text-[var(--text-muted)] border-b border-[var(--border)]"><th className="p-3 text-start">{tr("آخر ظهور")}</th><th className="p-3 text-start">{tr("المسار")}</th><th className="p-3 text-start">{tr("الجهاز")}</th><th className="p-3 text-start">{tr("النظام/المتصفح")}</th><th className="p-3 text-start">{tr("الدولة/المصدر")}</th><th className="p-3 text-start">{tr("المدة")}</th></tr></thead><tbody>{sessions.slice(0, 100).map((s) => <tr key={s.session_id} className="border-b border-[var(--border)]/50"><td className="p-3 font-latin whitespace-nowrap">{s.last_seen ? new Date(s.last_seen).toLocaleString() : "—"}</td><td className="p-3 max-w-48 truncate font-mono">{s.last_path || "—"}</td><td className="p-3">{s.device_type || "—"}</td><td className="p-3">{[s.os, s.browser].filter(Boolean).join(" / ") || "—"}</td><td className="p-3 font-latin">{[s.country_code, s.source].filter(Boolean).join(" / ") || "—"}</td><td className="p-3 font-latin">{Math.round(safeDuration(s.duration_ms) / 1000)}s</td></tr>)}{!loading && !loadError && sessions.length === 0 && <tr><td colSpan="6" className="p-8 text-center text-[var(--text-muted)]">{tr("لا توجد بيانات بعد")}</td></tr>}</tbody></table></div></div>
        </div>
    );
}

