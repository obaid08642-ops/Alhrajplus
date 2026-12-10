import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import api from "@/lib/api";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import PriceDisplay from "@/components/listings/PriceDisplay";
import { BadgeCheck, Briefcase, MapPin, MessageCircle } from "lucide-react";

/**
 * Phase 4 slice 4J-2 (web): minimal public company profile derived
 * from the employer account + their active job offers in the selected
 * country. Account verification is labelled as exactly that — no
 * invented company-verification badge.
 */
export default function CompanyPage() {
    const { employerId } = useParams();
    const { country } = useCountry();
    const { lang } = useI18n();
    const [company, setCompany] = useState(null);
    const [categories, setCategories] = useState([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let active = true;
        setLoading(true);
        Promise.allSettled([
            api.get(`/employers/${employerId}`,
                { params: { country_code: country } }),
            api.get("/meta/categories",
                { params: { lang, country_code: country } }),
        ]).then(([emp, cats]) => {
            if (!active) return;
            setCompany(emp.status === "fulfilled" ? emp.value.data : null);
            if (cats.status === "fulfilled") {
                const data = cats.value.data;
                setCategories(Array.isArray(data) ? data : (data?.items || []));
            }
        }).finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [employerId, country, lang]);

    if (loading) return <div className="min-h-[60vh] flex items-center justify-center font-arabic">{tr("جاري التحميل...")}</div>;
    if (!company) return <div className="min-h-[60vh] flex items-center justify-center font-arabic text-[var(--text-muted)]">{tr("جهة التوظيف غير موجودة")}</div>;

    const jobsCat = categories.find((c) => c.key === "jobs");
    const sectorLabel = (key) => (jobsCat?.subcategories || [])
        .find((s) => s.key === key)?.label || key;
    const fieldLabel = (fieldKey, value) => {
        const field = (jobsCat?.fields || []).find((f) => f.key === fieldKey);
        const hit = (field?.options_detail || [])
            .find((o) => String(o.key) === String(value));
        return hit ? (hit.label || hit.label_ar) : value;
    };

    return (
        <main className="max-w-5xl mx-auto px-3 sm:px-6 py-5 pb-28 space-y-5" data-testid="company-page">
            <div className="rounded-[2rem] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-8 shadow-xl">
                <div className="flex flex-wrap items-center gap-4">
                    {company.avatar_url
                        ? <img src={company.avatar_url} alt={company.name || ""} width={80} height={80} decoding="async" className="w-20 h-20 rounded-3xl object-cover" />
                        : <div className="w-20 h-20 rounded-3xl bg-[var(--primary)] flex items-center justify-center text-[var(--primary-fg)] text-3xl font-black font-arabic">{(company.name || "U")[0]}</div>}
                    <div className="flex-1 min-w-[220px]">
                        <h1 className="font-arabic font-black text-2xl text-[var(--text)]">{company.name}</h1>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-xs text-[var(--text-muted)] font-arabic-body">
                            {company.employer_type && <span>{fieldLabel("employer_type", company.employer_type)}</span>}
                            {company.sector && <span>{sectorLabel(company.sector)}</span>}
                            {company.company_size && <span>{tr("حجم الشركة")}: {fieldLabel("company_size", company.company_size)}</span>}
                            {company.city && <span className="inline-flex items-center gap-1"><MapPin className="w-3.5 h-3.5" />{company.city}</span>}
                            <span className="inline-flex items-center gap-1"><Briefcase className="w-3.5 h-3.5" />{company.active_jobs_count} {tr("وظيفة مفتوحة")}</span>
                        </div>
                        {company.account_verified && (
                            <div className="mt-2 inline-flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary)]">
                                <BadgeCheck className="w-4 h-4" />
                                {tr("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")}
                            </div>
                        )}
                    </div>
                    <Link to={`/chat?to=${company.id}`} className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                        <MessageCircle className="w-4 h-4" />{tr("تواصل")}
                    </Link>
                </div>
                {company.about && <p className="max-w-3xl mt-5 text-sm leading-7 text-[var(--text-muted)] font-arabic-body whitespace-pre-wrap">{company.about}</p>}
            </div>
            <section>
                <h2 className="font-arabic font-black text-xl text-[var(--text)] mb-3">{tr("الوظائف المفتوحة")}</h2>
                <div className="space-y-3">
                    {(company.active_jobs || []).map((job) => (
                        <Link key={job.id} to={`/listing/${job.id}`}
                            className="flex items-center justify-between gap-3 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 hover:border-[var(--primary)]/50">
                            <div className="min-w-0">
                                <div className="font-arabic font-bold text-[var(--text)] truncate">{job.title}</div>
                                <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">
                                    {[sectorLabel(job.subcategory), job.city].filter(Boolean).join(" · ")}
                                </div>
                            </div>
                            <PriceDisplay listing={job} />
                        </Link>
                    ))}
                    {(company.active_jobs || []).length === 0 && (
                        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-10 text-center text-[var(--text-muted)] font-arabic-body">
                            {tr("لا وظائف مفتوحة حاليًا في دولتك")}
                        </div>
                    )}
                </div>
            </section>
        </main>
    );
}
