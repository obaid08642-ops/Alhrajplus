import { useCallback, useEffect, useState } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Icon } from "../../components/ui";
import AdminLoadError from "@/components/admin/AdminLoadError";

function Metric({ label, value, suffix }) {
    return (
        <div className="p-3 rounded-2xl bg-[var(--surface)] border border-[var(--border)]">
            <div className="text-[12px] text-[var(--text-muted)] font-arabic-body">{label}</div>
            <div className="font-bold text-lg text-[var(--text)] font-latin">{value ?? "—"}{suffix ? <span className="text-xs text-[var(--text-muted)]"> {suffix}</span> : null}</div>
        </div>
    );
}

/**
 * Market insights (admin reports pack): search demand incl. zero-result
 * searches, the conversion funnel, and catalogue quality — all computed
 * by /admin/reports/* from data the platform already collects.
 */
export default function InsightsPanel({ country = "ALL" }) {
    const [search, setSearch] = useState(null);
    const [funnel, setFunnel] = useState(null);
    const [quality, setQuality] = useState(null);
    const [gaps, setGaps] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [gapsError, setGapsError] = useState("");

    const load = useCallback(async () => {
        setLoading(true); setError(""); setGapsError("");
        try {
            const cc = country && country !== "ALL" ? { country_code: country } : {};
            const [s, f, q, g] = await Promise.all([
                api.get("/admin/reports/search", { params: cc }),
                api.get("/admin/reports/funnel", { params: { days: 30, ...cc } }),
                api.get("/admin/reports/listing-quality", { params: cc }),
                api.get("/admin/reports/market-gap", { params: cc }).catch((e) => { setGapsError(e?.response?.data?.detail || tr("تعذر تحميل البيانات")); return { data: null }; }),
            ]);
            setSearch(s.data); setFunnel(f.data); setQuality(q.data); setGaps(g.data);
        } catch (e) {
            setError(e?.response?.data?.detail || tr("تعذر تحميل البيانات"));
        } finally { setLoading(false); }
    }, [country]);
    useEffect(() => { load(); }, [load]);

    if (loading) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;

    return (
        <div className="space-y-6" data-testid="admin-insights-panel">
            <div className="flex items-center justify-between">
                <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("تقارير السوق")}</h2>
                <button type="button" onClick={load} className="p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}><Icon name="refresh" className="w-4 h-4" /></button>
            </div>
            {error && <AdminLoadError message={error} onRetry={load} testId="insights-load-error" />}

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
                        <div className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--warning)]/40">
                            <div className="text-xs font-arabic font-bold text-[var(--warning)] mb-2">{tr("بحث بلا نتائج")}</div>
                            {(search.zero_terms || []).length === 0 && <div className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بيانات بعد")}</div>}
                            {(search.zero_terms || []).map((t) => (
                                <div key={t.q} className="flex justify-between text-sm py-1 border-b border-[var(--border)]/40 last:border-0">
                                    <span className="font-arabic-body text-[var(--text)]">{t.q}</span><b className="font-latin text-[var(--warning)]">{t.zero_count}</b>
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

            {gapsError && !gaps && <AdminLoadError message={gapsError} onRetry={load} testId="market-gap-load-error" />}
            {gaps && (
                <section data-testid="admin-market-gap">
                    <div className="flex items-center justify-between mb-2">
                        <h3 className="font-arabic font-bold text-[var(--text)]">{tr("رادار فجوات السوق")}</h3>
                        <button type="button" onClick={() => { const rows = gaps.rows || []; const csv = ["country,category,city,zero_searches,buy_requests,active_listings,gap_score,action", ...rows.map((r) => [r.country_code, r.category, r.city, r.zero_searches, r.buy_requests, r.active_listings, r.gap_score, r.action].map((x) => `"${String(x ?? "").replaceAll('"', '""')}"`).join(","))].join("\n"); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" })); a.download = "market-gap.csv"; a.click(); URL.revokeObjectURL(a.href); }} className="px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-xs font-arabic">{tr("تصدير CSV")}</button>
                    </div>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-2">{tr("طلب بلا عرض: بحث بلا نتائج وطلبات شراء مقابل الإعلانات النشطة، لكل دولة وفئة ومدينة")}</p>
                    {(gaps.rows || []).length === 0 && <div className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بيانات بعد")}</div>}
                    <div className="space-y-1">{(gaps.rows || []).map((r, i) => (
                        <div key={i} className="flex flex-wrap items-center gap-2 text-sm p-2 rounded-xl bg-[var(--surface)] border border-[var(--border)]">
                            <b className="font-arabic-body">{r.category}</b>
                            <span className="text-xs text-[var(--text-muted)]">{r.country_code}{r.city ? ` · ${r.city}` : ""}</span>
                            <span className="text-xs">{tr("بحث بلا نتائج")}: <b className="font-latin">{r.zero_searches}</b></span>
                            <span className="text-xs">{tr("طلبات الشراء")}: <b className="font-latin">{r.buy_requests}</b></span>
                            <span className="text-xs">{tr("إعلانات نشطة")}: <b className="font-latin">{r.active_listings}</b></span>
                            <span className="ms-auto text-xs font-bold text-[var(--warning)]">{tr(r.action === "seed_supply" ? "ازرع عرضًا" : r.action === "fix_synonyms" ? "أصلح مرادفات البحث" : "نمِّ العرض")} · <span className="font-latin">{r.gap_score}</span></span>
                        </div>))}
                    </div>
                </section>
            )}
        </div>
    );
}
