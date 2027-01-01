import { useEffect, useRef, useState } from "react";
import useFocusTrap from "@/hooks/useFocusTrap";
import { Link, useNavigate } from "react-router-dom";
import api from "@/lib/api";
import { uploadSignedFile } from "@/lib/signedUpload";
import { applicationPageParams, applicationPageState } from "@/lib/cursorPaging";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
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
    submitted: { label: "تم الإرسال", cls: "bg-[var(--primary-tint-bg)] text-[var(--primary-text)] bg-[var(--primary)]/30" }, // i18n-data: source key rendered via tr()/t() or test fixture
    viewed: { label: "تم الاطّلاع", cls: "bg-[var(--primary-tint-bg)] text-[var(--primary-text)] bg-[var(--primary)]/30" }, // i18n-data: source key rendered via tr()/t() or test fixture
    shortlisted: { label: "القائمة المختصرة", cls: "bg-[var(--warning-bg)] text-[var(--warning)] bg-[var(--warning)]/30" }, // i18n-data: source key rendered via tr()/t() or test fixture
    rejected: { label: "غير مختار", cls: "bg-[var(--danger-bg)] text-[var(--danger)] bg-[var(--danger)]/30" }, // i18n-data: source key rendered via tr()/t() or test fixture
    withdrawn: { label: "مسحوب", cls: "bg-[var(--surface-elevated)] text-[var(--text-muted)]" }, // i18n-data: source key rendered via tr()/t() or test fixture
    hired: { label: "تم القبول", cls: "bg-[var(--success-bg)] text-[var(--success)] bg-[var(--success)]/30" }, // i18n-data: source key rendered via tr()/t() or test fixture
};

// Malformed-payload guards: listing/category/API rows may be null,
// objects, or oversized; nothing below may crash render, leak an
// unencoded id, or turn a truthy string into a flag.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max)
    : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeId = (v) => safeText(v, 128);
