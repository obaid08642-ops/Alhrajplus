import { useState, useEffect, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { COUNTRIES } from "@/contexts/CountryContext";
import { Icon } from "../../components/ui";
import { confirmDialog } from "@/lib/appDialog";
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

const LIST_STATUSES=["active","paused","sold"];
const MOD_STATUSES=["approved","pending","rejected"];
const FLAG_KINDS=["banned_words","suspicious","phone_spam","ai","risk"];
const normCodes=(v)=>{const out=[];for(const x of (Array.isArray(v)?v:[]).slice(0,30)){const c=safeText(isObj(x)?x.code:x,80).trim();if(c&&!out.includes(c))out.push(c);if(out.length>=10)break;}return out;};
const normListing=(l)=>{if(!isObj(l))return null;const id=safeId(l.id);if(!id)return null;return{id,title:safeText(l.title,200),status:safeText(l.status,32),moderation:safeText(l.moderation,32),country_code:safeCountry(l.country_code),risk_level:["high","medium","low"].includes(l.risk_level)?l.risk_level:"",risk_score:(typeof l.risk_score==="number"&&Number.isFinite(l.risk_score))?Math.min(1000000,Math.max(0,l.risk_score)):null,risk_reasons:normCodes(l.risk_reasons),moderation_flags:normCodes(l.moderation_flags)};};
const normListings=(d)=>({items:(Array.isArray(d?.items)?d.items:[]).map(normListing).filter(Boolean).slice(0,100),total:clampInt(d?.total,0,1000000000,0)});
const flagLabel=(c)=>c.startsWith("banned_word:")?(c.slice("banned_word:".length)||c):c;
const safeFilters=(f)=>({status:LIST_STATUSES.includes(f?.status)?f.status:"",moderation:MOD_STATUSES.includes(f?.moderation)?f.moderation:"",country_code:safeCountry(f?.country_code),q:safeText(f?.q,200),flagged:f?.flagged===true,flag_kind:FLAG_KINDS.includes(f?.flag_kind)?f.flag_kind:""});


export default function ListingsPanel({ country = "ALL" }) {
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(false);
    const [filters, setFilters] = useState({ status: "", moderation: "", country_code: "", q: "", flagged: false, flag_kind: "" });
    const [skip, setSkip] = useState(0);
    const [loadError, setLoadError] = useState("");
    const [actionError, setActionError] = useState("");
    // Shell country selector drives the country filter (S07 scope).
    useEffect(() => {
        setSkip(0);
        setFilters((f) => ({ ...f, country_code: safeCountry(country) }));
    }, [country]);
    const LIMIT = 30;

    const loadSeq = useRef(0); const busyRef = useRef(new Set());
    const load = useCallback(async () => {
        const seq = ++loadSeq.current;
        setLoading(true); setLoadError("");
        try {
            const f = safeFilters(filters);
            const params = { limit: LIMIT, skip: clampInt(skip, 0, 1000000000, 0) };
            for (const k of ["status", "moderation", "country_code", "q"]) {
                if (f[k]) params[k] = f[k];
            }
            if (f.flagged) params.flagged = true;
            if (f.flag_kind) params.flag_kind = f.flag_kind;
            const { data } = await api.get("/admin/listings", { params });
            if (seq !== loadSeq.current) return;
            const norm = normListings(data);
            setItems(norm.items);
            setTotal(norm.total);
        } catch (e) {
            if (seq !== loadSeq.current) return;
            setItems([]); setTotal(0);
            setLoadError(errText(e, tr("تعذر تحميل البيانات")));
        } finally { if (seq === loadSeq.current) setLoading(false); }
    }, [filters, skip]);
    useEffect(() => { load(); }, [load]);

    const onSearch = (e) => { e.preventDefault(); if (skip !== 0) setSkip(0); else load(); };
    const del = async (id) => {
        const key = `del:${id}`;
        if (!safeId(id) || busyRef.current.has(key)) return;
        busyRef.current.add(key);
        try {
            if (!await confirmDialog(tr("هل تريد حذف هذا الإعلان نهائياً؟"))) return;
            await api.delete(`/admin/listings/${encodeURIComponent(id)}`); load();
        } catch (e) { setActionError(errText(e, tr("تعذر تنفيذ الإجراء"))); }
        finally { busyRef.current.delete(key); }
    };
    const approve = async (id) => {
        const key = `approve:${id}`;
        if (!safeId(id) || busyRef.current.has(key)) return;
        busyRef.current.add(key);
        try { await api.post(`/admin/listings/${encodeURIComponent(id)}/approve`); load(); }
        catch (e) { setActionError(errText(e, tr("تعذر تنفيذ الإجراء"))); }
        finally { busyRef.current.delete(key); }
    };

    return (
        <div className="space-y-3">
            <form onSubmit={onSearch} className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] grid grid-cols-2 sm:grid-cols-5 gap-2" data-testid="listings-filters">
                <input aria-label={tr("بحث في العنوان...")} data-testid="filter-q" placeholder={tr("بحث في العنوان...")} value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value.slice(0, 200) })} className="col-span-2 min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body" />
                <select aria-label={tr("الحالة")} data-testid="filter-status" value={filters.status} onChange={(e) => { setSkip(0); setFilters({ ...filters, status: LIST_STATUSES.includes(e.target.value) ? e.target.value : "" }); }} className="min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm">
                    <option value="">{tr("كل الحالات")}</option>
                    <option value="active">{tr("نشط")}</option>
                    <option value="paused">{tr("موقوف")}</option>
                    <option value="sold">{tr("تم البيع")}</option>
                </select>
                <select aria-label={tr("حالة المراجعة")} data-testid="filter-mod" value={filters.moderation} onChange={(e) => { setSkip(0); setFilters({ ...filters, moderation: MOD_STATUSES.includes(e.target.value) ? e.target.value : "" }); }} className="min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm">
                    <option value="">{tr("كل المراجعة")}</option>
                    <option value="approved">{tr("موافَق")}</option>
                    <option value="pending">{tr("بانتظار")}</option>
                    <option value="rejected">{tr("مرفوض")}</option>
                </select>
                <select aria-label={tr("الدولة")} data-testid="filter-country" value={COUNTRIES.some((c) => c.code === filters.country_code) ? filters.country_code : ""} onChange={(e) => { setSkip(0); setFilters({ ...filters, country_code: COUNTRIES.some((c) => c.code === e.target.value) ? e.target.value : "" }); }} className="min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm"><option value="">{tr("كل الدول")}</option>{COUNTRIES.map((c) => <option key={c.code} value={c.code}>{tr(c.name_ar)}</option>)}</select>
                <div className="col-span-2 sm:col-span-5 flex flex-wrap items-center gap-2">
                    <button type="button" data-testid="filter-flagged-toggle" onClick={() => { setSkip(0); setFilters({ ...filters, flagged: !filters.flagged }); }} className={`px-3 py-1.5 min-h-[48px] rounded-full text-xs font-arabic font-bold flex items-center gap-1.5 border ${filters.flagged ? "bg-[var(--danger)] text-[var(--on-danger)] border-[var(--danger)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                        <Icon name="flag" className="w-3.5 h-3.5" /> {tr("الإعلانات المرفوع عنها علامات فقط")}
                    </button>
                    <select aria-label={tr("نوع العلامة")} data-testid="filter-flag-kind" value={filters.flag_kind} onChange={(e) => { setSkip(0); setFilters({ ...filters, flag_kind: FLAG_KINDS.includes(e.target.value) ? e.target.value : "" }); }} className="min-h-[48px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-full px-3 py-1.5 text-xs font-arabic font-bold">
                        <option value="">{tr("كل أنواع العلامات")}</option>
                        <option value="banned_words">{tr("كلمات محظورة")}</option>
                        <option value="suspicious">{tr("روابط/IBAN/خارج التطبيق")}</option>
                        <option value="phone_spam">{tr("سبام جوال")}</option>
                        <option value="ai">{tr("AI رصدها")}</option>
                        <option value="risk">{tr("مخاطر الثقة (عالية/متوسطة)")}</option>
                    </select>
                    <button type="submit" data-testid="listings-search-btn" className="flex-1 min-w-[120px] min-h-[48px] bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-2 text-sm font-arabic font-bold">{tr("بحث")}</button>
                </div>
            </form>

            {actionError && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{actionError}</p>}
            {loadError && !loading ? <AdminLoadError message={loadError} onRetry={load} testId="listings-load-error" />
            : loading ? <div className="p-8 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div> : (
                <>
                    <div className="text-xs text-[var(--text-muted)] font-arabic-body">{total} {tr("إعلان")}</div>
                    <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-x-auto">
                        <table className="w-full text-sm font-arabic-body">
                            <thead className="bg-[var(--surface-elevated)]">
                                <tr>
                                    <th className="text-start p-2 font-arabic">{tr("العنوان")}</th>
                                    <th className="text-start p-2 font-arabic hidden sm:table-cell">{tr("الحالة")}</th>
                                    <th className="text-start p-2 font-arabic hidden sm:table-cell">{tr("المراجعة")}</th>
                                    <th className="text-start p-2 font-arabic hidden md:table-cell">{tr("الدولة")}</th>
                                    <th className="text-start p-2 font-arabic">{tr("إجراءات")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {items.map((l) => (
                                    <tr key={l.id} className="border-t border-[var(--border)]" data-testid={`row-${l.id}`}>
                                        <td className="p-2">
                                            <Link to={`/listing/${encodeURIComponent(l.id)}`} target="_blank" rel="noreferrer" className="font-bold text-[var(--text)] hover:text-[var(--primary-text)] text-xs">{l.title.slice(0, 50)}</Link>
                                            {l.risk_level && (
                                                <div className="flex flex-wrap gap-1 mt-1" data-testid={`risk-${l.id}`}>
                                                    <span className={`inline-flex items-center gap-0.5 border text-xs font-arabic-body font-bold px-1.5 py-0.5 rounded-full ${l.risk_level === "high" ? "bg-[var(--danger)]/10 text-[var(--danger)] border-[var(--danger)]/30" : l.risk_level === "medium" ? "bg-[var(--warning)]/10 text-[var(--warning)] border-[var(--warning)]/40" : "bg-[var(--surface-elevated)] text-[var(--text-muted)] border-[var(--border)]"}`}>
                                                        {tr("مخاطر الثقة")}: {l.risk_level}{l.risk_score != null ? ` (${l.risk_score})` : ""}
                                                    </span>
                                                    {l.risk_reasons.map((r) => (
                                                        <span key={r} className="inline-flex items-center bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-arabic-body px-1.5 py-0.5 rounded-full text-[var(--text-muted)]">
                                                            {r}
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                            {l.moderation_flags.length > 0 && (
                                                <div className="flex flex-wrap gap-1 mt-1">
                                                    {l.moderation_flags.slice(0, 3).map((c) => (
                                                        <span key={c} className="inline-flex items-center gap-0.5 bg-[var(--danger)]/10 text-[var(--danger)] border border-[var(--danger)]/30 text-xs font-arabic-body font-bold px-1.5 py-0.5 rounded-full">
                                                            <Icon name="flag" className="w-2 h-2" /> {flagLabel(c)}
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                        </td>
                                        <td className="p-2 hidden sm:table-cell text-xs">{l.status || "—"}</td>
                                        <td className="p-2 hidden sm:table-cell text-xs">{l.moderation || "—"}</td>
                                        <td className="p-2 hidden md:table-cell text-xs">{l.country_code || "—"}</td>
                                        <td className="p-2 flex gap-1">
                                            {l.moderation === "pending" && (
                                                <button type="button" data-testid={`row-approve-${l.id}`} onClick={() => approve(l.id)} className="bg-[var(--success)]/15 text-[var(--success)] px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1 min-h-[48px]"><Icon name="check" className="w-3.5 h-3.5" />{tr("موافقة")}</button>
                                            )}
                                            <button type="button" data-testid={`row-del-${l.id}`} onClick={() => del(l.id)} className="bg-[var(--danger)]/15 text-[var(--danger)] px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1 min-h-[48px]"><Icon name="trash" className="w-3.5 h-3.5" />{tr("حذف")}</button>
                                        </td>
                                    </tr>
                                ))}
                                {items.length === 0 && (
                                    <tr><td colSpan={5} className="p-8 text-center text-xs text-[var(--text-muted)] font-arabic-body">{tr("لا توجد نتائج")}</td></tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                    {/* Pagination */}
                    <div className="flex justify-between items-center text-xs">
                        <button type="button" disabled={skip === 0} onClick={() => setSkip(Math.max(0, skip - LIMIT))} className="bg-[var(--surface)] border border-[var(--border)] rounded-full px-4 py-1 font-bold disabled:opacity-40 min-h-[48px]" data-testid="listings-prev">{tr("‹ السابق")}</button>
                        <span className="font-arabic-body text-[var(--text-muted)]">{total ? skip + 1 : 0}–{Math.min(skip + LIMIT, total)} {tr("من")} {total}</span>
                        <button type="button" disabled={skip + LIMIT >= total} onClick={() => setSkip(skip + LIMIT)} className="bg-[var(--surface)] border border-[var(--border)] rounded-full px-4 py-1 font-bold disabled:opacity-40 min-h-[48px]" data-testid="listings-next">{tr("التالي ›")}</button>
                    </div>
                </>
            )}
        </div>
    );
}

