import { useState, useEffect, useCallback } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Flag, Trash2, Check } from "lucide-react";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

export default function ListingsPanel() {
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(false);
    const [filters, setFilters] = useState({ status: "", moderation: "", country_code: "", q: "", flagged: false, flag_kind: "" });
    const [skip, setSkip] = useState(0);
    const LIMIT = 30;

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const params = { limit: LIMIT, skip };
            for (const k of ["status", "moderation", "country_code", "q"]) {
                if (filters[k]) params[k] = filters[k];
            }
            if (filters.flagged) params.flagged = true;
            if (filters.flag_kind) params.flag_kind = filters.flag_kind;
            const { data } = await api.get("/admin/listings", { params });
            setItems(data?.items || []);
            setTotal(data?.total || 0);
        } catch (_) {
            setItems([]); setTotal(0);
        } finally { setLoading(false); }
    }, [filters, skip]);
    useEffect(() => { load(); }, [load]);

    const onSearch = (e) => { e.preventDefault(); setSkip(0); load(); };
    const del = async (id) => {
        if (!await confirmDialog(tr("هل تريد حذف هذا الإعلان نهائياً؟"))) return;
        await api.delete(`/admin/listings/${id}`); load();
    };
    const approve = async (id) => { await api.post(`/admin/listings/${id}/approve`); load(); };

    return (
        <div className="space-y-3">
            <form onSubmit={onSearch} className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] grid grid-cols-2 sm:grid-cols-5 gap-2" data-testid="listings-filters">
                <input aria-label={tr("بحث في العنوان...")} data-testid="filter-q" placeholder={tr("بحث في العنوان...")} value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} className="col-span-2 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body" />
                <select aria-label={tr("الحالة")} data-testid="filter-status" value={filters.status} onChange={(e) => { setSkip(0); setFilters({ ...filters, status: e.target.value }); }} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm">
                    <option value="">{tr("كل الحالات")}</option>
                    <option value="active">{tr("نشط")}</option>
                    <option value="paused">{tr("موقوف")}</option>
                    <option value="sold">{tr("تم البيع")}</option>
                </select>
                <select aria-label={tr("حالة المراجعة")} data-testid="filter-mod" value={filters.moderation} onChange={(e) => { setSkip(0); setFilters({ ...filters, moderation: e.target.value }); }} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-2 py-2 text-sm">
                    <option value="">{tr("كل المراجعة")}</option>
                    <option value="approved">{tr("موافَق")}</option>
                    <option value="pending">{tr("بانتظار")}</option>
                    <option value="rejected">{tr("مرفوض")}</option>
                </select>
                <input aria-label={tr("الدولة (SA)")} data-testid="filter-country" placeholder={tr("الدولة (SA)")} value={filters.country_code} onChange={(e) => { setSkip(0); setFilters({ ...filters, country_code: e.target.value.toUpperCase() }); }} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm uppercase" />
                <div className="col-span-2 sm:col-span-5 flex flex-wrap items-center gap-2">
                    <button type="button" data-testid="filter-flagged-toggle" onClick={() => { setSkip(0); setFilters({ ...filters, flagged: !filters.flagged }); }} className={`px-3 py-1.5 rounded-full text-xs font-arabic font-bold flex items-center gap-1.5 border ${filters.flagged ? "bg-red-500 text-white border-red-600" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                        <Flag className="w-3 h-3" /> {tr("الإعلانات المرفوع عنها علامات فقط")}
                    </button>
                    <select aria-label={tr("نوع العلامة")} data-testid="filter-flag-kind" value={filters.flag_kind} onChange={(e) => { setSkip(0); setFilters({ ...filters, flag_kind: e.target.value }); }} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-full px-3 py-1.5 text-xs font-arabic font-bold">
                        <option value="">{tr("كل أنواع العلامات")}</option>
                        <option value="banned_words">{tr("كلمات محظورة")}</option>
                        <option value="suspicious">{tr("روابط/IBAN/خارج التطبيق")}</option>
                        <option value="phone_spam">{tr("سبام جوال")}</option>
                        <option value="ai">{tr("AI رصدها")}</option>
                        <option value="risk">{tr("مخاطر الثقة (عالية/متوسطة)")}</option>
                    </select>
                    <button type="submit" data-testid="listings-search-btn" className="flex-1 min-w-[120px] bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-2 text-sm font-arabic font-bold">{tr("بحث")}</button>
                </div>
            </form>

            {loading ? <div className="p-8 text-center font-arabic text-[var(--text-muted)]">{tr("جاري التحميل...")}</div> : (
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
                                            <Link to={`/listing/${l.id}`} target="_blank" rel="noreferrer" className="font-bold text-[var(--text)] hover:text-[var(--primary)] text-xs">{(l.title || "").slice(0, 50)}</Link>
                                            {l.risk_level && (
                                                <div className="flex flex-wrap gap-1 mt-1" data-testid={`risk-${l.id}`}>
                                                    <span className={`inline-flex items-center gap-0.5 border text-[9px] font-arabic-body font-bold px-1.5 py-0.5 rounded-full ${l.risk_level === "high" ? "bg-red-500/10 text-red-600 border-red-500/30" : l.risk_level === "medium" ? "bg-amber-500/10 text-amber-700 border-amber-500/40" : "bg-[var(--surface-elevated)] text-[var(--text-muted)] border-[var(--border)]"}`}>
                                                        {tr("مخاطر الثقة")}: {l.risk_level}{typeof l.risk_score === "number" ? ` (${l.risk_score})` : ""}
                                                    </span>
                                                    {(l.risk_reasons || []).map((r) => (
                                                        <span key={r.code || r} className="inline-flex items-center bg-[var(--surface-elevated)] border border-[var(--border)] text-[9px] font-arabic-body px-1.5 py-0.5 rounded-full text-[var(--text-muted)]">
                                                            {r.code || r}
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                            {l.moderation_flags?.length > 0 && (
                                                <div className="flex flex-wrap gap-1 mt-1">
                                                    {l.moderation_flags.slice(0, 3).map((c) => (
                                                        <span key={c} className="inline-flex items-center gap-0.5 bg-red-500/10 text-red-600 border border-red-500/30 text-[9px] font-arabic-body font-bold px-1.5 py-0.5 rounded-full">
                                                            <Flag className="w-2 h-2" /> {c.startsWith("banned_word:") ? c.split(":")[1] : c}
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
                                                <button data-testid={`row-approve-${l.id}`} onClick={() => approve(l.id)} className="bg-[var(--success)]/15 text-[var(--success)] px-2 py-1 rounded-full text-[10px] font-bold flex items-center gap-1"><Check className="w-3 h-3" />{tr("موافقة")}</button>
                                            )}
                                            <button data-testid={`row-del-${l.id}`} onClick={() => del(l.id)} className="bg-red-500/15 text-red-500 px-2 py-1 rounded-full text-[10px] font-bold flex items-center gap-1"><Trash2 className="w-3 h-3" />{tr("حذف")}</button>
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
                        <button disabled={skip === 0} onClick={() => setSkip(Math.max(0, skip - LIMIT))} className="bg-[var(--surface)] border border-[var(--border)] rounded-full px-3 py-1 font-bold disabled:opacity-40" data-testid="listings-prev">{tr("‹ السابق")}</button>
                        <span className="font-arabic-body text-[var(--text-muted)]">{skip + 1}–{Math.min(skip + LIMIT, total)} {tr("من")} {total}</span>
                        <button disabled={skip + LIMIT >= total} onClick={() => setSkip(skip + LIMIT)} className="bg-[var(--surface)] border border-[var(--border)] rounded-full px-3 py-1 font-bold disabled:opacity-40" data-testid="listings-next">{tr("التالي ›")}</button>
                    </div>
                </>
            )}
        </div>
    );
}

