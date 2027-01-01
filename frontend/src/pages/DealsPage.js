import { currencyLabelFor } from "../lib/currency";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import api from "@/lib/api";
import { Flame, TrendingDown, LayoutGrid, List } from "lucide-react";
import { EmptyState, ErrorState, ListingCardSkeleton } from "@/components/ui";
import { useAuth } from "@/contexts/AuthContext";
import { tr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { optimizeImage, buildSrcSet } from "@/lib/imageOptimizer";
import { PageSEO } from "@/components/SEO";
import AnimatedNumber from "@/components/ui/AnimatedNumber";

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
    const navigate = useNavigate();
    const { country } = useCountry();
    const [deals, setDeals] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [retryTick, setRetryTick] = useState(0);
    const [sortBy, setSortBy] = useState("discount");
    // Post-737 audit: sort + paging are server-side now; sorting
    // only the first 30 discount-ranked deals client-side made
    // "cheapest"/"biggest savings" wrong and hid the rest.
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [viewMode, setViewModeState] = useState(() => {
        try { return window.localStorage.getItem("shaary_view_mode") === "list" ? "list" : "grid"; }
        catch (_) { return "grid"; }
    });
    const setViewMode = (mode) => {
        setViewModeState(mode);
        try { window.localStorage.setItem("shaary_view_mode", mode); } catch (_) {}
    };

    useEffect(() => {
        let cancelled = false;
        const params = { limit: 30, sort: sortBy };
        if (typeof country === "string" && /^[A-Za-z]{2}$/.test(country.trim())) params.country_code = country.trim().toUpperCase();
        setError("");
        setLoading(true);
        let request;
        try { request = api.get("/deals/today", { params }); } catch (_) { request = Promise.reject(new Error("request")); }
        Promise.resolve(request)
            .then((res) => { if (!cancelled) { const data = getField(res, "data"); const rows = sanitizeDeals(Array.isArray(data) ? data : getField(data, "items")); setDeals(rows); setHasMore(rows.length >= 30); } })
            .catch(() => { if (!cancelled) { setDeals([]); setError(tr("تعذر تحميل الصفقات الحالية")); } })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [country, retryTick, sortBy]);

    const cc = typeof country === "string" && /^[A-Za-z]{2}$/.test(country.trim())
        ? country.trim().toLowerCase() : "";
    const sortedDeals = deals;
    return (
        <div className="max-w-7xl mx-auto px-[14px] sm:px-6 py-4 pb-28">
            <PageSEO title={tr("صفقات اليوم")}
                description={tr("أفضل الأسعار تحت متوسط السوق — صفقات اليوم على شاري، بيع وشراء مباشر بدون وسيط")}
                path={cc ? `/${cc}/deals` : "/deals"}
                alternates={["sa", "ae", "kw", "qa", "bh", "om", "eg"].map((c) => ({ lang: `ar-${c.toUpperCase()}`, path: `/${c}/deals` }))} />
            <div className="bg-[var(--primary)] rounded-[20px] p-5 sm:p-8 mb-4">
                <div className="flex items-center gap-4">
                    <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-[22px] bg-[var(--brand-black)] flex items-center justify-center shrink-0">
                        <Flame className="w-7 h-7 sm:w-8 sm:h-8 text-[var(--lime)]" />
                    </div>
                    <div>
                        <h1 className="font-heading font-bold text-[26px] text-[var(--on-primary)]">{tr("صفقات اليوم")}</h1>
                        <p className="text-[14px] text-[var(--on-primary)] font-arabic-body">
                            {tr("أفضل الأسعار تحت متوسط السوق — مختارة بذكاء اصطناعي")}
                        </p>
                    </div>
                </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 mb-4">
                <span data-testid="deals-count" className="text-[14px] font-arabic font-bold text-[var(--text-muted)]">{deals.length.toLocaleString()}{hasMore ? "+" : ""} {tr("نتيجة")}</span>
                <select aria-label={tr("ترتيب النتائج")} data-testid="deals-sort" value={sortBy} onChange={(e) => setSortBy(["discount", "savings", "price_asc"].includes(e.target.value) ? e.target.value : "discount")} className="min-h-11 px-4 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[14px] text-[var(--text)] font-arabic">
                    <option value="discount">{tr("الأعلى خصمًا")}</option>
                    <option value="savings">{tr("الأكبر توفيرًا")}</option>
                    <option value="price_asc">{tr("الأرخص")}</option>
                </select>
                <span className="ms-auto inline-flex rounded-full border border-[var(--border)] bg-[var(--surface)] p-1" role="group" aria-label={tr("عرض شبكة")}>
                    <button type="button" data-testid="view-grid-btn" aria-pressed={viewMode === "grid"} aria-label={tr("عرض شبكة")} onClick={() => setViewMode("grid")} className={`min-w-11 min-h-11 rounded-full inline-flex items-center justify-center ${viewMode === "grid" ? "bg-[var(--primary)] text-[var(--on-primary)]" : "text-[var(--text-muted)]"}`}><LayoutGrid className="w-5 h-5" /></button>
                    <button type="button" data-testid="view-list-btn" aria-pressed={viewMode === "list"} aria-label={tr("عرض قائمة")} onClick={() => setViewMode("list")} className={`min-w-11 min-h-11 rounded-full inline-flex items-center justify-center ${viewMode === "list" ? "bg-[var(--primary)] text-[var(--on-primary)]" : "text-[var(--text-muted)]"}`}><List className="w-5 h-5" /></button>
                </span>
            </div>

            {loading ? (
                <div data-testid="deals-loading-skeleton" role="status" aria-busy="true" className={viewMode === "list" ? "grid grid-cols-1 gap-3" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3"}>
                    {Array.from({ length: 8 }).map((_, i) => <ListingCardSkeleton key={i} />)}
                </div>
            ) : error ? (
                <div data-testid="deals-error">
                    <ErrorState title={error} retryLabel={tr("إعادة المحاولة")} onRetry={() => setRetryTick((n) => n + 1)} />
                </div>
            ) : deals.length === 0 ? (
                <div data-testid="deals-empty" className="bg-[var(--surface)] rounded-[20px] border border-[var(--border)]">
                    <EmptyState icon="tag" title={tr("لا توجد صفقات بارزة الآن")} message={tr("نحتاج المزيد من الإعلانات لمقارنة الأسعار")} actionLabel={tr("العودة للرئيسية")} onAction={() => navigate("/")} />
                </div>
            ) : (
                <>
                <div data-testid="deals-results" className={viewMode === "list" ? "grid grid-cols-1 lg:grid-cols-2 gap-3" : "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3"}>
                    {sortedDeals.map((d) => <DealCard key={d.id} deal={d} layout={viewMode} />)}
                </div>
                {hasMore && (
                    <div className="text-center mt-5">
                        <button type="button" data-testid="deals-load-more" disabled={loadingMore}
                            onClick={async () => {
                                if (loadingMore) return;
                                setLoadingMore(true);
                                try {
                                    const params = { limit: 30, sort: sortBy, offset: deals.length };
                                    if (typeof country === "string" && /^[A-Za-z]{2}$/.test(country.trim())) params.country_code = country.trim().toUpperCase();
                                    const res = await api.get("/deals/today", { params });
                                    const data = getField(res, "data");
                                    const rows = sanitizeDeals(Array.isArray(data) ? data : getField(data, "items"));
                                    setDeals((prev) => [...prev, ...rows.filter((n) => !prev.some((x) => x.id === n.id))]);
                                    setHasMore(rows.length >= 30);
                                } catch (_) { setError(tr("تعذر تحميل الصفقات الحالية")); }
                                finally { setLoadingMore(false); }
                            }}
                            className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-6 text-sm font-arabic font-bold text-[var(--text)] disabled:opacity-50">
                            {loadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}
                        </button>
                    </div>
                )}
                </>
            )}
        </div>
    );
}

function DealCard({ deal, layout = "grid" }) {
    const isList = layout === "list";
    // Keep the deal's country in the link: the canonical listing URL is
    // /{cc}/listing/{id}; a bare /listing/{id} resolves country from
    // IP/default and 404s when that differs from the deal's country.
    const cc = typeof deal.country_code === "string" && /^[A-Za-z]{2}$/.test(deal.country_code.trim())
        ? deal.country_code.trim().toLowerCase() : "";
    const href = cc ? `/${cc}/listing/${encodeURIComponent(deal.id)}` : `/listing/${encodeURIComponent(deal.id)}`;
    return (
        <Link to={href} data-testid={`deal-card-${deal.id}`} className={`shaary-card-enter group bg-[var(--surface)] rounded-[20px] overflow-hidden border border-[var(--border)] hover:border-[var(--primary)] hover:shadow-xl transition-all flex relative ${isList ? "flex-row" : "flex-col hover:-translate-y-1"}`}>
            {deal.discount_pct != null && deal.discount_pct > 0 && (
            <div className="absolute top-2 start-2 z-10 bg-[var(--danger)] text-[var(--on-danger)] rounded-full px-2.5 py-1 text-[12px] font-bold font-arabic flex items-center gap-1 shadow-lg">
                <TrendingDown className="w-3.5 h-3.5" /> -{deal.discount_pct}%
            </div>
            )}
            <div className="absolute top-2 end-2 z-10 bg-[var(--brand-black)] text-[var(--on-media)] rounded-full px-2 py-0.5 text-[12px] font-bold font-arabic flex items-center gap-1">
                <Flame className="w-3.5 h-3.5" /> {tr("صفقة")}
            </div>
            <div className={`${isList ? "w-32 sm:w-44 shrink-0" : ""} aspect-[4/3] overflow-hidden bg-[var(--surface-sunken)]`}>
                {(Array.isArray(deal.images) && deal.images[0]) ? (
                    <img src={optimizeImage(deal.images[0], { w: 480 })} srcSet={buildSrcSet(deal.images[0], [240, 320, 480, 640])} sizes="(max-width: 640px) 50vw, 320px" alt={deal.title} loading="lazy" decoding="async" width={480} height={360} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                ) : (
                    <div className="w-full h-full flex items-center justify-center text-[var(--text-muted)] text-xs font-arabic">{tr("لا توجد صورة")}</div>
                )}
            </div>
            <div className="p-3.5 flex-1 flex flex-col min-w-0">
                <h3 className="font-arabic font-bold text-sm text-[var(--text)] line-clamp-2 min-h-[2.5em] mb-2 ">{deal.title}</h3>
                <div className="mt-auto">
                    <div className="flex items-baseline gap-1.5">
                        <span className="font-heading font-bold text-[20px] text-[var(--text)]">{deal.price != null ? <AnimatedNumber value={deal.price} /> : "—"}</span>
                        <span className="text-[12px] text-[var(--text-muted)] font-arabic-body">{currencyLabelFor(deal)}</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-muted)] font-arabic-body mt-0.5">
                        <span className="line-through">{safeMoney(deal.market_median)}</span>
                        <span className="text-[var(--success)] font-bold">{tr("وفّر")} {safeMoney(deal.savings)}</span>
                    </div>
                    <div className="text-[12px] text-[var(--text-muted)] font-arabic-body mt-1 truncate">{deal.city}</div>
                </div>
            </div>
        </Link>
    );
}
