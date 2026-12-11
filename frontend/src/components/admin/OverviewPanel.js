import { useState, useEffect, useCallback } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Check, X, RefreshCw } from "lucide-react";
import RejectListingForm from "@/components/admin/RejectListingForm";

export default function OverviewPanel({ country = "ALL", onOpenReports }) {
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const [countryData, setCountryData] = useState(null);
    const [rejecting, setRejecting] = useState(null);
    const [actionError, setActionError] = useState("");
    const load = useCallback(() => {
        api.get("/admin/overview").then(({ data }) => { setData(data); setError(false); }).catch(() => setError(true));
        if (country && country !== "ALL") {
            api.get(`/admin/country-overview?country_code=${country}`).then(({ data }) => setCountryData(data)).catch(() => setCountryData(null));
        } else {
            setCountryData(null);
        }
    }, [country]);
    useEffect(() => { load(); }, [load]);

    if (error) return <div className="p-6 text-center font-arabic text-[var(--danger)]">{tr("تعذر تحميل نظرة عامة")}</div>;
    if (!data) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;

    const k = data.kpis || {};
    const cards = [
        { label: tr("إجمالي المستخدمين"), value: k.users },
        { label: tr("مستخدمون جدد (24س)"), value: k.new_users_24h },
        { label: tr("إعلانات نشطة"), value: k.active_listings },
        { label: tr("بانتظار المراجعة"), value: k.pending_moderation, danger: true },
        { label: tr("بلاغات مفتوحة"), value: k.open_reports, danger: true },
        { label: tr("إجمالي المشاهدات"), value: k.total_views || 0 },
        { label: tr("نقاط مصدرة (7 أيام)"), value: k.coins_issued_7d || 0 },
        { label: tr("نقاط منفقة (7 أيام)"), value: k.coins_spent_7d || 0 },
    ];
    const daily = data.daily_7d || [];
    const maxBar = Math.max(1, ...daily.map((d) => Math.max(d.users || 0, d.listings || 0)));
    const pending = data.queues?.pending_listings || [];
    const reports = data.queues?.open_reports || [];
    const actions = data.recent_actions || [];

    const approve = async (id) => {
        try { await api.post(`/admin/listings/${id}/approve`); load(); }
        catch (e) { setActionError(e.response?.data?.detail || tr("تعذر تنفيذ الإجراء")); }
    };

    return (
        <div className="space-y-4" data-testid="overview-panel">
            <div className="flex items-center justify-between">
                <h2 className="font-arabic font-black text-lg text-[var(--text)]">{tr("نظرة عامة")}</h2>
                <button onClick={load} className="flex items-center gap-1.5 text-xs font-arabic font-bold bg-[var(--surface)] border border-[var(--border)] rounded-full px-3 py-1.5 text-[var(--text)]"><RefreshCw className="w-3.5 h-3.5" />{tr("تحديث")}</button>
            </div>

            {countryData && (
                <div className="bg-[var(--surface)] border border-[var(--accent)]/50 rounded-2xl p-4" data-testid="overview-country">
                    <div className="font-arabic font-black text-sm text-[var(--text)] mb-3">{tr("نظرة الدولة")} — {countryData.country_code} · {countryData.currency}</div>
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
                                <div className="text-[11px] font-arabic-body text-[var(--text-muted)] mt-0.5">{c.label}</div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {actionError && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{actionError}</p>}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {cards.map((c) => (
                    <div key={c.label} className={`bg-[var(--surface)] rounded-2xl p-4 border ${c.danger && c.value > 0 ? "border-[var(--danger)]" : "border-[var(--border)]"}`}>
                        <div className={`font-latin font-black text-2xl sm:text-3xl ${c.danger && c.value > 0 ? "text-[var(--danger)]" : "text-[var(--primary)]"}`}>{Number(c.value || 0).toLocaleString()}</div>
                        <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{c.label}</div>
                    </div>
                ))}
            </div>

            <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4">
                <div className="font-arabic font-bold text-sm text-[var(--text)] mb-3">{tr("نشاط آخر 7 أيام")}</div>
                <div className="flex items-end gap-2 h-32" dir="ltr">
                    {daily.map((d) => (
                        <div key={d.date} className="flex-1 flex flex-col items-center gap-1">
                            <div className="w-full flex items-end justify-center gap-1 h-24">
                                <div className="w-2.5 rounded-t bg-[var(--primary)]" style={{ height: `${Math.max(4, ((d.users || 0) / maxBar) * 100)}%` }} title={`${d.date} users ${d.users || 0}`} />
                                <div className="w-2.5 rounded-t bg-amber-400" style={{ height: `${Math.max(4, ((d.listings || 0) / maxBar) * 100)}%` }} title={`${d.date} listings ${d.listings || 0}`} />
                            </div>
                            <div className="text-[9px] text-[var(--text-muted)] font-latin">{String(d.date || "").slice(5)}</div>
                        </div>
                    ))}
                </div>
                <div className="flex gap-4 mt-2 text-[11px] font-arabic-body text-[var(--text-muted)]">
                    <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-[var(--primary)] inline-block" />{tr("مستخدمون جدد")}</span>
                    <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-amber-400 inline-block" />{tr("إعلانات جديدة")}</span>
                </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
                <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                    <div className="px-4 py-3 border-b border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">{tr("بانتظار المراجعة")}</div>
                    {pending.length === 0 ? <div className="p-5 text-center text-xs font-arabic-body text-[var(--text-muted)]">{tr("لا شيء بانتظار المراجعة")}</div> : pending.map((l) => (
                        <div key={l.id} className="px-4 py-3 flex flex-wrap items-center gap-2 border-b border-[var(--border)] last:border-0">
                            <div className="flex-1 min-w-0"><div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{l.title || "—"}</div><div className="text-[10px] text-[var(--text-muted)] font-arabic-body">{l.category || ""} · {l.country_code || ""}</div></div>
                            <button data-testid={`overview-approve-${l.id}`} onClick={() => approve(l.id)} className="bg-[var(--success)] text-white px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-1 shrink-0"><Check className="w-3 h-3" />{tr("موافقة")}</button>
                            <button data-testid={`overview-reject-${l.id}`} onClick={() => setRejecting(rejecting === l.id ? null : l.id)} className="bg-[var(--warning)] text-white px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-1 shrink-0"><X className="w-3 h-3" />{tr("رفض")}</button>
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
                            <div className="flex-1 min-w-0"><div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{r.reason || r.type || "—"}</div><div className="text-[10px] text-[var(--text-muted)] font-arabic-body">{r.listing_id || ""}</div></div>
                            <button data-testid={`overview-open-report-${r.id}`} onClick={() => onOpenReports?.()} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 rounded-full text-xs font-bold shrink-0">{tr("مراجعة البلاغ")}</button>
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
