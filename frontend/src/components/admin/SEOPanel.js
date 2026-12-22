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
            og_image: "/logo-haraj-512.png",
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
            <KeywordEvidence />
            <DealPostGenerator />
        </form>
    );
}

// Phase1 audit: admin surfaces for the keyword-evidence report and the
// manual deal-post generator (backend existed, panel UI did not).
// Evidence rows are candidates only — a human maps them; nothing here
// publishes. Deal posts are manual-share only, never auto-posted.
function KeywordEvidence() {
    const [rows, setRows] = useState(null);
    const [cc, setCc] = useState("");
    const load = async () => {
        try {
            const { data } = await api.get("/admin/reports/keyword-evidence", {
                params: cc ? { country_code: cc, limit: 50 } : { limit: 50 },
            });
            setRows(data.terms || []);
        } catch (_) { toast.error(tr("تعذر تحميل البيانات")); }
    };
    return (
        <div data-testid="admin-keyword-evidence" className="border-t border-[var(--border)] pt-4 space-y-2">
            <h4 className="font-arabic font-black text-sm text-[var(--text)]">{tr("أدلة كلمات البحث")}</h4>
            <div className="flex gap-2">
                <input aria-label={tr("الدولة")} value={cc} maxLength={2}
                    onChange={(e) => setCc(e.target.value.toUpperCase())}
                    placeholder="SA" dir="ltr"
                    className="w-24 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm" />
                <button type="button" onClick={load} data-testid="keyword-evidence-load"
                    className="bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 rounded-xl font-arabic font-bold text-sm border border-[var(--border)] min-h-11">
                    {tr("تحديث")}
                </button>
            </div>
            {rows?.length === 0 && (
                <p className="text-sm font-arabic-body text-[var(--text-muted)]">{tr("لا بيانات كافية بعد")}</p>
            )}
            {(rows || []).map((r, i) => (
                <div key={i} className="flex flex-wrap gap-2 text-sm font-arabic-body text-[var(--text)] border-b border-[var(--border)] pb-1">
                    <span className="font-bold">{r.keyword_ar}</span>
                    <span>{r.country || "—"}</span>
                    <span dir="ltr">{r.count}</span>
                    <span className="text-[var(--text-muted)]">{r.status}</span>
                </div>
            ))}
        </div>
    );
}

function DealPostGenerator() {
    const [listingId, setListingId] = useState("");
    const [channel, setChannel] = useState("whatsapp");
    const [post, setPost] = useState(null);
    const generate = async () => {
        if (!listingId.trim()) return;
        try {
            const { data } = await api.get(
                `/admin/seo/deal-post/${encodeURIComponent(listingId.trim())}`,
                { params: { channel } });
            setPost(data);
        } catch (_) { toast.error(tr("الإعلان غير موجود")); setPost(null); }
    };
    return (
        <div data-testid="admin-deal-post" className="border-t border-[var(--border)] pt-4 space-y-2">
            <h4 className="font-arabic font-black text-sm text-[var(--text)]">{tr("منشور صفقة للمشاركة اليدوية")}</h4>
            <div className="flex flex-wrap gap-2">
                <input aria-label={tr("معرّف الإعلان")} value={listingId}
                    onChange={(e) => setListingId(e.target.value)} dir="ltr"
                    className="flex-1 min-w-[200px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm" />
                <select aria-label={tr("مشاركة")} value={channel}
                    onChange={(e) => setChannel(e.target.value)}
                    className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm">
                    {["whatsapp", "telegram", "x", "facebook"].map((c) => (
                        <option key={c} value={c}>{c}</option>
                    ))}
                </select>
                <button type="button" onClick={generate} data-testid="deal-post-generate"
                    className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl font-arabic font-bold text-sm min-h-11">
                    {tr("إنشاء المنشور")}
                </button>
            </div>
            {post && (
                <div className="space-y-2">
                    <textarea aria-label={tr("منشور صفقة للمشاركة اليدوية")} readOnly rows={5}
                        value={post.text || ""} data-testid="deal-post-text"
                        className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl p-2.5 text-sm font-arabic-body" />
                    <div className="flex flex-wrap gap-2">
                        <button type="button" data-testid="deal-post-copy"
                            onClick={async () => {
                                try {
                                    if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
                                    await navigator.clipboard.writeText(post.text || "");
                                } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
                            }}
                            className="bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 rounded-xl font-arabic font-bold text-sm border border-[var(--border)] min-h-11">
                            {tr("نسخ النص")}
                        </button>
                        {Object.entries(post.share_intents || {}).map(([name, url]) => (
                            <a key={name} href={url} target="_blank" rel="noreferrer"
                                className="bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 rounded-xl font-arabic font-bold text-sm border border-[var(--border)]">
                                {name}
                            </a>
                        ))}
                    </div>
                </div>
            )}
        </div>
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

