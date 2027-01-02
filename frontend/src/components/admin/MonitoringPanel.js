import { useState, useEffect, useCallback, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import AdminLoadError from "@/components/admin/AdminLoadError";

const cleanText = (value, max = 120) => (typeof value === "string" || typeof value === "number" ? String(value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max) : "");
const safeCount = (value) => { const n = typeof value === "number" || typeof value === "string" ? Number(value) : NaN; return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 1000000000) : 0; };
const safeDetail = (e) => cleanText(e?.response?.data?.detail, 200);
const safeStatus = (value) => (value === "healthy" || value === "degraded" || value === "down" ? value : "");
const safeChecks = (value) => {
    if (!Array.isArray(value)) return [];
    const seen = new Set(); const out = [];
    for (const row of value.slice(0, 100)) {
        if (!row || typeof row !== "object") continue;
        const name = cleanText(row.name, 80); if (!name || seen.has(name)) continue; seen.add(name);
        let detail = "—";
        if (row.detail && typeof row.detail === "object" && !Array.isArray(row.detail)) detail = Object.entries(row.detail).slice(0, 10).map(([k, v]) => `${cleanText(k, 40)}: ${cleanText(v, 80) || "—"}`).join(" · ") || "—";
        else detail = cleanText(row.detail, 200) || "—";
        out.push({ name, ok: row.ok === true, warning: row.warning === true, status_code: safeCount(row.status_code) || "", latency_ms: row.latency_ms == null ? null : safeCount(row.latency_ms), detail });
        if (out.length >= 50) break;
    }
    return out;
};
const safeHistory = (value) => {
    if (!Array.isArray(value)) return [];
    const seen = new Set(); const out = [];
    for (const row of value.slice(0, 50)) {
        if (!row || typeof row !== "object") continue;
        const key = cleanText(row.id, 80) || cleanText(row.checked_at, 40); if (!key || seen.has(key)) continue; seen.add(key);
        out.push({ key, checked_at: cleanText(row.checked_at, 40), status: safeStatus(row.status), failed_count: safeCount(row.failed_count), warning_count: safeCount(row.warning_count) });
        if (out.length >= 10) break;
    }
    return out;
};
function StatCard({ label, value }) {
    return <div className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5"><div className="font-latin font-bold text-xl text-[var(--primary-text)]">{safeCount(value).toLocaleString()}</div><div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{label}</div></div>;
}

