import { useEffect, useState } from "react";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";

const BAND_STYLES = {
    deal: "text-emerald-600 dark:text-emerald-400",
    fair: "text-sky-600 dark:text-sky-400",
    high: "text-amber-600 dark:text-amber-500",
};

/**
 * Price-position bar (batch 5): shows where this listing's price sits
 * inside the distribution of comparable active listings — the percentile
 * as a marker on a gradient bar, with the market median and sample size.
 * Renders nothing when the backend has too few comparables to be honest.
 */
export default function PricePositionBar({ listingId }) {
    const { tr } = useI18n();
    const [position, setPosition] = useState(null);

    useEffect(() => {
        if (!listingId) return;
        let cancelled = false;
        api.get(`/listings/${listingId}/price-position`)
            .then(({ data }) => { if (!cancelled) setPosition(data?.position || null); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [listingId]);

    if (!position) return null;
    const pct = Math.max(0, Math.min(100, position.percentile));

    return (
        <div data-testid="price-position-bar" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="flex items-center justify-between gap-2 mb-2">
                <span className="font-arabic font-black text-sm text-[var(--text)]">{tr("السعر مقارنة بالسوق")}</span>
                <span className={`font-arabic font-black text-sm ${BAND_STYLES[position.band] || BAND_STYLES.fair}`}>
                    {Math.round(pct)}٪
                </span>
            </div>
            <div className="relative h-2.5 rounded-full bg-gradient-to-l from-emerald-400 via-sky-400 to-amber-400" dir="ltr">
                <span
                    className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border-[3px] border-[var(--text)] shadow"
                    style={{ left: `${pct}%` }}
                />
            </div>
            <div className="flex items-center justify-between gap-2 mt-2 text-[11px] text-[var(--text-muted)] font-arabic-body">
                <span>{tr("وسيط السوق")}: {Number(position.median).toLocaleString()}</span>
                <span>{position.samples} {tr("إعلانات مماثلة")}</span>
            </div>
        </div>
    );
}
