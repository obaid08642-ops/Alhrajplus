import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import api from "@/lib/api";
import { applicationPageParams, applicationPageState } from "@/lib/cursorPaging";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { buildSpecRows } from "@/components/ListingSpecs";
import PriceDisplay from "@/components/listings/PriceDisplay";
import { Briefcase, Building2, CalendarClock, FileText, MapPin, Send, Upload, Users } from "lucide-react";
import { toast } from "sonner";

/**
 * Phase 4 slices 4J-2/4J-3 (web): job/seeker detail sections + apply.
 * A job is never framed as a sale: salary block with honest mode,
 * sector/workplace/vacancies/deadline countdown, skills + benefits
 * chips, employer card with other jobs; a seeker shows expected
 * salary/experience/availability/portfolio. Apply = CV upload or
 * saved resume + optional cover note + <=2 screening answers.
 * No fee for the seeker, ever.
 */

export const APPLICATION_STATUS = {
    submitted: { label: "تم الإرسال", cls: "bg-sky-100 text-sky-800 dark:bg-sky-900/30 dark:text-sky-200" }, // i18n-data: source key rendered via tr()/t() or test fixture
    viewed: { label: "تم الاطّلاع", cls: "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-200" }, // i18n-data: source key rendered via tr()/t() or test fixture
    shortlisted: { label: "القائمة المختصرة", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200" }, // i18n-data: source key rendered via tr()/t() or test fixture
    rejected: { label: "غير مختار", cls: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-200" }, // i18n-data: source key rendered via tr()/t() or test fixture
    hired: { label: "تم القبول", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200" }, // i18n-data: source key rendered via tr()/t() or test fixture
};

export function isJobListing(listing) {
    return listing?.category === "jobs";
}
export function isSeekerListing(listing) {
    const cf = listing?.custom_fields || {};
    return isJobListing(listing)
        && (cf.post_type === "seeker" || listing.subcategory === "job_seeker");
}

function chipsFrom(rows, key) {
    const row = rows.find((r) => r.key === key);
    if (!row) return [];
    return String(row.value).split(/،|,/).map((s) => s.trim()).filter(Boolean); // i18n-data: source key rendered via tr()/t() or test fixture
}

function deadlineInfo(cf, tr) {
    const raw = cf?.application_deadline;
    if (!raw) return null;
    const day = new Date(raw);
    if (Number.isNaN(day.getTime())) return null;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const target = new Date(day); target.setHours(0, 0, 0, 0);
    const days = Math.round((target - today) / 86400000);
    if (days < 0) return { text: tr("انتهى موعد التقديم"), closed: true };
    if (days === 0) return { text: tr("آخر يوم للتقديم اليوم"), closed: false };
    return { text: `${tr("تبقّى")} ${days} ${tr("يوم للتقديم")}`, closed: false };
}

export function JobDetailSections({ listing, category, onApply }) {
    const { tr, lang } = useI18n();
    const { user } = useAuth();
    const cf = listing.custom_fields || {};
    const seeker = isSeekerListing(listing);
    const isOwner = user && user.id === listing.user_id;
    const rows = buildSpecRows(category, listing.subcategory, cf, lang);
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    const skills = [...chipsFrom(rows, "skills"),
        ...(cf.skills_other ? String(cf.skills_other).split(/،|,/).map((s) => s.trim()).filter(Boolean) : [])]; // i18n-data: source key rendered via tr()/t() or test fixture
    const benefits = chipsFrom(rows, "benefits");
    const deadline = seeker ? null : deadlineInfo(cf, tr);
    const [employer, setEmployer] = useState(null);
    const [applicants, setApplicants] = useState(null);
    const [applicantsHasMore, setApplicantsHasMore] = useState(false);
    const [questions, setQuestions] = useState(
        () => [...(listing.screening_questions || []), "", ""].slice(0, 2));
    const [savingQ, setSavingQ] = useState(false);

    useEffect(() => {
        if (seeker) return undefined;
        let active = true;
        api.get(`/employers/${listing.user_id}`,
            { params: { country_code: listing.country_code } })
            .then(({ data }) => { if (active) setEmployer(data); })
            .catch(() => {});
        return () => { active = false; };
    }, [listing.user_id, listing.country_code, seeker]);

    useEffect(() => {
        if (!isOwner || seeker) return undefined;
        let active = true;
        api.get(`/listings/${listing.id}/applications`,
            { params: applicationPageParams() })
            .then(({ data }) => {
                if (!active) return;
                const state = applicationPageState(data);
                setApplicants(state.items);
                setApplicantsHasMore(state.hasMore);
            })
            .catch(() => { if (active) setApplicants([]); });
        return () => { active = false; };
    }, [isOwner, seeker, listing.id]);

    const factKeys = seeker
        ? ["experience", "employment_type", "workplace_type", "education", "notice_period", "available_from"]
        : ["employment_type", "workplace_type", "experience", "education", "vacancies", "urgent_hiring"];
    const facts = factKeys.map((k) => byKey[k]).filter(Boolean);
    const sector = (category?.subcategories || [])
        .find((s) => s.key === listing.subcategory);
    const salaryModeNote = seeker ? tr("الراتب المتوقع")
        : cf.salary_mode === "after_interview" ? tr("الراتب يُحدد بعد المقابلة")
        : cf.salary_mode === "negotiable" ? tr("الراتب قابل للتفاوض")
        : tr("الراتب المعلن");

    const saveQuestions = async () => {
        setSavingQ(true);
        try {
            const clean = questions.map((q) => q.trim()).filter(Boolean);
            await api.put(`/listings/${listing.id}/screening-questions`,
                { questions: clean });
            toast.success(tr("تم حفظ أسئلة الفرز"));
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر الحفظ"));
        } finally { setSavingQ(false); }
    };

    return (
        <div data-testid="job-detail-sections" className="space-y-4">
            <div className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                <div className="flex flex-wrap items-center gap-2 mb-3">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] px-3 py-1 text-xs font-arabic font-bold">
                        <Briefcase className="w-3.5 h-3.5" />
                        {seeker ? tr("باحث عن عمل") : tr("وظيفة شاغرة")}
                    </span>
                    {sector && <span className="rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-1 text-xs font-arabic font-bold text-[var(--text)]">{sector.label || sector.name_ar || sector.key}</span>}
                    {deadline && (
                        <span data-testid="job-deadline" className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-arabic font-bold ${deadline.closed ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-200" : "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"}`}>
                            <CalendarClock className="w-3.5 h-3.5" /> {deadline.text}
                            {cf.application_deadline ? ` · ${new Date(cf.application_deadline).toLocaleDateString(lang === "ar" ? "ar" : "en")}` : ""}
                        </span>
                    )}
                </div>
                <div data-testid="job-salary-block" className="rounded-2xl bg-[var(--surface-elevated)] border border-[var(--border)] px-4 py-3 mb-4">
                    <div className="text-[11px] text-[var(--text-muted)] font-arabic-body">{salaryModeNote}</div>
                    <PriceDisplay listing={listing} size="detail" />
                    {byKey.salary_includes && <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{byKey.salary_includes.value}</div>}
                </div>
                {facts.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4">
                        {facts.map((fact) => (
                            <div key={fact.key} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 border border-[var(--border)]">
                                <div className="text-[11px] text-[var(--text-muted)] font-arabic-body">{fact.label}</div>
                                <div className="text-sm font-bold text-[var(--text)] font-arabic truncate">{fact.value}</div>
                            </div>
                        ))}
                    </div>
                )}
                {skills.length > 0 && (
                    <div className="mb-4">
                        <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("المهارات")}</h3>
                        <div className="flex flex-wrap gap-1.5">
                            {skills.map((s) => <span key={s} className="rounded-full bg-[var(--primary)]/10 text-[var(--primary)] px-2.5 py-1 text-xs font-arabic font-bold">{s}</span>)}
                        </div>
                    </div>
                )}
                {benefits.length > 0 && (
                    <div className="mb-2">
                        <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("المزايا")}</h3>
                        <div className="flex flex-wrap gap-1.5">
                            {benefits.map((b) => <span key={b} className="rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2.5 py-1 text-xs font-arabic font-bold">{b}</span>)}
                        </div>
                    </div>
                )}
                {seeker && cf.portfolio_url && (
                    <a href={cf.portfolio_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm font-arabic font-bold text-[var(--primary)] underline underline-offset-2">
                        <FileText className="w-4 h-4" /> {tr("معرض الأعمال")}
                    </a>
                )}
                {seeker && listing.contact_hidden && !isOwner && (
                    <p className="mt-3 text-xs text-[var(--text-muted)] font-arabic-body">
                        {tr("بيانات تواصل الباحث خاصة — تواصل معه داخل المنصة أولًا")}
                    </p>
                )}
                {!seeker && !isOwner && (
                    <button data-testid="job-apply-btn" onClick={onApply} disabled={deadline?.closed}
                        className="mt-4 w-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-[var(--primary-fg)] rounded-2xl py-3.5 px-4 font-arabic font-black text-base flex items-center justify-center gap-2">
                        <Send className="w-4 h-4" /> {deadline?.closed ? tr("انتهى موعد التقديم") : tr("قدّم الآن")}
                    </button>
                )}
                {!seeker && !isOwner && (
                    <p className="mt-2 text-center text-[11px] text-[var(--text-muted)] font-arabic-body">
                        {tr("التقديم مجاني دائمًا — لا تدفع أي رسوم للتوظيف")}
                    </p>
                )}
            </div>

            {!seeker && employer && (
                <div data-testid="employer-card" className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                    <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3 flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-[var(--primary)]" /> {tr("جهة التوظيف")}
                    </h2>
                    <div className="flex items-center gap-3">
                        {employer.avatar_url
                            ? <img src={employer.avatar_url} alt={employer.name || ""} width={48} height={48} decoding="async" className="w-12 h-12 rounded-2xl object-cover" loading="lazy" />
                            : <div className="w-12 h-12 rounded-2xl bg-[var(--primary)] flex items-center justify-center text-[var(--primary-fg)] font-bold text-lg font-arabic">{(employer.name || "U")[0]}</div>}
                        <div className="flex-1 min-w-0">
                            <Link to={`/company/${listing.user_id}`} className="font-arabic font-bold text-[var(--text)] hover:text-[var(--primary)] hover:underline">
                                {employer.name}
                            </Link>
                            <div className="text-xs text-[var(--text-muted)] font-arabic-body flex flex-wrap gap-x-3 gap-y-1 mt-0.5">
                                {byKey.employer_type && <span>{byKey.employer_type.value}</span>}
                                {byKey.company_size && <span>{tr("حجم الشركة")}: {byKey.company_size.value}</span>}
                                {employer.city && <span className="inline-flex items-center gap-1"><MapPin className="w-3 h-3" />{employer.city}</span>}
                                <span>{employer.active_jobs_count} {tr("وظيفة مفتوحة")}</span>
                            </div>
                        </div>
                    </div>
                    {(employer.active_jobs || []).filter((j) => j.id !== listing.id).length > 0 && (
                        <div className="mt-4 space-y-2">
                            <h3 className="font-arabic font-bold text-sm text-[var(--text)]">{tr("وظائف أخرى من نفس الجهة")}</h3>
                            {employer.active_jobs.filter((j) => j.id !== listing.id).slice(0, 4).map((j) => (
                                <Link key={j.id} to={`/listing/${j.id}`} className="flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-2.5 hover:border-[var(--primary)]/50">
                                    <span className="font-arabic font-bold text-sm text-[var(--text)] truncate">{j.title}</span>
                                    <span className="text-xs text-[var(--text-muted)] font-arabic-body shrink-0">{j.city || ""}</span>
                                </Link>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {isOwner && !seeker && (
                <div data-testid="job-owner-panel" className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                    <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3 flex items-center gap-2">
                        <Users className="w-4 h-4 text-[var(--primary)]" /> {tr("المتقدمون")}
                        {applicants && <span className="text-xs rounded-full bg-[var(--primary)]/10 text-[var(--primary)] px-2 py-0.5 font-latin">{applicants.length}{applicantsHasMore ? "+" : ""}</span>}
                    </h2>
                    <Link to="/my-applications?tab=inbox" className="inline-flex rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2.5 font-arabic font-bold text-sm mb-5">
                        {tr("إدارة المتقدمين")}
                    </Link>
                    <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-1">{tr("أسئلة فرز للمتقدمين")}</h3>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-2">{tr("سؤالان كحد أقصى — يجيب عنهما المتقدم قبل إرسال طلبه")}</p>
                    <div className="space-y-2">
                        {[0, 1].map((i) => (
                            <input aria-label={tr("سؤال")} key={i} value={questions[i]} maxLength={300}
                                onChange={(e) => setQuestions((q) => q.map((v, j) => (j === i ? e.target.value : v)))}
                                placeholder={`${tr("سؤال الفرز")} ${i + 1}`}
                                className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                        ))}
                        <button onClick={saveQuestions} disabled={savingQ}
                            className="rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-4 py-2 font-arabic font-bold text-sm text-[var(--text)] disabled:opacity-50">
                            {savingQ ? tr("جارٍ الحفظ...") : tr("حفظ الأسئلة")}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

export function ApplyModal({ listing, onClose }) {
    const { tr } = useI18n();
    const { user } = useAuth();
    const nav = useNavigate();
    const cf = listing.custom_fields || {};
    const questions = (listing.screening_questions || []).slice(0, 2);
    const [savedResume, setSavedResume] = useState(undefined);
    const [file, setFile] = useState(null);
    const [coverNote, setCoverNote] = useState("");
    const [answers, setAnswers] = useState(() => questions.map(() => ""));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [done, setDone] = useState(null);

    useEffect(() => {
        if (!user) return undefined;
        let active = true;
        api.get("/users/me/resume")
            .then(({ data }) => { if (active) setSavedResume(data || null); })
            .catch(() => { if (active) setSavedResume(null); });
        return () => { active = false; };
    }, [user]);

    const uploadCv = async (f) => {
        if (f.size > 10 * 1024 * 1024) throw new Error(tr("السيرة الذاتية أكبر من 10 ميجابايت"));
        const fd = new FormData();
        fd.append("file", f);
        fd.append("folder", "resumes");
        fd.append("resource_type", "raw");
        const { data: out } = await api.post("/media/upload", fd);
        if (!out.url) throw new Error(tr("تعذر رفع السيرة الذاتية"));
        return out.url;
    };

    const submit = async (e) => {
        e.preventDefault();
        if (!user) return nav("/login");
        setBusy(true); setError("");
        try {
            let resumeUrl = null;
            let resumeName = "";
            if (file) {
                resumeUrl = await uploadCv(file);
                resumeName = file.name;
                // D3: save as the profile resume so the next application
                // prefills it. Non-fatal: applying must not fail on this.
                await api.put("/users/me/resume", {
                    resume_url: resumeUrl,
                    file_name: file.name,
                    mime_type: file.type || "application/pdf",
                }).catch(() => {});
            }
            const { data } = await api.post(`/listings/${listing.id}/applications`, {
                cover_note: coverNote,
                resume_url: resumeUrl,
                resume_file_name: resumeName,
                screening_answers: answers,
                country_code: listing.country_code,
            });
            setDone(data);
        } catch (err) {
            setError(err.response?.data?.detail || err.message || tr("تعذر إرسال الطلب"));
        } finally { setBusy(false); }
    };

    return (
        <div className="fixed inset-0 z-[75] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={tr("قدّم الآن")}>
            <form onSubmit={submit} className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-[var(--surface)] rounded-3xl border border-[var(--border)] shadow-2xl p-5 font-arabic">
                <div className="flex items-start justify-between mb-4">
                    <div>
                        <h2 className="font-black text-lg text-[var(--text)]">{tr("قدّم الآن")}</h2>
                        <p className="text-xs text-[var(--text-muted)] mt-1">{listing.title}</p>
                    </div>
                    <button type="button" onClick={onClose} className="text-[var(--text-muted)] text-xl" aria-label={tr("إغلاق")}>×</button>
                </div>
                {done ? (
                    <div data-testid="apply-done" className="text-center py-6 space-y-3">
                        <p className="font-arabic font-black text-[var(--text)]">
                            {done.already_applied ? tr("سبق أن قدّمت على هذه الوظيفة") : tr("تم إرسال طلبك بنجاح")}
                        </p>
                        <p className="text-sm text-[var(--text-muted)] font-arabic-body">
                            {tr("تابع حالة طلبك من «تقديماتي» — سنعلمك عند أي تغيير")}
                        </p>
                        <Link to="/my-applications" className="inline-flex rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 font-arabic font-bold text-sm">
                            {tr("تقديماتي")}
                        </Link>
                    </div>
                ) : (
                    <>
                        <label className="block text-xs font-bold text-[var(--text)] mb-1">
                            {tr("السيرة الذاتية")}{cf.cv_required === false ? ` (${tr("اختيارية")})` : ""}
                        </label>
                        {savedResume && !file && (
                            <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-2">
                                {tr("سنستخدم سيرتك المحفوظة")}: {savedResume.file_name || tr("السيرة الذاتية")}
                            </p>
                        )}
                        <label className="flex items-center gap-2 rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-3 cursor-pointer text-sm font-arabic-body text-[var(--text)] mb-4">
                            <Upload className="w-4 h-4 text-[var(--primary)] shrink-0" />
                            <span className="truncate">{file ? file.name : tr("ارفع سيرتك الذاتية (PDF)")}</span>
                            <input data-testid="apply-cv-input" type="file" accept=".pdf,.doc,.docx,application/pdf"
                                className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
                        </label>
                        {questions.map((q, i) => (
                            <div key={i} className="mb-3">
                                <label className="block text-xs font-bold text-[var(--text)] mb-1">{q}</label>
                                <input aria-label={tr("إجابتك")} required maxLength={1000} value={answers[i]}
                                    onChange={(e) => setAnswers((a) => a.map((v, j) => (j === i ? e.target.value : v)))}
                                    className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                            </div>
                        ))}
                        <label className="block text-xs font-bold text-[var(--text)] mb-1">{tr("رسالة تعريفية اختيارية")}</label>
                        <textarea aria-label={tr("عرّف بنفسك باختصار...")} rows={3} maxLength={5000} value={coverNote}
                            onChange={(e) => setCoverNote(e.target.value)}
                            placeholder={tr("عرّف بنفسك باختصار...")}
                            className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-3 font-arabic-body" />
                        {error && <p className="text-xs text-red-600 font-arabic-body mb-3">{error}</p>}
                        <button data-testid="apply-submit" disabled={busy}
                            className="w-full bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 font-black disabled:opacity-60">
                            {busy ? tr("جارٍ الإرسال...") : tr("إرسال الطلب")}
                        </button>
                        <p className="mt-2 text-center text-[11px] text-[var(--text-muted)] font-arabic-body">
                            {tr("التقديم مجاني دائمًا — لا تدفع أي رسوم للتوظيف")}
                        </p>
                    </>
                )}
            </form>
        </div>
    );
}
