import { useEffect, useState } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { RefreshCw } from "lucide-react";

const inputCls = "w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm text-[var(--text)]";
const sectionCls = "p-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] space-y-3";

/**
 * Site controls (admin controls pack): category disable/order/custom,
 * country pause, announcement banner, auto-moderation rules. Values are
 * stored server-side in db.settings via /admin/controls/{key} and take
 * effect without a deployment.
 */
export default function ControlsPanel() {
    const [catalog, setCatalog] = useState({ disabled: [], order: [], custom: [] });
    const [countries, setCountries] = useState({ disabled: [] });
    const [banner, setBanner] = useState({ enabled: false, text_ar: "", text_en: "", url: "", level: "info" });
    const [moderation, setModeration] = useState({ require_review_new_sellers: false, require_phone_verified: true, min_trust_score: 60 });
    const [lifecycle, setLifecycle] = useState({ renew_coins: 0, reminder_days: 3, default_lifetime_days: 45, masked_numbers: { enabled: false, provider: "", countries: [] } });
    const [saved, setSaved] = useState("");
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);

    const load = async () => {
        setLoading(true); setError("");
        try {
            const [c1, c2, c3, c4, c5] = await Promise.all([
                api.get("/admin/controls/catalog"), api.get("/admin/controls/countries"),
                api.get("/admin/controls/banner"), api.get("/admin/controls/moderation"),
                api.get("/admin/controls/lifecycle"),
            ]);
            if (c1.data?.value && Object.keys(c1.data.value).length) setCatalog({ disabled: [], order: [], custom: [], ...c1.data.value });
            if (c2.data?.value && Object.keys(c2.data.value).length) setCountries({ disabled: [], ...c2.data.value });
            if (c3.data?.value && Object.keys(c3.data.value).length) setBanner((b) => ({ ...b, ...c3.data.value }));
            if (c4.data?.value && Object.keys(c4.data.value).length) setModeration((m) => ({ ...m, ...c4.data.value }));
            if (c5.data?.value && Object.keys(c5.data.value).length) setLifecycle((m) => ({ ...m, ...c5.data.value, masked_numbers: { ...m.masked_numbers, ...(c5.data.value.masked_numbers || {}) } }));
        } catch (e) { setError(e?.response?.data?.detail || tr("تعذر تحميل البيانات")); }
        finally { setLoading(false); }
    };
    useEffect(() => { load(); }, []);

    const save = async (key, value) => {
        setSaved(""); setError("");
        try { await api.put(`/admin/controls/${key}`, { value }); setSaved(tr("تم حفظ التحكمات")); }
        catch (e) { setError(e?.response?.data?.detail || tr("تعذر حفظ البيانات")); }
    };

    if (loading) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    const csv = (arr) => (arr || []).join(", ");
    const parseCsv = (v) => v.split(",").map((x) => x.trim()).filter(Boolean);

    return (
        <div className="space-y-4" data-testid="admin-controls-panel">
            <div className="flex items-center justify-between">
                <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("تحكمات الموقع")}</h2>
                <button onClick={load} className="p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}><RefreshCw className="w-4 h-4" /></button>
            </div>
            {error && <div className="p-3 rounded-xl bg-red-500/10 text-red-600 text-sm">{error}</div>}
            {saved && <div className="p-3 rounded-xl bg-emerald-500/10 text-emerald-600 text-sm">{saved}</div>}

            <section className={sectionCls}>
                <h3 className="font-arabic font-bold text-[var(--text)]">{tr("إدارة الفئات")}</h3>
                <label className="block text-xs text-[var(--text-muted)]">{tr("فئات معطلة")}
                    <input dir="ltr" className={inputCls} value={csv(catalog.disabled)} onChange={(e) => setCatalog({ ...catalog, disabled: parseCsv(e.target.value) })} placeholder="jobs, services" />
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("ترتيب التدوير")}
                    <input dir="ltr" className={inputCls} value={csv(catalog.order)} onChange={(e) => setCatalog({ ...catalog, order: parseCsv(e.target.value) })} placeholder="cars, realestate, phones" />
                </label>
                <button onClick={() => save("catalog", catalog)} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 text-xs font-bold">{tr("حفظ التحكمات")}</button>
            </section>

            <section className={sectionCls}>
                <h3 className="font-arabic font-bold text-[var(--text)]">{tr("دول متوقفة")}</h3>
                <input dir="ltr" className={inputCls} value={csv(countries.disabled)} onChange={(e) => setCountries({ disabled: parseCsv(e.target.value.toUpperCase()) })} placeholder="QA, BH" />
                <button onClick={() => save("countries", countries)} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 text-xs font-bold">{tr("حفظ التحكمات")}</button>
            </section>

            <section className={sectionCls}>
                <h3 className="font-arabic font-bold text-[var(--text)]">{tr("بانر الإعلانات والصيانة")}</h3>
                <label className="inline-flex items-center gap-2 text-sm text-[var(--text)]">
                    <input type="checkbox" checked={!!banner.enabled} onChange={(e) => setBanner({ ...banner, enabled: e.target.checked })} />{tr("مفعّل")}
                </label>
                <input className={inputCls} value={banner.text_ar || ""} onChange={(e) => setBanner({ ...banner, text_ar: e.target.value })} placeholder={tr("نص البانر بالعربية")} />
                <input dir="ltr" className={inputCls} value={banner.text_en || ""} onChange={(e) => setBanner({ ...banner, text_en: e.target.value })} placeholder={tr("نص البانر بالإنجليزية")} />
                <input dir="ltr" className={inputCls} value={banner.url || ""} onChange={(e) => setBanner({ ...banner, url: e.target.value })} placeholder={tr("رابط البانر (اختياري)")} />
                <button onClick={() => save("banner", banner)} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 text-xs font-bold">{tr("حفظ التحكمات")}</button>
            </section>

            <section className={sectionCls}>
                <h3 className="font-arabic font-bold text-[var(--text)]">{tr("قواعد المراجعة التلقائية")}</h3>
                <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                    <input type="checkbox" checked={!!moderation.require_review_new_sellers} onChange={(e) => setModeration({ ...moderation, require_review_new_sellers: e.target.checked })} />
                    {tr("مراجعة إعلانات البائعين الجدد يدويًا")}
                </label>
                <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                    <input type="checkbox" checked={moderation.require_phone_verified !== false} onChange={(e) => setModeration({ ...moderation, require_phone_verified: e.target.checked })} />
                    {tr("اشتراط جوال موثّق للإعفاء من المراجعة")}
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("الحد الأدنى لنقاط الثقة")}
                    <input type="number" min="0" max="100" className={inputCls} value={moderation.min_trust_score ?? 60} onChange={(e) => setModeration({ ...moderation, min_trust_score: Number(e.target.value) })} />
                </label>
                <button onClick={() => save("moderation", moderation)} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 text-xs font-bold">{tr("حفظ التحكمات")}</button>
            </section>

            <section className={sectionCls} data-testid="admin-lifecycle-controls">
                <h3 className="font-arabic font-bold text-[var(--text)]">{tr("انتهاء الإعلانات وتجديدها")}</h3>
                <label className="block text-xs text-[var(--text-muted)]">{tr("مدة الإعلان الافتراضية (يوم)")}
                    <input type="number" min="1" max="365" className={inputCls} value={lifecycle.default_lifetime_days ?? 45} onChange={(e) => setLifecycle({ ...lifecycle, default_lifetime_days: Number(e.target.value) })} />
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("تذكير قبل الانتهاء (يوم)")}
                    <input type="number" min="0" max="30" className={inputCls} value={lifecycle.reminder_days ?? 3} onChange={(e) => setLifecycle({ ...lifecycle, reminder_days: Number(e.target.value) })} />
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("تكلفة التجديد بالنقاط (0 = مجاني)")}
                    <input type="number" min="0" className={inputCls} value={lifecycle.renew_coins ?? 0} onChange={(e) => setLifecycle({ ...lifecycle, renew_coins: Number(e.target.value) })} />
                </label>
                <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                    <input type="checkbox" checked={!!lifecycle.masked_numbers?.enabled} onChange={(e) => setLifecycle({ ...lifecycle, masked_numbers: { ...lifecycle.masked_numbers, enabled: e.target.checked } })} />
                    {tr("الرقم المقنّع (يتطلب مزوّد اتصالات — غير مفعّل افتراضيًا)")}
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("مزود الرقم المقنّع")}
                    <input dir="ltr" className={inputCls} value={lifecycle.masked_numbers?.provider || ""} onChange={(e) => setLifecycle({ ...lifecycle, masked_numbers: { ...lifecycle.masked_numbers, provider: e.target.value } })} placeholder="provider-name" />
                </label>
                <button onClick={() => save("lifecycle", lifecycle)} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 text-xs font-bold">{tr("حفظ التحكمات")}</button>
            </section>
        </div>
    );
}
