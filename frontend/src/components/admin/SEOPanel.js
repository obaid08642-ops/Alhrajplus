import { useRef, useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { SearchIcon } from "lucide-react";
import AdminLoadError from "@/components/admin/AdminLoadError";


// safe-helpers-start
const safeText=(v,max=300)=>typeof v==="string"?v.slice(0,max):typeof v==="number"&&Number.isFinite(v)?String(v).slice(0,max):"";
const safeNum=(v,min=0,max=1000000000)=>{const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):0;};
const safeId=(v)=>{const s=safeText(v,128).trim();return /^[A-Za-z0-9._~-]+$/.test(s)?s:"";};
const safeList=(v,max=50)=>Array.isArray(v)?v.filter((x)=>x&&typeof x==="object"&&!Array.isArray(x)).slice(0,max):[];
const safeCodes=(v)=>Array.isArray(v)?v.map((x)=>safeText(x,64)).filter(Boolean).slice(0,20):[];
const errText=(e,fb)=>safeText(e?.response?.data?.detail,300)||fb;
// safe-helpers-end

const safeUrl=(v)=>{const t=safeText(v,500).trim();if(!t||t.includes("\\")||/[\u0000-\u0020]/.test(t))return "";if(/^\/[A-Za-z0-9._~%/-]*$/.test(t)&&!t.startsWith("//"))return t;try{const u=new URL(t);return u.protocol==="https:"&&!u.username&&!u.password?t:"";}catch{return "";}};
const normSeo=(d)=>{const o=d&&typeof d==="object"&&!Array.isArray(d)?d:{};return{site_title:safeText(o.site_title,200),site_description:safeText(o.site_description,500),meta_keywords:safeText(o.meta_keywords,500),og_image:safeUrl(o.og_image),sitemap_url:"/sitemap.xml",robots_txt:safeText(o.robots_txt,5000)};};
export default function SEOPanel() {
    const [seo, setSeo] = useState(null);
    const [busy, setBusy] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [reloadTick, setReloadTick] = useState(0);
    const busyRef = useRef(false);
    const dirtyRef = useRef(false);
    const edit = (patch) => { dirtyRef.current = true; setSeo((p) => ({ ...(p || normSeo(null)), ...patch })); };
    useEffect(() => {
        let live = true;
        setLoadError("");
        api.get("/admin/seo").then(({ data }) => { if (live && !dirtyRef.current) setSeo(normSeo(data)); })
            .catch((e) => { if (live && !dirtyRef.current) setLoadError(errText(e, tr("تعذر تحميل البيانات"))); });
        return () => { live = false; };
    }, [reloadTick]);
    const save = async (e) => {
        e.preventDefault();
        if (busyRef.current || !seo) return;
        busyRef.current = true; setBusy(true);
        try {
            // Only the four fields the edge shell consumes are
            // saved; robots_txt is generated server-side and
            // sitemap_url is fixed -- sending them stored dead
            // values the server now rejects (post-768 audit).
            const { site_title, site_description, meta_keywords, og_image } = normSeo(seo);
            await api.post("/admin/seo", { settings: { site_title, site_description, meta_keywords, og_image } });
            dirtyRef.current = false;
            toast.success(tr("تم حفظ إعدادات SEO"));
        } catch (_) { toast.error(tr("فشل الحفظ")); } finally { busyRef.current = false; setBusy(false); }
    };
    if (!seo) return loadError
        ? <AdminLoadError message={loadError} onRetry={() => setReloadTick((t) => t + 1)} testId="seo-load-error" />
        : <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    return (
        <form onSubmit={save} className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)] space-y-3">
            <h3 className="font-arabic font-black text-lg text-[var(--text)] mb-2 flex items-center gap-2"><SearchIcon className="w-5 h-5 text-[var(--primary-text)]" /> {tr("إعدادات SEO ومحركات البحث")}</h3>
            <SEOField label={tr("عنوان الموقع (Title)")} value={seo.site_title} onChange={(v) => edit({ site_title: v.slice(0, 200) })} testid="seo-title" />
            <SEOField label={tr("الوصف (Meta Description)")} value={seo.site_description} onChange={(v) => edit({ site_description: v.slice(0, 500) })} testid="seo-description" textarea />
            <SEOField label={tr("الكلمات المفتاحية")} value={seo.meta_keywords} onChange={(v) => edit({ meta_keywords: v.slice(0, 500) })} testid="seo-keywords" />
            <SEOField label={tr("صورة OpenGraph")} value={seo.og_image} onChange={(v) => edit({ og_image: v.slice(0, 500) })} testid="seo-og" />
            <SEOField label="robots.txt" value={seo.robots_txt} onChange={() => {}} testid="seo-robots" textarea readOnly />
            <p className="text-xs font-arabic-body text-[var(--text-muted)]">{tr("robots.txt يُولَّد تلقائيًا من الخادم ولا يُحرَّر يدويًا")}</p>
            <div className="flex gap-2 pt-2">
                <button type="submit" disabled={busy} data-testid="seo-save-btn" className="bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] px-5 py-2 min-h-[48px] rounded-xl font-arabic font-bold text-sm">{busy ? tr("حفظ...") : tr("حفظ الإعدادات")}</button>
                <a href="/sitemap.xml" target="_blank" rel="noreferrer" className="bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 min-h-[48px] inline-flex items-center rounded-xl font-arabic font-bold text-sm border border-[var(--border)]">{tr("عرض sitemap.xml")}</a>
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
    const busyRef = useRef(false);
    const load = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        try {
            const code = /^[A-Z]{2}$/.test(cc) ? cc : "";
            const { data } = await api.get("/admin/reports/keyword-evidence", {
                params: code ? { country_code: code, limit: 50 } : { limit: 50 },
            });
            const d = data && typeof data === "object" && !Array.isArray(data) ? data : {};
            setRows(safeList(d.terms, 50).map((r) => ({ keyword_ar: safeText(r.keyword_ar, 200), country: safeText(r.country, 64), count: safeNum(r.count), status: safeText(r.status, 64) })));
        } catch (_) { toast.error(tr("تعذر تحميل البيانات")); } finally { busyRef.current = false; }
    };
    return (
        <div data-testid="admin-keyword-evidence" className="border-t border-[var(--border)] pt-4 space-y-2">
            <h4 className="font-arabic font-bold text-sm text-[var(--text)]">{tr("أدلة كلمات البحث")}</h4>
            <div className="flex gap-2">
                <input aria-label={tr("الدولة")} value={cc} maxLength={2}
                    onChange={(e) => setCc(e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2))}
                    placeholder="SA" dir="ltr"
                    className="w-24 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm" />
                <button type="button" onClick={load} data-testid="keyword-evidence-load"
                    className="bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 min-h-[48px] inline-flex items-center rounded-xl font-arabic font-bold text-sm border border-[var(--border)]">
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
    const busyRef = useRef(false);
    const generate = async () => {
        const id = safeId(listingId.trim());
        if (!id || busyRef.current) return;
        busyRef.current = true;
        try {
            const { data } = await api.get(
                `/admin/seo/deal-post/${encodeURIComponent(id)}`,
                { params: { channel: ["whatsapp", "telegram", "x", "facebook"].includes(channel) ? channel : "whatsapp" } });
            const d = data && typeof data === "object" && !Array.isArray(data) ? data : {};
            const intents = {};
            const raw = d.share_intents && typeof d.share_intents === "object" && !Array.isArray(d.share_intents) ? d.share_intents : {};
            for (const name of ["whatsapp", "telegram", "x", "facebook"]) {
                const url = safeUrl(raw[name]);
                if (url.startsWith("https://")) intents[name] = url;
            }
            setPost({ text: safeText(d.text, 5000), share_intents: intents });
        } catch (_) { toast.error(tr("الإعلان غير موجود")); setPost(null); } finally { busyRef.current = false; }
    };
    return (
        <div data-testid="admin-deal-post" className="border-t border-[var(--border)] pt-4 space-y-2">
            <h4 className="font-arabic font-bold text-sm text-[var(--text)]">{tr("منشور صفقة للمشاركة اليدوية")}</h4>
            <div className="flex flex-wrap gap-2">
                <input aria-label={tr("معرّف الإعلان")} value={listingId}
                    maxLength={128} onChange={(e) => setListingId(e.target.value.slice(0, 128))} dir="ltr"
                    className="flex-1 min-w-[200px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm" />
                <select aria-label={tr("مشاركة")} value={channel}
                    onChange={(e) => setChannel(["whatsapp", "telegram", "x", "facebook"].includes(e.target.value) ? e.target.value : "whatsapp")}
                    className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm">
                    {["whatsapp", "telegram", "x", "facebook"].map((c) => (
                        <option key={c} value={c}>{c}</option>
                    ))}
                </select>
                <button type="button" onClick={generate} data-testid="deal-post-generate"
                    className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl font-arabic font-bold text-sm min-h-[48px]">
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
                            className="bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 min-h-[48px] inline-flex items-center rounded-xl font-arabic font-bold text-sm border border-[var(--border)]">
                            {tr("نسخ النص")}
                        </button>
                        {Object.entries(post.share_intents || {}).map(([name, url]) => (
                            <a key={name} href={url} target="_blank" rel="noreferrer"
                                className="bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 min-h-[48px] inline-flex items-center rounded-xl font-arabic font-bold text-sm border border-[var(--border)]">
                                {name}
                            </a>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

function SEOField({ label, value, onChange, testid, textarea, readOnly }) {
    return (
        <div>
            <label className="block text-xs font-arabic font-bold text-[var(--text)] mb-1">{label}</label>
            {textarea ? (
                <textarea aria-label={label} data-testid={testid} value={value || ""} readOnly={!!readOnly} onChange={(e) => onChange(e.target.value)} rows={3} className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl p-2.5 text-sm font-mono" />
            ) : (
                <input aria-label={label} data-testid={testid} value={value || ""} readOnly={!!readOnly} onChange={(e) => onChange(e.target.value)} className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl p-2.5 text-sm font-arabic-body" />
            )}
        </div>
    );
}

