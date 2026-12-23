import { useState, useEffect, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Trash2, Plus, Globe, Eye, MousePointerClick, Pencil } from "lucide-react";
import { confirmDialog, promptDialog } from "@/lib/appDialog";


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

const PLACEMENTS=["home_top","home_middle","home_bottom","listing_bottom","sidebar"];
const AD_TYPES=["image","iframe"];
const normAd=(a)=>{if(!isObj(a))return null;const id=safeId(a.id);if(!id)return null;return{id,title:safeText(a.title,200),image_url:safeUrl(a.image_url),link_url:safeUrl(a.link_url),iframe_url:safeUrl(a.iframe_url),placement:PLACEMENTS.includes(a.placement)?a.placement:"home_top",ad_type:AD_TYPES.includes(a.ad_type)?a.ad_type:"image",country_code:safeCountry(a.country_code),active:a.active!==false,iframe_width:clampInt(a.iframe_width,50,2000,300),iframe_height:clampInt(a.iframe_height,50,2000,250),impressions:clampInt(a.impressions,0,1000000000,0),clicks:clampInt(a.clicks,0,1000000000,0),ctr:safeNum(a.ctr,0,100)};};
const normAds=(d)=>{const items=Array.isArray(d)?d:Array.isArray(d?.items)?d.items:[];return items.map(normAd).filter(Boolean).slice(0,500);};
const adPayload=(f)=>{const o=isObj(f)?f:{};return{title:safeText(o.title,200).trim(),image_url:safeUrl(o.image_url),link_url:safeUrl(o.link_url),placement:PLACEMENTS.includes(o.placement)?o.placement:"home_top",active:o.active!==false,country_code:safeCountry(o.country_code)||null,ad_type:AD_TYPES.includes(o.ad_type)?o.ad_type:"image",iframe_url:safeUrl(o.iframe_url),iframe_width:clampInt(o.iframe_width,50,2000,300),iframe_height:clampInt(o.iframe_height,50,2000,250)};};
const adForm=(a)=>{const n=normAd(a);return n?{title:n.title,image_url:n.image_url,link_url:n.link_url,placement:n.placement,active:n.active,country_code:n.country_code,ad_type:n.ad_type,iframe_url:n.iframe_url,iframe_width:n.iframe_width,iframe_height:n.iframe_height}:null;};

