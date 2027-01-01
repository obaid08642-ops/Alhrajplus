import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import PriceDisplay from "@/components/listings/PriceDisplay";
import { Icon } from "../components/ui";
import { PageSEO } from "@/components/SEO";
import { NoIndexSEO } from "@/components/NoIndexSEO";

/**
 * Phase 4 slice 4J-2 (web): minimal public company profile derived
 * from the employer account + their active job offers in the selected
 * country. Account verification is labelled as exactly that — no
 * invented company-verification badge.
 */

const UNSAFE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]|[\u{d800}-\u{dbff}](?![\u{dc00}-\u{dfff}])|(?<![\u{d800}-\u{dbff}])[\u{dc00}-\u{dfff}]|[\u{e0000}-\u{e007f}]/gu;
const cleanText = (v, max = 500) => {
    const s = typeof v === "string" ? v : (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
    return s.replace(UNSAFE_TEXT, "").slice(0, max).replace(UNSAFE_TEXT, "").trim();
};
const getField = (o, k) => { try { return o && typeof o === "object" ? o[k] : undefined; } catch (_) { return undefined; } };
const isRecord = (v) => { try { return Boolean(v) && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } };
const safeDetail = (e, fallback) => cleanText(getField(getField(getField(e, "response"), "data"), "detail"), 500) || fallback;

const safeId = (v) => {
    if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
    if (typeof v !== "string") return "";
    const id = v.trim();
    return id && id.length <= 128 && /^[A-Za-z0-9._~-]+$/.test(id) && id !== "." && id !== ".." ? id : "";
};
const safeCode = (v, max = 35) => { const c = cleanText(v, max); return /^[A-Za-z0-9_-]+$/.test(c) ? c : undefined; };
const safeAvatar = (v) => {
    if (typeof v !== "string" || v.length > 2048) return "";
    const u = v.trim();
    if (/[\\\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(u)) return "";
    if (u.startsWith("/") && !u.startsWith("//")) return u;
    try { const parsed = new URL(u); return parsed.protocol === "https:" || parsed.protocol === "http:" ? u : ""; } catch (_) { return ""; }
};
const safeCount = (v) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? Math.min(v, 1000000) : 0);
const recordList = (v, max) => (Array.isArray(v) ? v.slice(0, max).filter((x) => isRecord(x)) : []);
const sanitizeCategories = (raw) => recordList(raw, 200).map((c) => ({
    key: cleanText(getField(c, "key"), 64),
    label: cleanText(getField(c, "label"), 200),
    subcategories: recordList(getField(c, "subcategories"), 200).map((x) => ({ key: cleanText(getField(x, "key"), 64), label: cleanText(getField(x, "label"), 200) })).filter((x) => x.key),
    fields: recordList(getField(c, "fields"), 100).map((f) => ({
        key: cleanText(getField(f, "key"), 64),
        options_detail: recordList(getField(f, "options_detail"), 200).map((o) => ({ key: cleanText(getField(o, "key"), 128), label: cleanText(getField(o, "label"), 200), label_ar: cleanText(getField(o, "label_ar"), 200) })),
    })).filter((f) => f.key),
})).filter((c) => c.key);
const sanitizeJobs = (raw) => {
    const out = []; const seen = new Set();
    for (const job of recordList(raw, 500)) {
        if (out.length >= 100) break;
        const id = safeId(getField(job, "id"));
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const clean = { id, title: cleanText(getField(job, "title"), 300), subcategory: cleanText(getField(job, "subcategory"), 64), city: cleanText(getField(job, "city"), 128) };
        let keys = []; try { keys = Object.keys(job).slice(0, 100); } catch (_) {}
        for (const k of keys) {
            if (k in clean || k === "__proto__" || k === "constructor" || k === "prototype") continue;
            const v = getField(job, k);
            if (v == null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) clean[k] = v;
            else if (typeof v === "string") clean[k] = cleanText(v, 500);
        }
        out.push(clean);
    }
    return out;
};
const sanitizeCompany = (data, fallbackId) => {
    if (!isRecord(data)) return null;
    return {
        id: safeId(getField(data, "id")) || fallbackId,
        name: cleanText(getField(data, "name"), 200),
        avatar_url: safeAvatar(getField(data, "avatar_url")),
        employer_type: cleanText(getField(data, "employer_type"), 128),
        sector: cleanText(getField(data, "sector"), 128),
        company_size: cleanText(getField(data, "company_size"), 128),
        city: cleanText(getField(data, "city"), 128),
        active_jobs_count: safeCount(getField(data, "active_jobs_count")),
        jobs_has_more: getField(data, "jobs_has_more") === true,
        account_verified: getField(data, "account_verified") === true,
        about: cleanText(getField(data, "about"), 5000),
        active_jobs: sanitizeJobs(getField(data, "active_jobs")),
    };
};

export default function CompanyPage() {
    const { employerId } = useParams();
    const { country } = useCountry();
    const { lang } = useI18n();
    const [company, setCompany] = useState(null);
    const [categories, setCategories] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadFailed, setLoadFailed] = useState(false);
    const [reloadKey, setReloadKey] = useState(0);
    const [jobsBusy, setJobsBusy] = useState(false);
    const { user } = useAuth();

    useEffect(() => {
        let active = true;
        const id = safeId(employerId);
        if (!id) { setCompany(null); setCategories([]); setLoadFailed(false); setLoading(false); return () => { active = false; }; }
        setLoading(true); setLoadFailed(false);
        Promise.allSettled([
            api.get(`/employers/${encodeURIComponent(id)}`,
                { params: { country_code: safeCode(country, 16) } }),
            api.get("/meta/categories",
                { params: { lang: safeCode(lang), country_code: safeCode(country, 16) } }),
        ]).then(([emp, cats]) => {
            if (!active) return;
            // P3: a rejected employer fetch is a retryable load
            // error, not proof the employer does not exist.
            setLoadFailed(emp.status !== "fulfilled");
            setCompany(emp.status === "fulfilled" ? sanitizeCompany(getField(emp.value, "data"), id) : null);
            if (cats.status === "fulfilled") {
                const data = getField(cats.value, "data");
                setCategories(sanitizeCategories(Array.isArray(data) ? data : getField(data, "items")));
            } else setCategories([]);
        }).catch(() => { if (active) { setCompany(null); setCategories([]); setLoadFailed(true); } })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [employerId, country, lang, reloadKey]);

    if (loading) return <><NoIndexSEO /><div className="min-h-[60vh] flex items-center justify-center font-arabic">{tr("جاري التحميل...")}</div></>;
    if (!company) return <><NoIndexSEO /><main className="min-h-[60vh] flex flex-col items-center justify-center gap-3 px-4 text-center font-arabic" data-testid={loadFailed ? "company-error" : "company-not-found"}>
        <p className="text-[var(--text-muted)] font-arabic-body">{loadFailed ? tr("تعذر تحميل البيانات") : tr("جهة التوظيف غير موجودة")}</p>
        {loadFailed
            ? <button type="button" data-testid="company-retry" onClick={() => setReloadKey((k) => k + 1)} className="rounded-xl px-4 py-2 text-sm font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)]">{tr("إعادة المحاولة")}</button>
            : <Link to="/category/jobs" data-testid="company-not-found-cta" className="rounded-xl px-4 py-2 text-sm font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)]">{tr("وظائف")}</Link>}
    </main></>;

    const loadMoreJobs = async () => {
        if (jobsBusy || !company.jobs_has_more) return;
        setJobsBusy(true);
        try {
            const { data } = await api.get(
                `/employers/${encodeURIComponent(company.id)}`,
                { params: { country_code: safeCode(country, 16),
                    limit: 50, offset: company.active_jobs.length } });
            const next = sanitizeCompany(data, company.id);
            if (next) {
                setCompany((prev) => prev ? {
                    ...prev,
                    active_jobs_count: next.active_jobs_count,
                    jobs_has_more: next.jobs_has_more,
                    active_jobs: [...prev.active_jobs,
                        ...next.active_jobs.filter((j) => !prev.active_jobs
                            .some((x) => x.id === j.id))],
                } : prev);
            }
        } catch (_) { /* button stays for retry */ }
        finally { setJobsBusy(false); }
    };
    const jobsCat = categories.find((c) => c.key === "jobs");
    const sectorLabel = (key) => (jobsCat?.subcategories || [])
        .find((s) => s.key === key)?.label || key;
    const fieldLabel = (fieldKey, value) => {
        const field = (jobsCat?.fields || []).find((f) => f.key === fieldKey);
        const hit = (field?.options_detail || [])
            .find((o) => o.key === cleanText(value, 128));
        return hit ? (hit.label || hit.label_ar || cleanText(value, 128)) : cleanText(value, 128);
    };

    return (
        <main className="max-w-5xl mx-auto px-3 sm:px-6 py-5 pb-6 space-y-5" data-testid="company-page">
            <PageSEO title={company.name} description={company.about || tr("الوظائف المفتوحة لدى جهة التوظيف على شاري")}
                path={`/company/${encodeURIComponent(safeId(employerId) || "")}`}
                image={company.avatar_url} />
            <div className="rounded-[2rem] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-8 shadow-xl">
                <div className="flex flex-wrap items-center gap-4">
                    {company.avatar_url
                        ? <img src={company.avatar_url} alt={company.name || ""} loading="lazy" width={80} height={80} decoding="async" className="w-20 h-20 rounded-3xl object-cover" />
                        : <div className="w-20 h-20 rounded-3xl bg-[var(--primary)] flex items-center justify-center text-[var(--primary-fg)] text-3xl font-black font-arabic">{(company.name || "U")[0]}</div>}
                    <div className="flex-1 min-w-[220px]">
                        <h1 className="font-arabic font-black text-2xl text-[var(--text)]">{company.name}</h1>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-xs text-[var(--text-muted)] font-arabic-body">
                            {company.employer_type && <span>{fieldLabel("employer_type", company.employer_type)}</span>}
                            {company.sector && <span>{sectorLabel(company.sector)}</span>}
                            {company.company_size && <span>{tr("حجم الشركة")}: {fieldLabel("company_size", company.company_size)}</span>}
                            {company.city && <span className="inline-flex items-center gap-1"><Icon name="pin" className="w-4 h-4" />{company.city}</span>}
                            <span className="inline-flex items-center gap-1"><Icon name="briefcase" className="w-4 h-4" />{company.active_jobs_count} {tr("وظيفة مفتوحة")}</span>
                        </div>
                        {company.account_verified && (
                            <div className="mt-2 inline-flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary-text)]">
                                <Icon name="badgeCheck" className="w-4 h-4" />
                                {tr("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")}
                            </div>
                        )}
                    </div>
                    {String(user?.id || "") !== String(company.id) && (
                    <Link to={`/chat?to=${encodeURIComponent(company.id)}`} className="flex min-h-[48px] items-center gap-2 px-5 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                        <Icon name="chat" className="w-4 h-4" />{tr("تواصل")}
                    </Link>)}
                </div>
                {company.about && <p className="max-w-3xl mt-5 text-sm leading-7 text-[var(--text-muted)] font-arabic-body whitespace-pre-wrap">{company.about}</p>}
            </div>
            <section>
                <h2 className="font-arabic font-black text-xl text-[var(--text)] mb-3">{tr("الوظائف المفتوحة")}</h2>
                <div className="space-y-3">
                    {(company.active_jobs || []).map((job) => (
                        <Link key={job.id} to={`/listing/${encodeURIComponent(job.id)}`}
                            className="shaary-card-enter flex items-center justify-between gap-3 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 hover:border-[var(--primary)]/50">
                            <div className="min-w-0">
                                <div className="font-arabic font-bold text-[var(--text)] truncate">{job.title}</div>
                                <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">
                                    {[sectorLabel(job.subcategory), job.city].filter(Boolean).join(" · ")}
                                </div>
                            </div>
                            <PriceDisplay listing={job} />
                        </Link>
                    ))}
                    {company.jobs_has_more && (
                        <div className="text-center">
                            <button type="button" data-testid="company-jobs-more"
                                onClick={loadMoreJobs} disabled={jobsBusy}
                                className="min-h-[44px] px-6 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm disabled:opacity-50">
                                {jobsBusy ? tr("جاري التحميل...") : tr("عرض المزيد")}
                            </button>
                            <p className="text-[11px] text-[var(--text-muted)] font-arabic-body mt-1 tabular-nums">
                                {company.active_jobs.length} / {company.active_jobs_count}
                            </p>
                        </div>
                    )}
                    {(company.active_jobs || []).length === 0 && (
                        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-10 text-center text-[var(--text-muted)] font-arabic-body space-y-3" data-testid="company-jobs-empty">
                            <p>{tr("لا وظائف مفتوحة حاليًا في دولتك")}</p>
                            <Link to="/category/jobs" data-testid="company-jobs-empty-cta" className="inline-flex min-h-[44px] items-center rounded-xl px-5 text-sm font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)]">{tr("وظائف")}</Link>
                        </div>
                    )}
                </div>
            </section>
        </main>
    );
}
