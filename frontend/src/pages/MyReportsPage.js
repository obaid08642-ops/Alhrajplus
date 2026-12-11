import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Flag, RefreshCw } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr } from "@/contexts/I18nContext";
import { ReportTimeline, useDateFmt } from "@/components/seller/SellerOpsBits";
import {
    REPORT_CATEGORY_LABELS, REPORT_OUTCOME_LABELS, REPORT_SEVERITY_LABELS,
    REPORT_STATUS_LABELS, labelKey,
} from "@/lib/sellerOps";

// Batch 3 slice B: closed report loop for the reporter
// (GET /reports/mine) — public status timeline, SLA target and
// overdue flag. The payload carries no reported-user or admin
// identity, and neither does this page.

const PAGE = 50;
const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-arabic font-bold";

export default function MyReportsPage() {
    const { user, loading } = useAuth();
    const { country } = useCountry();
    const nav = useNavigate();
    const fmt = useDateFmt();
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!loading && !user) nav("/login");
    }, [loading, user, nav]);

    const seqRef = useRef(0);
    const load = useCallback(async (offset = 0) => {
        if (!user) return;
        const seq = ++seqRef.current;
        setBusy(true); setError("");
        try {
            const { data } = await api.get("/reports/mine", {
                params: { country_code: country, limit: PAGE, offset },
            });
            if (seqRef.current !== seq) return; // stale page/country
            const items = Array.isArray(data?.items) ? data.items : [];
            setRows((prev) => (offset
                ? [...prev, ...items.filter(
                    (i) => !prev.some((p) => p.id === i.id))]
                : items));
            setTotal(Number(data?.total || items.length));
        } catch (e) {
            if (seqRef.current === seq) {
                setError(formatApiError(e.response?.data?.detail) || tr("تعذر تحميل البيانات"));
            }
        } finally { if (seqRef.current === seq) setBusy(false); }
    }, [user, country]);
    useEffect(() => { load(0); }, [load]);

    return (
        <main className="max-w-3xl mx-auto px-3 sm:px-6 py-5 pb-28" data-testid="my-reports">
            <div className="flex items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0">
                        <Flag className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                        <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] truncate">{tr("بلاغاتي")}</h1>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {tr("تابع حالة كل بلاغ وموعد مراجعته المستهدف")} · {country}
                        </p>
                    </div>
                </div>
                <button type="button" onClick={() => load(0)} disabled={busy} aria-label={tr("تحديث")}
                    className="p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] disabled:opacity-50">
                    <RefreshCw className={`w-4 h-4 ${busy ? "animate-spin" : ""}`} />
                </button>
            </div>

            {error && (
                <div className="mb-4 rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger)]/5 text-[var(--danger)] p-4 text-sm font-arabic-body flex justify-between gap-3" role="alert">
                    <span>{error}</span>
                    <button type="button" onClick={() => load(0)} className="underline font-bold shrink-0">{tr("إعادة المحاولة")}</button>
                </div>
            )}

            {busy && rows.length === 0 ? (
                <div className="py-20 text-center text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div>
            ) : rows.length === 0 && !error ? (
                <div className="py-20 text-center rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)]">
                    <Flag className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" />
                    <p className="font-arabic font-bold text-[var(--text)]">{tr("لا بلاغات بعد")}</p>
                    <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-1">
                        {tr("عند الإبلاغ عن إعلان أو مستخدم ستظهر حالة البلاغ هنا خطوة بخطوة.")}
                    </p>
                </div>
            ) : (
                <div className="space-y-3">
                    {rows.map((r) => {
                        const statusKey = labelKey(REPORT_STATUS_LABELS, r.status);
                        const categoryKey = labelKey(REPORT_CATEGORY_LABELS, r.category);
                        const severityKey = labelKey(REPORT_SEVERITY_LABELS, r.severity);
                        const outcomeKey = labelKey(REPORT_OUTCOME_LABELS, r.outcome_code);
                        const terminal = ["action_taken", "no_violation", "closed"].includes(r.status);
                        return (
                            <article key={r.id} data-testid={`my-report-${r.id}`}
                                className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className={`${chip} ${terminal ? "bg-[var(--success)]/15 text-[var(--success)]" : "bg-[var(--warning)]/15 text-[var(--warning)]"}`}>
                                        {statusKey ? tr(statusKey) : r.status}
                                    </span>
                                    {categoryKey && <span className={`${chip} bg-[var(--primary)]/12 text-[var(--primary)]`}>{tr(categoryKey)}</span>}
                                    {severityKey && (
                                        <span className={`${chip} bg-[var(--surface-elevated)] text-[var(--text-muted)]`}>
                                            {tr("الخطورة")}: {tr(severityKey)}
                                        </span>
                                    )}
                                    <span className="text-[11px] text-[var(--text-muted)] font-arabic-body ms-auto">{fmt(r.created_at, true)}</span>
                                </div>
                                {r.reason && (
                                    <p className="text-sm font-arabic-body text-[var(--text)]">
                                        <span className="font-arabic font-bold">{tr("السبب")}: </span>{r.reason}
                                    </p>
                                )}
                                {outcomeKey && (
                                    <p className="text-xs font-arabic font-bold text-[var(--text)]">
                                        {tr("النتيجة")}: {tr(outcomeKey)}
                                    </p>
                                )}
                                <ReportTimeline report={r} />
                                {r.listing_id && (
                                    <Link to={`/listing/${r.listing_id}`}
                                        className="inline-block text-xs font-arabic font-bold text-[var(--primary)] hover:underline">
                                        {tr("فتح الإعلان")}
                                    </Link>
                                )}
                            </article>
                        );
                    })}
                    {rows.length < total && (
                        <button type="button" disabled={busy} onClick={() => load(rows.length)}
                            className="w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-3 text-sm font-arabic font-bold text-[var(--text)] disabled:opacity-50">
                            {busy ? tr("جاري التحميل...") : tr("عرض المزيد")}
                        </button>
                    )}
                </div>
            )}
        </main>
    );
}