export default function AdsPanel() {
    const [ads, setAds] = useState([]);
    const [showForm, setShowForm] = useState(false);
    const initForm = { title: "", image_url: "", link_url: "", placement: "home_top", active: true, country_code: "", ad_type: "image", iframe_url: "", iframe_width: 300, iframe_height: 250 };
    const [form, setForm] = useState(initForm);
    const [editingId, setEditingId] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const busyRef = useRef(false);
    const loadSeq = useRef(0);
    const reload = () => {
        const seq = ++loadSeq.current;
        return api.get("/admin/ads")
            .then(({ data }) => { if (seq === loadSeq.current) setAds(normAds(data)); })
            .catch((e) => { if (seq === loadSeq.current) { setAds([]); setError(errText(e, "")); } });
    };
    useEffect(() => { reload(); }, []);
    const create = async (e) => {
        e.preventDefault();
        if (busyRef.current) return;
        const payload = adPayload(form);
        const rawUrl = (v) => typeof v === "string" && v.trim() !== "";
        if (payload.ad_type === "image" && !payload.image_url) { setError(tr("رابط الصورة (https://...)")); return; }
        if (payload.ad_type === "iframe" && !payload.iframe_url) { setError(tr("رابط iframe الكامل (https://trip.com/...)")); return; }
        if (rawUrl(form.link_url) && !payload.link_url) { setError(tr("رابط عند الضغط (اختياري)")); return; }
        busyRef.current = true; setBusy(true); setError("");
        try {
            const id = safeId(editingId);
            if (id) await api.put(`/admin/ads/${encodeURIComponent(id)}`, payload);
            else await api.post("/admin/ads", payload);
            setForm(initForm);
            setEditingId(null);
            setShowForm(false);
            reload();
        } catch (err) { setError(errText(err, "")); }
        finally { busyRef.current = false; setBusy(false); }
    };
    const startEdit = (a) => {
        const f = adForm(a);
        if (!f) return;
        setEditingId(safeId(a.id));
        setForm(f);
        setError("");
        setShowForm(true);
    };
    const useTripBanner = () => {
        setForm({ ...form, ad_type: "iframe", iframe_url: "https://www.trip.com/partners/ad/DB16696577?Allianceid=8199633&SID=309959147&trip_sub1=alhraj", iframe_width: 300, iframe_height: 250, title: form.title || "Trip.com - حجز طيران وفنادق" }); // i18n-data: stored ad title default
    };
    const remove = async (id) => {
        const safe = safeId(id);
        if (!safe || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try {
            if (!await confirmDialog(tr("حذف الإعلان؟"))) return;
            await api.delete(`/admin/ads/${encodeURIComponent(safe)}`);
            reload();
        } catch (err) { setError(errText(err, "")); }
        finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <div className="space-y-3">
            <button type="button" data-testid="new-ad-btn" onClick={() => setShowForm(!showForm)} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 min-h-12 rounded-full font-arabic font-bold text-sm flex items-center gap-2"><Plus className="w-4 h-4" />{tr(" إضافة بنر إعلاني")}</button>
            {error && <p className="text-sm font-arabic-body text-[var(--danger)]" role="alert">{error}</p>}
            {showForm && (
                <form onSubmit={create} className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] space-y-3 font-arabic-body">
                    {/* Type toggle */}
                    <div className="flex gap-2">
                        <button type="button" onClick={() => setForm({ ...form, ad_type: "image" })} data-testid="ad-type-image" className={`flex-1 py-2 min-h-12 rounded-full text-xs font-arabic font-bold ${form.ad_type === "image" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface-elevated)] text-[var(--text)]"}`}>{tr("صورة بنر")}</button>
                        <button type="button" onClick={() => setForm({ ...form, ad_type: "iframe" })} data-testid="ad-type-iframe" className={`flex-1 py-2 min-h-12 rounded-full text-xs font-arabic font-bold ${form.ad_type === "iframe" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface-elevated)] text-[var(--text)]"}`}>{tr("بنر iframe (Trip.com)")}</button>
                    </div>
                    <input aria-label={tr("عنوان الإعلان")} data-testid="ad-title-input" required value={form.title} maxLength={200} onChange={(e) => setForm({ ...form, title: e.target.value.slice(0, 200) })} placeholder={tr("عنوان الإعلان")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 min-h-12 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />

                    {form.ad_type === "image" ? (
                        <>
                            <input aria-label={tr("رابط الصورة (https://...)")} data-testid="ad-image-input" required value={form.image_url} maxLength={1000} onChange={(e) => setForm({ ...form, image_url: e.target.value.slice(0, 1000) })} placeholder={tr("رابط الصورة (https://...)")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 min-h-12 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />
                            <input aria-label={tr("رابط عند الضغط (اختياري)")} value={form.link_url} maxLength={1000} onChange={(e) => setForm({ ...form, link_url: e.target.value.slice(0, 1000) })} placeholder={tr("رابط عند الضغط (اختياري)")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 min-h-12 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />
                        </>
                    ) : (
                        <>
                            <button type="button" onClick={useTripBanner} data-testid="use-trip-default-btn" className="w-full bg-gradient-to-r from-[#287DFA] to-[#0F58D6] text-white py-2 min-h-12 rounded-xl text-xs font-arabic font-bold">{tr("استخدام بنر Trip.com الافتراضي")}</button>
                            <input aria-label={tr("رابط iframe الكامل (https://trip.com/...)")} data-testid="ad-iframe-url-input" required value={form.iframe_url} maxLength={1000} onChange={(e) => setForm({ ...form, iframe_url: e.target.value.slice(0, 1000) })} placeholder={tr("رابط iframe الكامل (https://trip.com/...)")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 min-h-12 text-sm border border-[var(--border)] text-[var(--text)] outline-none ltr-text" dir="ltr" />
                            <div className="grid grid-cols-2 gap-2">
                                <input aria-label={tr("العرض (px)")} type="number" min="50" max="2000" step="1" inputMode="numeric" value={form.iframe_width} onChange={(e) => setForm({ ...form, iframe_width: e.target.value.slice(0, 4) })} placeholder={tr("العرض (px)")} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 min-h-12 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />
                                <input aria-label={tr("الارتفاع (px)")} type="number" min="50" max="2000" step="1" inputMode="numeric" value={form.iframe_height} onChange={(e) => setForm({ ...form, iframe_height: e.target.value.slice(0, 4) })} placeholder={tr("الارتفاع (px)")} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 min-h-12 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />
                            </div>
                            <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("💡 احصل على رابط البنر من لوحة Trip.com → Banner Creation → انسخ الـ src من iframe.")}</p>
                        </>
                    )}

                    <select aria-label={tr("موضع الإعلان")} value={PLACEMENTS.includes(form.placement) ? form.placement : "home_top"} onChange={(e) => setForm({ ...form, placement: e.target.value })} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 min-h-12 text-sm border border-[var(--border)] text-[var(--text)] outline-none">
                        <option value="home_top">{tr("الرئيسية - أعلى")}</option>
                        <option value="home_middle">{tr("الرئيسية - وسط")}</option>
                        <option value="home_bottom">{tr("الرئيسية - أسفل")}</option>
                        <option value="listing_bottom">{tr("صفحة المنتج - أسفل")}</option>
                        <option value="sidebar">{tr("شريط جانبي")}</option>
                    </select>
                    <button type="submit" disabled={busy} className="bg-[var(--success)] text-white px-4 py-2 min-h-12 rounded-full disabled:opacity-50 font-arabic font-bold text-sm">{tr("حفظ")}</button>
                </form>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {ads.map((a) => (
                    <div key={a.id} className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                        {a.ad_type === "iframe" ? (
                            <div className="w-full h-32 bg-gradient-to-br from-[#287DFA]/20 to-[#0F58D6]/30 flex items-center justify-center">
                                <span className="text-[var(--primary-hover)] font-arabic font-bold text-sm flex items-center gap-1.5"><Globe className="w-4 h-4" /> iframe ({a.iframe_width}×{a.iframe_height})</span>
                            </div>
                        ) : (
                            {a.image_url ? <img src={a.image_url} alt={a.title} loading="lazy" decoding="async" width={480} height={128} className="w-full h-32 object-cover" /> : <div className="w-full h-32 bg-[var(--surface-elevated)] flex items-center justify-center"><Globe className="w-6 h-6 text-[var(--text-muted)]" /></div>}
                        )}
                        <div className="p-3 flex items-center justify-between">
                            <div className="min-w-0 flex-1">
                                <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{a.title}</div>
                                <div className="text-xs text-[var(--text-muted)] font-arabic-body">{a.placement} • {a.ad_type || "image"}</div>
                                <div className="flex gap-3 mt-1 text-xs font-latin">
                                    <span className="text-[var(--text-muted)] flex items-center gap-1"><Eye className="w-3.5 h-3.5" /> {a.impressions || 0}</span>
                                    <span className="text-[var(--text-muted)] flex items-center gap-1"><MousePointerClick className="w-3.5 h-3.5" /> {a.clicks || 0}</span>
                                    <span className="font-bold text-[var(--primary)]">CTR {a.ctr || 0}%</span>
                                </div>
                            </div>
                            <span className="flex gap-1 shrink-0">
                                <button type="button" disabled={busy} data-testid={`edit-ad-${a.id}`} aria-label={tr("تعديل")} onClick={() => startEdit(a)} className="text-[var(--primary)] min-w-12 min-h-12 flex items-center justify-center"><Pencil className="w-4 h-4" /></button>
                                <button type="button" disabled={busy} data-testid={`del-ad-${a.id}`} aria-label={tr("حذف")} onClick={() => remove(a.id)} className="text-red-500 min-w-12 min-h-12 flex items-center justify-center"><Trash2 className="w-4 h-4" /></button>
                            </span>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}

