import { useEffect, useState } from "react";
import { Icon } from "../../components/ui";
import api from "@/lib/api";
import { useI18n, tr } from "@/contexts/I18nContext";
import { currencySymbol } from "./DecisionNumbers";

/**
 * Market valuation panel (competitor-gap batch 2, slice B).
 *
 * One fetch of GET /listings/{id}/valuation carries everything:
 * band sentence, the price-position bar (percentile marker, folded
 * in from the former standalone PricePositionBar which duplicated
 * this fetch and showed an unlabelled, currency-less percent),
 * estimate range/median, sample
 * size, confidence and expected days-to-sell all come from the same
 * same-country comparable set, so nothing is duplicated or contradicted.
 * Below the backend honesty gate the estimate is null and the panel
 * says so plainly — no invented numbers, ever.
 */

export const CONFIDENCE_LABELS = {
    high: "ثقة عالية", // i18n-data: tr() key
    medium: "ثقة متوسطة", // i18n-data: tr() key
    low: "ثقة منخفضة", // i18n-data: tr() key
};

export const DAYS_BAND_LABELS = {
    fast: "يُباع عادة بسرعة", // i18n-data: tr() key
    typical: "مدة بيع معتادة", // i18n-data: tr() key
    slow: "يأخذ وقتاً أطول للبيع", // i18n-data: tr() key
};

export function allValuationLabelKeys() {
    return [
        ...Object.values(CONFIDENCE_LABELS),
        ...Object.values(DAYS_BAND_LABELS),
    ];
}


// Malformed-payload guards: estimate/days/position are not trusted
// shapes; NaN/huge/inverted numbers must never render as market data.
const isRecord=(v)=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,cap)=>{const t=typeof v==="string"?v:(typeof v==="number"&&Number.isFinite(v)?String(v):"");return t.slice(0,cap);};
const safeId=(v)=>safeText(v,128).trim();
const has=(map,k)=>typeof k==="string"&&Object.prototype.hasOwnProperty.call(map,k);
const clampNum=(v,lo,hi)=>{const n=typeof v==="string"&&v.trim()?Number(v):v;
    return typeof n==="number"&&Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):null;};
const clampInt=(v,lo,hi,fb)=>{const n=clampNum(v,lo,hi);return n===null?fb:Math.floor(n);};
const confidenceKeyOf=(v)=>has(CONFIDENCE_LABELS,v)?CONFIDENCE_LABELS[v]:null;
const daysBandKeyOf=(v)=>has(DAYS_BAND_LABELS,v)?DAYS_BAND_LABELS[v]:null;
const normDays=(d)=>{
    if(!isRecord(d))return null;
    const median=clampNum(d.median_days,0,3650);
    if(median===null)return null;
    let p25=clampNum(d.p25_days,0,3650),p75=clampNum(d.p75_days,0,3650);
    if(p25===null||p75===null||p25>p75){p25=null;p75=null;}
    return{median_days:Math.round(median),
        p25_days:p25===null?null:Math.round(p25),
        p75_days:p75===null?null:Math.round(p75),
        band:has(DAYS_BAND_LABELS,d.band)?d.band:null,
        samples:clampInt(d.samples,0,1000000000,0)};};
const normEstimate=(e)=>{
    if(!isRecord(e))return null;
    const p25=clampNum(e.p25,0,1000000000000);
    const p75=clampNum(e.p75,0,1000000000000);
    const median=clampNum(e.median,0,1000000000000);
    if(p25===null||p75===null||median===null||p25>p75||median<p25||median>p75)
        return null;
    return{p25:Math.round(p25),p75:Math.round(p75),median:Math.round(median),
        samples:clampInt(e.samples,0,1000000000,0),
        confidence:has(CONFIDENCE_LABELS,e.confidence)?e.confidence:null};};
const normPosition=(p)=>{
    if(!isRecord(p))return null;
    return{band:p.band==="deal"||p.band==="high"?p.band:"near",
        percentile:clampNum(p.percentile,0,100)};};
const normValuation=(d)=>{
    const r=isRecord(d)?d:{};
    return{estimate:normEstimate(r.estimate),
        days:normDays(r.expected_days_to_sell),
        position:normPosition(r.position),
        reason:safeText(r.estimate_reason,64)||safeText(r.reason,64),
        currency_code:safeText(r.currency_code,8)||undefined};};

function useFormatter() {
    const { lang } = useI18n();
    const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR"
        : lang === "tr" ? "tr-TR" : "en-US";
    return (n) => {
        const v = clampNum(n, 0, 1000000000000);
        return (v === null ? 0 : Math.round(v)).toLocaleString(locale);
    };
}

/** Expected-days line, shared by the detail panel and the post-listing
 *  valuation hint (POST /valuation). Renders nothing without data. */
