// Listing price history (mobile mirror of web
// components/listings/PriceHistoryPanel.js): plain react-native-svg
// line, no chart library. Renders only with >= 2 valid points; a
// failed request or a single point hides the block completely.
import { useEffect, useRef, useState } from "react";
import { I18nManager, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Line, Polygon, Polyline } from "react-native-svg";
import { History, Minus, TrendingDown, TrendingUp } from "lucide-react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { currencyExponent, formatMajor } from "../currency";
import {
    chartGeometry, currencySymbolFor, fillTemplate, formatChangePct,
    normalizePriceHistory,
} from "../priceHistory";

const CHART_HEIGHT = 96;

const safeId = (v) => {
    const s = typeof v === "number" && Number.isFinite(v) ? String(v)
        : typeof v === "string" ? v.trim() : "";
    return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : "";
};

function formatMinor(minor, currencyCode) {
    const exp = currencyExponent(currencyCode) ?? 2;
    const amount = formatMajor(minor / 10 ** exp, currencyCode);
    const symbol = currencySymbolFor(currencyCode);
    return symbol ? `${amount} ${symbol}` : amount;
}

function formatDate(ts, lang) {
    try {
        const locale = lang === "ar" || lang === "ur" ? `${lang}-u-nu-latn` : lang;
        return new Date(ts).toLocaleDateString(locale, {
            year: "numeric", month: "short", day: "numeric",
        });
    } catch {
        return new Date(ts).toISOString().slice(0, 10);
    }
}

