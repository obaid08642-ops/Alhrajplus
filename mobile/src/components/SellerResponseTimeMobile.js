// Seller response time (competitor-gap batch 2, slice C).
//
// Mobile mirror of web components/listings/SellerResponseTime.js:
// median first-reply latency from real chat history via
// GET /sellers/{id}/response-time. Below the backend sample gate the
// bucket is null and this renders nothing — a new seller never gets
// an invented "usually replies within an hour".
//
// Presentational: ListingDetailScreen fetches once and shows it in
// the seller card.
import { View, Text, StyleSheet } from "react-native";
import { MessageCircle } from "lucide-react-native";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";
import { useMoneyFormatter } from "./DecisionNumbersMobile";

export const RESPONSE_BUCKET_LABELS = {
    within_hour: "يرد عادة خلال ساعة", // i18n-data: t() key
    same_day: "يرد عادة في نفس اليوم", // i18n-data: t() key
    within_day: "يرد عادة خلال يوم", // i18n-data: t() key
    slower: "يرد عادة بعد أكثر من يوم", // i18n-data: t() key
};

export function allResponseTimeLabelKeys() {
    return Object.values(RESPONSE_BUCKET_LABELS);
}


// Bucket/samples come from the API payload: only an own-key string
// bucket may render a label ("constructor"/"__proto__" previously
// resolved through the label map's prototype and handed t() a
// function/object; ["within_hour"] coerced into a real label), and
// only a positive integer sample count may be printed (true / ["5"]
// / 2.5 / -3 previously displayed as invented conversation counts).
export function responseTimeView(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const bucket = typeof data.bucket === "string" ? data.bucket : "";
    if (!Object.prototype.hasOwnProperty.call(RESPONSE_BUCKET_LABELS, bucket)) return null;
    const raw = data.samples;
    const n = typeof raw === "number" ? raw
        : (typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN);
    return {
        labelKey: RESPONSE_BUCKET_LABELS[bucket],
        samples: Number.isSafeInteger(n) && n > 0 ? n : null,
    };
}

export function SellerResponseTimeLineMobile({ data }) {
    const { t } = useI18n();
    const fmt = useMoneyFormatter();
    const view = responseTimeView(data);
    if (!view) return null;
    const { labelKey, samples } = view;
    return (
        <View testID="seller-response-time" style={s.row}>
            <MessageCircle size={14} color={colors.primaryHover} />
            <Text style={s.label}>{t(labelKey)}</Text>
            {samples !== null && (
                <Text style={s.samples}>({fmt(samples)} {t("محادثة")})</Text>
            )}
        </View>
    );
}

const s = StyleSheet.create({
    row: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 },
    label: { fontSize: 12, fontWeight: "800", color: colors.text },
    samples: { fontSize: 12, color: colors.textMuted },
});
