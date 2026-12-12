// Reaudit 2026-12-12 gaps hub (mobile mirror of web ReauditGapsPage):
// illustrative finance calculator, price trends, seller analytics,
// auto-reply toggle, shared collections, trade-ins. Bulk CSV import
// stays web-first (file paste); the API is shared.
import { useCallback, useEffect, useState } from "react";
import {
    View, Text, ScrollView, TouchableOpacity, TextInput, StyleSheet,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, shadow } from "../theme";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";

export function ReauditGapsScreen() {
    const { t } = useI18n();
    const { country } = useCountry();
    const [error, setError] = useState("");
    const [calc, setCalc] = useState({ price: "", down_payment: "", months: "12", annual_rate_pct: "" });
    const [calcOut, setCalcOut] = useState(null);
    const [trend, setTrend] = useState(null);
    const [analytics, setAnalytics] = useState(null);
    const [collections, setCollections] = useState([]);
    const [tradeIns, setTradeIns] = useState([]);

    const load = useCallback(async () => {
        const [tr2, a, col, ti] = await Promise.all([
            api.get("/market/price-trend", { params: { country_code: country, months: 12 } }).catch(() => null),
            api.get("/seller/analytics", { params: { days: 30 } }).catch(() => null),
            api.get("/collections/mine").catch(() => null),
            api.get("/seller/trade-ins").catch(() => null),
        ]);
        if (tr2) setTrend(tr2.data);
        if (a) setAnalytics(a.data);
        if (col) setCollections(col.data.items || []);
        if (ti) setTradeIns(ti.data.items || []);
    }, [country]);
    useEffect(() => { load(); }, [load]);

    const runCalc = async () => {
        setError("");
        try {
            const r = await api.post("/tools/finance-calculator", {
                price: Number(calc.price),
                down_payment: Number(calc.down_payment || 0),
                months: Number(calc.months),
                annual_rate_pct: Number(calc.annual_rate_pct || 0),
                fees: 0,
            });
            setCalcOut(r.data);
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || t("تعذر تنفيذ الإجراء"));
        }
    };

    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content}>
            {!!error && <Text style={s.error}>{error}</Text>}
            <View style={[s.section, shadow.card]} testID="finance-calc">
                <Text style={s.title}>{t("حاسبة تمويل توضيحية")}</Text>
                <TextInput accessibilityLabel={t("السعر")} style={s.input} keyboardType="numeric"
                    placeholder={t("السعر")} value={calc.price}
                    onChangeText={(v) => setCalc({ ...calc, price: v })} />
                <TextInput accessibilityLabel={t("الدفعة الأولى")} style={s.input} keyboardType="numeric"
                    placeholder={t("الدفعة الأولى")} value={calc.down_payment}
                    onChangeText={(v) => setCalc({ ...calc, down_payment: v })} />
                <TextInput accessibilityLabel={t("عدد الأشهر")} style={s.input} keyboardType="numeric"
                    placeholder={t("عدد الأشهر")} value={calc.months}
                    onChangeText={(v) => setCalc({ ...calc, months: v })} />
                <TextInput accessibilityLabel={t("النسبة السنوية")} style={s.input} keyboardType="numeric"
                    placeholder={t("النسبة السنوية")} value={calc.annual_rate_pct}
                    onChangeText={(v) => setCalc({ ...calc, annual_rate_pct: v })} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("احسب")} style={s.btn} onPress={runCalc}>
                    <Text style={s.btnText}>{t("احسب")}</Text>
                </TouchableOpacity>
                {calcOut ? (
                    <View>
                        <Text style={s.body}>{t("القسط الشهري التوضيحي")}: {calcOut.monthly_payment}</Text>
                        <Text style={s.body}>{t("إجمالي التكلفة التوضيحية")}: {calcOut.total_cost}</Text>
                        <Text style={s.muted}>{calcOut.label}</Text>
                    </View>
                ) : null}
            </View>

            <View style={[s.section, shadow.card]} testID="price-trend">
                <Text style={s.title}>{t("اتجاهات الأسعار")}</Text>
                {(trend?.series || []).map((p) => (
                    <Text key={p.month} style={s.body}>
                        {p.month}: {p.gated ? t("بيانات غير كافية بعد") : p.median_price} ({p.sample_size})
                    </Text>
                ))}
                {trend ? <Text style={s.muted}>{trend.label}</Text> : null}
            </View>

            {analytics ? (
                <View style={[s.section, shadow.card]} testID="seller-analytics">
                    <Text style={s.title}>{t("تحليلات البائع")}</Text>
                    <Text style={s.body}>
                        {t("انطباعات")}: {analytics.totals.impressions} — {t("مشاهدات")}: {analytics.totals.views}
                    </Text>
                    <Text style={s.muted}>{analytics.note}</Text>
                </View>
            ) : null}

            <View style={[s.section, shadow.card]} testID="collections">
                <Text style={s.title}>{t("مجموعات مشتركة")}</Text>
                {collections.map((c) => (
                    <Text key={c.id} style={s.body}>{c.title} ({(c.listings || []).length})</Text>
                ))}
            </View>

            {tradeIns.length ? (
                <View style={[s.section, shadow.card]} testID="trade-ins">
                    <Text style={s.title}>{t("طلبات الاستبدال")}</Text>
                    {tradeIns.map((x) => (
                        <Text key={x.id} style={s.body}>{x.trade_in_title}: {x.estimated_difference}</Text>
                    ))}
                </View>
            ) : null}
        </ScrollView>
    );
}

const s = StyleSheet.create({
    wrap: { flex: 1, backgroundColor: colors.bg },
    content: { padding: 16, gap: 12, paddingBottom: 40 },
    section: { backgroundColor: colors.surface, borderRadius: 20, padding: 16, gap: 8 },
    title: { fontSize: 16, fontWeight: "800", color: colors.text },
    body: { fontSize: 14, color: colors.text },
    muted: { fontSize: 12, color: colors.textMuted },
    error: { fontSize: 14, color: "#DC2626" },
    input: {
        borderWidth: 1, borderColor: colors.border, borderRadius: 12,
        paddingHorizontal: 12, paddingVertical: 10, color: colors.text,
    },
    btn: { backgroundColor: colors.primary, borderRadius: 12, paddingVertical: 12, alignItems: "center" },
    btnText: { color: "#fff", fontWeight: "800" },
});