const safeCount = (v) => {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) ? Math.min(1000000, Math.max(0, Math.round(n))) : 0;
};
const safeUrl = (v, allowRelative) => {
    const u = safeText(v, 2048);
    if (!u) return "";
    if (allowRelative && u.startsWith("/") && !u.startsWith("//")) return u;
    try { const p = new URL(u); return p.protocol === "http:" || p.protocol === "https:" ? u : ""; }
    catch (_) { return ""; }
};
const errText = (e, fallback) => {
    const d = e?.response?.data?.detail;
    return safeText(d, 300) || safeText(e?.message, 300) || fallback;
};
function normSpecRows(rows) {
    if (!Array.isArray(rows)) return [];
    const seen = new Set(); const out = [];
    for (const r of rows) {
        if (!isRecord(r)) continue;
        const key = safeText(r.key, 80);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({ key, label: safeText(r.label, 120), value: safeText(r.value, 300) });
        if (out.length >= 50) break;
    }
    return out;
}
function splitChips(v) {
    if (typeof v !== "string") return [];
    const seen = new Set(); const out = [];
    for (const part of v.split(/،|,/)) { // i18n-data: source key rendered via tr()/t() or test fixture
        const chip = part.trim().slice(0, 80);
        if (!chip || seen.has(chip)) continue;
        seen.add(chip); out.push(chip);
        if (out.length >= 30) break;
    }
    return out;
}
function normQuestionSlots(v) {
    const rows = Array.isArray(v) ? v.slice(0, 2).map((q) => safeText(q, 300)) : [];
    return [...rows, "", ""].slice(0, 2);
}
const normQuestions = (v) => normQuestionSlots(v).filter(Boolean);
function normEmployer(data, listingId) {
    if (!isRecord(data)) return null;
    const seen = new Set(); const jobs = [];
    for (const j of Array.isArray(data.active_jobs) ? data.active_jobs : []) {
        if (!isRecord(j)) continue;
        const id = safeId(j.id);
        if (!id || id === listingId || seen.has(id)) continue;
        seen.add(id);
        jobs.push({ id, title: safeText(j.title, 160), city: safeText(j.city, 80) });
        if (jobs.length >= 20) break;
    }
    return {
        name: safeText(data.name, 120),
        avatar_url: safeUrl(data.avatar_url, true),
        city: safeText(data.city, 80),
        active_jobs_count: safeCount(data.active_jobs_count),
        active_jobs: jobs,
    };
}
function validCvFile(f) {
    if (!f || typeof f !== "object") return false;
    if (!Number.isFinite(f.size) || f.size <= 0 || f.size > 10 * 1024 * 1024) return false;
    const name = safeText(f.name, 200).toLowerCase();
    const type = safeText(f.type, 100).toLowerCase();
    return /\.(pdf|doc|docx)$/.test(name)
        || ["application/pdf", "application/msword",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(type);
}

export function isJobListing(listing) {
    return listing?.category === "jobs";
}
export function isSeekerListing(listing) {
    const cf = isRecord(listing?.custom_fields) ? listing.custom_fields : {};
    return isJobListing(listing)
        && (cf.post_type === "seeker" || listing.subcategory === "job_seeker");
}

function chipsFrom(rows, key) {
    const row = normSpecRows(rows).find((r) => r.key === key);
    return row ? splitChips(row.value) : [];
}

function deadlineInfo(cf, tr) {
    const raw = cf?.application_deadline;
    if (typeof raw !== "string" && typeof raw !== "number") return null;
    const day = new Date(raw);
    if (Number.isNaN(day.getTime()) || day.getFullYear() < 2000 || day.getFullYear() > 2100) return null;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const target = new Date(day); target.setHours(0, 0, 0, 0);
    const days = Math.min(3650, Math.round((target - today) / 86400000));
    if (days < 0) return { text: tr("انتهى موعد التقديم"), closed: true };
    if (days === 0) return { text: tr("آخر يوم للتقديم اليوم"), closed: false };
    return { text: `${tr("تبقّى")} ${days} ${tr("يوم للتقديم")}`, closed: false };
}

export function JobDetailSections({ listing, category, onApply }) {
    const { tr, lang } = useI18n();
    const { user } = useAuth();
    const safeListing = isRecord(listing) ? listing : {};
    const cf = isRecord(safeListing.custom_fields) ? safeListing.custom_fields : {};
    const listingId = safeId(safeListing.id);
    const ownerId = safeId(safeListing.user_id);
    const seeker = isSeekerListing(safeListing);
    const isOwner = !!user && !!ownerId && safeId(user.id) === ownerId;
    let rawRows = [];
    try { rawRows = buildSpecRows(isRecord(category) ? category : {}, safeText(safeListing.subcategory, 80), cf, lang); } catch (_) { rawRows = []; }
    const rows = normSpecRows(rawRows);
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    const skills = [...new Set([...chipsFrom(rows, "skills"), ...splitChips(typeof cf.skills_other === "string" ? cf.skills_other.replace(/\u060C/g, ",") : "")])].slice(0, 30);
    const benefits = chipsFrom(rows, "benefits");
    const deadline = seeker ? null : deadlineInfo(cf, tr);
    const [employer, setEmployer] = useState(null);
    const [applicants, setApplicants] = useState(null);
    const [applicantsHasMore, setApplicantsHasMore] = useState(false);
    const [questions, setQuestions] = useState(() => normQuestionSlots(safeListing.screening_questions));
    const [savingQ, setSavingQ] = useState(false);
    // S32c: free screening-question templates (fill an empty slot,
    // employer edits, existing save route/max-2 law unchanged).
    const [screeningTemplates, setScreeningTemplates] = useState([]);
    useEffect(() => {
        if (!isOwner || seeker) return undefined;
        let active = true;
        api.get("/ai/buying-agent/sectors/jobs")
            .then(({ data }) => {
                if (!active) return;
                const rows = Array.isArray(data?.screening_templates)
                    ? data.screening_templates.slice(0, 12).filter(isRecord) : [];
                setScreeningTemplates(rows);
            }).catch(() => {});
        return () => { active = false; };
    }, [isOwner, seeker]);
    const savingRef = useRef(false);
    useEffect(() => { setQuestions(normQuestionSlots(safeListing.screening_questions)); },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [listingId]);

    useEffect(() => {
        setEmployer(null);
        if (seeker || !ownerId) return undefined;
        let active = true;
        api.get(`/employers/${encodeURIComponent(ownerId)}`,
            { params: { country_code: safeText(safeListing.country_code, 8) || undefined } })
            .then(({ data }) => { if (active) setEmployer(normEmployer(data, listingId)); })
            .catch(() => {});
        return () => { active = false; };
    }, [ownerId, safeListing.country_code, seeker, listingId]);

    useEffect(() => {
        setApplicants(null); setApplicantsHasMore(false);
        if (!isOwner || seeker || !listingId) return undefined;
        let active = true;
        api.get(`/listings/${encodeURIComponent(listingId)}/applications`,
            { params: applicationPageParams() })
            .then(({ data }) => {
                if (!active) return;
                let state = null;
                try { state = applicationPageState(data); } catch (_) { state = null; }
                setApplicants(Array.isArray(state?.items) ? state.items.slice(0, 100) : []);
                setApplicantsHasMore(state?.hasMore === true);
            })
            .catch(() => { if (active) setApplicants([]); });
        return () => { active = false; };
    }, [isOwner, seeker, listingId]);

    const factKeys = seeker
        ? ["experience", "employment_type", "workplace_type", "education", "notice_period", "available_from"]
        : ["employment_type", "workplace_type", "experience", "education", "vacancies", "urgent_hiring"];
    const facts = factKeys.map((k) => byKey[k]).filter(Boolean);
    const sectorRow = (Array.isArray(category?.subcategories) ? category.subcategories : [])
        .find((x) => isRecord(x) && safeText(x.key, 80) === safeText(safeListing.subcategory, 80));
    const sector = sectorRow
        ? safeText(sectorRow.label, 120) || safeText(sectorRow.name_ar, 120) || safeText(sectorRow.key, 80)
        : "";
    const portfolioUrl = safeUrl(cf.portfolio_url, false);
    const salaryModeNote = seeker ? tr("الراتب المتوقع")
        : cf.salary_mode === "after_interview" ? tr("الراتب يُحدد بعد المقابلة")
        : cf.salary_mode === "negotiable" ? tr("الراتب قابل للتفاوض")
        : tr("الراتب المعلن");

    const saveQuestions = async () => {
        if (savingRef.current || !listingId) return;
        savingRef.current = true;
        setSavingQ(true);
        try {
            const clean = questions.map((q) => safeText(q, 300)).filter(Boolean);
            await api.put(`/listings/${encodeURIComponent(listingId)}/screening-questions`,
                { questions: clean });
            toast.success(tr("تم حفظ أسئلة الفرز"));
        } catch (e) {
            toast.error(errText(e, tr("تعذر الحفظ")));
        } finally { savingRef.current = false; setSavingQ(false); }
    };

    return (
        <div data-testid="job-detail-sections" className="space-y-4">
            <div className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                <div className="flex flex-wrap items-center gap-2 mb-3">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)]/10 text-[var(--primary-text)] px-3 py-1 text-xs font-arabic font-bold">
                        <Briefcase className="w-4 h-4" />
                        {seeker ? tr("باحث عن عمل") : tr("وظيفة شاغرة")}
                    </span>
                    {sector && <span className="rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-1 text-xs font-arabic font-bold text-[var(--text)]">{sector}</span>}
                    {deadline && (
                        <span data-testid="job-deadline" className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-arabic font-bold ${deadline.closed ? "bg-[var(--danger-bg)] text-[var(--danger)] bg-[var(--danger)]/30" : "bg-[var(--warning-bg)] text-[var(--warning)] bg-[var(--warning)]/30"}`}>
                            <CalendarClock className="w-4 h-4" /> {deadline.text}
                            {cf.application_deadline ? ` · ${new Date(cf.application_deadline).toLocaleDateString(lang === "ar" ? "ar" : "en")}` : ""}
                        </span>
                    )}
                </div>
                <div data-testid="job-salary-block" className="rounded-2xl bg-[var(--surface-elevated)] border border-[var(--border)] px-4 py-3 mb-4">
                    <div className="text-xs text-[var(--text-muted)] font-arabic-body">{salaryModeNote}</div>
                    <PriceDisplay listing={safeListing} size="detail" />
                    {byKey.salary_includes && <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{byKey.salary_includes.value}</div>}
                </div>
                {facts.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4">
                        {facts.map((fact) => (
                            <div key={fact.key} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 border border-[var(--border)]">
                                <div className="text-xs text-[var(--text-muted)] font-arabic-body">{fact.label}</div>
                                <div className="text-sm font-bold text-[var(--text)] font-arabic truncate">{fact.value}</div>
                            </div>
                        ))}
                    </div>
                )}
                {skills.length > 0 && (
                    <div className="mb-4">
                        <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("المهارات")}</h3>
                        <div className="flex flex-wrap gap-1.5">
                            {skills.map((s) => <span key={s} className="rounded-full bg-[var(--primary)]/10 text-[var(--primary-text)] px-2.5 py-1 text-xs font-arabic font-bold">{s}</span>)}
                        </div>
                    </div>
                )}
                {benefits.length > 0 && (
                    <div className="mb-2">
                        <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("المزايا")}</h3>
                        <div className="flex flex-wrap gap-1.5">
                            {benefits.map((b) => <span key={b} className="rounded-full bg-[var(--success)]/10 text-[var(--success)] px-2.5 py-1 text-xs font-arabic font-bold">{b}</span>)}
                        </div>
                    </div>
                )}
                {seeker && portfolioUrl && (
                    <a href={portfolioUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm font-arabic font-bold text-[var(--primary-text)] underline underline-offset-2 min-h-12 px-2">
                        <FileText className="w-4 h-4" /> {tr("معرض الأعمال")}
                    </a>
                )}
                {seeker && safeListing.contact_hidden === true && !isOwner && (
                    <p className="mt-3 text-xs text-[var(--text-muted)] font-arabic-body">
                        {tr("بيانات تواصل الباحث خاصة — تواصل معه داخل المنصة أولًا")}
                    </p>
                )}
                {!seeker && !isOwner && (
                    <button type="button" data-testid="job-apply-btn" onClick={() => { if (typeof onApply === "function") onApply(); }} disabled={deadline?.closed}
                        className="mt-4 w-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-[var(--primary-fg)] rounded-2xl py-3.5 px-4 font-arabic font-black text-base flex items-center justify-center gap-2 min-h-12">
                        <Send className="w-4 h-4" /> {deadline?.closed ? tr("انتهى موعد التقديم") : tr("قدّم الآن")}
                    </button>
                )}
                {!seeker && !isOwner && (
                    <p className="mt-2 text-center text-xs text-[var(--text-muted)] font-arabic-body">
                        {tr("التقديم مجاني دائمًا — لا تدفع أي رسوم للتوظيف")}
                    </p>
                )}
            </div>

            {!seeker && employer && (
                <div data-testid="employer-card" className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                    <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3 flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-[var(--primary-text)]" /> {tr("جهة التوظيف")}
                    </h2>
                    <div className="flex items-center gap-3">
                        {employer.avatar_url
                            ? <img src={employer.avatar_url} alt={employer.name} width={48} height={48} decoding="async" className="w-12 h-12 rounded-2xl object-cover" loading="lazy" />
                            : <div className="w-12 h-12 rounded-2xl bg-[var(--primary)] flex items-center justify-center text-[var(--primary-fg)] font-bold text-lg font-arabic">{(employer.name || "U")[0]}</div>}
                        <div className="flex-1 min-w-0">
                            <Link to={`/company/${encodeURIComponent(ownerId)}`} className="font-arabic font-bold text-[var(--text)] hover:text-[var(--primary-text)] hover:underline min-h-12 inline-flex items-center">
                                {employer.name}
                            </Link>
                            <div className="text-xs text-[var(--text-muted)] font-arabic-body flex flex-wrap gap-x-3 gap-y-1 mt-0.5">
                                {byKey.employer_type && <span>{byKey.employer_type.value}</span>}
                                {byKey.company_size && <span>{tr("حجم الشركة")}: {byKey.company_size.value}</span>}
                                {employer.city && <span className="inline-flex items-center gap-1"><MapPin className="w-3.5 h-3.5" />{employer.city}</span>}
                                <span>{employer.active_jobs_count} {tr("وظيفة مفتوحة")}</span>
                            </div>
                        </div>
                    </div>
                    {employer.active_jobs.length > 0 && (
                        <div className="mt-4 space-y-2">
                            <h3 className="font-arabic font-bold text-sm text-[var(--text)]">{tr("وظائف أخرى من نفس الجهة")}</h3>
                            {employer.active_jobs.slice(0, 4).map((j) => (
                                <Link key={j.id} to={`/listing/${encodeURIComponent(j.id)}`} className="flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-3 py-2.5 hover:border-[var(--primary)]/50 min-h-12">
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
                        <Users className="w-4 h-4 text-[var(--primary-text)]" /> {tr("المتقدمون")}
                        {applicants && <span className="text-xs rounded-full bg-[var(--primary)]/10 text-[var(--primary-text)] px-2 py-0.5 font-latin">{applicants.length}{applicantsHasMore ? "+" : ""}</span>}
                    </h2>
                    <Link to="/my-applications?tab=inbox" className="inline-flex items-center rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2.5 font-arabic font-bold text-sm mb-5 min-h-12">
                        {tr("إدارة المتقدمين")}
                    </Link>
                    <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-1">{tr("أسئلة فرز للمتقدمين")}</h3>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-2">{tr("سؤالان كحد أقصى — يجيب عنهما المتقدم قبل إرسال طلبه")}</p>
                    {screeningTemplates.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mb-2" data-testid="screening-templates">
                            {screeningTemplates.map((tpl) => (
                                <button type="button" key={safeText(tpl.id, 64)}
                                    onClick={() => setQuestions((q) => {
                                        const next = [...q];
                                        const slot = next.findIndex((v) => !safeText(v, 300));
                                        if (slot >= 0) next[slot] = safeText(lang === "ar" ? tpl.question_ar : tpl.question_en, 300);
                                        return next;
                                    })}
                                    className="rounded-full border border-[var(--border)] bg-[var(--surface-elevated)] px-2.5 py-1 text-xs font-arabic font-bold text-[var(--text)] min-h-12">
                                    {safeText(lang === "ar" ? tpl.label_ar : tpl.label_en, 80)}
                                </button>
                            ))}
                        </div>
                    )}
                    <div className="space-y-2">
                        {[0, 1].map((i) => (
                            <input aria-label={tr("سؤال")} key={i} value={questions[i]} maxLength={300}
                                onChange={(e) => setQuestions((q) => q.map((v, j) => (j === i ? e.target.value : v)))}
                                placeholder={`${tr("سؤال الفرز")} ${i + 1}`}
                                className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body min-h-12" />
                        ))}
                        <button type="button" onClick={saveQuestions} disabled={savingQ}
                            className="rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] px-4 py-2 font-arabic font-bold text-sm text-[var(--text)] disabled:opacity-50 min-h-12 inline-flex items-center justify-center">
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
    const safeListing = isRecord(listing) ? listing : {};
    const cf = isRecord(safeListing.custom_fields) ? safeListing.custom_fields : {};
    const listingId = safeId(safeListing.id);
    const questions = normQuestions(safeListing.screening_questions);
    const [savedResume, setSavedResume] = useState(undefined);
    const [file, setFile] = useState(null);
    const [coverNote, setCoverNote] = useState("");
    const [answers, setAnswers] = useState(() => questions.map(() => ""));
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const [error, setError] = useState("");
    const [done, setDone] = useState(null);
    const trapRef = useFocusTrap(() => {
        if (!busyRef.current && typeof onClose === "function") onClose();
    });

    useEffect(() => {
        setSavedResume(undefined); setDone(null); setError("");
        setAnswers(questions.map(() => ""));
        if (!user) return undefined;
        let active = true;
        api.get("/users/me/resume")
            .then(({ data }) => { if (active) setSavedResume(isRecord(data) ? { file_name: safeText(data.file_name, 200) } : null); })
            .catch(() => { if (active) setSavedResume(null); });
        return () => { active = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user, listingId]);

    const uploadCv = async (f) => {
        if (Number.isFinite(f?.size) && f.size > 10 * 1024 * 1024) throw new Error(tr("السيرة الذاتية أكبر من 10 ميجابايت"));
        if (!validCvFile(f)) throw new Error("");
        const mimeType = ["application/pdf", "application/msword",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]
            .includes(safeText(f.type, 100).toLowerCase())
            ? safeText(f.type, 100).toLowerCase()
            : (/\.docx$/i.test(f.name || "")
                ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                : /\.doc$/i.test(f.name || "") ? "application/msword"
                : "application/pdf");
        const out = await uploadSignedFile({
            api, file: f, kind: "document", scope: "listing", mimeType,
        });
        const url = safeUrl(isRecord(out) ? out.url : "", true);
        if (!url) throw new Error(tr("تعذر رفع السيرة الذاتية"));
        return url;
    };

    const submit = async (e) => {
        e.preventDefault();
        if (!user) return nav(loginUrlFor(listingId ? `/listing/${listingId}?resume=apply` : "/"));
        if (busyRef.current) return undefined;
        busyRef.current = true;
        setBusy(true); setError("");
        try {
            let resumeUrl = null;
            let resumeName = "";
            if (!listingId) throw new Error("");
            if (file) {
                resumeUrl = await uploadCv(file);
                resumeName = safeText(file.name, 200);
                // D3: save as the profile resume so the next application
                // prefills it. Non-fatal: applying must not fail on this.
                await api.put("/users/me/resume", {
                    resume_url: resumeUrl,
                    file_name: resumeName,
                    mime_type: safeText(file.type, 100) || "application/pdf",
                }).catch(() => {});
            }
            const { data } = await api.post(`/listings/${encodeURIComponent(listingId)}/applications`, {
                cover_note: safeText(coverNote, 5000),
                resume_url: resumeUrl,
                resume_file_name: resumeName,
                screening_answers: questions.map((_, i) => safeText(answers[i], 1000)),
                country_code: safeText(safeListing.country_code, 8) || undefined,
            });
            setDone({ already_applied: isRecord(data) && data.already_applied === true });
        } catch (err) {
            setError(errText(err, tr("تعذر إرسال الطلب")));
        } finally { busyRef.current = false; setBusy(false); }
    };

    return (
        <div className="fixed inset-0 z-[75] bg-[var(--media-overlay)] backdrop-blur-sm flex items-center justify-center p-4">
            <form ref={trapRef} onSubmit={submit} data-testid="apply-modal"
                role="dialog" aria-modal="true" aria-label={tr("قدّم الآن")} className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-[var(--surface)] rounded-3xl border border-[var(--border)] shadow-2xl p-5 font-arabic">
                <div className="flex items-start justify-between mb-4">
                    <div>
                        <h2 className="font-black text-lg text-[var(--text)]">{tr("قدّم الآن")}</h2>
                        <p className="text-xs text-[var(--text-muted)] mt-1">{safeText(safeListing.title, 200)}</p>
                    </div>
                    <button type="button" onClick={() => { if (typeof onClose === "function") onClose(); }} className="text-[var(--text-muted)] text-xl min-h-12 min-w-12 inline-flex items-center justify-center" aria-label={tr("إغلاق")}>×</button>
                </div>
                {done ? (
                    <div data-testid="apply-done" className="text-center py-6 space-y-3">
                        <p className="font-arabic font-black text-[var(--text)]">
                            {done.already_applied ? tr("سبق أن قدّمت على هذه الوظيفة") : tr("تم إرسال طلبك بنجاح")}
                        </p>
                        <p className="text-sm text-[var(--text-muted)] font-arabic-body">
                            {tr("تابع حالة طلبك من «تقديماتي» — سنعلمك عند أي تغيير")}
                        </p>
                        <Link to="/my-applications" className="inline-flex items-center rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 font-arabic font-bold text-sm min-h-12">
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
                        <label className="flex items-center gap-2 rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-3 cursor-pointer text-sm font-arabic-body text-[var(--text)] mb-4 min-h-12">
                            <Upload className="w-4 h-4 text-[var(--primary-text)] shrink-0" />
                            <span className="truncate">{file ? safeText(file.name, 200) : tr("ارفع سيرتك الذاتية (PDF أو Word)")}</span>
                            <input data-testid="apply-cv-input" type="file" accept=".pdf,.doc,.docx,application/pdf"
                                className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
                        </label>
                        {questions.map((q, i) => (
                            <div key={i} className="mb-3">
                                <label className="block text-xs font-bold text-[var(--text)] mb-1">{q}</label>
                                <input aria-label={tr("إجابتك")} required maxLength={1000} value={answers[i]}
                                    onChange={(e) => setAnswers((a) => a.map((v, j) => (j === i ? e.target.value : v)))}
                                    className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body min-h-12" />
                            </div>
                        ))}
                        <label className="block text-xs font-bold text-[var(--text)] mb-1">{tr("رسالة تعريفية اختيارية")}</label>
                        <textarea aria-label={tr("عرّف بنفسك باختصار...")} rows={3} maxLength={5000} value={coverNote}
                            onChange={(e) => setCoverNote(e.target.value)}
                            placeholder={tr("عرّف بنفسك باختصار...")}
                            className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-3 font-arabic-body" />
                        {error && <p className="text-xs text-[var(--danger)] font-arabic-body mb-3">{error}</p>}
                        <button type="submit" data-testid="apply-submit" disabled={busy}
                            className="w-full bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 font-black disabled:opacity-60 min-h-12">
                            {busy ? tr("جارٍ الإرسال...") : tr("إرسال الطلب")}
                        </button>
                        <p className="mt-2 text-center text-xs text-[var(--text-muted)] font-arabic-body">
                            {tr("التقديم مجاني دائمًا — لا تدفع أي رسوم للتوظيف")}
                        </p>
                    </>
                )}
            </form>
        </div>
    );
}
