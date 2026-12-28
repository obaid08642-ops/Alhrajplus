import { currencyLabelFor } from "../lib/currency";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "@/lib/api";
import { Flame, TrendingDown, Sparkles, ArrowLeft } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { tr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { optimizeImage, buildSrcSet } from "@/lib/imageOptimizer";
import { PageSEO } from "@/components/SEO";

const UNSAFE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]|[\u{d800}-\u{dbff}](?![\u{dc00}-\u{dfff}])|(?<![\u{d800}-\u{dbff}])[\u{dc00}-\u{dfff}]|[\u{e0000}-\u{e007f}]/gu;
const cleanText = (v, max = 500) => {
    const s = typeof v === "string" ? v : (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
    return s.replace(UNSAFE_TEXT, "").slice(0, max).replace(UNSAFE_TEXT, "").trim();
};
const getField = (o, k) => { try { return o && typeof o === "object" ? o[k] : undefined; } catch (_) { return undefined; } };
const isRecord = (v) => { try { return Boolean(v) && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } };
const safeId = (v) => {
    if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
    if (typeof v !== "string") return "";
    const id = v.trim();
    return id && id.length <= 128 && /^[A-Za-z0-9._~-]+$/.test(id) && id !== "." && id !== ".." ? id : "";
};
// Money is a non-negative finite amount, never Number(true)===1,
// Number([])===0 or Number("1e999")===Infinity from a hostile payload.
const safeAmount = (v) => {
    const num = typeof v === "number" ? v
        : (typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v.trim()) : NaN);
    return Number.isFinite(num) && num >= 0 && num <= 1e12 ? num : null;
};
const safeMoney = (v) => { const num = safeAmount(v); return num == null ? "—" : num.toLocaleString(); };
const safeImage = (v) => {
    if (typeof v !== "string" || v.length > 2048) return "";
    const u = v.trim();
    if (!u || /[\\\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(u)) return "";
    if (u.startsWith("/") && !u.startsWith("//")) return u;
    try { const p = new URL(u); return (p.protocol === "https:" || p.protocol === "http:") && !p.username && !p.password ? u : ""; } catch (_) { return ""; }
};
const sanitizeDeals = (raw) => {
    const out = []; const seen = new Set();
    let list = []; try { list = Array.isArray(raw) ? raw.slice(0, 200) : []; } catch (_) { return out; }
    for (const x of list) {
        if (out.length >= 30) break;
        if (!isRecord(x)) continue;
        const id = safeId(getField(x, "id"));
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const rawImages = getField(x, "images");
        let images = []; try { images = Array.isArray(rawImages) ? rawImages.slice(0, 50) : []; } catch (_) { images = []; }
        const discount = safeAmount(getField(x, "discount_pct"));
        out.push({ id, title: cleanText(getField(x, "title"), 300), city: cleanText(getField(x, "city"), 128),
            images: images.map(safeImage).filter(Boolean).slice(0, 10),
            price: safeAmount(getField(x, "price")), market_median: safeAmount(getField(x, "market_median")),
            savings: safeAmount(getField(x, "savings")),
            currency_code: cleanText(getField(x, "currency_code"), 32),
            currency: cleanText(getField(x, "currency"), 32),
            country_code: cleanText(getField(x, "country_code"), 32),
            discount_pct: discount == null ? null : Math.min(100, Math.round(discount)) });
    }
    return out;
};

export default function DealsPage() {
    const { user } = useAuth();
    const { country } = useCountry();
    const [deals, setDeals] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => {
        let cancelled = false;
        const params = { limit: 30 };
        if (typeof country === "string" && /^[A-Za-z]{2}$/.test(country.trim())) params.country_code = country.trim().toUpperCase();
        setError("");
        setLoading(true);
        let request;
        try { request = api.get("/deals/today", { params }); } catch (_) { request = Promise.reject(new Error("request")); }
        Promise.resolve(request)
            .then((res) => { if (!cancelled) { const data = getField(res, "data"); setDeals(sanitizeDeals(Array.isArray(data) ? data : getField(data, "items"))); } })
            .catch(() => { if (!cancelled) { setDeals([]); setError(tr("تعذر تحميل الصفقات الحالية")); } })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [country]);

    const cc = typeof country === "string" && /^[A-Za-z]{2}$/.test(country.trim())
        ? country.trim().toLowerCase() : "";
    return (
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <PageSEO title={tr("صفقات اليوم الذهبية")}
                description={tr("أفضل الأسعار تحت متوسط السوق — صفقات اليوم على شاري، بيع وشراء مباشر بدون وسيط")}
                path={cc ? `/${cc}/deals` : "/deals"}
                alternates={["sa", "ae", "kw", "qa", "bh", "om", "eg"].map((c) => ({ lang: `ar-${c.toUpperCase()}`, path: `/${c}/deals` }))} />
            <div className="bg-gradient-to-br from-emerald-500/20 via-[var(--primary)]/10 to-red-500/10 rounded-3xl p-5 sm:p-8 border border-emerald-500/30 mb-5 relative overflow-hidden">
                <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/20 rounded-full blur-3xl"></div>
                <div className="absolute bottom-0 left-0 w-80 h-80 bg-red-500/10 rounded-full blur-3xl"></div>
                <div className="relative flex items-center gap-4">
                    <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-gradient-to-br from-emerald-500 to-emerald-700 flex items-center justify-center shrink-0 shadow-xl">
                        <Flame className="w-7 h-7 sm:w-8 sm:h-8 text-white" />
                    </div>
                    <div>
                        <h1 className="font-arabic font-black text-xl sm:text-3xl text-[var(--text)]">{tr("صفقات اليوم الذهبية")}</h1>
                        <p className="text-xs sm:text-sm text-[var(--text-muted)] font-arabic-body">
                            <Sparkles className="inline w-3 h-3 text-[var(--primary)]" /> {tr("أفضل الأسعار تحت متوسط السوق — مختارة بذكاء اصطناعي")}
                        </p>
                    </div>
                </div>
            </div>

            {error ? (
                <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 p-8 text-center font-arabic-body">{error}</div>
            ) : loading ? (
                <div role="status" aria-busy="true" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {Array.from({ length: 8 }).map((_, i) => <div key={i} className="aspect-[4/3] rounded-2xl bg-[var(--surface-elevated)] animate-pulse"></div>)}
                </div>
            ) : deals.length === 0 ? (
                <div className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--border)]">
                    <Flame className="w-12 h-12 text-[var(--text-muted)] mx-auto mb-3 opacity-40" />
                    <p className="text-[var(--text-muted)] font-arabic-body mb-2">{tr("لا توجد صفقات بارزة الآن")}</p>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-4">{tr("نحتاج المزيد من الإعلانات لمقارنة الأسعار")}</p>
                    <Link to="/" className="inline-flex min-h-[44px] items-center bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 rounded-full font-arabic font-bold text-sm">
                        <ArrowLeft className="inline w-4 h-4" /> {tr("العودة للرئيسية")}
                    </Link>
                </div>
            ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {(Array.isArray(deals) ? deals : []).map((d) => <DealCard key={d.id} deal={d} />)}
                </div>
            )}
        </div>
    );
}

