import { useState, useEffect, useCallback, useRef } from "react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Icon } from "../../components/ui";
import RejectListingForm from "@/components/admin/RejectListingForm";
import AdminLoadError from "@/components/admin/AdminLoadError";

// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const clampInt=(v,min,max,fb)=>{if(v===""||v==null||typeof v==="boolean")return fb;const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fb;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const isObj=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const errText=(e,fb)=>{try{return safeText(formatApiError(e?.response?.data?.detail),300)||fb;}catch{return fb;}};
const safeCountry=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{2}$/.test(s)?s:"";};
const safeDate=(v)=>{if(typeof v==="number"&&Number.isFinite(v)){const d=new Date(v);return Number.isFinite(d.getTime())?d.toISOString():"";}const s=safeText(v,64).trim();return s&&Number.isFinite(Date.parse(s))?s:"";};
// safe-helpers-end

const safeCurrency=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{3}$/.test(s)?s:"";};
const normKpis=(k)=>({users:safeNum(k?.users),new_users_24h:safeNum(k?.new_users_24h),active_listings:safeNum(k?.active_listings),pending_moderation:safeNum(k?.pending_moderation),open_reports:safeNum(k?.open_reports),total_views:safeNum(k?.total_views)});
const normDaily=(v)=>(Array.isArray(v)?v:[]).filter(isObj).slice(0,31).map((d)=>({date:safeText(d.date,32),users:safeNum(d.users),listings:safeNum(d.listings)}));
const normPending=(v)=>(Array.isArray(v)?v:[]).map((l)=>isObj(l)&&safeId(l.id)?{id:safeId(l.id),title:safeText(l.title,200),category:safeText(l.category,80),country_code:safeCountry(l.country_code)}:null).filter(Boolean).slice(0,50);
const normReportQueue=(v)=>(Array.isArray(v)?v:[]).map((r)=>isObj(r)&&safeId(r.id)?{id:safeId(r.id),reason:safeText(r.reason,300),type:safeText(r.type,80),listing_id:safeText(r.listing_id,128)}:null).filter(Boolean).slice(0,50);
const normActions=(v)=>(Array.isArray(v)?v:[]).filter(isObj).slice(0,50).map((a)=>({id:safeId(a.id),action:safeText(a.action,120),target_id:safeText(a.target_id,128),target:safeText(a.target,128),ts:safeDate(a.ts)}));
const normOverview=(d)=>{const o=isObj(d)?d:{};const q=isObj(o.queues)?o.queues:{};return{kpis:normKpis(isObj(o.kpis)?o.kpis:{}),daily_7d:normDaily(o.daily_7d),queues:{pending_listings:normPending(q.pending_listings),open_reports:normReportQueue(q.open_reports)},recent_actions:normActions(o.recent_actions)};};
const normCountryOverview=(d)=>{if(!isObj(d))return null;const u=isObj(d.users)?d.users:{};const l=isObj(d.listings)?d.listings:{};const b=isObj(d.buy_requests)?d.buy_requests:{};const e=isObj(d.events)?d.events:{};return{country_code:safeCountry(d.country_code),currency:safeCurrency(d.currency),users:{total:safeNum(u.total),new_7d:safeNum(u.new_7d)},listings:{active:safeNum(l.active),pending_moderation:safeNum(l.pending_moderation),auctions_active:safeNum(l.auctions_active),sold:safeNum(l.sold)},buy_requests:{total:safeNum(b.total)},events:{last_7d:safeNum(e.last_7d)}};};
const safeCountryProp=(v)=>v==="ALL"?"ALL":safeCountry(v)||"ALL";

