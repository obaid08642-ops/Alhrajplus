// Web↔mobile parity screens (Axis D): mirrors of web-only pages —
// HiddenListings (/hidden-listings), VerifySeller (/verify-seller),
// Compare (/compare) and MarketReport (/market/...). Same backend
// endpoints and same honest labelling as the web twins; no new data.
import { useCallback, useEffect, useState } from "react";
import {
    View, Text, ScrollView, FlatList, TouchableOpacity, TextInput,
    ActivityIndicator, StyleSheet, Share, Linking,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, shadow } from "../theme";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import ListingCard from "../components/ListingCard";
import { setHiddenCached } from "../listingFlags";
// FlatList perf defaults — defined once at module scope.
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};


const rowsOf = (d) => (Array.isArray(d) ? d : d?.items || []);

// ---------- HIDDEN LISTINGS (web AccountCollectionPage kind=hidden) ----------
export function HiddenListingsScreen({ navigation }) {
    const { t } = useI18n();
    const { user } = useAuth();
    const { country, dataVersion } = useCountry();
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const load = useCallback(async () => {
        setLoading(true); setError("");
        try {
            const { data } = await api.get("/hidden-listings", { params: { country_code: country } });
            setItems(rowsOf(data));
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || t("تعذر تحميل البيانات"));
        } finally { setLoading(false); }
    }, [country, t]);
    useEffect(() => { if (user) load(); }, [load, dataVersion, user]);
    const unhide = async (id) => {
        setBusy(id);
        try {
            await api.delete(`/hidden-listings/${id}`);
            setHiddenCached(user?.id, id, false);
            setItems((rows) => rows.filter((r) => (r.listing?.id || r.listing_id || r.id) !== id));
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || t("تعذر تنفيذ الإجراء"));
        } finally { setBusy(""); }
    };
    if (!user) return (<View testID="hidden-listings-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
      <Text style={{ fontSize: 15, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
      <TouchableOpacity testID="hidden-listings-guest-login-btn" onPress={() => navigation.navigate("Login")} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: "#0B5FFF" }}>
        <Text style={{ color: "#fff", fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
      </TouchableOpacity>
    </View>);
    if (loading) return <View style={s.center} testID="hidden-listings-screen"><ActivityIndicator color={colors.primary} size="large" /></View>;
    return (
        <View style={s.wrap} testID="hidden-listings-screen">
            {!!error && <Text style={s.error}>{error}</Text>}
            <FlatList
                data={items} numColumns={2}
                keyExtractor={(r) => String(r.listing?.id || r.listing_id || r.id)}
                contentContainerStyle={{ padding: 8, paddingBottom: 130 }}
                renderItem={({ item }) => {
                    const listing = item.listing || item;
                    const id = listing.id || item.listing_id;
                    return (
                        <View style={{ flex: 1, margin: 4 }}>
                            <ListingCard listing={listing} />
                            <TouchableOpacity testID={`unhide-${id}`} disabled={busy === id}
                                onPress={() => unhide(id)} style={s.unhideBtn}
                                accessibilityRole="button" accessibilityLabel={t("إظهار الإعلان")}>
                                <Text style={s.unhideText}>{t("إظهار الإعلان")}</Text>
                            </TouchableOpacity>
                        </View>
                    );
                }}
                ListEmptyComponent={<Text style={s.muted}>{t("لا توجد بيانات بعد")}</Text>}
                {...FLAT_PERF}
            />
        </View>
    );
}

// ---------- VERIFY SELLER (web VerifySellerPage) ----------
export function VerifySellerScreen() {
    const { t } = useI18n();
    const { country } = useCountry();
    const [phone, setPhone] = useState("");
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);
    const [error, setError] = useState("");
    const check = async () => {
        if (!phone.trim() || busy) return;
        setBusy(true); setError(""); setResult(null);
        try {
            const { data } = await api.get("/verify/phone", { params: { phone: phone.trim(), country_code: country } });
            setResult(data);
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || t("تعذر تحميل البيانات"));
        } finally { setBusy(false); }
    };
    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content}>
            <Text style={s.title}>{t("التحقق من البائع")}</Text>
            <Text style={s.muted}>{t("أدخل رقم جوال البائع للتحقق من حسابه قبل التعامل معه")}</Text>
            <TextInput testID="verify-seller-phone" accessibilityLabel={t("رقم الجوال")} style={s.input} keyboardType="phone-pad"
                placeholder="+9665xxxxxxxx" value={phone} onChangeText={setPhone} />
            <TouchableOpacity testID="verify-seller-check" disabled={busy || !phone.trim()} onPress={check}
                style={[s.btn, (busy || !phone.trim()) && s.disabled]}
                accessibilityRole="button" accessibilityLabel={t("تحقق الآن")}>
                <Text style={s.btnText}>{busy ? t("جاري التحميل…") : t("تحقق الآن")}</Text>
            </TouchableOpacity>
            {!!error && <Text style={s.error}>{error}</Text>}
            {result && (result.found ? (
                <View style={[s.section, shadow.card]} testID="verify-result-found">
                    <Text style={s.body}>{result.phone_verified ? t("حساب مسجل وموثّق") : t("حساب مسجل — الجوال غير موثّق")}</Text>
                    {!!result.member_since && <Text style={s.muted}>{t("عضو منذ")} {result.member_since}</Text>}
                    {!!result.country_code && <Text style={s.muted}>{result.country_code}</Text>}
                </View>
            ) : (
                <View style={[s.section, shadow.card]} testID="verify-result-missing">
                    <Text style={s.body}>{t("لا يوجد حساب مسجل بهذا الرقم")}</Text>
                    <Text style={s.muted}>{t("disclaimer_text")}</Text>
                </View>
            ))}
        </ScrollView>
    );
}

