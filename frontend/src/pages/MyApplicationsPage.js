import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import api from "@/lib/api";
import { applicationPageParams, applicationPageState, appendUniqueById } from "@/lib/cursorPaging";
import { useI18n } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { APPLICATION_STATUS } from "@/components/jobs/JobSections";
import EmployerProfilePanel from "@/components/jobs/EmployerProfilePanel";
import { Icon, Skeleton } from "../components/ui";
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

const MAX_ROWS = 500;

const BAD_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const field = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };
const cleanText = (v, max) => {
    const s = typeof v === "string" ? v
        : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    return s.replace(BAD_CHARS, "").slice(0, max);
};
const safeId = (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
    if (typeof v !== "string") return null;
    const s = v.trim();
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(s)
        && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null;
};
const safeCountry = (v) => (typeof v === "string" && /^[A-Za-z]{2}$/.test(v.trim())
    ? v.trim().toUpperCase() : "");
const errorText = (e, fallback) => {
    const detail = field(field(field(e, "response"), "data"), "detail");
    return cleanText(detail, 500).trim() || fallback;
};
const shallowClean = (row) => {
    let copy;
    try { copy = { ...row }; } catch (_) { return null; }
    for (const k of Object.keys(copy)) {
        const v = copy[k];
        if (typeof v === "string") copy[k] = cleanText(v, 5000);
        else if (Array.isArray(v)) { try { copy[k] = v.slice(0, 50); } catch (_) { copy[k] = []; } }
    }
    return copy;
};
const cleanRows = (items, cleanOne, max) => {
    if (!Array.isArray(items)) return [];
    const out = []; const seen = new Set();
    let list; try { list = items.slice(0, max * 2); } catch (_) { return []; }
    for (const item of list) {
        if (out.length >= max) break;
        let row = null;
        try { row = cleanOne(item); } catch (_) { row = null; }
        if (!row || seen.has(String(row.id))) continue;
        seen.add(String(row.id)); out.push(row);
    }
    return out;
};

const safeUrl = (v) => {
    if (typeof v !== "string") return "";
    const s = v.trim();
    if (!s || s.length > 2048 || /[\s\\]/.test(s) || BAD_CHARS.test(s)) return "";
    BAD_CHARS.lastIndex = 0;
    if (s.startsWith("/") && !s.startsWith("//")) return s;
    try {
        const u = new URL(s);
        return (u.protocol === "https:" || u.protocol === "http:")
            && !u.username && !u.password ? s : "";
    } catch (_) { return ""; }
};
const cleanApplication = (r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    const id = safeId(field(r, "id"));
    if (id == null) return null;
    const copy = shallowClean(r);
    if (!copy) return null;
    const applicant = field(r, "applicant");
    const listing = field(r, "listing");
    const questions = field(r, "screening_questions");
    const answers = field(r, "screening_answers");
    return { ...copy, id,
        listing_id: safeId(field(r, "listing_id")),
        status: cleanText(field(r, "status"), 64),
        applicant: { name: cleanText(field(applicant, "name"), 200) },
        listing: { title: cleanText(field(listing, "title"), 300),
            company_name: cleanText(field(listing, "company_name"), 200),
            city: cleanText(field(listing, "city"), 100) },
        cover_note: cleanText(field(r, "cover_note"), 5000),
        screening_questions: Array.isArray(questions)
            ? questions.slice(0, 20).map((q) => cleanText(q, 1000)) : [],
        screening_answers: Array.isArray(answers)
            ? answers.slice(0, 20).map((a) => cleanText(a, 2000)) : [],
        resume_url: safeUrl(field(r, "resume_url")),
        created_at: cleanText(field(r, "created_at"), 64) };
};
const statusMeta = (status) => {
    const meta = typeof status === "string"
        && Object.prototype.hasOwnProperty.call(APPLICATION_STATUS, status)
        ? APPLICATION_STATUS[status] : null;
    const fallback = APPLICATION_STATUS.submitted || {};
    const chosen = meta && typeof meta === "object" ? meta : fallback;
    return { cls: cleanText(field(chosen, "cls"), 200),
        label: cleanText(field(chosen, "label"), 200) || cleanText(field(fallback, "label"), 200) };
};
const nextStatuses = (status) => (typeof status === "string"
    && Object.prototype.hasOwnProperty.call(NEXT_STATUSES, status)
    && Array.isArray(NEXT_STATUSES[status]) ? NEXT_STATUSES[status] : []);
