import { useState } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { ShieldAlert, Search } from "lucide-react";

// Task B: admin fraud detection. Every access requires a written
// reason (sent to the API, audit-logged server-side, fail-closed).
// Trace is metadata-only; there is deliberately no export button.
export default function FraudPanel({ country }) {
    const [reason, setReason] = useState("");
    const [alerts, setAlerts] = useState(null);
    const [trace, setTrace] = useState(null);
    const [busy, setBusy] = useState(false);

    const needReason = () => {
        if (reason.trim().length < 5) {
            toast.error(tr("سبب الوصول مطلوب (5 أحرف على الأقل) ويُسجَّل في التدقيق"));
            return true;
        }
        return false;
    };

    const loadAlerts = async () => {
        if (needReason() || busy) return;
        setBusy(true);
        try {
            const params = { reason: reason.trim(), min_score: 25, limit: 50 };
            if (country && country !== "ALL") params.country_code = country;
            const { data } = await api.get("/admin/fraud/alerts", { params });
            setAlerts(data);
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر تحميل تنبيهات الاحتيال"));
        } finally { setBusy(false); }
    };

    const loadTrace = async (uid) => {
        if (needReason() || busy) return;
        setBusy(true);
        try {
            const { data } = await api.get(`/admin/fraud/users/${uid}/trace`, {
                params: { reason: reason.trim() },
            });
            setTrace(data);
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر تحميل تتبّع المستخدم"));
        } finally { setBusy(false); }
    };

    const decideAppeal = async (appealId, decision) => {
        if (needReason() || busy) return;
        setBusy(true);
        try {
            await api.post(`/admin/fraud/appeals/${appealId}/decide`, {
                decision, reason: reason.trim(),
            });
            toast.success(tr("تم حسم طلب المراجعة"));
            if (trace?.user?.id) await loadTrace(trace.user.id);
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر حسم طلب المراجعة"));
        } finally { setBusy(false); }
    };

    return (
        <div className="space-y-4" data-testid="admin-fraud-panel">
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <div className="flex items-center gap-2 font-arabic font-black">
                    <ShieldAlert className="w-5 h-5 text-red-600" />
                    {tr("كشف الاحتيال")}
                </div>
                <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-1">
                    {tr("درجات مشبوهة مفسّرة بمعايير معلنة، وتتبّع ببيانات وصفية فقط دون نصوص الرسائل أو بيانات التواصل. كل وصول يتطلب سبباً ويُسجَّل في سجل التدقيق، ولا يوجد تصدير جماعي.")}
                </p>
                <div className="flex flex-wrap gap-2 mt-3">
                    <input
                        aria-label={tr("سبب الوصول (مطلوب ويُسجَّل في التدقيق)")}
                        data-testid="fraud-reason"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder={tr("سبب الوصول (مطلوب ويُسجَّل في التدقيق)")}
                        className="flex-1 min-w-[240px] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text)] outline-none"
                    />
                    <button
                        type="button" onClick={loadAlerts} disabled={busy}
                        data-testid="fraud-load-alerts"
                        className="rounded-xl bg-red-600 text-white px-4 py-2.5 text-sm font-arabic font-bold disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                        <Search className="w-4 h-4" /> {tr("قائمة تنبيهات الاحتيال")}
                    </button>
                </div>
            </div>

            {alerts && (
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2" data-testid="fraud-alerts">
                    <div className="font-arabic font-bold text-sm">
                        {tr("تنبيهات")}: {alerts.total}
                    </div>
                    {(alerts.items || []).map((item) => (
                        <div key={item.user_id} className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface-elevated)] px-3 py-2 text-sm">
                            <span className="font-arabic font-black text-red-600">{item.score}</span>
                            <span className="font-arabic font-bold">{item.name || item.user_id}</span>
                            <span className="text-xs text-[var(--text-muted)]">{item.country_code || ""} · {item.level}</span>
                            <span className="text-xs font-arabic-body text-[var(--text-muted)]">
                                {(item.breakdown || []).map((b) => `${b.label_ar} (${b.value})`).join("، ")} // i18n-data: t()/tr() key or canonical copy
                            </span>
                            <button
                                type="button" onClick={() => loadTrace(item.user_id)} disabled={busy}
                                data-testid={`fraud-trace-${item.user_id}`}
                                className="ms-auto rounded-full border border-[var(--border)] px-3 py-1 text-xs font-arabic font-bold disabled:opacity-50"
                            >
                                {tr("تتبّع المستخدم")}
                            </button>
                        </div>
                    ))}
                    {!alerts.items?.length && (
                        <p className="text-sm font-arabic-body text-[var(--text-muted)]">{tr("لا تنبيهات فوق الحد الحالي")}</p>
                    )}
                </div>
            )}

            {trace && (
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3" data-testid="fraud-trace">
                    <div className="font-arabic font-black">
                        {trace.user?.name || trace.user?.id} — {tr("الدرجة")} {trace.score?.score} ({trace.score?.level})
                    </div>
                    <div className="text-xs font-arabic-body text-[var(--text-muted)]">
                        {(trace.score?.breakdown || []).map((b) => `${b.label_ar}: ${b.value} (+${b.points})`).join("، ")} // i18n-data: t()/tr() key or canonical copy
                    </div>
                    <div className="grid sm:grid-cols-3 gap-2 text-xs font-arabic-body">
                        <div>{tr("إعلانات")}: {trace.activity?.listings_total}</div>
                        <div>{tr("رسائل صادرة")}: {trace.activity?.messages_sent}</div>
                        <div>{tr("محاولات محظورة")}: {(trace.block_events || []).length}</div>
                    </div>
                    <div>
                        <div className="font-arabic font-bold text-sm mb-1">{tr("أحدث الإعلانات")}</div>
                        {(trace.listings || []).slice(0, 10).map((l) => (
                            <div key={l.id} className="text-xs font-arabic-body py-0.5">
                                {l.title} — {l.status}/{l.moderation || "-"} — {l.country_code || ""}
                            </div>
                        ))}
                    </div>
                    <div>
                        <div className="font-arabic font-bold text-sm mb-1">{tr("بيانات المحادثة الوصفية (دون نصوص)")}</div>
                        {(trace.chat_metadata || []).slice(0, 10).map((m) => (
                            <div key={m.id} className="text-xs font-arabic-body py-0.5">
                                {m.ts} — {(m.safety_warning_codes || []).join(",") || tr("بدون تحذيرات")}
                            </div>
                        ))}
                    </div>
                    {(trace.appeals || []).filter((a) => a.status === "open").map((a) => (
                        <div key={a.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-arabic-body">
                            <span>{tr("طلب مراجعة حظر محادثة")}: {(a.codes || []).join(", ")}</span>
                            <button type="button" disabled={busy} onClick={() => decideAppeal(a.id, "approved")}
                                className="rounded-full bg-emerald-600 text-white px-3 py-1 font-arabic font-bold disabled:opacity-50">
                                {tr("قبول (خطأ إيجابي)")}
                            </button>
                            <button type="button" disabled={busy} onClick={() => decideAppeal(a.id, "rejected")}
                                className="rounded-full bg-red-600 text-white px-3 py-1 font-arabic font-bold disabled:opacity-50">
                                {tr("رفض")}
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
