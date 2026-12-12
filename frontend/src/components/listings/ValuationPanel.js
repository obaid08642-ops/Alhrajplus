import { useEffect, useState } from "react";
import { Scale, Clock } from "lucide-react";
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

function useFormatter() {
    const { lang } = useI18n();
    const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR"
        : lang === "tr" ? "tr-TR" : "en-US";
    return (n) => Number(n).toLocaleString(locale);
}

/** Expected-days line, shared by the detail panel and the post-listing
 *  valuation hint (POST /valuation). Renders nothing without data. */
export function ExpectedDaysLine({ days, className = "" }) {
    const fmt = useFormatter();
    if (!days || typeof days.median_days !== "number"
        || !Number.isFinite(days.median_days) || days.median_days < 0) return null;
    const bandKey = DAYS_BAND_LABELS[days.band];
    return (
        <span data-testid="expected-days-to-sell"
            className={`inline-flex items-center gap-1.5 flex-wrap ${className}`}>
            <Clock className="w-3.5 h-3.5 text-[var(--primary)] shrink-0" />
            <span>
                {tr("مدة البيع المتوقعة")}: {fmt(Math.round(days.median_days))} {tr("يوم")}
                {Number.isFinite(Number(days.p25_days)) && Number.isFinite(Number(days.p75_days))
                    ? ` (${fmt(Math.round(days.p25_days))} – ${fmt(Math.round(days.p75_days))} ${tr("يوم")})`
                    : ""}
                {bandKey ? ` — ${tr(bandKey)}` : ""}
                {days.samples ? ` · ${fmt(days.samples)} ${tr("إعلان مباع فعلياً")}` : ""}
            </span>
        </span>
    );
}

export default function ValuationPanel({ listingId, currency }) {
    const fmt = useFormatter();
    const [data, setData] = useState(null);
    const [loaded, setLoaded] = useState(false);
    useEffect(() => {
        if (!listingId) return undefined;
        let cancelled = false;
        api.get(`/listings/${listingId}/valuation`)
            .then(({ data: payload }) => {
                if (!cancelled) { setData(payload || null); setLoaded(true); }
            })
            .catch(() => { if (!cancelled) setLoaded(true); });
        return () => { cancelled = true; };
    }, [listingId]);

    if (!loaded) return null;
    const estimate = data?.estimate || null;
    const days = data?.expected_days_to_sell || null;
    const position = data?.position || null;

    // Honest empty state only when the backend actually answered with
    // the insufficient-samples reason; a failed/non-public fetch hides.
    if (!estimate && !days) {
        if (data?.estimate_reason !== "insufficient_samples"
            && data?.reason !== "insufficient_samples") return null;
        return (
            <div data-testid="valuation-panel-empty"
                className="mb-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2.5 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)] flex items-center gap-2">
                <Scale className="w-4 h-4 shrink-0 text-[var(--primary)]" />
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
    const confidenceKey = estimate ? CONFIDENCE_LABELS[estimate.confidence] : null;
    // Estimate money is the MARKET currency from the payload, never
    // the subject listing's display currency (re-review batch2).
    currency = currencySymbol(data?.currency_code, currency);

    return (
        <div data-testid="valuation-panel"
            className="mb-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-3 text-xs sm:text-sm font-arabic-body text-[var(--text-muted)]">
            <div className="flex items-center gap-2 flex-wrap">
                <Scale className="w-4 h-4 shrink-0 text-[var(--primary)]" />
                <span className="font-arabic font-black text-[var(--text)]">{tr("كم يساوي؟")}</span>
                {sentence && (
                    <span data-testid="valuation-position" className="font-arabic font-bold text-[var(--text)]">
                        {sentence}
                    </span>
                )}
                {confidenceKey && (
                    <span data-testid="valuation-confidence"
                        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-px text-[10px] font-arabic font-bold">
                        {tr(confidenceKey)}
                    </span>
                )}
            </div>
            {position && Number.isFinite(Number(position.percentile)) && (
                <div data-testid="price-position-bar" className="mt-2.5"
                    role="img"
                    aria-label={`${tr("السعر مقارنة بالسوق")}: ${Math.round(Math.max(0, Math.min(100, position.percentile)))}%`}>
                    <div className="relative h-2.5 rounded-full bg-gradient-to-l from-emerald-400 via-sky-400 to-amber-400" dir="ltr">
                        <span
                            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-[3px] border-[var(--text)] shadow"
                            style={{ left: `${Math.max(0, Math.min(100, position.percentile))}%` }}
                        />
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1.5 text-[11px]">
                        <span>{tr("أقل من السوق")}</span>
                        <span className="font-arabic font-bold text-[var(--text)]">
                            {tr("السعر مقارنة بالسوق")}: {Math.round(Math.max(0, Math.min(100, position.percentile)))}%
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
