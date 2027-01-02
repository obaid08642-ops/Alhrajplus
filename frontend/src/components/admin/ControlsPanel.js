import { useEffect, useRef, useState } from "react";
import api, { clearSemiStaticCache } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Icon } from "../../components/ui";
import AdminLoadError from "@/components/admin/AdminLoadError";

const inputCls = "w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 min-h-12 text-sm text-[var(--text)]";
const sectionCls = "p-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] space-y-3";

/**
 * Site controls (admin controls pack): category disable/order/custom,
 * country pause, announcement banner, auto-moderation rules. Values are
 * stored server-side in db.settings via /admin/controls/{key} and take
 * effect without a deployment.
 */

// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const clampInt=(v,min,max,fb)=>{if(v===""||v==null||typeof v==="boolean")return fb;const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,Math.floor(n))):fb;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const isObj=(v)=>!!v&&typeof v==="object"&&!Array.isArray(v);
const safeList=(v,max=50)=>Array.isArray(v)?v.filter((x)=>isObj(x)).slice(0,max):[];
const safeCodes=(v)=>Array.isArray(v)?v.map((x)=>safeText(x,64)).filter(Boolean).slice(0,20):[];
const errText=(e,fb)=>safeText(e?.response?.data?.detail,300)||fb;
const safeUrl=(v)=>{const t=typeof v==="string"?v.trim():"";if(!t||t.length>1000||t.includes("\\")||/[\u0000-\u0020]/.test(t))return "";if(/^\/[A-Za-z0-9._~%/-]*(\?[A-Za-z0-9._~%&=+-]*)?$/.test(t)&&!t.startsWith("//"))return t;try{const u=new URL(t);return u.protocol==="https:"&&!u.username&&!u.password?t:"";}catch{return "";}};
const safeCountry=(v)=>{const s=typeof v==="string"?v.trim().toUpperCase():"";return /^[A-Z]{2}$/.test(s)?s:"";};
// safe-helpers-end

const csvList=(v,max=100,pattern=null)=>{if(!Array.isArray(v))return [];const out=[];for(const x of v){const t=safeText(x,80).trim();if(!t||(pattern&&!pattern.test(t))||out.includes(t))continue;out.push(t);if(out.length>=max)break;}return out;};
const normCatalog=(v)=>{const o=isObj(v)?v:{};return{disabled:csvList(o.disabled,100,/^[A-Za-z0-9._~-]+$/),order:csvList(o.order,100,/^[A-Za-z0-9._~-]+$/),custom:safeList(o.custom,100)};};
const normCountries=(v)=>{const o=isObj(v)?v:{};return{disabled:csvList((Array.isArray(o.disabled)?o.disabled:[]).map((x)=>safeText(x,80).trim().toUpperCase()),250,/^[A-Z]{2}$/)};};
const BANNER_LEVELS=["info","warning","success","danger","error"];
const normBannerMs=(v)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)&&n>0&&n<=4102444800000?Math.floor(n):null;};
// starts_at/ends_at round-trip: dropping them here silently erased a
// scheduled window on every panel save.
const normBanner=(v)=>{const o=isObj(v)?v:{};const b={enabled:o.enabled===true,text_ar:safeText(o.text_ar,300),text_en:safeText(o.text_en,300),url:safeUrl(o.url),level:BANNER_LEVELS.includes(o.level)?o.level:"info"};const s=normBannerMs(o.starts_at),e=normBannerMs(o.ends_at);if(s!==null)b.starts_at=s;if(e!==null)b.ends_at=e;return b;};
const bannerLocalInput=(ms)=>{if(!ms)return "";const d=new Date(ms);const p=(n)=>String(n).padStart(2,"0");return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;};
const bannerFromLocalInput=(v)=>{const t=typeof v==="string"&&v?new Date(v).getTime():NaN;return Number.isFinite(t)?t:null;};
const normModeration=(v)=>{const o=isObj(v)?v:{};return{require_review_new_sellers:o.require_review_new_sellers===true,require_phone_verified:o.require_phone_verified!==false,min_trust_score:clampInt(o.min_trust_score,0,100,60)};};
const normLifetimes=(v)=>{const o=isObj(v)?v:{};const out={};for(const[k,days]of Object.entries(o).slice(0,100)){const key=safeText(k,80).trim().toLowerCase();if(/^[a-z0-9][a-z0-9_-]{0,79}$/.test(key))out[key]=clampInt(days,1,365,45);}return out;};
// lifetimes round-trip: dropping them here silently erased the stored
// per-category lifetimes on every panel save (banner-window class).
const normLifecycle=(v)=>{const o=isObj(v)?v:{};const m=isObj(o.masked_numbers)?o.masked_numbers:{};return{lifetimes:normLifetimes(o.lifetimes),reminder_days:clampInt(o.reminder_days,0,30,3),default_lifetime_days:clampInt(o.default_lifetime_days,1,365,45),masked_numbers:{enabled:m.enabled===true,provider:safeText(m.provider,64).trim(),countries:normCountries({disabled:m.countries}).disabled}};};
const normControl=(key,v)=>key==="catalog"?normCatalog(v):key==="countries"?normCountries(v):key==="banner"?normBanner(v):key==="moderation"?normModeration(v):key==="lifecycle"?normLifecycle(v):null;
const csv=(arr)=>Array.isArray(arr)?arr.filter((x)=>typeof x==="string").join(", "):"";
const parseCsv=(v)=>csvList(safeText(v,8000).split(","),100);