export function ExpectedDaysLine({ days, className = "" }) {
    const fmt = useFormatter();
    const safeDays = normDays(days);
    if (!safeDays) return null;
    const bandKey = daysBandKeyOf(safeDays.band);
    return (
        <span data-testid="expected-days-to-sell"
            className={`inline-flex items-center gap-1.5 flex-wrap ${safeText(className, 200)}`}>
            <Icon name="clock" className="w-3.5 h-3.5 text-[var(--primary-text)] shrink-0" />
            <span>
                {tr("مدة البيع المتوقعة")}: {fmt(safeDays.median_days)} {tr("يوم")}
                {safeDays.p25_days !== null && safeDays.p75_days !== null
                    ? ` (${fmt(safeDays.p25_days)} – ${fmt(safeDays.p75_days)} ${tr("يوم")})`
                    : ""}
                {bandKey ? ` — ${tr(bandKey)}` : ""}
                {safeDays.samples ? ` · ${fmt(safeDays.samples)} ${tr("إعلان مباع فعلياً")}` : ""}
            </span>
        </span>
    );
}

export default function ValuationPanel({ listingId, currency }) {
    const fmt = useFormatter();
    const [data, setData] = useState(null);
    const [loaded, setLoaded] = useState(false);
    const safeListingId = safeId(listingId);
    useEffect(() => {
        setData(null);
        setLoaded(false);
        if (!safeListingId) return undefined;
        let cancelled = false;
        api.get(`/listings/${encodeURIComponent(safeListingId)}/valuation`)
            .then(({ data: payload }) => {
                if (!cancelled) { setData(payload || null); setLoaded(true); }
            })
            .catch(() => { if (!cancelled) setLoaded(true); });
        return () => { cancelled = true; };
    }, [safeListingId]);

    if (!loaded) return null;
    const valuation = normValuation(data);
    const estimate = valuation.estimate;
    const days = valuation.days;
    const position = valuation.position;

    // Honest empty state only when the backend actually answered with
    // the insufficient-samples reason; a failed/non-public fetch hides.
    if (!estimate && !days) {
        if (valuation.reason !== "insufficient_samples") return null;
        return (
            <div data-testid="valuation-panel-empty"
                className="mb-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2.5 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)] flex items-center gap-2">
                <Icon name="scale" className="w-4 h-4 shrink-0 text-[var(--primary-text)]" />
                <span>
                    <span className="font-arabic font-bold text-[var(--text)]">{tr("كم يساوي؟")}</span>
                    {" — "}{tr("لا إعلانات مشابهة كافية لتقدير موثوق بعد")}
                </span>
            </div>
        );
    }

    const sentence = position?.band === "deal"
        ? tr("أقل من أسعار إعلانات مشابهة في دولتك")
        : position?.band === "high"
            ? tr("أعلى من أسعار إعلانات مشابهة في دولتك")
            : position
                ? tr("قريب من أسعار إعلانات مشابهة في دولتك")
                : null;
    const confidenceKey = estimate ? confidenceKeyOf(estimate.confidence) : null;
    // Estimate money is the MARKET currency from the payload, never
    // the subject listing's display currency (re-review batch2).
    currency = safeText(currencySymbol(
        valuation.currency_code, safeText(currency, 16) || undefined), 16);

    return (
        <div data-testid="valuation-panel"
            className="mb-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-3 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)]">
            <div className="flex items-center gap-2 flex-wrap">
                <Icon name="scale" className="w-4 h-4 shrink-0 text-[var(--primary-text)]" />
                <span className="font-arabic font-black text-[var(--text)]">{tr("كم يساوي؟")}</span>
                {sentence && (
                    <span data-testid="valuation-position" className="font-arabic font-bold text-[var(--text)]">
                        {sentence}
                    </span>
                )}
                {confidenceKey && (
                    <span data-testid="valuation-confidence"
                        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-px text-xs font-arabic font-bold">
                        {tr(confidenceKey)}
                    </span>
                )}
            </div>
            {position && position.percentile !== null && (
                <div data-testid="price-position-bar" className="mt-2.5"
                    role="img"
                    aria-label={`${tr("السعر مقارنة بالسوق")}: ${Math.round(position.percentile)}%`}>
                    <div className="relative h-2.5 rounded-full overflow-hidden flex" dir="ltr">
                        <span className="flex-1 bg-[var(--success)]" /><span className="flex-1 bg-[var(--primary)]" /><span className="flex-1 bg-[var(--warning)]" />
                        <span
                            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-[var(--surface)] border-[3px] border-[var(--text)] shadow"
                            style={{ left: `${position.percentile}%` }}
                        />
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1.5 text-xs">
                        <span>{tr("أقل من السوق")}</span>
                        <span className="font-arabic font-bold text-[var(--text)]">
                            {tr("السعر مقارنة بالسوق")}: {Math.round(position.percentile)}%
                        </span>
                        <span>{tr("أعلى من السوق")}</span>
                    </div>
                </div>
            )}
            {estimate && (
                <div data-testid="valuation-estimate" className="mt-1.5 leading-relaxed">
                    {tr("تقدير السوق")}: {fmt(estimate.p25)} – {fmt(estimate.p75)} {currency}
                    {" ("}{tr("وسيط السوق")}: {fmt(estimate.median)} {currency}
                    {"، "}{fmt(estimate.samples)} {tr("إعلانات مماثلة")}
                    {", "}{tr("المقارنة داخل نفس الدولة فقط")}{")"}
                </div>
            )}
            {days && (
                <div className="mt-1">
                    <ExpectedDaysLine days={days} />
                </div>
            )}
        </div>
    );
}
