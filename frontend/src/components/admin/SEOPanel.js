import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { SearchIcon } from "lucide-react";

export default function SEOPanel() {
    const [seo, setSeo] = useState(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        api.get("/admin/seo").then(({ data }) => setSeo(data)).catch(() => setSeo({
            site_title: "الحراج بلس | بيع و اشتري", // i18n-data: stored site content default, admin-editable
            site_description: "أكبر سوق رقمي للخليج العربي", // i18n-data: stored site content default, admin-editable
            meta_keywords: "حراج, بيع, شراء, السعودية, الخليج", // i18n-data: stored site content default, admin-editable
            og_image: "/logo-haraj.png",
            sitemap_url: "/sitemap.xml",
            robots_txt: "User-agent: *\nAllow: /",
        }));
    }, []);
    const save = async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.post("/admin/seo", seo);
            toast.success(tr("✅ تم حفظ إعدادات SEO"));
        } catch (_) { toast.error(tr("فشل الحفظ")); } finally { setBusy(false); }
    };
    if (!seo) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    return (
        <form onSubmit={save} className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)] space-y-3">
            <h3 className="font-arabic font-black text-lg text-[var(--text)] mb-2 flex items-center gap-2"><SearchIcon className="w-5 h-5 text-[var(--primary)]" /> {tr("إعدادات SEO ومحركات البحث")}</h3>
            <SEOField label={tr("عنوان الموقع (Title)")} value={seo.site_title} onChange={(v) => setSeo({ ...seo, site_title: v })} testid="seo-title" />
            <SEOField label={tr("الوصف (Meta Description)")} value={seo.site_description} onChange={(v) => setSeo({ ...seo, site_description: v })} testid="seo-description" textarea />
            <SEOField label={tr("الكلمات المفتاحية")} value={seo.meta_keywords} onChange={(v) => setSeo({ ...seo, meta_keywords: v })} testid="seo-keywords" />
            <SEOField label={tr("صورة OpenGraph")} value={seo.og_image} onChange={(v) => setSeo({ ...seo, og_image: v })} testid="seo-og" />
            <SEOField label="robots.txt" value={seo.robots_txt} onChange={(v) => setSeo({ ...seo, robots_txt: v })} testid="seo-robots" textarea />
            <div className="flex gap-2 pt-2">
                <button type="submit" disabled={busy} data-testid="seo-save-btn" className="bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] px-5 py-2 rounded-xl font-arabic font-bold text-sm">{busy ? tr("حفظ...") : tr("حفظ الإعدادات")}</button>
                <a href="/sitemap.xml" target="_blank" rel="noreferrer" className="bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 rounded-xl font-arabic font-bold text-sm border border-[var(--border)]">{tr("عرض sitemap.xml")}</a>
            </div>
        </form>
    );
}

function SEOField({ label, value, onChange, testid, textarea }) {
    return (
        <div>
            <label className="block text-xs font-arabic font-bold text-[var(--text)] mb-1">{label}</label>
            {textarea ? (
                <textarea aria-label={label} data-testid={testid} value={value || ""} onChange={(e) => onChange(e.target.value)} rows={3} className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl p-2.5 text-sm font-mono" />
            ) : (
                <input aria-label={label} data-testid={testid} value={value || ""} onChange={(e) => onChange(e.target.value)} className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl p-2.5 text-sm font-arabic-body" />
            )}
        </div>
    );
}