export default function MonitoringPanel() {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [running, setRunning] = useState(false);
    const [alertSending, setAlertSending] = useState(false);
    const [alertResult, setAlertResult] = useState("");
    const [ops, setOps] = useState(null);
    const [error, setError] = useState("");
    const seqRef = useRef(0); const runningRef = useRef(false); const alertRef = useRef(false);
    const loadCountRef = useRef(0);
    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        setLoading(true);
        // Ops/TURN status change rarely: fetch them on the first
        // load and every 5th minute tick, not 3 requests/min
        // (mobile panel already polls the main endpoint only).
        loadCountRef.current += 1;
        const withOps = loadCountRef.current === 1
            || loadCountRef.current % 5 === 0;
        try { const [main, mon, turn] = await Promise.allSettled([api.get("/admin/monitoring"), withOps ? api.get("/admin/ops/monitoring-status") : Promise.resolve(null), withOps ? api.get("/admin/ops/turn-status") : Promise.resolve(null)]); if (seq !== seqRef.current) return; if (main.status !== "fulfilled") throw main.reason; setData(main.value?.data && typeof main.value.data === "object" && !Array.isArray(main.value.data) ? main.value.data : {}); if (withOps) setOps({ monitoring: mon.status === "fulfilled" && mon.value?.data && typeof mon.value.data === "object" ? mon.value.data : null, turn: turn.status === "fulfilled" && turn.value?.data && typeof turn.value.data === "object" ? turn.value.data : null }); setError(""); }
        catch (e) { if (seq !== seqRef.current) return; setError(safeDetail(e) || tr("تعذر تحميل حالة المراقبة")); }
        finally { if (seq === seqRef.current) setLoading(false); }
    }, []);
    const invalidate = useCallback(() => { seqRef.current++; }, []);
    useEffect(() => {
        load();
        // Hidden tabs never poll (3 endpoints/min of pure waste);
        // returning to the tab refreshes immediately.
        const tick = () => { if (!(typeof document !== "undefined" && document.hidden)) load(); };
        const id = window.setInterval(tick, 60000);
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", tick);
        return () => {
            invalidate(); window.clearInterval(id);
            if (typeof document !== "undefined") document.removeEventListener("visibilitychange", tick);
        };
    }, [load, invalidate]);
    const run = async () => {
        if (runningRef.current) return; runningRef.current = true;
        setRunning(true); setError("");
        try { await api.post("/admin/monitoring/run"); await load(); }
        catch (e) { setError(safeDetail(e) || tr("تعذر تنفيذ الفحص")); }
        finally { runningRef.current = false; setRunning(false); }
    };
    // Delivery proof: POST the real test-alert endpoint (admin-only,
    // audit-logged server-side). Result is booleans/status only; the
    // alert address and keys never reach the browser.
    const sendTestAlert = async () => {
        if (alertRef.current) return; alertRef.current = true;
        setAlertSending(true); setAlertResult("");
        try {
            const { data: result } = await api.post("/admin/ops/monitoring-test-alert");
            const status = result && typeof result === "object" ? result.status : "";
            setAlertResult(status === "sent" ? tr("تم الإرسال") : status === "not_configured" ? tr("غير مهيأ") : tr("تعذر الإرسال"));
        } catch (e) { setAlertResult(safeDetail(e) || tr("تعذر الإرسال")); }
        finally { alertRef.current = false; setAlertSending(false); }
    };
    if (loading && !data) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    if (error && !data) return <AdminLoadError message={error} onRetry={load} testId="monitoring-load-error" />;
    const latest = data?.latest && typeof data.latest === "object" && !Array.isArray(data.latest) ? data.latest : null;
    const statusStyles = { healthy: "bg-[var(--success)]/10 text-[var(--success)]", degraded: "bg-[var(--warning)]/10 text-[var(--warning)]", down: "bg-[var(--danger)]/10 text-[var(--danger)]" };
    const statusLabel = { healthy: tr("سليم"), degraded: tr("بحاجة إلى متابعة"), down: tr("عطل") };
    const latestStatus = safeStatus(latest?.status);
    const formatWhen = (value) => { const text = cleanText(value, 40); const date = text ? new Date(text) : null; return date && Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : tr("لم يُنفذ فحص بعد"); };
    const indexnow = data?.indexnow && typeof data.indexnow === "object" && !Array.isArray(data.indexnow) ? data.indexnow : {};
    const checks = safeChecks(latest?.checks); const history = safeHistory(data?.history);
    return <section className="space-y-4" data-testid="admin-monitoring-panel">
        <div className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)]">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div><h3 className="font-arabic font-bold text-lg text-[var(--text)]">{tr("مراقبة المنصة والفهرسة")}</h3><p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{tr("API وMongo وRedis وrobots وsitemap وSchema صفحة الإعلان وتسليم IndexNow")}</p></div>
                <div className="flex items-center gap-2"><span className={`px-3 py-1 rounded-full text-xs font-arabic font-bold ${statusStyles[latestStatus] || "bg-[var(--text-muted)]/10 text-[var(--text)]"}`}>{statusLabel[latestStatus] || tr("بانتظار الفحص")}</span><button type="button" onClick={sendTestAlert} disabled={alertSending} data-testid="admin-monitoring-test-alert" className="min-h-[48px] px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text)] font-arabic font-bold text-sm disabled:opacity-50">{alertSending ? tr("جاري الإرسال...") : `${tr("إرسال")} ${tr("اختبار")}`}</button><button type="button" onClick={run} disabled={running} className="min-h-[48px] px-3 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm disabled:opacity-50">{running ? tr("جاري الفحص...") : tr("فحص الآن")}</button></div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <StatCard label={tr("فحوص فاشلة")} value={latest?.failed_count} />
                <StatCard label={tr("تحذيرات")} value={latest?.warning_count} />
                <StatCard label={tr("P95 API (ms)")} value={data?.metrics?.latency_ms?.p95} />
                <StatCard label={tr("أخطاء API")} value={data?.metrics?.errors_total} />
                <StatCard label={tr("IndexNow بانتظار الإرسال")} value={indexnow.pending} />
                <StatCard label={tr("IndexNow فشل نهائيًا")} value={indexnow.failed} />
            </div>
            <p className="mt-4 text-xs text-[var(--text-muted)] font-arabic-body">{tr("آخر فحص:")} {formatWhen(latest?.checked_at)} · {data?.email_alerts_configured ? tr("تنبيه البريد مفعّل") : tr("تنبيه البريد يحتاج إعداد Resend والبريد الإداري")}</p>
            {alertResult && <p className="mt-3 text-xs font-arabic text-[var(--text)]" data-testid="admin-monitoring-test-alert-result" role="status">{alertResult}</p>}
            <div className="mt-4 grid sm:grid-cols-2 gap-3 text-xs font-arabic-body text-[var(--text-muted)]" data-testid="admin-ops-status">
                <p>{tr("قنوات التنبيه")}: {ops?.monitoring ? `${ops.monitoring.email_configured ? tr("البريد مفعّل") : tr("البريد غير مهيأ")} · ${ops.monitoring.sentry_configured ? "Sentry" : tr("غير مهيأ")}` : tr("تعذر التحميل")}</p>
                <p dir="ltr">TURN: {ops?.turn ? `${cleanText(ops.turn.guard_state, 40) || "—"} · ${safeCount(ops.turn.usage_bytes).toLocaleString()} / ${safeCount(ops.turn.limit_bytes).toLocaleString()} B` : "—"}</p>
            </div>
            {error && <div className="mt-3"><AdminLoadError message={error} onRetry={load} testId="monitoring-load-error" /></div>}
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
            {checks.map((check) => <div key={check.name} className={`rounded-xl border p-4 ${check.ok ? (check.warning ? "border-[var(--warning)]/40 bg-[var(--warning-bg)]" : "border-[var(--success)]/30 bg-[var(--success-bg)]") : "border-[var(--danger)]/40 bg-[var(--danger-bg)]"}`}>
                <div className="flex items-center justify-between gap-2"><strong className="font-latin text-sm text-[var(--text)]">{check.name}</strong><span className="text-xs font-latin">{check.status_code || "—"}{check.latency_ms != null ? ` · ${check.latency_ms}ms` : ""}</span></div><p className="text-xs mt-1 font-arabic-body text-[var(--text-muted)]">{check.detail}</p>
            </div>)}
        </div>
        <div className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)]"><h4 className="font-arabic font-bold text-base text-[var(--text)] mb-3">{tr("آخر حالات المراقبة")}</h4><div className="space-y-2">{history.length ? history.map((row) => <div key={row.key} className="flex items-center justify-between gap-3 text-xs border-b border-[var(--border)] pb-2 last:border-0"><span className="font-latin">{formatWhen(row.checked_at)}</span><span className={`px-2 py-1 rounded-full font-arabic ${statusStyles[row.status] || "bg-[var(--surface-sunken)]"}`}>{statusLabel[row.status] || tr("بانتظار الفحص")}</span><span className="font-latin text-[var(--text-muted)]">{row.failed_count} / {row.warning_count}</span></div>) : <p className="text-sm text-[var(--text-muted)] font-arabic">{tr("لا توجد نتائج بعد")}</p>}</div></div>
    </section>;
}