// ---------- COMPARE (web ComparePage, GET /seo/compare) ----------
export function CompareScreen() {
    const { t, lang } = useI18n();
    const [data, setData] = useState(null);
    const [state, setState] = useState("loading");
    const payloadLang = lang === "en" ? "en" : "ar";
    useEffect(() => {
        let cancelled = false;
        setState("loading");
        api.get("/seo/compare", { params: { lang: payloadLang } })
            .then(({ data: payload }) => { if (!cancelled) { setData(payload); setState("ready"); } })
            .catch(() => { if (!cancelled) setState("error"); });
        return () => { cancelled = true; };
    }, [payloadLang]);
    const title = data?.title || t("مقارنة منصات الإعلانات المبوبة");
    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content} testID="compare-screen">
            <Text style={s.title}>{title}</Text>
            {state === "loading" && <Text style={s.muted}>{t("جاري التحميل…")}</Text>}
            {state === "error" && <Text style={s.muted}>{t("تعذر تحميل المقارنة حاليًا.")}</Text>}
            {state === "ready" && data && (
                <>
                    <Text style={s.body}>{data.intro}</Text>
                    <Text style={s.muted}>{t("تاريخ مراجعة المصادر")}: {data.reviewed_at} • {t("آخر تحديث")}: {data.updated_at}</Text>
                    {(data.rows || []).map((row) => (
                        <View key={row.feature} style={[s.section, shadow.card]}>
                            <Text style={s.cardTitle}>{row.feature}</Text>
                            {!!row.note && <Text style={s.muted}>{row.note}</Text>}
                            {(data.platforms || []).map((p) => (
                                <Text key={p.key} style={s.body}>{p.name}: {row.values?.[p.key]}</Text>
                            ))}
                        </View>
                    ))}
                    <Text style={s.cardTitle}>{t("المصادر")}</Text>
                    {(data.platforms || []).filter((p) => p.source).map((p) => (
                        <TouchableOpacity key={p.key} onPress={() => Linking.openURL(p.source).catch(() => {})}>
                            <Text style={s.link}>{p.name}: {p.source}</Text>
                        </TouchableOpacity>
                    ))}
                    <Text style={s.muted}>{data.disclaimer}</Text>
                    <TouchableOpacity style={s.btn} accessibilityRole="button" accessibilityLabel={t("مشاركة")}
                        onPress={() => Share.share({ title, message: title }).catch(() => {})}>
                        <Text style={s.btnText}>{t("مشاركة")}</Text>
                    </TouchableOpacity>
                </>
            )}
        </ScrollView>
    );
}

