// Market valuation panel (competitor-gap batch 2, slice C).
//
// Mobile mirror of web components/listings/ValuationPanel.js: one
// fetch of GET /listings/{id}/valuation — band sentence, estimate
// range/median, sample size, confidence and expected days-to-sell
// all come from the same same-country comparable set. Below the
// backend honesty gate the estimate is null and the panel says so
// plainly — no invented numbers, ever.
import { useEffect, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { Scale, Clock } from "lucide-react-native";
import api from "../api";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";
import { useMoneyFormatter, currencySymbol } from "./DecisionNumbersMobile";

export const CONFIDENCE_LABELS = {
    high: "ثقة عالية", // i18n-data: t() key
    medium: "ثقة متوسطة", // i18n-data: t() key
    low: "ثقة منخفضة", // i18n-data: t() key
};

export const DAYS_BAND_LABELS = {
    fast: "يُباع عادة بسرعة", // i18n-data: t() key
    typical: "مدة بيع معتادة", // i18n-data: t() key
    slow: "يأخذ وقتاً أطول للبيع", // i18n-data: t() key
};


// Malformed-payload guards: a valuation is a trust surface, so only
// real finite numbers in a sane order may render — never coerced
// booleans/arrays/hex strings, prototype label lookups, or a stale
// previous listing's estimate under a new listing id.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const moneyNum = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e12 ? v : null);
const countNum = (v) => (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 1e9 ? v : null);
const dayNum = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 36500 ? v : null);
const ownLabel = (map, key) => (typeof key === "string"
    && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null);

export function valuationView(payload) {
    const data = isRecord(payload) ? payload : null;
    let estimate = null;
    if (isRecord(data?.estimate)) {
        const p25 = moneyNum(data.estimate.p25);
        const median = moneyNum(data.estimate.median);
        const p75 = moneyNum(data.estimate.p75);
        const samples = countNum(data.estimate.samples);
        if (p25 !== null && median !== null && p75 !== null && samples !== null
            && p25 <= median && median <= p75) {
            estimate = { p25, median, p75, samples,
                confidenceKey: ownLabel(CONFIDENCE_LABELS, data.estimate.confidence) };
        }
    }
    let days = null;
    if (isRecord(data?.expected_days_to_sell)) {
        const median = dayNum(data.expected_days_to_sell.median_days);
        if (median !== null) {
            const p25 = dayNum(data.expected_days_to_sell.p25_days);
            const p75 = dayNum(data.expected_days_to_sell.p75_days);
            days = { median,
                range: (p25 !== null && p75 !== null && p25 <= median && median <= p75)
                    ? [p25, p75] : null,
                bandKey: ownLabel(DAYS_BAND_LABELS, data.expected_days_to_sell.band),
                samples: countNum(data.expected_days_to_sell.samples) };
        }
    }
    const band = isRecord(data?.position) && typeof data.position.band === "string"
        && data.position.band.trim() && data.position.band.length <= 32
        ? data.position.band.trim() : null;
    return { data, estimate, days, band,
        insufficient: data?.estimate_reason === "insufficient_samples"
            || data?.reason === "insufficient_samples" };
}

export function listingIdPath(listingId) {
    if (typeof listingId === "number" && Number.isSafeInteger(listingId) && listingId > 0) {
        return String(listingId);
    }
    if (typeof listingId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(listingId.trim())) {
        return listingId.trim();
    }
    return null;
}

export function allValuationLabelKeys() {
    return [
        ...Object.values(CONFIDENCE_LABELS),
        ...Object.values(DAYS_BAND_LABELS),
    ];
}

/** Expected-days line. Renders nothing without data. */
export function ExpectedDaysLineMobile({ days }) {
    const { t } = useI18n();
    const fmt = useMoneyFormatter();
    const view = valuationView({ expected_days_to_sell: days }).days;
    if (!view) return null;
    const text = `${t("مدة البيع المتوقعة")}: ${fmt(Math.round(view.median))} ${t("يوم")}`
        + (view.range
            ? ` (${fmt(Math.round(view.range[0]))} – ${fmt(Math.round(view.range[1]))} ${t("يوم")})`
            : "")
        + (view.bandKey ? ` — ${t(view.bandKey)}` : "")
        + (view.samples ? ` · ${fmt(view.samples)} ${t("إعلان مباع فعلياً")}` : "");
    return (
        <View testID="expected-days-to-sell" style={s.daysRow}>
            <Clock size={14} color={colors.primaryHover} />
            <Text style={s.bodyText}>{text}</Text>
        </View>
    );
}

