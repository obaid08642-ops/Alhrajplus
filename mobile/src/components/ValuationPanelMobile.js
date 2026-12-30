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

export const CONFIDENCE_LABELS = Object.freeze({
    high: "ثقة عالية", // i18n-data: t() key
    medium: "ثقة متوسطة", // i18n-data: t() key
    low: "ثقة منخفضة", // i18n-data: t() key
});

export const DAYS_BAND_LABELS = Object.freeze({
    fast: "يُباع عادة بسرعة", // i18n-data: t() key
    typical: "مدة بيع معتادة", // i18n-data: t() key
    slow: "يأخذ وقتاً أطول للبيع", // i18n-data: t() key
});


// Malformed-payload guards: a valuation is a trust surface, so only
// real finite numbers in a sane order may render — never coerced
// booleans/arrays/hex strings, prototype label lookups, or a stale
// previous listing's estimate under a new listing id.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const moneyNum = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e12 ? v : null);
const countNum = (v) => (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 1e9 ? v : null);
const dayNum = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 36500 ? v : null);
const CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
// Backend enum keys are lowercase; "HIGH" / " Fast " previously
// missed the label map and silently dropped confidence/band text.
const ownLabel = (map, key) => {
    if (typeof key !== "string" || key.length > 32 || CTRL_RE.test(key)) return null;
    const k = key.trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null;
};
const enumOf = (v) => (typeof v === "string" && v.length <= 64 && !CTRL_RE.test(v)
    ? v.trim().toLowerCase() : "");
// Throwing getters / null or throwing contexts must never crash the
// panel: every external read degrades to the Arabic fallback text.
const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const safeTOf = (ctx) => {
    const raw = safeGet(ctx, "t");
    return (key) => {
        try {
            const v = typeof raw === "function" ? raw(key) : null;
            return typeof v === "string" && v.trim() && !CTRL_RE.test(v)
                ? v.slice(0, 500) : String(key).slice(0, 500);
        } catch { return String(key).slice(0, 500); }
    };
};
const useI18nOf = () => { try { const c = useI18n(); return isRecord(c) ? c : {}; } catch { return {}; } };
const fmtOf = () => {
    let raw = null;
    try { raw = useMoneyFormatter(); } catch { raw = null; }
    return (v) => {
        try {
            const r = typeof raw === "function" ? raw(v) : null;
            if (typeof r === "string" && r.trim() && !CTRL_RE.test(r)) return r.slice(0, 64);
            if (typeof r === "number" && Number.isFinite(r)) return String(r).slice(0, 64);
        } catch { /* fall through */ }
        return String(v).slice(0, 64);
    };
};
const safeCall = (fn) => { try { fn(); } catch { /* best-effort */ } };

export function valuationView(payload) {
    const data = isRecord(payload) ? payload : null;
    let estimate = null;
    const est = safeGet(data, "estimate");
    if (isRecord(est)) {
        const p25 = moneyNum(safeGet(est, "p25"));
        const median = moneyNum(safeGet(est, "median"));
        const p75 = moneyNum(safeGet(est, "p75"));
        const samples = countNum(safeGet(est, "samples"));
        if (p25 !== null && median !== null && p75 !== null && samples !== null
            && p25 <= median && median <= p75) {
            estimate = Object.freeze({ p25, median, p75, samples,
                confidenceKey: ownLabel(CONFIDENCE_LABELS, safeGet(est, "confidence")) });
        }
    }
    let days = null;
    const exp = safeGet(data, "expected_days_to_sell");
    if (isRecord(exp)) {
        const median = dayNum(safeGet(exp, "median_days"));
        if (median !== null) {
            const p25 = dayNum(safeGet(exp, "p25_days"));
            const p75 = dayNum(safeGet(exp, "p75_days"));
            days = Object.freeze({ median,
                range: (p25 !== null && p75 !== null && p25 <= median && median <= p75)
                    ? Object.freeze([p25, p75]) : null,
                bandKey: ownLabel(DAYS_BAND_LABELS, safeGet(exp, "band")),
                samples: countNum(safeGet(exp, "samples")) });
        }
    }
    const pos = safeGet(data, "position");
    // "DEAL"/"High" previously fell through to the generic near-market
    // sentence; control/bidi in the band must never reach the label.
    const bandNorm = enumOf(isRecord(pos) ? safeGet(pos, "band") : null);
    const band = bandNorm && bandNorm.length <= 32 ? bandNorm : null;
    return Object.freeze({ data, estimate, days, band,
        insufficient: enumOf(safeGet(data, "estimate_reason")) === "insufficient_samples"
            || enumOf(safeGet(data, "reason")) === "insufficient_samples" });
}

export function listingIdPath(listingId) {
    if (typeof listingId === "number" && Number.isSafeInteger(listingId) && listingId > 0) {
        return String(listingId);
    }
    if (typeof listingId === "string" && listingId.length <= 160
        && /^[A-Za-z0-9_-]{1,128}$/.test(listingId.trim())) {
        return listingId.trim();
    }
    return null;
}

