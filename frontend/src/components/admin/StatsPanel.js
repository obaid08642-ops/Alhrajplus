import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import AdminLoadError from "@/components/admin/AdminLoadError";

const cleanText = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, max) : "");
const safeCount = (v) => {
    const n = typeof v === "number" ? v : (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 1000000000000) : 0;
};
const safeDaily = (v) => {
    if (!Array.isArray(v)) return [];
    const seen = new Set(); const out = [];
    for (const d of v) {
        if (!d || typeof d !== "object" || Array.isArray(d)) continue;
        const date = cleanText(d.date, 10).trim();
        const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
        if (!dm || +dm[2] < 1 || +dm[2] > 12 || +dm[3] < 1 || +dm[3] > 31 || seen.has(date)) continue;
        seen.add(date);
        out.push({ date, listings: safeCount(d.listings), views: safeCount(d.views) });
        if (out.length >= 7) break;
    }
    return out;
};
const safeRows = (v, key) => {
    if (!Array.isArray(v)) return [];
    const seen = new Set(); const out = [];
    for (const r of v) {
        if (!r || typeof r !== "object" || Array.isArray(r)) continue;
        const name = cleanText(r[key], 80).trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        out.push({ name, count: safeCount(r.count) });
        if (out.length >= 20) break;
    }
    return out;
};

export default function StatsPanel() {
    const [stats, setStats] = useState(null);
    const [loadError, setLoadError] = useState("");
    const [reloadTick, setReloadTick] = useState(0);
    useEffect(() => {
        let cancelled = false;
        setLoadError("");
        api.get("/admin/stats")
            .then(({ data }) => { if (!cancelled) setStats(data && typeof data === "object" && !Array.isArray(data) ? data : {}); })
            .catch((e) => { if (!cancelled) { setStats(null); setLoadError(cleanText(e?.response?.data?.detail, 300) || tr("تعذر تحميل البيانات")); } });
        return () => { cancelled = true; };
    }, [reloadTick]);
    if (!stats) return loadError
        ? <AdminLoadError message={loadError} onRetry={() => setReloadTick((t) => t + 1)} testId="stats-load-error" />
        : <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    const items = [
        { label: tr("إجمالي المستخدمين"), value: safeCount(stats.users) },
        { label: tr("مستخدمون جدد (24س)"), value: safeCount(stats.new_users_24h) },
        { label: tr("إجمالي الإعلانات"), value: safeCount(stats.listings) },
        { label: tr("إعلانات نشطة"), value: safeCount(stats.active_listings) },
        { label: tr("بانتظار المراجعة"), value: safeCount(stats.pending_moderation), danger: true },
        { label: tr("بلاغات مفتوحة"), value: safeCount(stats.open_reports), danger: true },
        { label: tr("إجمالي المشاهدات"), value: safeCount(stats.total_views) },
        { label: tr("إجمالي النقرات"), value: safeCount(stats.total_clicks) },
    ];
    const daily = safeDaily(stats.daily_7d);
    const maxL = Math.max(1, ...daily.map((d) => d.listings));
    const maxV = Math.max(1, ...daily.map((d) => d.views));
    const topCategories = safeRows(stats.top_categories, "category");
    const topKeywords = safeRows(stats.top_keywords, "q");
    return (
        <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {items.map((it) => (
                    <div key={it.label} className={`bg-[var(--surface)] rounded-2xl p-4 border ${it.danger && it.value > 0 ? "border-[var(--danger)]" : "border-[var(--border)]"}`}>
                        <div className={`font-latin font-black text-2xl sm:text-3xl ${it.danger && it.value > 0 ? "text-[var(--danger)]" : "text-[var(--primary-text)]"}`}>{it.value}</div>
                        <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{it.label}</div>
                    </div>
                ))}
            </div>
            {daily.length > 0 && (
                <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]" data-testid="admin-daily-chart">
                    <div className="font-arabic font-bold mb-3 text-sm">{tr("آخر 7 أيام")}</div>
                    <div className="flex items-end gap-2 h-32">
                        {daily.map((d) => (
                            <div key={d.date} className="flex-1 flex flex-col items-center gap-1">
                                <div className="w-full flex flex-col-reverse h-full gap-0.5">
                                    <div className="bg-[var(--primary)] rounded-t" style={{ height: `${Math.min(60, (d.listings / maxL) * 60)}%` }} title={`${d.listings} ${tr("إعلان")}`}></div>
                                    <div className="bg-[var(--accent)] rounded-t opacity-70" style={{ height: `${Math.min(40, (d.views / maxV) * 40)}%` }} title={`${d.views} ${tr("مشاهدة")}`}></div>
                                </div>
                                <div className="text-xs text-[var(--text-muted)] font-latin">{d.date.slice(5)}</div>
                            </div>
                        ))}
                    </div>
                    <div className="flex gap-4 text-xs mt-2 font-arabic-body text-[var(--text-muted)]">
                        <span><span className="inline-block w-3.5 h-3.5 bg-[var(--primary)] rounded-sm me-1"></span>{tr("الإعلانات")}</span>
                        <span><span className="inline-block w-3.5 h-3.5 bg-[var(--accent)] opacity-70 rounded-sm me-1"></span>{tr("المشاهدات")}</span>
                    </div>
                </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {topCategories.length > 0 && (
                    <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                        <div className="font-arabic font-bold mb-2 text-sm">{tr("أعلى التصنيفات")}</div>
                        {topCategories.map((c) => (
                            <div key={c.name} className="flex justify-between gap-2 text-xs py-1 border-b border-[var(--border)]/40">
                                <span className="font-arabic-body break-words">{c.name}</span>
                                <span className="font-latin font-bold">{c.count}</span>
                            </div>
                        ))}
                    </div>
                )}
                {topKeywords.length > 0 && (
                    <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                        <div className="font-arabic font-bold mb-2 text-sm">{tr("أعلى الكلمات بحثاً")}</div>
                        {topKeywords.map((k) => (
                            <div key={k.name} className="flex justify-between gap-2 text-xs py-1 border-b border-[var(--border)]/40">
                                <span className="font-arabic-body break-words">{k.name}</span>
                                <span className="font-latin font-bold">{k.count}</span>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
