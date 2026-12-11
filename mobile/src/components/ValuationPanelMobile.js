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
    if (!days || typeof days.median_days !== "number"
        || !Number.isFinite(days.median_days) || days.median_days < 0) return null;
    const bandKey = DAYS_BAND_LABELS[days.band];
    const text = `${t("مدة البيع المتوقعة")}: ${fmt(Math.round(days.median_days))} ${t("يوم")}`
        + (Number.isFinite(Number(days.p25_days)) && Number.isFinite(Number(days.p75_days))
            ? ` (${fmt(Math.round(days.p25_days))} – ${fmt(Math.round(days.p75_days))} ${t("يوم")})`
            : "")
        + (bandKey ? ` — ${t(bandKey)}` : "")
        + (days.samples ? ` · ${fmt(days.samples)} ${t("إعلان مباع فعلياً")}` : "");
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
            <View testID="valuation-panel-empty" style={[s.panel, s.panelRow]}>
                <Scale size={16} color={colors.primaryHover} />
                <Text style={[s.bodyText, s.flexText]}>
                    <Text style={s.boldText}>{t("كم يساوي؟")}</Text>
                    {" — "}{t("لا إعلانات مشابهة كافية لتقدير موثوق بعد")}
                </Text>
            </View>
        );
    }

    const sentence = position?.band === "deal"
        ? t("أقل من أسعار إعلانات مشابهة في دولتك")
        : position?.band === "high"
            ? t("أعلى من أسعار إعلانات مشابهة في دولتك")
            : position
                ? t("قريب من أسعار إعلانات مشابهة في دولتك")
                : null;
    const confidenceKey = estimate ? CONFIDENCE_LABELS[estimate.confidence] : null;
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
            {!!days && <ExpectedDaysLineMobile days={days} />}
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
