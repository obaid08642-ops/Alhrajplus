// Safe-meeting viewings + guides (competitor-gap batch 4, slice B).
// Mobile mirror of web pages/ViewingsPage.js and the /guides hub
// (editorial buying guides + live gate-clearing car/area price
// guides for the active market). No payments anywhere; a no-show
// report joins the closed report loop (MyReports).
import { useCallback, useEffect, useRef, useState } from "react";
import {
    View, Text, ScrollView, TouchableOpacity, StyleSheet,
    ActivityIndicator, RefreshControl, Linking, Alert,
} from "react-native";
import { CalendarClock, MapPin } from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius, shadow } from "../theme";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import { SafetyTipsMobile } from "../components/TrustBitsMobile";
import { StakePanelMobile } from "../components/NovelBitsMobile";
import { VIEWING_STATUS_LABELS, labelOf } from "../trust";

const FILTERS = [
    ["", "الكل"], // i18n-data: t() key
    ["proposed", "بانتظار الرد"], // i18n-data: t() key
    ["accepted", "مقبول"], // i18n-data: t() key
    ["completed", "تمت المعاينة"], // i18n-data: t() key
];

export function ViewingsScreen({ navigation, route }) {
    const { t } = useI18n();
    const { user } = useAuth();
    const { current: country } = useCountry();
    const [items, setItems] = useState(null);
    const [filter, setFilter] = useState("");
    const [busyId, setBusyId] = useState("");
    const [tips, setTips] = useState(null);
    const [refreshing, setRefreshing] = useState(false);
    const seqRef = useRef(0);

    const load = useCallback(() => {
        if (!user) { setItems([]); return Promise.resolve(); }
        const seq = ++seqRef.current;
        return api.get("/viewings/mine", {
            params: { status: filter || undefined, limit: 50 },
        }).then(({ data }) => {
            if (seqRef.current !== seq) return;
            setItems(Array.isArray(data?.items) ? data.items : []);
        }).catch(() => {
            if (seqRef.current === seq) setItems([]);
        });
    }, [user, filter, country?.code]);

    useEffect(() => { load(); }, [load]);
    const focusId = route?.params?.id;
    useEffect(() => {
        if (!focusId || !user) return;
        api.get(`/viewings/${focusId}`).then(({ data }) => {
            const one = data?.viewing || data;
            if (!one?.id) return;
            setItems((prev) => [one,
                ...(prev || []).filter((v) => v.id !== one.id)]);
        }).catch(() => {});
    }, [focusId, user]);
    useEffect(() => {
        api.get("/viewings/safety-tips", {
            params: { country_code: country?.code || undefined },
        }).then(({ data }) => setTips(data?.tips || null))
            .catch(() => setTips(null));
    }, [country?.code]);

    // Literal api.post per action (web mirror): a dynamic
    // `/viewings/${id}/${path}` suffix hid all four routes from the
    // wiring guard / linking matrix.
    const act = async (viewing, path, body, successKey) => {
        setBusyId(viewing.id);
        try {
            const post = {
                respond: () => api.post(`/viewings/${viewing.id}/respond`, body || {}),
                cancel: () => api.post(`/viewings/${viewing.id}/cancel`, body || {}),
                complete: () => api.post(`/viewings/${viewing.id}/complete`, body || {}),
                "report-no-show": () => api.post(`/viewings/${viewing.id}/report-no-show`, body || {}),
            }[path];
            if (!post) return;
            const { data } = await post();
            Alert.alert(t(successKey));
            if (path === "report-no-show" && data?.report?.id) {
                navigation.navigate("MyReports");
                return;
            }
            await load();
        } catch (e) {
            Alert.alert(formatApiError(e) || t("تعذر تنفيذ الإجراء"));
            await load();
        } finally { setBusyId(""); }
    };

    if (!user) return (<View testID="viewings-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
        <Text style={{ fontSize: 15, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
        <TouchableOpacity testID="viewings-guest-login-btn" onPress={() => navigation.navigate("Login")} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: "#0B5FFF" }}>
            <Text style={{ color: "#fff", fontWeight: "800" }}>{t("تسجيل الدخول")}</Text>
        </TouchableOpacity>
    </View>);

    return (
        <ScrollView style={s.screen} testID="viewings-screen"
            contentContainerStyle={{ padding: 16, gap: 12 }}
            refreshControl={(
                <RefreshControl refreshing={refreshing}
                    onRefresh={async () => {
                        setRefreshing(true);
                        await load();
                        setRefreshing(false);
                    }} />
            )}>
            <Text style={s.hint}>
                {t("معاينة آمنة في مكان عام قبل أي اتفاق. لا تحوّل مبلغًا مقدمًا أبدًا.")}
            </Text>
            <View style={s.chipRow}>
                {FILTERS.map(([value, label]) => (
                    <TouchableOpacity key={value || "all"}
                        testID={`viewings-filter-${value || "all"}`}
                        onPress={() => setFilter(value)}
                        style={[s.chip, filter === value && s.chipActive]}>
                        <Text style={[s.chipText,
                            filter === value && s.chipTextActive]}>
                            {t(label)}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>
            {items === null && (
                <ActivityIndicator color={colors.primary} />
            )}
            {items?.length === 0 && (
                <View testID="viewings-empty" style={[s.card, shadow.card]}>
                    <Text style={s.cardTitle}>
                        {t("لا مواعيد معاينة بعد")}
                    </Text>
                    <Text style={s.hint}>
                        {t("من صفحة أي إعلان اختر «اقترح موعد معاينة» لمقابلة البائع في مكان عام.")}
                    </Text>
                </View>
            )}
            {(items || []).map((v) => {
                const at = v.proposed_at ? new Date(v.proposed_at) : null;
                const past = at && at.getTime() <= Date.now();
                const statusKey = labelOf(VIEWING_STATUS_LABELS, v.status);
                const busy = busyId === v.id;
                return (
                    <View key={v.id} testID={`viewing-${v.id}`}
                        style={[s.card, shadow.card]}>
                        <TouchableOpacity
                            onPress={() => navigation.navigate(
                                "ListingDetail", { id: v.listing_id })}>
                            <Text style={s.cardTitle}>
                                {v.listing_title || t("إعلان")}
                            </Text>
                        </TouchableOpacity>
                        <Text style={s.hint}>
                            {statusKey ? t(statusKey) : v.status}
                            {" · "}
                            {v.role === "seller"
                                ? t("أنت البائع") : t("أنت المشتري")}
                        </Text>
                        <View style={s.metaRow}>
                            <CalendarClock size={14} color={colors.primary} />
                            <Text style={s.body}>
                                {at ? at.toLocaleString() : ""}
                            </Text>
                        </View>
                        <View style={s.metaRow}>
                            <MapPin size={14} color={colors.primary} />
                            <Text style={s.body}>{v.place_name}</Text>
                        </View>
                        {!!v.note && <Text style={s.hint}>{v.note}</Text>}
                        <View style={s.chipRow}>
                            {v.status === "proposed" && !v.is_proposer && !past && (
                                <>
                                    <TouchableOpacity disabled={busy}
                                        testID={`viewing-accept-${v.id}`}
                                        style={[s.btn, s.btnPrimary]}
                                        onPress={() => act(v, "respond",
                                            { action: "accept" },
                                            "تم قبول موعد المعاينة")}> // i18n-data: t() key
                                        <Text style={s.btnPrimaryText}>
                                            {t("قبول")}
                                        </Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity disabled={busy}
                                        testID={`viewing-decline-${v.id}`}
                                        style={[s.btn, s.btnDanger]}
                                        onPress={() => act(v, "respond",
                                            { action: "decline" },
                                            "تم رفض موعد المعاينة")}> // i18n-data: t() key
                                        <Text style={s.btnDangerText}>
                                            {t("رفض")}
                                        </Text>
                                    </TouchableOpacity>
                                </>
                            )}
                            {["proposed", "accepted"].includes(v.status) && !past && (
                                <TouchableOpacity disabled={busy}
                                    testID={`viewing-cancel-${v.id}`}
                                    style={s.btn}
                                    onPress={() => act(v, "cancel", {},
                                        "تم إلغاء الموعد")}> // i18n-data: t() key
                                    <Text style={s.btnText}>
                                        {t("إلغاء الموعد")}
                                    </Text>
                                </TouchableOpacity>
                            )}
                            {v.status === "accepted" && past && (
                                <>
                                    <TouchableOpacity disabled={busy}
                                        testID={`viewing-complete-${v.id}`}
                                        style={[s.btn, s.btnPrimary]}
                                        onPress={() => act(v, "complete", {},
                                            "سُجّلت المعاينة كمكتملة")}> // i18n-data: t() key
                                        <Text style={s.btnPrimaryText}>
                                            {t("تمت المعاينة")}
                                        </Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity disabled={busy}
                                        testID={`viewing-noshow-${v.id}`}
                                        style={[s.btn, s.btnDanger]}
                                        onPress={() => act(v,
                                            "report-no-show", {},
                                            "تم إرسال بلاغ عدم الحضور")}> // i18n-data: t() key
                                        <Text style={s.btnDangerText}>
                                            {t("لم يحضر الطرف الآخر")}
                                        </Text>
                                    </TouchableOpacity>
                                </>
                            )}
                        </View>
                        <StakePanelMobile viewing={v} onChanged={load} />
                    </View>
                );
            })}
            <View style={[s.card, shadow.card]}>
                <Text style={s.cardTitle}>{t("نصائح معاينة آمنة")}</Text>
                <SafetyTipsMobile tips={tips} />
                <TouchableOpacity
                    onPress={() => navigation.navigate(
                        "StaticPage", { slug: "safety" })}>
                    <Text style={[s.hint, {
                        color: colors.primary, fontWeight: "800",
                        marginTop: 6,
                    }]}>
                        {t("مركز السلامة")}
                    </Text>
                </TouchableOpacity>
            </View>
        </ScrollView>
    );
}

export function GuidesScreen({ navigation, route }) {
    const { t } = useI18n();
    const { current: country } = useCountry();
    const [guides, setGuides] = useState(null);
    const [priceGuides, setPriceGuides] = useState(null);
    const [openGuide, setOpenGuide] = useState(null);

    useEffect(() => {
        const slug = route?.params?.slug;
        if (slug) openEditorial({ slug });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [route?.params?.slug]);
    useEffect(() => {
        api.get("/seo/guides")
            .then(({ data }) => setGuides(data?.guides || []))
            .catch(() => setGuides([]));
    }, []);
    useEffect(() => {
        api.get("/seo/price-guides", {
            params: { country_code: country?.code || undefined },
        }).then(({ data }) => setPriceGuides(data))
            .catch(() => setPriceGuides(null));
    }, [country?.code]);

    const openEditorial = async (guide) => {
        if (openGuide?.slug === guide.slug) {
            setOpenGuide(null);
            return;
        }
        try {
            const { data } = await api.get("/seo/guide",
                { params: { slug: guide.slug } });
            setOpenGuide(data);
        } catch (_) { setOpenGuide(null); }
    };

    const priceSection = (key, heading) => (
        (priceGuides?.[key] || []).length > 0 && (
            <View key={key} style={{ gap: 8 }}>
                <Text style={s.sectionTitle}>{t(heading)}</Text>
                {priceGuides[key].map((guide) => (
                    <TouchableOpacity key={guide.path}
                        testID={`price-guide-${guide.path}`}
                        style={[s.card, shadow.card]}
                        onPress={() => guide.url
                            && Linking.openURL(guide.url).catch(() => {})}>
                        <Text style={s.cardTitle}>{guide.title_ar}</Text>
                        <Text style={s.hint}>
                            {t("بناءً على {n} إعلانًا مسعّرًا")
                                .replace("{n}",
                                    String(guide.priced_listings ?? ""))}
                        </Text>
                    </TouchableOpacity>
                ))}
            </View>
        )
    );

    return (
        <ScrollView style={s.screen} testID="guides-screen"
            contentContainerStyle={{ padding: 16, gap: 12 }}>
            <Text style={s.sectionTitle}>{t("أدلة الشراء الآمن")}</Text>
            {guides === null && (
                <ActivityIndicator color={colors.primary} />
            )}
            {(guides || []).map((guide) => (
                <View key={guide.slug} style={[s.card, shadow.card]}>
                    <TouchableOpacity testID={`guide-${guide.slug}`}
                        onPress={() => openEditorial(guide)}>
                        <Text style={s.cardTitle}>{guide.title_ar}</Text>
                        <Text style={s.hint}>{guide.description_ar}</Text>
                        <Text style={s.hint}>
                            {t("آخر تحديث")}: {guide.updated}
                        </Text>
                    </TouchableOpacity>
                    {openGuide?.slug === guide.slug && (
                        <View style={{ marginTop: 8, gap: 6 }}>
                            {(openGuide.sections || []).map((section) => (
                                <View key={section.heading}>
                                    <Text style={[s.body, { fontWeight: "900" }]}>
                                        {section.heading}
                                    </Text>
                                    {(section.paragraphs || []).map((p, i) => (
                                        <Text key={i} style={s.body}>{p}</Text>
                                    ))}
                                    {(section.bullets || []).map((b, i) => (
                                        <Text key={i} style={s.body}>
                                            • {b}
                                        </Text>
                                    ))}
                                </View>
                            ))}
                        </View>
                    )}
                </View>
            ))}

            {!!priceGuides && (
                <View testID="price-guides-hub" style={{ gap: 12 }}>
                    <Text style={s.sectionTitle}>
                        {t("أدلة أسعار حية من إعلانات المنصة")}
                    </Text>
                    <Text style={s.hint}>
                        {t("تقارير أسعار محسوبة من إعلانات مسعّرة حديثة في دولتك، تُنشر فقط عند توفر {min} إعلانًا مسعّرًا على الأقل من {sellers} بائعين مختلفين خلال آخر {days} يومًا.")
                            .replace("{min}",
                                String(priceGuides.gate?.min_priced ?? ""))
                            .replace("{sellers}",
                                String(priceGuides.gate?.min_sellers ?? ""))
                            .replace("{days}",
                                String(priceGuides.gate?.window_days ?? ""))}
                        {priceGuides.as_of
                            ? ` ${t("حتى")} ${priceGuides.as_of}` : ""}
                    </Text>
                    {priceSection("car_price_guides",
                        "أدلة أسعار السيارات")} // i18n-data: t() key
                    {priceSection("area_guides",
                        "أدلة أسعار المناطق والمدن")} // i18n-data: t() key
                    {priceSection("model_price_guides",
                        "أدلة أسعار موديلات أخرى")} // i18n-data: t() key
                    {!(priceGuides.car_price_guides || []).length
                        && !(priceGuides.area_guides || []).length
                        && !(priceGuides.model_price_guides || []).length && (
                        <Text testID="price-guides-empty" style={s.hint}>
                            {t("لا تقارير أسعار مستوفية حد النشر في دولتك بعد — تظهر هنا تلقائيًا عندما تتوفر إعلانات مسعّرة كافية.")}
                        </Text>
                    )}
                </View>
            )}
        </ScrollView>
    );
}

const s = StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    sectionTitle: { fontSize: 17, fontWeight: "900", color: colors.text },
    card: {
        backgroundColor: colors.surface, borderRadius: radius.lg,
        padding: 14, gap: 6,
    },
    cardTitle: { fontSize: 15, fontWeight: "900", color: colors.text },
    hint: { fontSize: 12, color: colors.textMuted, lineHeight: 17 },
    body: { fontSize: 13, color: colors.text, lineHeight: 19 },
    metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    chip: {
        paddingHorizontal: 12, paddingVertical: 7,
        borderRadius: radius.full, borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surfaceElevated,
    },
    chipActive: {
        backgroundColor: colors.primary, borderColor: colors.primary,
    },
    chipText: { fontSize: 12, fontWeight: "800", color: colors.text },
    chipTextActive: { color: colors.primaryFg },
    btn: {
        paddingHorizontal: 14, paddingVertical: 8,
        borderRadius: radius.full, borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surfaceElevated,
    },
    btnPrimary: {
        backgroundColor: colors.primary, borderColor: colors.primary,
    },
    btnDanger: {
        backgroundColor: "rgba(239,68,68,0.1)",
        borderColor: "rgba(239,68,68,0.45)",
    },
    btnText: { fontSize: 12, fontWeight: "800", color: colors.text },
    btnPrimaryText: {
        fontSize: 12, fontWeight: "800", color: colors.primaryFg,
    },
    btnDangerText: { fontSize: 12, fontWeight: "800", color: "#DC2626" },
});