function DealCard({ deal }) {
    // Keep the deal's country in the link: the canonical listing URL is
    // /{cc}/listing/{id}; a bare /listing/{id} resolves country from
    // IP/default and 404s when that differs from the deal's country.
    const cc = typeof deal.country_code === "string" && /^[A-Za-z]{2}$/.test(deal.country_code.trim())
        ? deal.country_code.trim().toLowerCase() : "";
    const href = cc ? `/${cc}/listing/${encodeURIComponent(deal.id)}` : `/listing/${encodeURIComponent(deal.id)}`;
    return (
        <Link to={href} data-testid={`deal-card-${deal.id}`} className="group bg-[var(--surface)] rounded-2xl overflow-hidden border border-emerald-500/30 hover:border-emerald-500 hover:-translate-y-1 hover:shadow-xl hover:shadow-emerald-500/20 transition-all flex flex-col relative">
            {deal.discount_pct != null && deal.discount_pct > 0 && (
            <div className="absolute top-2 start-2 z-10 bg-gradient-to-br from-red-500 to-red-700 text-white rounded-full px-2.5 py-1 text-[10px] font-black font-arabic flex items-center gap-1 shadow-lg">
                <TrendingDown className="w-3 h-3" /> -{deal.discount_pct}%
            </div>
            )}
            <div className="absolute top-2 end-2 z-10 bg-emerald-500 text-white rounded-full px-2 py-0.5 text-[9px] font-black font-arabic flex items-center gap-1">
                <Flame className="w-3 h-3" /> {tr("صفقة")}
            </div>
            <div className="aspect-[4/3] overflow-hidden bg-[var(--surface-elevated)]">
                {(Array.isArray(deal.images) && deal.images[0]) ? (
                    <img src={optimizeImage(deal.images[0], { w: 480 })} srcSet={buildSrcSet(deal.images[0], [240, 320, 480, 640])} sizes="(max-width: 640px) 50vw, 320px" alt={deal.title} loading="lazy" decoding="async" width={480} height={360} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                ) : (
                    <div className="w-full h-full flex items-center justify-center text-[var(--text-muted)] text-xs font-arabic">{tr("لا توجد صورة")}</div>
                )}
            </div>
            <div className="p-2.5 flex-1 flex flex-col">
                <h3 className="font-arabic font-bold text-sm text-[var(--text)] line-clamp-2 min-h-[2.5em] mb-2 group-hover:text-emerald-600">{deal.title}</h3>
                <div className="mt-auto">
                    <div className="flex items-baseline gap-1.5">
                        <span className="font-latin font-black text-base text-emerald-600">{safeMoney(deal.price)}</span>
                        <span className="text-[10px] text-[var(--text-muted)] font-arabic-body">{currencyLabelFor(deal)}</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)] font-arabic-body mt-0.5">
                        <span className="line-through">{safeMoney(deal.market_median)}</span>
                        <span className="text-emerald-600 font-bold">{tr("وفّر")} {safeMoney(deal.savings)}</span>
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] font-arabic-body mt-1 truncate">{deal.city}</div>
                </div>
            </div>
        </Link>
    );
}