export function allValuationLabelKeys() {
    return Object.freeze([
        ...Object.values(CONFIDENCE_LABELS),
        ...Object.values(DAYS_BAND_LABELS),
    ]);
}

/** Expected-days line. Renders nothing without data. */
export function ExpectedDaysLineMobile(props) {
    const t = safeTOf(useI18nOf());
    const fmt = fmtOf();
    const view = valuationView({ expected_days_to_sell: safeGet(props, "days") }).days;
    if (!view) return null;
    const text = `${t("مدة البيع المتوقعة")}: ${fmt(Math.round(view.median))} ${t("يوم")}`
        + (view.range
            ? ` (${fmt(Math.round(view.range[0]))} – ${fmt(Math.round(view.range[1]))} ${t("يوم")})`
            : "")
        + (view.bandKey ? ` — ${t(view.bandKey)}` : "")
        + (view.samples ? ` · ${fmt(view.samples)} ${t("إعلان مباع فعلياً")}` : "");
    return (
        <View testID="expected-days-to-sell" style={s.daysRow} accessible accessibilityRole="text" accessibilityLabel={text.slice(0, 500)}>
            <Clock size={14} color={safeGet(colors, "primaryHover")} />
            <Text style={s.bodyText}>{text}</Text>
        </View>
    );
}

export default function ValuationPanelMobile(props) {
    const ctx = useI18nOf();
    const t = safeTOf(ctx);
    const langRaw = safeGet(ctx, "lang");
    const lang = enumOf(langRaw).slice(0, 16);
    const fmt = fmtOf();
    const listingId = safeGet(props, "listingId");
    let currency = safeGet(props, "currency");
    const [data, setData] = useState(null);
    const [loaded, setLoaded] = useState(false);
    const idPath = listingIdPath(listingId);
    useEffect(() => {
        safeCall(() => setData(null));
        safeCall(() => setLoaded(false));
        if (!idPath) return undefined;
        let cancelled = false;
        Promise.resolve()
            .then(() => api.get(`/listings/${idPath}/valuation`))
            .then((res) => {
                if (!cancelled) {
                    const resData = safeGet(res, "data");
                    safeCall(() => setData(isRecord(resData) ? resData : null));
                    safeCall(() => setLoaded(true));
                }
            })
            .catch(() => { if (!cancelled) safeCall(() => setLoaded(true)); });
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
            <View testID="valuation-panel-empty" style={[s.panel, s.panelRow]} accessible accessibilityRole="text" accessibilityLabel={t("كم يساوي؟")}>
                <Scale size={16} color={safeGet(colors, "primaryHover")} />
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
    try { currency = currencySymbol(safeGet(data, "currency_code"), currency); }
    catch { currency = null; }
    currency = typeof currency === "string" && !CTRL_RE.test(currency)
        ? currency.slice(0, 16)
        : (typeof currency === "number" && Number.isFinite(currency)
            ? String(currency).slice(0, 16) : null);
    const sep = lang === "ar" ? "، " : ", "; // i18n-data: list separator
    const estimateText = estimate
        ? `${t("تقدير السوق")}: ${fmt(estimate.p25)} – ${fmt(estimate.p75)} ${currency || ""}`
            + ` (${t("وسيط السوق")}: ${fmt(estimate.median)} ${currency || ""}`
            + `${sep}${fmt(estimate.samples)} ${t("إعلانات مماثلة")}`
            + `${sep}${t("المقارنة داخل نفس الدولة فقط")})`
        : null;

    return (
        <View testID="valuation-panel" style={s.panel} accessible accessibilityRole="text" accessibilityLabel={(estimateText || t("كم يساوي؟")).slice(0, 500)}>
            <View style={s.headRow}>
                <Scale size={16} color={safeGet(colors, "primaryHover")} />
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
            {!!days && <ExpectedDaysLineMobile days={safeGet(data, "expected_days_to_sell")} />}
        </View>
    );
}

const s = StyleSheet.create({
    panel: {
        marginTop: 12, borderRadius: 16, borderWidth: 1, borderColor: safeGet(colors, "border"),
        backgroundColor: safeGet(colors, "surfaceElevated"), paddingHorizontal: 12, paddingVertical: 10,
    },
    panelRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    headRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
    headText: { fontSize: 14, fontWeight: "900", color: safeGet(colors, "text") },
    boldText: { fontSize: 13, fontWeight: "800", color: safeGet(colors, "text") },
    bodyText: { fontSize: 13, color: safeGet(colors, "textMuted"), lineHeight: 19 },
    flexText: { flex: 1 },
    estimateText: { marginTop: 6 },
    confidenceChip: {
        borderRadius: 999, borderWidth: 1, borderColor: safeGet(colors, "border"),
        backgroundColor: safeGet(colors, "surfaceCard"), paddingHorizontal: 8, paddingVertical: 1,
    },
    confidenceText: { fontSize: 11, fontWeight: "800", color: safeGet(colors, "textMuted") },
    daysRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
});