const safeDate = (v, lang) => {
    const d = new Date(cleanText(v, 64));
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(lang === "ar" ? "ar" : "en");
};
function StatusChip({ status }) {
    const { tr } = useI18n();
    const meta = statusMeta(status);
    return (
        <span className={`text-xs rounded-full px-2.5 py-1 font-arabic font-bold ${meta.cls}`}>
            {tr(meta.label)}
        </span>
    );
}

export default function MyApplicationsPage() {
    const { tr, lang } = useI18n();
    const { user, loading: authLoading } = useAuth();
    const [params, setParams] = useSearchParams();
    const tab = params.get("tab") === "inbox" ? "inbox" : "mine";
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [nextCursor, setNextCursor] = useState(null);
    const [hasMore, setHasMore] = useState(false);
    const [error, setError] = useState("");
    const statusFilter = ["submitted", "viewed", "shortlisted",
        "rejected", "hired", "withdrawn"].includes(params.get("status"))
        ? params.get("status") : "";
    const path = tab === "inbox"
        ? "/users/me/job-applicants" : "/users/me/job-applications";

    const load = useCallback(async () => {
        if (authLoading || !user) { setLoading(false); return; }
        setLoading(true); setError("");
        try {
            const { data } = await api.get(path,
                { params: { ...applicationPageParams(),
                    ...(statusFilter ? { status: statusFilter } : {}) } });
            const state = applicationPageState(data);
            setRows(cleanRows(field(state, "items"), cleanApplication, MAX_ROWS));
            setNextCursor(state.nextCursor);
            setHasMore(state.hasMore);
        } catch (e) {
            setRows([]); setNextCursor(null); setHasMore(false);
            setError(errorText(e, tr("تعذر تحميل البيانات")));
        } finally { setLoading(false); }
    }, [path, tr, user, authLoading, statusFilter]);

    const loadMore = async () => {
        if (loadingMore || !hasMore) return;
        setLoadingMore(true);
        try {
            const { data } = await api.get(path, { params: {
                ...applicationPageParams(
                    { cursor: nextCursor, offset: rows.length }),
                ...(statusFilter ? { status: statusFilter } : {}) } });
            const state = applicationPageState(data);
            setRows((prev) => appendUniqueById(prev, cleanRows(field(state, "items"), cleanApplication, MAX_ROWS)).slice(0, MAX_ROWS));
            setNextCursor(state.nextCursor);
            setHasMore(state.hasMore);
        } catch (e) {
            // Keep the loaded rows; the button retries the same cursor.
            setError(errorText(e, tr("تعذر تحميل البيانات")));
        } finally { setLoadingMore(false); }
    };

    useEffect(() => { load(); }, [load]);

    const withdraw = async (row) => {
        const id = safeId(field(row, "id"));
        if (id == null || !["submitted", "viewed", "shortlisted"].includes(field(row, "status"))) return;
        try {
            await api.post(`/job-applications/${encodeURIComponent(id)}/withdraw`, {});
            setRows((items) => items.map((r) =>
                (String(r.id) === String(id) ? { ...r, status: "withdrawn" } : r)));
            toast.success(tr("تم تحديث الحالة وإعلام المتقدم"));
        } catch (e) {
            toast.error(errorText(e, tr("تعذر تحديث الحالة")));
        }
    };

    const changeStatus = async (row, status) => {
        const id = safeId(field(row, "id"));
        if (id == null || !nextStatuses(field(row, "status")).includes(status)) return;
        try {
            await api.patch(`/job-applications/${encodeURIComponent(id)}`, null,
                { params: { status } });
            setRows((items) => items.map((r) =>
                (String(r.id) === String(id) ? { ...r, status } : r)));
            toast.success(tr("تم تحديث الحالة وإعلام المتقدم"));
        } catch (e) {
            toast.error(errorText(e, tr("تعذر تحديث الحالة")));
        }
    };

    // Guest gate (defect-hunt 2026-12-31): mobile already gates this
    // screen; web fired /users/me/* as guest and showed a load error
    // plus "you have not applied yet" at the same time.
    if (authLoading) return <main className="max-w-5xl mx-auto px-3 sm:px-6 py-6" role="status" aria-label={tr("جاري التحميل...")} data-testid="my-applications-skeleton"><Skeleton variant="list" lines={5} /></main>;
    if (!user) return (
        <main className="max-w-xl mx-auto px-4 py-16 text-center font-arabic-body" data-testid="my-applications-guest">
            <Icon name="briefcase" className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" />
            <h1 className="font-arabic font-black text-xl text-[var(--text)] mb-2">{tr("تقديماتي")}</h1>
            <p className="text-sm text-[var(--text-muted)] mb-5">{tr("تابع حالة طلباتك خطوة بخطوة")}</p>
            <Link to={`/login?returnTo=${encodeURIComponent("/my-applications")}`} data-testid="my-applications-guest-login-btn" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("تسجيل الدخول")}</Link>
        </main>
    );
    return (
        <main className="max-w-5xl mx-auto px-3 sm:px-6 py-5 pb-6">
            <div className="flex items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary-text)] flex items-center justify-center">
                        <Icon name="briefcase" className="w-5 h-5" />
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
                <button type="button" onClick={load} className="p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}>
                    <Icon name="refresh" className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </button>
            </div>
            {tab === "inbox" && <EmployerProfilePanel />}
            <div className="flex gap-2 mb-4">
                {[["mine", tr("تقديماتي")], ["inbox", tr("المتقدمون لوظائفي")]].map(([key, label]) => (
                    <button type="button" key={key} onClick={() => setParams({ ...(key === "inbox" ? { tab: "inbox" } : {}),
                            ...(statusFilter ? { status: statusFilter } : {}) })}
                        className={`rounded-xl px-4 py-2 text-sm font-arabic font-bold border ${tab === key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-transparent" : "bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"}`}>
                        {label}
                    </button>
                ))}
            </div>
            <div className="flex flex-wrap gap-2 mb-4" data-testid="applications-status-filter">
                {[["", tr("كل الحالات")],
                  ...Object.keys(APPLICATION_STATUS).map((key) => [
                      key, tr(statusMeta(key).label)])].map(([key, label]) => (
                    <button type="button" key={key || "all"}
                        data-testid={`applications-status-${key || "all"}`}
                        aria-pressed={statusFilter === key}
                        onClick={() => setParams({
                            ...(tab === "inbox" ? { tab: "inbox" } : {}),
                            ...(key ? { status: key } : {}) })}
                        className={`min-h-[44px] rounded-full px-4 py-2 text-xs font-arabic font-bold border ${statusFilter === key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-transparent" : "bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"}`}>
                        {label}
                    </button>
                ))}
            </div>
            {error && (
                <div role="alert" data-testid="applications-error" className="mb-4 p-3 rounded-xl bg-[var(--danger)]/20 border border-[var(--danger)] text-sm font-arabic-body text-[var(--danger)] flex flex-wrap items-center gap-3">
                    <span className="flex-1">{error}</span>
                    <button type="button" onClick={load} data-testid="applications-retry"
                        className="min-h-11 rounded-xl px-3 py-1.5 text-xs font-arabic font-bold border border-[var(--danger)]/50 text-[var(--danger)]">
                        {tr("إعادة المحاولة")}
                    </button>
                </div>
            )}
            <div className="space-y-3">
                {!loading && !error && rows.length === 0 && (
                    <div className="text-center py-10 text-[var(--text-muted)] font-arabic-body space-y-3" data-testid="applications-empty">
                        <p>{statusFilter ? tr("لا نتائج مطابقة") : tab === "inbox" ? tr("لا متقدمون بعد") : tr("لم تقدّم على أي وظيفة بعد")}</p>
                        <Link to={tab === "inbox" ? "/post" : "/category/jobs"}
                            data-testid="applications-empty-cta"
                            className="inline-block rounded-xl px-4 py-2 text-sm font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)]">
                            {tab === "inbox" ? tr("نشر إعلان") : tr("وظائف")}
                        </Link>
                    </div>
                )}
                {rows.map((row) => (
                    <article key={row.id} data-testid="application-row" className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                {tab === "inbox" ? (
                                    <>
                                        <h2 className="font-arabic font-bold text-[var(--text)] flex items-center gap-2">
                                            <Icon name="users" className="w-4 h-4 text-[var(--primary-text)]" />
                                            {row.applicant?.name || tr("مستخدم")}
                                        </h2>
                                        {row.listing_id ? <Link to={`/listing/${encodeURIComponent(row.listing_id)}`} className="text-sm text-[var(--primary-text)] hover:underline font-arabic-body">
                                            {row.listing?.title || tr("وظيفة")}
                                        </Link> : <span className="text-sm font-arabic-body">{row.listing?.title || tr("وظيفة")}</span>}
                                    </>
                                ) : (
                                    <>
                                        {row.listing_id ? <Link to={`/listing/${encodeURIComponent(row.listing_id)}`} className="font-arabic font-bold text-[var(--text)] hover:text-[var(--primary-text)] hover:underline">
                                            {row.listing?.title || tr("وظيفة")}
                                        </Link> : <span className="font-arabic font-bold text-[var(--text)]">{row.listing?.title || tr("وظيفة")}</span>}
                                        <div className="text-sm text-[var(--text-muted)] font-arabic-body">
                                            {[row.listing?.company_name, row.listing?.city].filter(Boolean).join(" · ")}
                                        </div>
                                    </>
                                )}
                                <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">
                                    {tr("قدّمت في")} {safeDate(row.created_at, lang)}
                                </div>
                            </div>
                            <StatusChip status={row.status} />
                        </div>
                        {row.cover_note && (
                            <p className="mt-3 text-sm text-[var(--text)] font-arabic-body whitespace-pre-wrap">{row.cover_note}</p>
                        )}
                        {row.screening_questions.length > 0 && (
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
                                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary-text)]">
                                    <Icon name="fileText" className="w-4 h-4" /> {tr("السيرة الذاتية")}
                                </a>
                            )}
                            {tab === "mine" && ["submitted", "viewed", "shortlisted"].includes(row.status) && (
                                <button type="button" onClick={() => withdraw(row)} data-testid="application-withdraw"
                                    className="rounded-xl px-3 py-2 text-xs font-arabic font-bold border border-[var(--danger)]/40 text-[var(--danger)]">
                                    {tr("سحب الطلب")}
                                </button>
                            )}
                            {tab === "inbox" && nextStatuses(row.status).map((next) => (
                                <button type="button" key={next} onClick={() => changeStatus(row, next)}
                                    className="rounded-xl px-3 py-2 text-xs font-arabic font-bold border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text)] hover:border-[var(--primary)]/50">
                                    {tr(statusMeta(next).label)}
                                </button>
                            ))}
                        </div>
                    </article>
                ))}
            </div>
            {hasMore && (
                <button type="button" onClick={loadMore} disabled={loadingMore} data-testid="applications-load-more"
                    className="mt-4 w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-3 font-arabic font-bold text-sm text-[var(--text)] disabled:opacity-50">
                    {loadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}
                </button>
            )}
        </main>
    );
}
