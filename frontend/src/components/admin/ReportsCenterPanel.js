import { useState, useEffect, useCallback } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { RefreshCw } from "lucide-react";

function Section({ title, children }) {
    return (
        <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">{title}</div>
            <div className="p-4">{children}</div>
        </div>
    );
}

function Stat({ label, value }) {
    return (
        <div className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5">
            <div className="font-latin font-black text-xl text-[var(--primary)]">{Number(value || 0).toLocaleString()}</div>
            <div className="text-[11px] text-[var(--text-muted)] font-arabic-body mt-0.5">{label}</div>
        </div>
    );
}

function Chips({ map }) {
    const entries = Object.entries(map || {}).sort((a, b) => b[1] - a[1]);
    if (!entries.length) return <div className="text-xs font-arabic-body text-[var(--text-muted)]">{tr("لا توجد بيانات بعد")}</div>;
    return (
        <div className="flex flex-wrap gap-1.5">
            {entries.map(([k, v]) => (
                <span key={k} className="inline-flex items-center gap-1.5 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-full px-2.5 py-1 text-[11px] font-arabic-body text-[var(--text)]">
                    <span className="font-latin">{k}</span><b className="font-latin text-[var(--primary)]">{Number(v).toLocaleString()}</b>
                </span>
            ))}
        </div>
    );
}

export default function ReportsCenterPanel({ country = "ALL" }) {
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const load = useCallback(() => {
        api.get(`/admin/reports/center?days=14${country && country !== "ALL" ? `&country_code=${country}` : ""}`).then(({ data }) => { setData(data); setError(false); }).catch(() => setError(true));
    }, [country]);
    useEffect(() => { load(); }, [load]);

    if (error) return <div className="p-6 text-center font-arabic text-[var(--danger)]">{tr("تعذر تحميل مركز التقارير")}</div>;
    if (!data) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;

    const daily = data.activity?.daily || [];
    const maxBar = Math.max(1, ...daily.map((d) => d.events || 0));

    return (
        <div className="space-y-4" data-testid="reports-center-panel">
            <div className="flex items-center justify-between">
                <h2 className="font-arabic font-black text-lg text-[var(--text)]">{tr("مركز التقارير")}</h2>
                <button onClick={load} className="flex items-center gap-1.5 text-xs font-arabic font-bold bg-[var(--surface)] border border-[var(--border)] rounded-full px-3 py-1.5 text-[var(--text)]"><RefreshCw className="w-3.5 h-3.5" />{tr("تحديث")}</button>
            </div>

            <Section title={tr("نشاط المنصة")}>
                <div className="flex items-end gap-1.5 h-28 mb-3" dir="ltr">
                    {daily.map((d) => (
                        <div key={d.date} className="flex-1 flex flex-col items-center gap-1">
                            <div className="w-full bg-[var(--primary)] rounded-t" style={{ height: `${Math.max(3, ((d.events || 0) / maxBar) * 100)}%` }} title={`${d.date}: ${d.events}`} />
                            <div className="text-[9px] text-[var(--text-muted)] font-latin">{String(d.date || "").slice(5)}</div>
                        </div>
                    ))}
                </div>
                <Chips map={data.activity?.by_event} />
            </Section>

            <div className="grid gap-4 md:grid-cols-2">
                <Section title={tr("المراسلات")}>
                    <div className="grid grid-cols-3 gap-2">
                        <Stat label={tr("إجمالي الرسائل")} value={data.messaging?.messages_total} />
                        <Stat label={tr("رسائل الفترة")} value={data.messaging?.messages_in_period} />
                        <Stat label={tr("المحادثات")} value={data.messaging?.conversations_total} />
                    </div>
                </Section>
                <Section title={tr("الإشعارات")}>
                    <div className="grid grid-cols-3 gap-2">
                        <Stat label={tr("أُرسلت")} value={data.notifications?.sent} />
                        <Stat label={tr("قُرئت")} value={data.notifications?.read} />
                        <Stat label={tr("نسبة القراءة %")} value={data.notifications?.read_rate} />
                    </div>
                </Section>
                <Section title={tr("تذاكر الدعم")}>
                    <Chips map={data.support?.by_status} />
                </Section>
                <Section title={tr("طلبات الشراء")}>
                    <Chips map={data.buy_requests?.by_status} />
                </Section>
                <Section title={tr("إشراف الإعلانات")}>
                    <Chips map={data.moderation?.by_status} />
                    <div className="grid grid-cols-2 gap-2 mt-3">
                        <Stat label={tr("موافقات الفترة")} value={data.moderation?.approvals_in_period} />
                        <Stat label={tr("رفض الفترة")} value={data.moderation?.rejections_in_period} />
                    </div>
                </Section>
                <Section title={tr("المستخدمون")}>
                    <div className="grid grid-cols-2 gap-2">
                        <Stat label={tr("جدد في الفترة")} value={data.users?.new_in_period} />
                        <Stat label={tr("حسابات موثقة")} value={data.users?.verified} />
                    </div>
                </Section>
            </div>
        </div>
    );
}
