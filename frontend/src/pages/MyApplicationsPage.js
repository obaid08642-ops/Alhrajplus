import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import api from "@/lib/api";
import { applicationPageParams, applicationPageState, appendUniqueById } from "@/lib/cursorPaging";
import { useI18n } from "@/contexts/I18nContext";
import { APPLICATION_STATUS } from "@/components/jobs/JobSections";
import { Briefcase, FileText, RefreshCw, Users } from "lucide-react";
import { toast } from "sonner";

/**
 * Phase 4 slice 4J-3 (web): «تقديماتي» with honest statuses + // i18n-data: source key rendered via tr()/t() or test fixture
 * employer applicants inbox with status transitions. Every status
 * change notifies the applicant server-side (no silent employer).
 */
const NEXT_STATUSES = {
    submitted: ["viewed", "shortlisted", "rejected", "hired"],
    viewed: ["shortlisted", "rejected", "hired"],
    shortlisted: ["rejected", "hired"],
    rejected: [],
    hired: [],
};

function StatusChip({ status }) {
    const { tr } = useI18n();
    const meta = APPLICATION_STATUS[status] || APPLICATION_STATUS.submitted;
    return (
        <span className={`text-xs rounded-full px-2.5 py-1 font-arabic font-bold ${meta.cls}`}>
            {tr(meta.label)}
        </span>
    );
}

