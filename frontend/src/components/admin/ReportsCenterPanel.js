import { useState, useEffect, useCallback, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Icon } from "../../components/ui";
import { compareDailySeries, toCsv, downloadCsv } from "@/lib/adminCrm";
import AdminLoadError from "@/components/admin/AdminLoadError";

const cleanText = (value, max = 120) => (typeof value === "string" || typeof value === "number" ? String(value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max) : "");
const safeCount = (value) => { const n = typeof value === "number" || typeof value === "string" ? Number(value) : NaN; return Number.isFinite(n) && n > 0 ? Math.min(n, 1000000000) : 0; };
const safeCountry = (value) => { const text = cleanText(value, 8).toUpperCase(); return /^[A-Z]{2}$/.test(text) ? text : ""; };
const safeDaily = (value) => {
    if (!Array.isArray(value)) return [];
    const seen = new Set(); const out = [];
    for (const row of value.slice(0, 60)) {
        if (!row || typeof row !== "object") continue;
        const date = cleanText(row.date, 10);
        if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date) || seen.has(date)) continue;
        seen.add(date); out.push({ date, events: Math.round(safeCount(row.events)) });
        if (out.length >= 31) break;
    }
    return out;
};
const safeChips = (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const seen = new Set(); const out = [];
    for (const [rawKey, rawValue] of Object.entries(value).slice(0, 100)) {
        const key = cleanText(rawKey, 60); if (!key || seen.has(key)) continue; seen.add(key);
        out.push([key, Math.round(safeCount(rawValue))]);
    }
    return out.sort((a, b) => b[1] - a[1]).slice(0, 30);
};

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
            <div className="font-latin font-black text-xl text-[var(--primary-text)]">{safeCount(value).toLocaleString()}</div>
            <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{label}</div>
        </div>
    );
}

function Chips({ map }) {
    const entries = safeChips(map);
    if (!entries.length) return <div className="text-xs font-arabic-body text-[var(--text-muted)]">{tr("لا توجد بيانات بعد")}</div>;
    return (
        <div className="flex flex-wrap gap-1.5">
            {entries.map(([k, v]) => (
                <span key={k} className="inline-flex items-center gap-1.5 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-full px-2.5 py-1 text-xs font-arabic-body text-[var(--text)]">
                    <span className="font-latin">{k}</span><b className="font-latin text-[var(--primary-text)]">{v.toLocaleString()}</b>
                </span>
            ))}
        </div>
    );
}

export default function ReportsCenterPanel({ country = "ALL" }) {
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const [days, setDays] = useState(14);
    const seqRef = useRef(0);
    const load = useCallback(() => {
        const seq = ++seqRef.current;
        const code = safeCountry(country);
        const d = [7, 14, 30].includes(days) ? days : 14;
        const params = code ? { days: d, country_code: code } : { days: d };
        api.get("/admin/reports/center", { params }).then(({ data: next }) => { if (seq !== seqRef.current) return; setData(next && typeof next === "object" && !Array.isArray(next) ? next : {}); setError(false); }).catch(() => { if (seq === seqRef.current) setError(true); });
    }, [country, days]);
    const invalidate = useCallback(() => { seqRef.current++; }, []);
    useEffect(() => { load(); return () => { invalidate(); }; }, [load, invalidate]);

    if (error && !data) return <AdminLoadError message={tr("تعذر تحميل مركز التقارير")} onRetry={load} testId="reports-center-load-error" />;
    if (!data) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;

    const daily = safeDaily(data.activity?.daily);
    const maxBar = Math.max(1, ...daily.map((d) => d.events));

    return (
        <div className="space-y-4" data-testid="reports-center-panel">
            <div className="flex items-center justify-between">
                <h2 className="font-arabic font-black text-lg text-[var(--text)]">{tr("مركز التقارير")}</h2>
                <span className="flex items-center gap-2">
                    <select aria-label={tr("الفترة")} data-testid="reports-center-days" value={days} onChange={(e) => { const v = Number(e.target.value); setDays([7, 14, 30].includes(v) ? v : 14); }} className="min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-full px-3 text-xs font-arabic font-bold text-[var(--text)]">
                        <option value={7}>{tr("7 أيام")}</option><option value={14}>{tr("14 يومًا")}</option><option value={30}>{tr("30 يومًا")}</option>
                    </select>
                    <button type="button" data-testid="reports-center-export" onClick={() => downloadCsv(`admin-reports-center-${days}d.csv`, toCsv(["date", "events"], daily.map((d) => [d.date, d.events])))} className="min-h-[48px] flex items-center gap-1.5 text-xs font-arabic font-bold bg-[var(--surface)] border border-[var(--border)] rounded-full px-3 py-1.5 text-[var(--text)]"><Icon name="download" className="w-3.5 h-3.5" />CSV</button>
                    <button type="button" onClick={load} className="min-h-[48px] flex items-center gap-1.5 text-xs font-arabic font-bold bg-[var(--surface)] border border-[var(--border)] rounded-full px-3 py-1.5 text-[var(--text)]"><Icon name="refresh" className="w-3.5 h-3.5" />{tr("تحديث")}</button>
                </span>
            </div>
            {error && <AdminLoadError message={tr("تعذر تحميل مركز التقارير")} onRetry={load} testId="reports-center-load-error" />}

            <Section title={tr("نشاط المنصة")}>
                <div className="flex items-end gap-1.5 h-28 mb-3" dir="ltr">
                    {daily.map((d) => (
                        <div key={d.date} className="flex-1 flex flex-col items-center gap-1">
                            <div className="w-full bg-[var(--primary)] rounded-t" style={{ height: `${Math.min(100, Math.max(3, (d.events / maxBar) * 100))}%` }} title={`${d.date}: ${d.events}`} />
                            <div className="text-xs text-[var(--text-muted)] font-latin">{d.date.slice(5)}</div>
                        </div>
                    ))}
                </div>
                <Chips map={data.activity?.by_event} />
                {compareDailySeries(daily) && (
                    <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-3" data-testid="reports-center-compare">
                        {tr("مقارنة النصف الحالي بالنصف السابق من الفترة")}:{" "}
                        <b className="font-latin text-[var(--text)]">{compareDailySeries(daily).current.toLocaleString()}</b>{" "}
                        {tr("مقابل")} <b className="font-latin text-[var(--text)]">{compareDailySeries(daily).previous.toLocaleString()}</b>{" "}
                        <span className={compareDailySeries(daily).direction === "up" ? "text-[var(--success)] font-bold" : compareDailySeries(daily).direction === "down" ? "text-[var(--danger)] font-bold" : "font-bold"}>
                            {compareDailySeries(daily).pct == null ? "—" : `${compareDailySeries(daily).delta >= 0 ? "+" : ""}${compareDailySeries(daily).pct}%`}
                        </span>
                    </p>
                )}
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
                        <Stat label={tr("نسبة القراءة %")} value={Math.min(safeCount(data.notifications?.read_rate), 100)} />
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