export default function PriceHistoryPanelMobile({ listingId }) {
    const { t, lang } = useI18n();
    const { palette } = useThemeMode();
    const [history, setHistory] = useState(null);
    const [chartWidth, setChartWidth] = useState(320);
    const seqRef = useRef(0);
    const id = safeId(listingId);

    useEffect(() => {
        const seq = ++seqRef.current;
        setHistory(null);
        if (!id) return undefined;
        api.get(`/listings/${encodeURIComponent(id)}/price-history`)
            .then(({ data }) => {
                if (seq === seqRef.current) setHistory(normalizePriceHistory(data));
            })
            .catch(() => {
                if (seq === seqRef.current) setHistory(null);
            });
        return () => { seqRef.current += 1; };
    }, [id]);

    if (!id || !history) return null;

    const { points, firstMinor, lowestMinor, currentMinor, changePct,
        direction, currencyCode, firstAt, lastAt } = history;
    const tone = direction === "down"
        ? { stroke: palette.success, badgeBg: palette.successBg, badgeText: palette.success, Icon: TrendingDown }
        : direction === "up"
            ? { stroke: palette.warning, badgeBg: palette.warningBg, badgeText: palette.warning, Icon: TrendingUp }
            : { stroke: palette.primary, badgeBg: palette.surfaceElevated, badgeText: palette.textMuted, Icon: Minus };
    const { Icon } = tone;
    const geo = chartGeometry(points, chartWidth, CHART_HEIGHT, 8, I18nManager.isRTL);
    const pct = formatChangePct(changePct);
    const changeText = direction === "down"
        ? fillTemplate(t("انخفض السعر بنسبة {pct} منذ أول سعر معلن"), { pct: `${pct}%` })
        : direction === "up"
            ? fillTemplate(t("ارتفع السعر بنسبة {pct} منذ أول سعر معلن"), { pct: `${pct}%` })
            : direction === "flat"
                ? t("لم يتغيّر السعر منذ أول سعر معلن")
                : "";
    const summary = fillTemplate(
        t("بدأ السعر بـ {first}، وأدنى سعر {lowest}، والسعر الحالي {current}"),
        {
            first: formatMinor(firstMinor, currencyCode),
            lowest: formatMinor(lowestMinor, currencyCode),
            current: formatMinor(currentMinor, currencyCode),
        },
    );
    const stats = [
        { label: t("أول سعر معلن"), value: formatMinor(firstMinor, currencyCode), strong: false },
        { label: t("أدنى سعر وصل إليه الإعلان"), value: formatMinor(lowestMinor, currencyCode), strong: true },
        { label: t("السعر الحالي"), value: formatMinor(currentMinor, currencyCode), strong: false },
    ];
    const dots = [geo.coords[0], geo.lowestCoord, geo.coords[geo.coords.length - 1]]
        .filter(Boolean)
        .filter((c, i, arr) => arr.findIndex((o) => o.x === c.x && o.y === c.y) === i);
    const s = makeStyles(palette);

    return (
        <View testID="price-history-panel" style={s.card}
            accessible
            accessibilityLabel={`${t("سجل سعر الإعلان")}. ${summary}${changeText ? `. ${changeText}` : ""}`}>
            <View style={s.headerRow}>
                <History size={16} color={palette.primaryText} />
                <Text style={s.title}>{t("سجل سعر الإعلان")}</Text>
                {!!changeText && (
                    <View testID="price-history-change"
                        style={[s.badge, { backgroundColor: tone.badgeBg }]}>
                        <Icon size={14} color={tone.badgeText} />
                        <Text style={[s.badgeText, { color: tone.badgeText }]}>
                            {changeText}
                        </Text>
                    </View>
                )}
            </View>
            <View onLayout={(e) => {
                const w = Math.round(e?.nativeEvent?.layout?.width || 0);
                if (w > 0 && w !== chartWidth) setChartWidth(w);
            }}>
                <Svg width={chartWidth} height={CHART_HEIGHT}
                    accessibilityLabel={t("رسم بياني يوضح تغيّر سعر الإعلان عبر الزمن")}>
                    <Line x1={8} y1={CHART_HEIGHT - 8} x2={chartWidth - 8}
                        y2={CHART_HEIGHT - 8} stroke={palette.border} strokeWidth={1} />
                    <Polygon points={geo.areaPoints} fill={tone.stroke} opacity={0.12} />
                    <Polyline points={geo.linePoints} fill="none" stroke={tone.stroke}
                        strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
                    {dots.map((c, i) => (
                        <Circle key={i} cx={c.x} cy={c.y} r={3.5}
                            fill={palette.surfaceCard} stroke={tone.stroke} strokeWidth={2} />
                    ))}
                </Svg>
            </View>
            <View style={s.datesRow}>
                <Text style={s.dateText}>{formatDate(firstAt, lang)}</Text>
                <Text style={s.dateText}>{formatDate(lastAt, lang)}</Text>
            </View>
            <View style={s.statsRow}>
                {stats.map((stat) => (
                    <View key={stat.label}
                        style={[s.statCell, stat.strong && { backgroundColor: palette.successBg }]}>
                        <Text style={s.statLabel}>{stat.label}</Text>
                        <Text style={[s.statValue, stat.strong && { color: palette.success }]}>
                            {stat.value}
                        </Text>
                    </View>
                ))}
            </View>
        </View>
    );
}

const makeStyles = (palette) => StyleSheet.create({
    card: {
        backgroundColor: palette.surfaceCard, borderRadius: 20, padding: 16,
        borderWidth: 1, borderColor: palette.border, marginTop: 18,
    },
    headerRow: {
        flexDirection: "row", alignItems: "center", flexWrap: "wrap",
        gap: 8, marginBottom: 8,
    },
    title: {
        fontSize: 16, fontWeight: "900", color: palette.text, marginEnd: "auto",
    },
    badge: {
        flexDirection: "row", alignItems: "center", gap: 6,
        borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5,
    },
    badgeText: { fontSize: 11, fontWeight: "800" },
    datesRow: {
        flexDirection: "row", justifyContent: "space-between", marginTop: 2,
    },
    dateText: { fontSize: 11, color: palette.textMuted },
    statsRow: { flexDirection: "row", gap: 8, marginTop: 12 },
    statCell: {
        flex: 1, borderRadius: 16, paddingHorizontal: 8, paddingVertical: 10,
        backgroundColor: palette.surfaceElevated, alignItems: "center",
    },
    statLabel: {
        fontSize: 11, color: palette.textMuted, textAlign: "center",
    },
    statValue: {
        fontSize: 14, fontWeight: "900", color: palette.text, marginTop: 2,
        textAlign: "center",
    },
});