export default function ValuationPanelMobile({ listingId, currency }) {
    const { t, lang } = useI18n();
    const fmt = useMoneyFormatter();
    const [data, setData] = useState(null);
    const [loaded, setLoaded] = useState(false);
    const idPath = listingIdPath(listingId);
    useEffect(() => {
        setData(null);
        setLoaded(false);
        if (!idPath) return undefined;
        let cancelled = false;
        Promise.resolve()
            .then(() => api.get(`/listings/${idPath}/valuation`))
            .then((res) => {
                if (!cancelled) {
                    setData(isRecord(res?.data) ? res.data : null);
                    setLoaded(true);
                }
            })
            .catch(() => { if (!cancelled) setLoaded(true); });
        return () => { cancelled = true; };
    }, [idPath]);

    if (!loaded || !idPath) return null;
    const view = valuationView(data);
    const estimate = view.estimate;
    const days = view.days;

    // Honest empty state only when the backend actually answered with
    // the insufficient-samples reason; a failed/non-public fetch hides.
    if (!estimate && !days) {
        if (!view.insufficient) return null;
        return (
            <View testID="valuation-panel-empty" style={[s.panel, s.panelRow]}>
                <Scale size={16} color={colors.primaryHover} />
                <Text style={[s.bodyText, s.flexText]}>
                    <Text style={s.boldText}>{t("كم يساوي؟")}</Text>
                    {" — "}{t("لا إعلانات مشابهة كافية لتقدير موثوق بعد")}
                </Text>
            </View>
        );
    }

    const sentence = view.band === "deal"
        ? t("أقل من أسعار إعلانات مشابهة في دولتك")
        : view.band === "high"
            ? t("أعلى من أسعار إعلانات مشابهة في دولتك")
            : view.band
                ? t("قريب من أسعار إعلانات مشابهة في دولتك")
                : null;
    const confidenceKey = estimate ? estimate.confidenceKey : null;
    currency = currencySymbol(data?.currency_code, currency);
    const sep = lang === "ar" ? "، " : ", "; // i18n-data: list separator
    const estimateText = estimate
        ? `${t("تقدير السوق")}: ${fmt(estimate.p25)} – ${fmt(estimate.p75)} ${currency || ""}`
            + ` (${t("وسيط السوق")}: ${fmt(estimate.median)} ${currency || ""}`
            + `${sep}${fmt(estimate.samples)} ${t("إعلانات مماثلة")}`
            + `${sep}${t("المقارنة داخل نفس الدولة فقط")})`
        : null;

    return (
        <View testID="valuation-panel" style={s.panel}>
            <View style={s.headRow}>
                <Scale size={16} color={colors.primaryHover} />
                <Text style={s.headText}>{t("كم يساوي؟")}</Text>
                {!!sentence && (
                    <Text testID="valuation-position" style={s.boldText}>{sentence}</Text>
                )}
                {!!confidenceKey && (
                    <View testID="valuation-confidence" style={s.confidenceChip}>
                        <Text style={s.confidenceText}>{t(confidenceKey)}</Text>
                    </View>
                )}
            </View>
            {!!estimate && (
                <Text testID="valuation-estimate" style={[s.bodyText, s.estimateText]}>
                    {estimateText}
                </Text>
            )}
            {!!days && <ExpectedDaysLineMobile days={data.expected_days_to_sell} />}
        </View>
    );
}

const s = StyleSheet.create({
    panel: {
        marginTop: 12, borderRadius: 16, borderWidth: 1, borderColor: colors.border,
        backgroundColor: colors.surfaceElevated, paddingHorizontal: 12, paddingVertical: 10,
    },
    panelRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    headRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
    headText: { fontSize: 14, fontWeight: "900", color: colors.text },
    boldText: { fontSize: 13, fontWeight: "800", color: colors.text },
    bodyText: { fontSize: 13, color: colors.textMuted, lineHeight: 19 },
    flexText: { flex: 1 },
    estimateText: { marginTop: 6 },
    confidenceChip: {
        borderRadius: 999, borderWidth: 1, borderColor: colors.border,
        backgroundColor: colors.surfaceCard, paddingHorizontal: 8, paddingVertical: 1,
    },
    confidenceText: { fontSize: 10, fontWeight: "800", color: colors.textMuted },
    daysRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
});