// ---------- MARKET REPORT (web MarketReportPage, GET /seo/market-report) ----------
export function MarketReportScreen({ route }) {
    const { t } = useI18n();
    const { country } = useCountry();
    const [category, setCategory] = useState(route?.params?.category || "cars");
    const [brand, setBrand] = useState(route?.params?.brand || "");
    const [model, setModel] = useState(route?.params?.model || "");
    const [cityId, setCityId] = useState(route?.params?.cityId || "");
    const [data, setData] = useState(null);
    const [state, setState] = useState("idle");
    const run = async () => {
        setState("loading"); setData(null);
        const query = brand.trim() && model.trim()
            ? { type: cityId.trim() ? "model-city" : "model-country", category: category.trim().toLowerCase(), brand: brand.trim().toLowerCase(), model: model.trim().toLowerCase(), ...(cityId.trim() ? { city_id: cityId.trim().toLowerCase() } : { country_code: country }) }
            : { type: "city-category", category: category.trim().toLowerCase(), city_id: cityId.trim().toLowerCase() };
        try {
            const { data: payload } = await api.get("/seo/market-report", { params: query });
            setData(payload);
            setState(payload && payload.total_count > 0 ? "ready" : "empty");
        } catch (e) {
            setState(e?.response?.status === 404 ? "notfound" : "error");
        }
    };
    const indexable = Boolean(state === "ready" && data?.gate?.indexable);
    const statRows = indexable ? [
        [t("السعر الوسيط"), data.price_median], [t("المتوسط الحسابي"), data.price_mean],
        [t("الربع الأدنى"), data.price_p25], [t("الربع الأعلى"), data.price_p75],
        [t("أدنى سعر معلن"), data.price_min], [t("أعلى سعر معلن"), data.price_max],
    ].filter(([, v]) => v != null) : [];
    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content} testID="market-report-screen">
            <Text style={s.title}>{t("تقرير أسعار السوق")}</Text>
            <TextInput testID="market-report-category" accessibilityLabel={t("الفئة")} style={s.input} value={category} onChangeText={setCategory} placeholder={t("الفئة")} />
            <TextInput testID="market-report-brand" accessibilityLabel={t("العلامة")} style={s.input} value={brand} onChangeText={setBrand} placeholder={t("العلامة")} />
            <TextInput testID="market-report-model" accessibilityLabel={t("الموديل")} style={s.input} value={model} onChangeText={setModel} placeholder={t("الموديل")} />
            <TextInput testID="market-report-city" accessibilityLabel={t("المدينة")} style={s.input} value={cityId} onChangeText={setCityId} placeholder={t("المدينة")} />
            <TouchableOpacity testID="market-report-run" style={s.btn} onPress={run}
                accessibilityRole="button" accessibilityLabel={t("معاينة")}>
                <Text style={s.btnText}>{t("معاينة")}</Text>
            </TouchableOpacity>
            {state === "loading" && <Text style={s.muted}>{t("جاري التحميل…")}</Text>}
            {(state === "empty" || state === "notfound") && <Text style={s.muted} testID="market-report-empty">{t("لا توجد بيانات كافية بعد لنشر هذا التقرير.")}</Text>}
            {state === "error" && <Text style={s.error} testID="market-report-error">{t("تعذر تحميل البيانات")}</Text>}
            {state === "ready" && data && (
                <View style={[s.section, shadow.card]} testID="market-report-ready">
                    {!!data.heading && <Text style={s.cardTitle}>{data.heading}</Text>}
                    <Text style={s.body}>{data.summary_ar || t("لا توجد بيانات كافية بعد لنشر هذا التقرير.")}</Text>
                    {statRows.map(([label, value]) => (
                        <Text key={label} style={s.body}>{label}: {Number(value).toLocaleString("en-US")}</Text>
                    ))}
                </View>
            )}
        </ScrollView>
    );
}

// ---------- CAR REPORT (web CarReportPage, GET /cars/:id/report) ----------
export function CarReportScreen({ route }) {
    const { t } = useI18n();
    const carId = route?.params?.carId || "";
    const token = route?.params?.token || "";
    const [report, setReport] = useState(null);
    const [error, setError] = useState("");
    useEffect(() => {
        let cancelled = false;
        api.get(`/cars/${carId}/report`, { params: { token } })
            .then(({ data }) => { if (!cancelled) setReport(data); })
            .catch(() => { if (!cancelled) setError(t("تقرير السيارة غير متاح")); });
        return () => { cancelled = true; };
    }, [carId, token, t]);
    if (error) return <View style={s.center} testID="car-report-screen"><Text style={s.error} testID="car-report-error">{error}</Text></View>;
    if (!report) return <View style={s.center} testID="car-report-screen"><ActivityIndicator color={colors.primary} size="large" /></View>;
    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content} testID="car-report-screen">
            <Text style={s.title}>{report.brand} {report.model} {report.trim || ""} {report.year}</Text>
            <Text style={s.muted}>{t("تقرير تاريخ سجله المالك — ليست فحصًا من المنصة")}</Text>
            {(report.records || []).map((r, i) => (
                <View key={i} style={[s.section, shadow.card]}>
                    <Text style={s.cardTitle}>{t({ service: "صيانة", repair: "إصلاح", accident: "حادث", mileage: "عداد", document: "مستند", other: "أخرى" }[r.kind] || r.kind)}</Text>
                    <Text style={s.body}>{r.title}</Text>
                    {!!r.date && <Text style={s.muted}>{r.date}</Text>}
                </View>
            ))}
        </ScrollView>
    );
}

const s = StyleSheet.create({
    wrap: { flex: 1, backgroundColor: colors.bg },
    center: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: colors.bg },
    content: { padding: 16, gap: 12, paddingBottom: 40 },
    section: { backgroundColor: colors.surface, borderRadius: 20, padding: 16, gap: 8 },
    title: { fontSize: 20, fontWeight: "900", color: colors.text },
    cardTitle: { fontSize: 16, fontWeight: "800", color: colors.text },
    body: { fontSize: 14, color: colors.text },
    muted: { fontSize: 12, color: colors.textMuted },
    error: { fontSize: 14, color: "#DC2626", padding: 12 },
    link: { fontSize: 12, color: colors.primary },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, color: colors.text, backgroundColor: colors.surface },
    btn: { backgroundColor: colors.primary, borderRadius: 12, paddingVertical: 12, alignItems: "center" },
    btnText: { color: "#fff", fontWeight: "800" },
    disabled: { opacity: 0.5 },
    unhideBtn: { marginTop: 4, padding: 8, borderRadius: 9, backgroundColor: colors.surface, alignItems: "center" },
    unhideText: { color: colors.primary, fontWeight: "800", fontSize: 12 },
});