export default function ControlsPanel() {
    const [catalog, setCatalog] = useState({ disabled: [], order: [], custom: [] });
    const [countries, setCountries] = useState({ disabled: [] });
    const [banner, setBanner] = useState({ enabled: false, text_ar: "", text_en: "", url: "", level: "info", starts_at: null, ends_at: null });
    const [moderation, setModeration] = useState({ require_review_new_sellers: false, require_phone_verified: true, min_trust_score: 60 });
    const [lifecycle, setLifecycle] = useState({ lifetimes: {}, reminder_days: 3, default_lifetime_days: 45, masked_numbers: { enabled: false, provider: "", countries: [] } });
    const [saved, setSaved] = useState("");
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const [loadedOnce, setLoadedOnce] = useState(false);
    const [busyKeys, setBusyKeys] = useState({});
    const busyRef = useRef(new Set());
    const loadSeq = useRef(0);

    const load = async () => {
        const seq = ++loadSeq.current;
        setLoading(true); setError(""); setLoadError("");
        try {
            const [c1, c2, c3, c4, c5] = await Promise.all([
                api.get("/admin/controls/catalog"), api.get("/admin/controls/countries"),
                api.get("/admin/controls/banner"), api.get("/admin/controls/moderation"),
                api.get("/admin/controls/lifecycle"),
            ]);
            if (seq !== loadSeq.current) return;
            setCatalog(normCatalog(c1.data?.value));
            setCountries(normCountries(c2.data?.value));
            setBanner(normBanner(c3.data?.value));
            setModeration(normModeration(c4.data?.value));
            setLifecycle(normLifecycle(c5.data?.value));
            setLoadedOnce(true);
        } catch (e) { if (seq === loadSeq.current) setLoadError(errText(e, tr("تعذر تحميل البيانات"))); }
        finally { if (seq === loadSeq.current) setLoading(false); }
    };
    useEffect(() => { load(); }, []);

    const save = async (key, value) => {
        const norm = normControl(key, value);
        if (!norm || busyRef.current.has(key)) return;
        if (key === "banner" && typeof value?.url === "string" && value.url.trim() && !norm.url) {
            setSaved(""); setError(tr("رابط البانر (اختياري)")); return;
        }
        if (key === "banner" && norm.starts_at && norm.ends_at && norm.ends_at <= norm.starts_at) {
            setSaved(""); setError(tr("نهاية البانر بعد بدايته")); return;
        }
        busyRef.current.add(key);
        setBusyKeys((b) => ({ ...b, [key]: true }));
        loadSeq.current++;
        setSaved(""); setError("");
        const setters = { catalog: setCatalog, countries: setCountries, banner: setBanner, moderation: setModeration, lifecycle: setLifecycle };
        try {
            await api.put(`/admin/controls/${encodeURIComponent(key)}`, { value: norm });
            // Banner/catalog/countries/lifecycle public reads are
            // semi-static cached: drop them so the save shows now.
            clearSemiStaticCache();
            setters[key](norm);
            setSaved(tr("تم حفظ التحكمات"));
        } catch (e) { setError(errText(e, tr("تعذر حفظ البيانات"))); }
        finally {
            busyRef.current.delete(key);
            setBusyKeys((b) => ({ ...b, [key]: false }));
        }
    };

    if (loading && !loadedOnce) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    // Never present (or let the admin save) local defaults as if they
    // were the server controls after a failed load.
    if (loadError && !loadedOnce) return <AdminLoadError message={loadError} onRetry={load} testId="controls-load-error" />;

    return (
        <div className="space-y-4" data-testid="admin-controls-panel">
            <div className="flex items-center justify-between">
                <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("تحكمات الموقع")}</h2>
                <button type="button" onClick={load} className="p-2 min-w-12 min-h-12 flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}><Icon name="refresh" className="w-4 h-4" /></button>
            </div>
            {error && <div className="p-3 rounded-xl bg-[var(--danger)]/10 text-[var(--danger)] text-sm">{error}</div>}
            {loadError && loadedOnce && <AdminLoadError message={loadError} onRetry={load} testId="controls-load-error" />}
            {saved && <div className="p-3 rounded-xl bg-[var(--success)]/10 text-[var(--success)] text-sm">{saved}</div>}

            <section className={sectionCls}>
                <h3 className="font-arabic font-bold text-[var(--text)]">{tr("إدارة الفئات")}</h3>
                <label className="block text-xs text-[var(--text-muted)]">{tr("فئات معطلة")}
                    <input dir="ltr" className={inputCls} value={csv(catalog.disabled)} maxLength={8000} onChange={(e) => setCatalog({ ...catalog, disabled: parseCsv(e.target.value) })} placeholder="jobs, services" />
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("ترتيب التدوير")}
                    <input dir="ltr" className={inputCls} value={csv(catalog.order)} maxLength={8000} onChange={(e) => setCatalog({ ...catalog, order: parseCsv(e.target.value) })} placeholder="cars, realestate, phones" />
                </label>
                <button type="button" disabled={!!busyKeys.catalog} onClick={() => save("catalog", catalog)} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 min-h-12 text-xs font-bold disabled:opacity-50">{tr("حفظ التحكمات")}</button>
            </section>

            <section className={sectionCls}>
                <h3 className="font-arabic font-bold text-[var(--text)]">{tr("دول متوقفة")}</h3>
                <input aria-label={tr("دول متوقفة")} dir="ltr" className={inputCls} value={csv(countries.disabled)} maxLength={8000} onChange={(e) => setCountries({ disabled: parseCsv(e.target.value.toUpperCase()) })} placeholder="QA, BH" />
                <button type="button" disabled={!!busyKeys.countries} onClick={() => save("countries", countries)} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 min-h-12 text-xs font-bold disabled:opacity-50">{tr("حفظ التحكمات")}</button>
            </section>

            <section className={sectionCls}>
                <h3 className="font-arabic font-bold text-[var(--text)]">{tr("بانر الإعلانات والصيانة")}</h3>
                <label className="inline-flex items-center gap-2 text-sm min-h-12 text-[var(--text)]">
                    <input type="checkbox" checked={!!banner.enabled} onChange={(e) => setBanner({ ...banner, enabled: e.target.checked })} />{tr("مفعّل")}
                </label>
                <input aria-label={tr("نص البانر بالعربية")} className={inputCls} value={banner.text_ar} maxLength={300} onChange={(e) => setBanner({ ...banner, text_ar: e.target.value.slice(0, 300) })} placeholder={tr("نص البانر بالعربية")} />
                <input aria-label={tr("نص البانر بالإنجليزية")} dir="ltr" className={inputCls} value={banner.text_en} maxLength={300} onChange={(e) => setBanner({ ...banner, text_en: e.target.value.slice(0, 300) })} placeholder={tr("نص البانر بالإنجليزية")} />
                <input aria-label={tr("رابط البانر (اختياري)")} dir="ltr" className={inputCls} value={banner.url} maxLength={1000} onChange={(e) => setBanner({ ...banner, url: e.target.value.slice(0, 1000) })} placeholder={tr("رابط البانر (اختياري)")} />
                <label className="block text-xs text-[var(--text-muted)]">{tr("مستوى البانر")}
                    <select aria-label={tr("مستوى البانر")} className={inputCls} value={banner.level} onChange={(e) => setBanner({ ...banner, level: e.target.value })}>
                        <option value="info">{tr("معلومة")}</option>
                        <option value="warning">{tr("تنبيه")}</option>
                        <option value="success">{tr("نجاح")}</option>
                        <option value="danger">{tr("خطر")}</option>
                        <option value="error">{tr("خطأ")}</option>
                    </select>
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("بداية البانر (اختياري)")}
                    <input aria-label={tr("بداية البانر (اختياري)")} type="datetime-local" dir="ltr" className={inputCls} value={bannerLocalInput(banner.starts_at)} onChange={(e) => setBanner({ ...banner, starts_at: bannerFromLocalInput(e.target.value) })} />
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("نهاية البانر (اختياري)")}
                    <input aria-label={tr("نهاية البانر (اختياري)")} type="datetime-local" dir="ltr" className={inputCls} value={bannerLocalInput(banner.ends_at)} onChange={(e) => setBanner({ ...banner, ends_at: bannerFromLocalInput(e.target.value) })} />
                </label>
                <button type="button" disabled={!!busyKeys.banner} onClick={() => save("banner", banner)} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 min-h-12 text-xs font-bold disabled:opacity-50">{tr("حفظ التحكمات")}</button>
            </section>

            <section className={sectionCls}>
                <h3 className="font-arabic font-bold text-[var(--text)]">{tr("قواعد المراجعة التلقائية")}</h3>
                <label className="flex items-center gap-2 text-sm min-h-12 text-[var(--text)]">
                    <input type="checkbox" checked={!!moderation.require_review_new_sellers} onChange={(e) => setModeration({ ...moderation, require_review_new_sellers: e.target.checked })} />
                    {tr("مراجعة إعلانات البائعين الجدد يدويًا")}
                </label>
                <label className="flex items-center gap-2 text-sm min-h-12 text-[var(--text)]">
                    <input type="checkbox" checked={moderation.require_phone_verified !== false} onChange={(e) => setModeration({ ...moderation, require_phone_verified: e.target.checked })} />
                    {tr("اشتراط جوال موثّق للإعفاء من المراجعة")}
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("الحد الأدنى لنقاط الثقة")}
                    <input type="number" min="0" max="100" className={inputCls} value={moderation.min_trust_score} inputMode="numeric" onChange={(e) => setModeration({ ...moderation, min_trust_score: e.target.value.slice(0, 3) })} />
                </label>
                <button type="button" disabled={!!busyKeys.moderation} onClick={() => save("moderation", moderation)} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 min-h-12 text-xs font-bold disabled:opacity-50">{tr("حفظ التحكمات")}</button>
            </section>

            <section className={sectionCls} data-testid="admin-lifecycle-controls">
                <h3 className="font-arabic font-bold text-[var(--text)]">{tr("انتهاء الإعلانات وتجديدها")}</h3>
                {/* Listing expiry is the free 24h renew model for
                    everyone; lifetime/reminder values round-trip in
                    the stored document but are not editable here —
                    presenting them as working controls was false. */}
                {/* Renewal is always free (owner model); no renew charge exists to configure. */}
                <label className="flex items-center gap-2 text-sm min-h-12 text-[var(--text)]">
                    <input type="checkbox" checked={lifecycle.masked_numbers.enabled} onChange={(e) => setLifecycle({ ...lifecycle, masked_numbers: { ...lifecycle.masked_numbers, enabled: e.target.checked } })} />
                    {tr("الرقم المقنّع (يتطلب مزوّد اتصالات — غير مفعّل افتراضيًا)")}
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("مزود الرقم المقنّع")}
                    <input dir="ltr" className={inputCls} value={lifecycle.masked_numbers.provider} maxLength={64} onChange={(e) => setLifecycle({ ...lifecycle, masked_numbers: { ...lifecycle.masked_numbers, provider: e.target.value.slice(0, 64) } })} placeholder="provider-name" />
                </label>
                <label className="block text-xs text-[var(--text-muted)]">{tr("دول الرقم المقنّع")}
                    <input aria-label={tr("دول الرقم المقنّع")} dir="ltr" className={inputCls} value={csv(lifecycle.masked_numbers.countries)} maxLength={8000} onChange={(e) => setLifecycle({ ...lifecycle, masked_numbers: { ...lifecycle.masked_numbers, countries: parseCsv(e.target.value.toUpperCase()) } })} placeholder="EG, SA" />
                </label>
                <button type="button" disabled={!!busyKeys.lifecycle} onClick={() => save("lifecycle", lifecycle)} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 min-h-12 text-xs font-bold disabled:opacity-50">{tr("حفظ التحكمات")}</button>
            </section>
        </div>
    );
}
