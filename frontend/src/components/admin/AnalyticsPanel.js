import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";


const isRec=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,max=200)=>typeof v==="string"?v.slice(0,max):(typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"");
const safeCount=(v)=>{const n=Number(v);return Number.isFinite(n)?Math.min(1000000000,Math.max(0,n)):0;};
const safeFunnel=(v)=>{const out={};if(!isRec(v))return out;for(const k of Object.keys(v).slice(0,100)){if(/^[a-z0-9_]{1,64}$/.test(k))out[k]=safeCount(v[k]);}return out;};
const safeEvents=(v)=>{if(!Array.isArray(v))return[];const seen=new Set();const out=[];for(const r of v.slice(0,500)){if(!isRec(r))continue;const event=safeText(r.event,128).trim();if(!event||seen.has(event))continue;seen.add(event);out.push({event,count:safeCount(r.count)});if(out.length>=50)break;}return out.sort((a,b)=>b.count-a.count);};
const safeTop=(v)=>{if(!Array.isArray(v))return[];const seen=new Set();const out=[];for(const r of v.slice(0,200)){if(!isRec(r))continue;const key=safeText(r.key,200).trim();if(!key||seen.has(key))continue;seen.add(key);out.push({key,count:safeCount(r.count)});if(out.length>=20)break;}return out;};
const safeListings=(v)=>{if(!Array.isArray(v))return[];const seen=new Set();const out=[];for(const r of v.slice(0,200)){if(!isRec(r))continue;const id=safeText(r.id,128).trim();const title=safeText(r.title,300);const key=id||title;if(!key||seen.has(key))continue;seen.add(key);out.push({id,title,views:safeCount(r.views)});if(out.length>=20)break;}return out;};
const pct=(v)=>{const n=Number(v);return Number.isFinite(n)?Math.min(100,Math.max(0,n)):0;};
function FinanceCard({ label, value }) { return <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]"><div className="text-xs text-[var(--text-muted)] font-arabic-body">{safeText(label,200)}</div><div className="font-latin font-black text-xl text-[var(--text)] mt-1">{safeCount(value).toLocaleString()}</div></div>; }