export default function OverviewPanel({ country = "ALL", onOpenReports }) {
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const [countryData, setCountryData] = useState(null);
    const [countryError, setCountryError] = useState("");
    const [rejecting, setRejecting] = useState(null);
    const [actionError, setActionError] = useState("");
    const [busyId, setBusyId] = useState("");
    const loadSeq = useRef(0); const busyRef = useRef(new Set());
    const load = useCallback(async () => {
        const seq = ++loadSeq.current;
        const cc = safeCountryProp(country);
        try {
            const { data } = await api.get("/admin/overview", cc !== "ALL" ? { params: { country_code: cc } } : undefined);
            if (seq !== loadSeq.current) return;
            setData(normOverview(data)); setError(false);
        } catch { if (seq === loadSeq.current) setError(true); }
        if (cc !== "ALL") {
            try {
                const { data } = await api.get(`/admin/country-overview?country_code=${encodeURIComponent(cc)}`);
                if (seq === loadSeq.current) { setCountryData(normCountryOverview(data)); setCountryError(""); }
            } catch (e) { if (seq === loadSeq.current) { setCountryData(null); setCountryError(errText(e, tr("تعذر تحميل البيانات"))); } }
        } else if (seq === loadSeq.current) {
            setCountryData(null); setCountryError("");
        }
    }, [country]);
    useEffect(() => { load(); }, [load]);

    if (error) return <AdminLoadError message={tr("تعذر تحميل نظرة عامة")} onRetry={load} testId="overview-load-error" />;
    if (!data) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;

    const k = data.kpis || {};
    const cards = [
        { label: tr("إجمالي المستخدمين"), value: k.users },
        { label: tr("مستخدمون جدد (24س)"), value: k.new_users_24h },
        { label: tr("إعلانات نشطة"), value: k.active_listings },
        { label: tr("بانتظار المراجعة"), value: k.pending_moderation, danger: true },
        { label: tr("بلاغات مفتوحة"), value: k.open_reports, danger: true },
        { label: tr("إجمالي المشاهدات"), value: k.total_views || 0 },
    ];
    const daily = data.daily_7d || [];
    const maxBar = Math.max(1, ...daily.map((d) => Math.max(d.users || 0, d.listings || 0)));
    const pending = data.queues?.pending_listings || [];
    const reports = data.queues?.open_reports || [];
    const actions = data.recent_actions || [];

    const approve = async (id) => {
        if (!safeId(id) || busyRef.current.has(id)) return;
        busyRef.current.add(id); setBusyId(id); setActionError("");
        try { await api.post(`/admin/listings/${encodeURIComponent(id)}/approve`, null, country && country !== "ALL" ? { params: { country_code: country } } : undefined); load(); }
        catch (e) { setActionError(errText(e, tr("تعذر تنفيذ الإجراء"))); }
        finally { busyRef.current.delete(id); setBusyId(""); }
    };

    return (
        <div className="space-y-4" data-testid="overview-panel">
            <div className="flex items-center justify-between">
                <h2 className="font-arabic font-black text-lg text-[var(--text)]">{tr("نظرة عامة")}</h2>
                <button type="button" onClick={load} className="flex items-center gap-1.5 min-h-[48px] text-xs font-arabic font-bold bg-[var(--surface)] border border-[var(--border)] rounded-full px-3 py-1.5 text-[var(--text)]"><Icon name="refresh" className="w-4 h-4" />{tr("تحديث")}</button>
            </div>

            {countryError && <AdminLoadError message={countryError} onRetry={load} testId="overview-country-error" />}
            {countryData && (
                <div className="bg-[var(--surface)] border border-[var(--accent)]/50 rounded-2xl p-4" data-testid="overview-country">
                    <div className="font-arabic font-bold text-sm text-[var(--text)] mb-3">{tr("نظرة الدولة")} — {countryData.country_code} · {countryData.currency}</div>
                    {actionError && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{actionError}</p>}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        {[
                            { label: tr("إجمالي المستخدمين"), value: countryData.users?.total },
                            { label: tr("مستخدمون جدد (7 أيام)"), value: countryData.users?.new_7d },
                            { label: tr("إعلانات نشطة"), value: countryData.listings?.active },
                            { label: tr("بانتظار المراجعة"), value: countryData.listings?.pending_moderation, danger: true },
                            { label: tr("مزادات نشطة"), value: countryData.listings?.auctions_active },
                            { label: tr("إعلانات مباعة"), value: countryData.listings?.sold },
                            { label: tr("طلبات الشراء"), value: countryData.buy_requests?.total },
                            { label: tr("أحداث (7 أيام)"), value: countryData.events?.last_7d },
                        ].map((c) => (
                            <div key={c.label} className="bg-[var(--surface-elevated)] rounded-xl p-3 border border-[var(--border)]">
                                <div className={`font-latin font-black text-xl ${c.danger && c.value ? "text-[var(--danger)]" : "text-[var(--text)]"}`}>{Number(c.value || 0).toLocaleString()}</div>
                                <div className="text-xs font-arabic-body text-[var(--text-muted)] mt-0.5">{c.label}</div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {actionError && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{actionError}</p>}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {cards.map((c) => (
                    <div key={c.label} className={`bg-[var(--surface)] rounded-2xl p-4 border ${c.danger && c.value > 0 ? "border-[var(--danger)]" : "border-[var(--border)]"}`}>
                        <div className={`font-latin font-black text-2xl sm:text-3xl ${c.danger && c.value > 0 ? "text-[var(--danger)]" : "text-[var(--primary-text)]"}`}>{Number(c.value || 0).toLocaleString()}</div>
                        <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{c.label}</div>
                    </div>
                ))}
            </div>

            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4">
                <div className="font-arabic font-bold text-sm text-[var(--text)] mb-3">{tr("نشاط آخر 7 أيام")}</div>
                <div className="flex items-end gap-2 h-32" dir="ltr">
                    {daily.map((d, i) => (
                        <div key={`${d.date}-${i}`} className="flex-1 flex flex-col items-center gap-1">
                            <div className="w-full flex items-end justify-center gap-1 h-24">
                                <div className="w-2.5 rounded-t bg-[var(--primary)]" style={{ height: `${Math.max(4, ((d.users || 0) / maxBar) * 100)}%` }} title={`${d.date} users ${d.users || 0}`} />
                                <div className="w-2.5 rounded-t bg-[var(--warning)]" style={{ height: `${Math.max(4, ((d.listings || 0) / maxBar) * 100)}%` }} title={`${d.date} listings ${d.listings || 0}`} />
                            </div>
                            <div className="text-xs text-[var(--text-muted)] font-latin">{String(d.date || "").slice(5)}</div>
                        </div>
                    ))}
                </div>
                <div className="flex gap-4 mt-2 text-xs font-arabic-body text-[var(--text-muted)]">
                    <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-[var(--primary)] inline-block" />{tr("مستخدمون جدد")}</span>
                    <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-[var(--warning)] inline-block" />{tr("إعلانات جديدة")}</span>
                </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
                <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                    <div className="px-4 py-3 border-b border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">{tr("بانتظار المراجعة")}</div>
                    {pending.length === 0 ? <div className="p-5 text-center text-xs font-arabic-body text-[var(--text-muted)]">{tr("لا شيء بانتظار المراجعة")}</div> : pending.map((l) => (
                        <div key={l.id} className="px-4 py-3 flex flex-wrap items-center gap-2 border-b border-[var(--border)] last:border-0">
                            <div className="flex-1 min-w-0"><div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{l.title || "—"}</div><div className="text-xs text-[var(--text-muted)] font-arabic-body">{l.category || ""} · {l.country_code || ""}</div></div>
                            <button type="button" disabled={busyId === l.id} data-testid={`overview-approve-${l.id}`} onClick={() => approve(l.id)} className="bg-[var(--success)] text-[var(--on-success)] px-3 py-1.5 min-h-[48px] rounded-full text-xs font-bold flex items-center gap-1 shrink-0 disabled:opacity-50"><Icon name="check" className="w-3.5 h-3.5" />{tr("موافقة")}</button>
                            <button type="button" data-testid={`overview-reject-${l.id}`} onClick={() => setRejecting(rejecting === l.id ? null : l.id)} className="bg-[var(--warning)] text-[var(--on-warning)] px-3 py-1.5 min-h-[48px] rounded-full text-xs font-bold flex items-center gap-1 shrink-0"><Icon name="close" className="w-3.5 h-3.5" />{tr("رفض")}</button>
                            {rejecting === l.id && (
                                <RejectListingForm listingId={l.id}
                                    onCancel={() => setRejecting(null)}
                                    onDone={() => { setRejecting(null); load(); }} />
                            )}
                        </div>
                    ))}
                </div>

                <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                    <div className="px-4 py-3 border-b border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">{tr("بلاغات مفتوحة")}</div>
                    {reports.length === 0 ? <div className="p-5 text-center text-xs font-arabic-body text-[var(--text-muted)]">{tr("لا توجد بلاغات مفتوحة")}</div> : reports.map((r) => (
                        <div key={r.id} className="px-4 py-3 flex items-center gap-2 border-b border-[var(--border)] last:border-0">
                            <div className="flex-1 min-w-0"><div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{r.reason || r.type || "—"}</div><div className="text-xs text-[var(--text-muted)] font-arabic-body">{r.listing_id || ""}</div></div>
                            <button type="button" data-testid={`overview-open-report-${r.id}`} onClick={() => { try { onOpenReports?.(); } catch { /* parent callback */ } }} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 min-h-[48px] rounded-full text-xs font-bold shrink-0">{tr("مراجعة البلاغ")}</button>
                        </div>
                    ))}
                </div>
            </div>

            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                <div className="px-4 py-3 border-b border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">{tr("أحدث إجراءات الإدارة")}</div>
                {actions.length === 0 ? <div className="p-5 text-center text-xs font-arabic-body text-[var(--text-muted)]">{tr("لا توجد إجراءات بعد")}</div> : actions.map((a, i) => (
                    <div key={a.id || i} className="px-4 py-2.5 flex items-center gap-3 border-b border-[var(--border)] last:border-0 text-xs font-arabic-body">
                        <span className="font-arabic font-bold text-[var(--text)]">{a.action || "—"}</span>
                        <span className="text-[var(--text-muted)] truncate">{a.target_id || a.target || ""}</span>
                        <span className="ms-auto text-[var(--text-muted)] font-latin shrink-0">{a.ts ? new Date(a.ts).toLocaleString() : ""}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}
