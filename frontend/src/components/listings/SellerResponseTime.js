import { MessageCircleReply } from "lucide-react";
import { useI18n, tr } from "@/contexts/I18nContext";

/**
 * Seller response time (competitor-gap batch 2, slice B): median
 * first-reply latency from real chat history via
 * GET /sellers/{id}/response-time. Below the backend sample gate the
 * bucket is null and this renders nothing — a new seller never gets
 * an invented "usually replies within an hour".
 *
 * Presentational: ListingDetail fetches once and shows it in both
 * seller-block variants.
 */

export const RESPONSE_BUCKET_LABELS = {
    within_hour: "يرد عادة خلال ساعة", // i18n-data: tr() key
    same_day: "يرد عادة في نفس اليوم", // i18n-data: tr() key
    within_day: "يرد عادة خلال يوم", // i18n-data: tr() key
    slower: "يرد عادة بعد أكثر من يوم", // i18n-data: tr() key
};

export function allResponseTimeLabelKeys() {
    return Object.values(RESPONSE_BUCKET_LABELS);
}

export function SellerResponseTimeLine({ data }) {
    const { lang } = useI18n();
    const bucket = (data && typeof data === "object"
        && typeof data.bucket === "string") ? data.bucket : "";
    // Object.hasOwn: prototype keys ("toString") are not real buckets.
    const labelKey = Object.hasOwn(RESPONSE_BUCKET_LABELS, bucket)
        ? RESPONSE_BUCKET_LABELS[bucket] : null;
    if (!labelKey) return null;
    const rawSamples = Number(data.samples);
    const samples = Number.isFinite(rawSamples) && rawSamples > 0
        ? Math.min(Math.floor(rawSamples), 1000000) : 0;
    const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR"
        : lang === "tr" ? "tr-TR" : "en-US";
    return (
        <div data-testid="seller-response-time"
            className="mt-1 flex items-center gap-1 text-xs text-[var(--text-muted)] font-arabic-body">
            <MessageCircleReply aria-hidden="true" className="w-3.5 h-3.5 text-[var(--primary-text)] shrink-0" />
            <span className="font-arabic font-bold text-[var(--text)]">{tr(labelKey)}</span>
            {samples ? (
                <span>({samples.toLocaleString(locale)} {tr("محادثة")})</span>
            ) : null}
        </div>
    );
}