export default function AnalyticsPanel({ country } = {}) {
    const [report, setReport] = useState(null);
    const [days, setDays] = useState(7);
    // Admin country selector persists hp_admin_country; "ALL" means
    // unscoped. Workers honours country_code; FastAPI overview must
    // too (see gaps report) — sending it is correct either way.
    const selected = country || (() => {
        try { return localStorage.getItem("hp_admin_country"); }
        catch (_) { return null; }
    })();
    const countryCode = /^[A-Z]{2}$/.test(selected || "") ? selected : null;
    useEffect(() => {
        let active = true;
        api.get("/admin/analytics/overview", { params: { days: [7,30,90].includes(days) ? days : 7, ...(countryCode ? { country_code: countryCode } : {}) } })
            .then((r) => { if (active) setReport(isRec(r?.data) ? r.data : {}); })
            .catch(() => { if (active) setReport(null); });
        return () => { active = false; };
    }, [days, countryCode]);
    if (!report) return <div className="p-6 text-center font-arabic">{tr("تحميل تحليلات CRM...")}</div>;
    const funnel = safeFunnel(report.funnel); const eventCounts = safeEvents(report.event_counts); const topCategories = safeTop(report.top_categories); const topCountries = safeTop(report.top_countries); const topListings = safeListings(report.top_listings);
    const funnelRows = [
        ["page_view", tr("مشاهدات الصفحات")],
        ["search", tr("عمليات البحث")],
        ["listing_view", tr("مشاهدات الإعلانات")],
        ["contact_seller", tr("تواصل مع البائع")],
        ["chat_started", tr("بدء المحادثات")],
        ["listing_created", tr("إنشاء إعلان")],
        ["listing_published", tr("نشر إعلان")],
        ["referral_link_open", tr("فتح رابط الإحالة")],
        ["referral_qualified", tr("إحالات مؤهلة")],
        ["share_created", tr("روابط مشاركة منشأة")],
        ["share_opened", tr("مشاركات مفتوحة")],
        ["share_qualified", tr("مشاركات مؤهلة")],
        ["boost_purchased", tr("عمليات ترويج")],
        ["coins_earned", tr("Coins مكتسبة")],
        ["coins_spent", tr("Coins مصروفة")],
    ];
    const maxEvent = Math.max(1, ...eventCounts.map((x) => x.count));
    const eventCount = (key) => safeCount(funnel[key] ?? eventCounts.find((row) => row.event === key)?.count ?? 0);
    return (
        <div className="space-y-4" data-testid="admin-analytics-panel">
            <div className="flex items-center justify-between gap-3">
                <div>
                    <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("تحليلات CRM ومسار التحويل")}</h2>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("بيانات مجهولة/محدودة عن الزوار والمستخدمين والإعلانات")}</p>
                </div>
                <select aria-label={tr("الفترة")} value={days} onChange={(e) => { const v = Number(e.target.value); setDays([7,30,90].includes(v) ? v : 7); }} className="min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm">
                    <option value={7}>{tr("7 أيام")}</option><option value={30}>{tr("30 يومًا")}</option><option value={90}>{tr("90 يومًا")}</option>
                </select>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <FinanceCard label={tr("الأحداث")} value={report.events_total} />
                <FinanceCard label={tr("الزوار الفريدون")} value={report.unique_visitors} />
                <FinanceCard label={tr("الجلسات")} value={report.unique_sessions} />
                <FinanceCard label={tr("الإعلانات المنشورة")} value={funnel.listing_published || 0} />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3"><FinanceCard label={tr("فتح الإحالات")} value={eventCount("referral_link_open")} /><FinanceCard label={tr("إحالات مؤهلة")} value={eventCount("referral_qualified")} /><FinanceCard label={tr("مشاركات مؤهلة")} value={eventCount("share_qualified")} /><FinanceCard label={tr("عمليات الترويج")} value={eventCount("boost_purchased")} /></div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3"><FinanceCard label={tr("روابط مشاركة")} value={eventCount("share_created")} /><FinanceCard label={tr("مشاركات مفتوحة")} value={eventCount("share_opened")} /><FinanceCard label={tr("Coins مكتسبة")} value={eventCount("coins_earned")} /><FinanceCard label={tr("Coins مصروفة")} value={eventCount("coins_spent")} /></div>
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <h3 className="font-arabic font-bold text-sm mb-3">{tr("مسار التحويل")}</h3>
                <div className="space-y-2">
                    {funnelRows.map(([key, label]) => <div key={key} className="grid grid-cols-[8rem_1fr_3rem] items-center gap-2 text-xs">
                        <span className="font-arabic-body text-[var(--text-muted)]">{label}</span>
                        <div className="h-2 rounded-full bg-[var(--surface-elevated)] overflow-hidden"><div className="h-full rounded-full bg-[var(--primary)]" style={{ width: `${pct(((funnel[key] || 0) / Math.max(1, funnel.page_view || 1)) * 100)}%` }} /></div>
                        <span className="font-latin font-bold text-end">{safeCount(funnel[key]).toLocaleString()}</span>
                    </div>)}
                </div>
            </div>
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <h3 className="font-arabic font-bold text-sm mb-3">{tr("الأحداث الأكثر تكرارًا")}</h3>
                <div className="space-y-2">{eventCounts.slice(0, 10).map((row) => <div key={row.event} className="flex items-center gap-2 text-xs"><span className="w-32 truncate font-mono">{row.event}</span><div className="flex-1 h-2 rounded-full bg-[var(--surface-elevated)] overflow-hidden"><div className="h-full bg-[var(--accent)] rounded-full" style={{ width: `${pct((row.count / maxEvent) * 100)}%` }} /></div><span className="font-latin font-bold w-12 text-end">{row.count.toLocaleString()}</span></div>)}</div>
            </div>
            <div className="grid md:grid-cols-2 gap-4">
                <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                    <h3 className="font-arabic font-bold text-sm mb-3">{tr("الفئات الأكثر مشاهدة")}</h3>
                    <div className="space-y-2">{topCategories.map((row) => <div key={row.key} className="flex justify-between text-sm"><span className="font-arabic-body">{row.key}</span><b className="font-latin">{row.count.toLocaleString()}</b></div>)}</div>
                </div>
                <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                    <h3 className="font-arabic font-bold text-sm mb-3">{tr("الدول ومصادر التفاعل")}</h3>
                    <div className="space-y-2">{topCountries.map((row) => <div key={row.key} className="flex justify-between text-sm"><span className="font-latin">{row.key}</span><b className="font-latin">{row.count.toLocaleString()}</b></div>)}</div>
                </div>
            </div>
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <h3 className="font-arabic font-bold text-sm mb-3">{tr("الإعلانات الأعلى جذبًا")}</h3>
                <div className="space-y-2">{topListings.map((row) => <div key={row.id || row.title} className="flex items-center justify-between gap-3 text-sm"><span className="truncate font-arabic-body">{row.title || row.id}</span><span className="font-latin font-bold shrink-0">{row.views.toLocaleString()} {tr("مشاهدة")}</span></div>)}</div>
            </div>
        </div>
    );
}

