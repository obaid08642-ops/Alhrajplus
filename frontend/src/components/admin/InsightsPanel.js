import { useEffect, useState } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { RefreshCw } from "lucide-react";

function Metric({ label, value, suffix }) {
    return (
        <div className="p-3 rounded-2xl bg-[var(--surface)] border border-[var(--border)]">
            <div className="text-[11px] text-[var(--text-muted)] font-arabic-body">{label}</div>
            <div className="font-black text-lg text-[var(--text)] font-latin">{value ?? "—"}{suffix ? <span className="text-xs text-[var(--text-muted)]"> {suffix}</span> : null}</div>
        </div>
    );
}

/**
 * Market insights (admin reports pack): search demand incl. zero-result
 * searches, the conversion funnel, and catalogue quality — all computed
 * by /admin/reports/* from data the platform already collects.
 */
export default function InsightsPanel() {
    const [search, setSearch] = useState(null);
    const [funnel, setFunnel] = useState(null);
    const [quality, setQuality] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const load = async () => {
        setLoading(true); setError("");
        try {
            const [s, f, q] = await Promise.all([
                api.get("/admin/reports/search"),
                api.get("/admin/reports/funnel", { params: { days: 30 } }),
                api.get("/admin/reports/listing-quality"),
            ]);
            setSearch(s.data); setFunnel(f.data); setQuality(q.data);
        } catch (e) {
            setError(e?.response?.data?.detail || tr("تعذر تحميل البيانات"));
        } finally { setLoading(false); }
    };
    useEffect(() => { load(); }, []);

    if (loading) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;

    return (
        <div className="space-y-6" data-testid="admin-insights-panel">
            <div className="flex items-center justify-between">
                <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("تقارير السوق")}</h2>
                <button onClick={load} className="p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}><RefreshCw className="w-4 h-4" /></button>
            </div>
            {error && <div className="p-3 rounded-xl bg-red-500/10 text-red-600 text-sm">{error}</div>}

            {search && (
                <section>
                    <h3 className="font-arabic font-bold text-[var(--text)] mb-2">{tr("تحليلات البحث")}</h3>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
                        <Metric label={tr("إجمالي عمليات البحث")} value={search.total_searches} />
                        <Metric label={tr("بحث بلا نتائج")} value={search.zero_result_searches} />
                        <Metric label={tr("نسبة البحث بلا نتائج")} value={search.zero_share_pct} suffix="٪" />
                        <Metric label={tr("أكثر كلمات البحث")} value={search.distinct_terms} />
                    </div>
                    <div className="grid md:grid-cols-2 gap-3">
                        <div className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)]">
                            <div className="text-xs font-arabic font-bold text-[var(--text-muted)] mb-2">{tr("أكثر كلمات البحث")}</div>
                            {(search.top_terms || []).map((t) => (
                                <div key={t.q} className="flex justify-between text-sm py-1 border-b border-[var(--border)]/40 last:border-0">
                                    <span className="font-arabic-body text-[var(--text)]">{t.q}</span><b className="font-latin">{t.count}</b>
                                </div>
                            ))}
                        </div>
                        <div className="p-4 rounded-2xl bg-[var(--surface)] border border-amber-500/40">
                            <div className="text-xs font-arabic font-bold text-amber-600 mb-2">{tr("بحث بلا نتائج")}</div>
                            {(search.zero_terms || []).length === 0 && <div className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بيانات بعد")}</div>}
                            {(search.zero_terms || []).map((t) => (
                                <div key={t.q} className="flex justify-between text-sm py-1 border-b border-[var(--border)]/40 last:border-0">
                                    <span className="font-arabic-body text-[var(--text)]">{t.q}</span><b className="font-latin text-amber-600">{t.zero_count}</b>
                                </div>
                            ))}
                        </div>
                    </div>
                </section>
            )}

            {funnel && (
                <section>
                    <h3 className="font-arabic font-bold text-[var(--text)] mb-2">{tr("قمع التحويل")} · {funnel.days} {tr("يوم")}</h3>
                    <div className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)] space-y-2">
                        {(funnel.steps || []).map((st) => (
                            <div key={st.key} className="flex items-center gap-3">
                                <span className="w-28 text-xs font-arabic-body text-[var(--text-muted)]">{st.key}</span>
                                <div className="flex-1 h-4 rounded-full bg-[var(--surface-elevated)] overflow-hidden" dir="ltr">
                                    <div className="h-full bg-[var(--primary)]" style={{ width: `${Math.min(100, st.pct_of_searches || 0)}%` }} />
                                </div>
                                <b className="font-latin text-sm w-16 text-end">{st.count}</b>
                                <span className="font-latin text-xs text-[var(--text-muted)] w-14 text-end">{st.pct_of_searches ?? "—"}%</span>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            {quality && (
                <section>
                    <h3 className="font-arabic font-bold text-[var(--text)] mb-2">{tr("جودة الإعلانات")} · {quality.active_listings}</h3>
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                        <Metric label={tr("بدون صور")} value={quality.no_images} suffix={`${quality.no_images_pct ?? "—"}٪`} />
                        <Metric label={tr("بدون سعر")} value={quality.no_price} suffix={`${quality.no_price_pct ?? "—"}٪`} />
                        <Metric label={tr("لم تُشاهد أبدًا")} value={quality.never_viewed} suffix={`${quality.never_viewed_pct ?? "—"}٪`} />
                        <Metric label={tr("مع فيديو")} value={quality.with_video} suffix={`${quality.with_video_pct ?? "—"}٪`} />
                        <Metric label={tr("قديمة وقليلة المشاهدات")} value={quality.stale_60d_low_views} suffix={`${quality.stale_pct ?? "—"}٪`} />
                        <Metric label={tr("متوسط الصور لكل إعلان")} value={quality.avg_images} />
                    </div>
                </section>
            )}
        </div>
    );
}