export default function MyApplicationsPage() {
    const { tr, lang } = useI18n();
    const [params, setParams] = useSearchParams();
    const tab = params.get("tab") === "inbox" ? "inbox" : "mine";
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [nextCursor, setNextCursor] = useState(null);
    const [hasMore, setHasMore] = useState(false);
    const [error, setError] = useState("");
    const path = tab === "inbox"
        ? "/users/me/job-applicants" : "/users/me/job-applications";

    const load = useCallback(async () => {
        setLoading(true); setError("");
        try {
            const { data } = await api.get(path,
                { params: applicationPageParams() });
            const state = applicationPageState(data);
            setRows(state.items);
            setNextCursor(state.nextCursor);
            setHasMore(state.hasMore);
        } catch (e) {
            setRows([]); setNextCursor(null); setHasMore(false);
            setError(e.response?.data?.detail || tr("تعذر تحميل البيانات"));
        } finally { setLoading(false); }
    }, [path, tr]);

    const loadMore = async () => {
        if (loadingMore || !hasMore) return;
        setLoadingMore(true);
        try {
            const { data } = await api.get(path, { params:
                applicationPageParams({ cursor: nextCursor, offset: rows.length }) });
            const state = applicationPageState(data);
            setRows((prev) => appendUniqueById(prev, state.items));
            setNextCursor(state.nextCursor);
            setHasMore(state.hasMore);
        } catch (e) {
            // Keep the loaded rows; the button retries the same cursor.
            setError(e.response?.data?.detail || tr("تعذر تحميل البيانات"));
        } finally { setLoadingMore(false); }
    };

    useEffect(() => { load(); }, [load]);

    const changeStatus = async (row, status) => {
        try {
            await api.patch(`/job-applications/${row.id}`, null,
                { params: { status } });
            setRows((items) => items.map((r) =>
                (r.id === row.id ? { ...r, status } : r)));
            toast.success(tr("تم تحديث الحالة وإعلام المتقدم"));
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر تحديث الحالة"));
        }
    };

    return (
        <main className="max-w-5xl mx-auto px-3 sm:px-6 py-5 pb-28">
            <div className="flex items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center">
                        <Briefcase className="w-5 h-5" />
                    </div>
                    <div>
                        <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)]">
                            {tab === "inbox" ? tr("المتقدمون لوظائفي") : tr("تقديماتي")}
                        </h1>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {tab === "inbox"
                                ? tr("راجع الطلبات وحدّث حالتها — يصل المتقدم إشعار بكل تغيير")
                                : tr("تابع حالة طلباتك خطوة بخطوة")}
                        </p>
                    </div>
                </div>
                <button onClick={load} className="p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}>
                    <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </button>
            </div>
            <div className="flex gap-2 mb-4">
                {[["mine", tr("تقديماتي")], ["inbox", tr("المتقدمون لوظائفي")]].map(([key, label]) => (
                    <button key={key} onClick={() => setParams(key === "inbox" ? { tab: "inbox" } : {})}
                        className={`rounded-xl px-4 py-2 text-sm font-arabic font-bold border ${tab === key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-transparent" : "bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"}`}>
                        {label}
                    </button>
                ))}
            </div>
            {error && <div className="mb-4 p-3 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 text-sm font-arabic-body text-red-700 dark:text-red-200">{error}</div>}
            <div className="space-y-3">
                {!loading && rows.length === 0 && (
                    <div className="text-center py-10 text-[var(--text-muted)] font-arabic-body">
                        {tab === "inbox" ? tr("لا متقدمون بعد") : tr("لم تقدّم على أي وظيفة بعد")}
                    </div>
                )}
                {rows.map((row) => (
                    <article key={row.id} data-testid="application-row" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                {tab === "inbox" ? (
                                    <>
                                        <h2 className="font-arabic font-bold text-[var(--text)] flex items-center gap-2">
                                            <Users className="w-4 h-4 text-[var(--primary)]" />
                                            {row.applicant?.name || tr("مستخدم")}
                                        </h2>
                                        <Link to={`/listing/${row.listing_id}`} className="text-sm text-[var(--primary)] hover:underline font-arabic-body">
                                            {row.listing?.title || tr("وظيفة")}
                                        </Link>
                                    </>
                                ) : (
                                    <>
                                        <Link to={`/listing/${row.listing_id}`} className="font-arabic font-bold text-[var(--text)] hover:text-[var(--primary)] hover:underline">
                                            {row.listing?.title || tr("وظيفة")}
                                        </Link>
                                        <div className="text-sm text-[var(--text-muted)] font-arabic-body">
                                            {[row.listing?.company_name, row.listing?.city].filter(Boolean).join(" · ")}
                                        </div>
                                    </>
                                )}
                                <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">
                                    {tr("قدّمت في")} {new Date(row.created_at).toLocaleDateString(lang === "ar" ? "ar" : "en")}
                                </div>
                            </div>
                            <StatusChip status={row.status} />
                        </div>
                        {row.cover_note && (
                            <p className="mt-3 text-sm text-[var(--text)] font-arabic-body whitespace-pre-wrap">{row.cover_note}</p>
                        )}
                        {(row.screening_questions || []).length > 0 && (
                            <div className="mt-3 space-y-2">
                                {row.screening_questions.map((q, i) => (
                                    <div key={i} className="rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-2">
                                        <div className="text-xs font-arabic font-bold text-[var(--text)]">{q}</div>
                                        <div className="text-sm font-arabic-body text-[var(--text-muted)]">{row.screening_answers?.[i]}</div>
                                    </div>
                                ))}
                            </div>
                        )}
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                            {row.resume_url && (
                                <a href={row.resume_url} target="_blank" rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary)]">
                                    <FileText className="w-3.5 h-3.5" /> {tr("السيرة الذاتية")}
                                </a>
                            )}
                            {tab === "inbox" && (NEXT_STATUSES[row.status] || []).map((next) => (
                                <button key={next} onClick={() => changeStatus(row, next)}
                                    className="rounded-xl px-3 py-2 text-xs font-arabic font-bold border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text)] hover:border-[var(--primary)]/50">
                                    {tr(APPLICATION_STATUS[next].label)}
                                </button>
                            ))}
                        </div>
                    </article>
                ))}
            </div>
            {hasMore && (
                <button onClick={loadMore} disabled={loadingMore} data-testid="applications-load-more"
                    className="mt-4 w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-3 font-arabic font-bold text-sm text-[var(--text)] disabled:opacity-50">
                    {loadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}
                </button>
            )}
        </main>
    );
}
