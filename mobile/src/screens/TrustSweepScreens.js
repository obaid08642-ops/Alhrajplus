// Trust hub (final sweep B): mobile mirror of web
// pages/TrustPage.js — blind double rating + delivery PIN,
// seriousness record + appeal, verification levels + licence
// declaration, seller offers, per-country transparency. No
// payments: the PIN receipts handover only.
import { useCallback, useEffect, useRef, useState } from "react";
import {
    View, Text, ScrollView, TouchableOpacity, StyleSheet,
    ActivityIndicator, RefreshControl, Alert, TextInput,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import {
    LICENCE_TYPE_LABELS, SELLER_OFFER_STATUS_LABELS,
    SERIOUSNESS_EVENT_LABELS, SERIOUSNESS_LEVEL_LABELS,
    TRANSPARENCY_METRIC_LABELS, VERIFICATION_LEVEL_LABELS,
    VERIFICATION_STATUS_LABELS, VERIFICATION_TIER_LABELS, labelOf,
} from "../trustSweep";

const TABS = [
    ["ratings", "التقييم الأعمى"], // i18n-data: t() key
    ["seriousness", "سجل الجدية"], // i18n-data: t() key
    ["verification", "مستويات التوثيق"], // i18n-data: t() key
    ["seller-offers", "عروض البائعين"], // i18n-data: t() key
    ["transparency", "شفافية الثقة"], // i18n-data: t() key
];

const COUNT_LABELS = {
    active_listings: "إعلانات نشطة", // i18n-data: t() key
    active_sellers: "بائعون نشطون", // i18n-data: t() key
    confirmed_deals: "صفقات مؤكدة من الطرفين", // i18n-data: t() key
    delivered_deals: "صفقات تم تسليمها", // i18n-data: t() key
    revealed_blind_ratings: "تقييمات أعمى ظهرت", // i18n-data: t() key
    auto_rejected_offers: "عروض رُفضت تلقائيًا دون الحد الأدنى", // i18n-data: t() key
    fresh_possession_badges: "شارات حيازة حديثة", // i18n-data: t() key
    closed_reports: "بلاغات أُغلقت", // i18n-data: t() key
};

export function TrustSweepScreen({ navigation, route }) {
    const { t } = useI18n();
    const { user } = useAuth();
    const { current: country } = useCountry();
    const [tab, setTab] = useState(
        TABS.some(([k]) => k === route?.params?.tab)
            ? route.params.tab : "ratings");
    // Deep link harajplus://trust?tab=<key> must switch the tab even
    // when this screen is already mounted (useState initial value only
    // runs once). Horizontal chip strip is off-screen for later tabs.
    useEffect(() => {
        if (TABS.some(([k]) => k === route?.params?.tab)) setTab(route.params.tab);
    }, [route?.params?.tab]);
    const [data, setData] = useState(null);
    const [busyId, setBusyId] = useState("");
    const [refreshing, setRefreshing] = useState(false);
    const [mintedPins, setMintedPins] = useState({});
    const [pinInputs, setPinInputs] = useState({});
    const [stars, setStars] = useState({});
    const [comments, setComments] = useState({});
    const [appealReasons, setAppealReasons] = useState({});
    const [licType, setLicType] = useState("commercial");
    const [licNumber, setLicNumber] = useState("");
    const [licExpiry, setLicExpiry] = useState("");
    const seqRef = useRef(0);

    const load = useCallback(() => {
        const seq = ++seqRef.current;
        setData(null);
        const countryCode = /^[A-Z]{2}$/.test(country?.code || "") ? country.code : null;
        const jobs = {
            ratings: () => Promise.all([
                api.get("/deal-confirmations/mine"),
                api.get("/deal-ratings/mine"),
            ]).then(([deals, ratings]) => ({
                deals: deals.data?.items || [],
                ratings: ratings.data || {},
            })),
            seriousness: () => api.get("/users/me/seriousness")
                .then((r) => r.data),
            verification: () => api.get("/users/me/verification")
                .then((r) => r.data),
            "seller-offers": () => api.get("/seller-offers/mine")
                .then((r) => r.data),
            transparency: () => api.get("/trust/transparency", {
                params: countryCode ? { country_code: countryCode } : {},
            }).then((r) => r.data),
        };
        if (!user && tab !== "transparency") {
            setData({});
            return Promise.resolve();
        }
        return jobs[tab]().then((value) => {
            if (seqRef.current === seq) setData(value);
        }).catch(() => {
            if (seqRef.current === seq) setData({});
        });
    }, [user, tab, country?.code]);

    useEffect(() => { load(); }, [load]);

    const act = async (id, run, doneLabel) => {
        setBusyId(id);
        try {
            const result = await run();
            if (doneLabel) Alert.alert(t(doneLabel));
            await load();
            return result;
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر التحديث"));
            return null;
        } finally { setBusyId(""); }
    };

    const card = (key, children) => (
        <View key={key} style={s.card} testID={key === "login" ? "trust-guest" : undefined}>{children}</View>
    );

    let body = null;
    if (data === null) {
        body = <ActivityIndicator color={colors.primary}
            style={{ marginTop: 32 }} />;
    } else if (!user && tab !== "transparency") {
        body = card("login", (
            <TouchableOpacity style={s.primaryBtn} testID="trust-guest-login-btn"
                onPress={() => navigation.navigate("Login")}>
                <Text style={s.primaryBtnText}>
                    {t("سجّل الدخول لعرض مركز الثقة")}</Text>
            </TouchableOpacity>
        ));
    } else if (tab === "ratings") {
        const deals = (data.deals || [])
            .filter((d) => d.status === "confirmed");
        const ratings = data.ratings || {};
        body = (
            <View>
                <Text style={s.intro}>
                    {t("بعد تأكيد الصفقة من الطرفين: سلّم برمز التسليم، ثم قيّم تقييمًا أعمى لا يظهر حتى يقيّم الطرفان أو تنتهي المهلة. لا نحتجز أي مبلغ — الرمز إثبات تسليم فقط.")}
                </Text>
                {deals.length === 0 && (
                    <Text style={s.empty}>
                        {t("لا صفقات مؤكدة بعد. أكّد سعر البيع من صفحة الإعلان أولًا.")}</Text>
                )}
                {deals.map((deal) => card(deal.id, (
                    <View>
                        <Text style={s.title}>
                            {deal.listing_title || deal.listing_id}</Text>
                        <Text style={s.body}>
                            {t("السعر المؤكد")}:{" "}
                            {Number(deal.final_price).toLocaleString()}
                            {" "}{deal.currency_code || ""}
                        </Text>
                        {deal.delivery?.state === "delivered" ? (
                            <Text style={s.body}>
                                {t("تم التسليم — باب التقييم الأعمى مفتوح")}
                                {deal.delivery.blind_rating_closes_at
                                    ? ` · ${t("يُغلق")}: ${new Date(deal.delivery.blind_rating_closes_at).toLocaleDateString()}`
                                    : ""}
                            </Text>
                        ) : (
                            <View>
                                {mintedPins[deal.id] && (
                                    <Text style={s.pin}>
                                        {mintedPins[deal.id]}</Text>
                                )}
                                <Text style={s.body}>
                                    {t("أعطِ الرمز للطرف الآخر عند التسليم الفعلي فقط، ويدخله هو لإثبات الاستلام.")}
                                </Text>
                                <TouchableOpacity style={s.actionBtn}
                                    disabled={busyId === deal.id}
                                    onPress={() => act(deal.id,
                                        async () => {
                                            const { data: minted } =
                                                await api.post(
                                                    `/deal-confirmations/${deal.id}/delivery-pin`, {});
                                            setMintedPins((p) => ({
                                                ...p,
                                                [deal.id]: minted.pin,
                                            }));
                                        })}>
                                    <Text style={s.actionText}>
                                        {t("إنشاء رمز التسليم")}</Text>
                                </TouchableOpacity>
                                <TextInput
                                    value={pinInputs[deal.id] || ""}
                                    onChangeText={(v) => setPinInputs(
                                        (p) => ({ ...p, [deal.id]: v }))}
                                    placeholder={t("رمز التسليم الذي استلمته")}
                                    keyboardType="numeric"
                                    style={s.input} />
                                <TouchableOpacity style={s.actionBtn}
                                    disabled={busyId === deal.id}
                                    onPress={() => act(deal.id, () =>
                                        api.post(
                                            `/deal-confirmations/${deal.id}/delivery-confirm`,
                                            { pin: pinInputs[deal.id] || "" }),
                                        "تم إثبات التسليم — باب التقييم الأعمى مفتوح")}>
                                    <Text style={s.actionText}>
                                        {t("تأكيد الاستلام بالرمز")}</Text>
                                </TouchableOpacity>
                            </View>
                        )}
                    </View>
                )))}
                {(ratings.awaiting_my_rating || []).map((item) =>
                    card(`await-${item.deal_id}`, (
                        <View>
                            <Text style={s.title}>
                                {item.listing_title}</Text>
                            <Text style={s.body}>
                                {t("تقييمك مخفي ولا يراه الطرف الآخر حتى يقيّم هو أيضًا أو تنتهي المهلة، ولا يمكن تعديله بعد الإرسال.")}
                            </Text>
                            <View style={s.chipsRow}>
                                {[1, 2, 3, 4, 5].map((value) => (
                                    <TouchableOpacity key={value}
                                        onPress={() => setStars((p) => ({
                                            ...p,
                                            [item.deal_id]: value,
                                        }))}
                                        style={[s.chip,
                                            stars[item.deal_id] === value
                                                && s.chipActive]}>
                                        <Text style={[s.chipText,
                                            stars[item.deal_id] === value
                                                && s.chipTextActive]}>
                                            {`${value} ★`}</Text>
                                    </TouchableOpacity>
                                ))}
                            </View>
                            <TextInput
                                value={comments[item.deal_id] || ""}
                                maxLength={500}
                                placeholder={t("تعليق (اختياري — دون بيانات تواصل)")}
                                onChangeText={(v) => setComments(
                                    (p) => ({
                                        ...p, [item.deal_id]: v }))}
                                style={s.input} />
                            <TouchableOpacity style={s.primaryBtn}
                                disabled={busyId === item.deal_id
                                    || !stars[item.deal_id]}
                                onPress={() => act(item.deal_id, () =>
                                    api.post(
                                        `/deal-confirmations/${item.deal_id}/blind-rating`,
                                        {
                                            stars: stars[item.deal_id],
                                            comment:
                                                comments[item.deal_id] || "",
                                        }),
                                    "أُرسل تقييمك مخفيًا")}>
                                <Text style={s.primaryBtnText}>
                                    {t("إرسال التقييم الأعمى")}</Text>
                            </TouchableOpacity>
                        </View>
                    )))}
                {(ratings.items || [])
                    .map((rating) => card(rating.id, (
                        <View>
                            <Text style={s.title}>
                                {rating.listing_title}</Text>
                            <Text style={s.body}>
                                {rating.status === "revealed"
                                    ? `${rating.stars} ★ ${rating.comment || ""}`
                                    : t("تقييم مخفي — يظهر عند تقييم الطرفين أو انتهاء المهلة")}
                            </Text>
                        </View>
                    )))}
            </View>
        );
    } else if (tab === "seriousness") {
        const summary = data || {};
        body = (
            <View>
                <Text style={s.intro}>
                    {t("سجل جديتك من نتائج موثقة: صفقات مؤكدة، معاينات، حجوزات، عروض مقبولة وغيابات. لا درجة قبل ثلاث نتائج على الأقل.")}
                </Text>
                {card("summary", (
                    <View>
                        <Text style={s.title}>
                            {summary.available
                                ? `${summary.score}/100 · ${t(labelOf(SERIOUSNESS_LEVEL_LABELS, summary.level) || "")}`
                                : t("بيانات غير كافية بعد لدرجة جدية")}
                        </Text>
                        <Text style={s.body}>
                            {t("نتائج إيجابية")}:{" "}
                            {summary.positive_events ?? 0}
                            {" · "}{t("نتائج سلبية")}:{" "}
                            {summary.negative_events ?? 0}
                        </Text>
                    </View>
                ))}
                {(data.events || []).map((event) => card(
                    event.key, (
                        <View>
                            <Text style={s.title}>
                                {t(labelOf(SERIOUSNESS_EVENT_LABELS,
                                    event.kind) || event.kind)}
                                {" "}({event.weight > 0 ? "+" : ""}
                                {event.weight})
                            </Text>
                            <Text style={s.body}>
                                {new Date(event.at)
                                    .toLocaleDateString()}
                                {event.excluded_by_appeal
                                    ? ` · ${t("مستبعد باعتراض مقبول")}` : ""}
                                {event.appeal_status === "pending"
                                    ? ` · ${t("اعتراض قيد المراجعة")}` : ""}
                            </Text>
                            {event.weight < 0
                                && !event.excluded_by_appeal
                                && event.appeal_status !== "pending" && (
                                <View>
                                    <TextInput
                                        value={appealReasons[
                                            event.key] || ""}
                                        maxLength={1000}
                                        placeholder={t("سبب الاعتراض — اشرح ما حدث")}
                                        onChangeText={(v) =>
                                            setAppealReasons((p) => ({
                                                ...p,
                                                [event.key]: v,
                                            }))}
                                        style={s.input} />
                                    <TouchableOpacity style={s.actionBtn}
                                        onPress={() => act(
                                            event.key, () =>
                                                api.post(
                                                    "/users/me/seriousness/appeals",
                                                    {
                                                        event_key:
                                                            event.key,
                                                        reason:
                                                            appealReasons[event.key] || "",
                                                    }),
                                            "وصل اعتراضك وسيُراجع")}>
                                        <Text style={s.actionText}>
                                            {t("اعتراض على هذه النتيجة")}</Text>
                                    </TouchableOpacity>
                                </View>
                            )}
                        </View>
                    )))}
            </View>
        );
    } else if (tab === "verification") {
        const verification = data || {};
        body = (
            <View>
                <Text style={s.intro}>
                    {t("المُعلَن ليس مُوثّقًا: ما تعلنه بنفسك يبقى «مُعلَنًا» حتى تتحقق الإدارة منه لدى الجهة المختصة.")}
                </Text>
                {card("levels", (
                    <View>
                        <Text style={s.title}>
                            {t("مستواك الحالي")}:{" "}
                            {t(labelOf(VERIFICATION_TIER_LABELS,
                                verification.tier) || "")}
                        </Text>
                        {(verification.levels || []).map((level) => (
                            <Text key={level.key} style={s.body}>
                                {t(labelOf(VERIFICATION_LEVEL_LABELS,
                                    level.key) || level.key)}
                                {": "}
                                {t(labelOf(VERIFICATION_STATUS_LABELS,
                                    level.status) || level.status)}
                                {level.number_masked
                                    ? ` ${level.number_masked}` : ""}
                                {level.expires_at
                                    ? ` · ${t("ينتهي")}: ${new Date(level.expires_at).toLocaleDateString()}`
                                    : ""}
                            </Text>
                        ))}
                    </View>
                ))}
                {card("licence", (
                    <View>
                        <Text style={s.title}>
                            {t("إعلان رخصة مهنية")}</Text>
                        <Text style={s.body}>
                            {t("يُحفظ الرقم مقنّعًا، ويبقى «مُعلَنًا» حتى تتحقق الإدارة. إعلان جديد يلغي أي توثيق سابق.")}
                        </Text>
                        <View style={s.chipsRow}>
                            {Object.entries(LICENCE_TYPE_LABELS)
                                .map(([value, label]) => (
                                    <TouchableOpacity key={value}
                                        onPress={() => setLicType(value)}
                                        style={[s.chip,
                                            licType === value
                                                && s.chipActive]}>
                                        <Text style={[s.chipText,
                                            licType === value
                                                && s.chipTextActive]}>
                                            {t(label)}</Text>
                                    </TouchableOpacity>
                                ))}
                        </View>
                        <TextInput value={licNumber}
                            onChangeText={setLicNumber}
                            placeholder={t("رقم الرخصة")}
                            style={s.input} />
                        <TextInput value={licExpiry}
                            onChangeText={setLicExpiry}
                            placeholder={t("تاريخ انتهاء الرخصة (اختياري) YYYY-MM-DD")}
                            autoCapitalize="none" style={s.input} />
                        <TouchableOpacity style={s.primaryBtn}
                            disabled={busyId === "licence"}
                            onPress={() => act("licence", () =>
                                api.post("/users/me/licence-declaration",
                                    {
                                        licence_type: licType,
                                        licence_number: licNumber,
                                        expires_at: licExpiry || null,
                                    }),
                                "حُفظ إعلان الرخصة مقنّعًا — بانتظار تحقق الإدارة")}>
                            <Text style={s.primaryBtnText}>
                                {t("حفظ إعلان الرخصة")}</Text>
                        </TouchableOpacity>
                    </View>
                ))}
            </View>
        );
    } else if (tab === "seller-offers") {
        const items = data.items || [];
        body = (
            <View>
                <Text style={s.intro}>
                    {t("عروض خاصة من بائعين أبديت اهتمامًا بإعلاناتهم. القبول اتفاق على السعر، والدفع خارج المنصة.")}
                </Text>
                {items.length === 0 && (
                    <Text style={s.empty}>
                        {t("لا عروض بائعين بعد.")}</Text>
                )}
                {items.map((offer) => card(offer.id, (
                    <View>
                        <Text style={s.title}>
                            {offer.listing_title}</Text>
                        <Text style={s.body}>
                            {Number(offer.asking_price).toLocaleString()}
                            {" ← "}
                            {Number(offer.amount).toLocaleString()}
                            {" "}{offer.currency_code || ""}
                            {" · "}
                            {t(labelOf(SELLER_OFFER_STATUS_LABELS,
                                offer.status) || offer.status)}
                            {offer.expires_at
                                ? ` · ${t("ينتهي")}: ${new Date(offer.expires_at).toLocaleDateString()}`
                                : ""}
                        </Text>
                        {!!offer.message && (
                            <Text style={s.body}>{offer.message}</Text>
                        )}
                        {offer.status === "pending" && (
                            <View style={s.chipsRow}>
                                {offer.role === "buyer" && (
                                    <>
                                        <TouchableOpacity
                                            style={s.actionBtn}
                                            onPress={() => act(offer.id,
                                                () => api.post(
                                                    `/seller-offers/${offer.id}/respond`,
                                                    { action: "accept" }),
                                                "قُبل العرض — الدفع خارج المنصة")}>
                                            <Text style={s.actionText}>
                                                {t("قبول العرض")}</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity
                                            style={s.actionBtn}
                                            onPress={() => act(offer.id,
                                                () => api.post(
                                                    `/seller-offers/${offer.id}/respond`,
                                                    { action: "reject" }),
                                                "رُفض العرض")}>
                                            <Text style={s.actionText}>
                                                {t("رفض")}</Text>
                                        </TouchableOpacity>
                                    </>
                                )}
                                {offer.role === "seller" && (
                                    <TouchableOpacity style={s.actionBtn}
                                        onPress={() => act(offer.id,
                                            () => api.post(
                                                `/seller-offers/${offer.id}/respond`,
                                                { action: "cancel" }),
                                            "أُلغي العرض")}>
                                        <Text style={s.actionText}>
                                            {t("إلغاء العرض")}</Text>
                                    </TouchableOpacity>
                                )}
                            </View>
                        )}
                    </View>
                )))}
            </View>
        );
    } else {
        const counts = data.counts || {};
        const metrics = data.metrics || [];
        body = (
            <View>
                <Text style={s.intro}>
                    {t("أرقام حقيقية من نتائج موثقة في دولتك فقط خلال آخر ٩٠ يومًا. النسب الصغيرة العينة لا تظهر حتى لا تُقرأ خطأً. الدفع بين الطرفين خارج المنصة.")}
                </Text>
                {card("counts", (
                    <View>
                        <Text style={s.title}>
                            {t("أعداد موثقة")}</Text>
                        {Object.entries(COUNT_LABELS)
                            .map(([key, label]) => (
                                <Text key={key} style={s.body}>
                                    {t(label)}:{" "}
                                    {Number(counts[key] ?? 0)
                                        .toLocaleString()}
                                </Text>
                            ))}
                    </View>
                ))}
                {card("metrics", (
                    <View>
                        <Text style={s.title}>
                            {t("مؤشرات الثقة")}</Text>
                        {(Array.isArray(metrics) ? metrics : [])
                            .map((metric) => (
                                <Text key={metric.key} style={s.body}>
                                    {t(labelOf(
                                        TRANSPARENCY_METRIC_LABELS,
                                        metric.key) || metric.key)}
                                    {": "}
                                    {metric.available
                                        ? (metric.key.endsWith("_rate")
                                            || metric.key
                                                .endsWith("_share")
                                            ? `${Math.round(metric.value * 100)}٪`
                                            : Number(metric.value)
                                                .toFixed(1))
                                        : `${t("بيانات غير كافية بعد")} (${t("يلزم")} ${metric.gate_min_sample})`}
                                </Text>
                            ))}
                    </View>
                ))}
            </View>
        );
    }

    return (
        <ScrollView testID="trust-sweep-screen" style={s.root}
            contentContainerStyle={s.content}
            refreshControl={<RefreshControl refreshing={refreshing}
                onRefresh={async () => {
                    setRefreshing(true);
                    await load();
                    setRefreshing(false);
                }} />}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={s.chipsRow}>
                {TABS.map(([key, label]) => (
                    <TouchableOpacity key={key} testID={`trust-tab-${key}`}
                        onPress={() => setTab(key)}
                        style={[s.chip, tab === key && s.chipActive]}>
                        <Text style={[s.chipText,
                            tab === key && s.chipTextActive]}>
                            {t(label)}</Text>
                    </TouchableOpacity>
                ))}
            </ScrollView>
            {body}
        </ScrollView>
    );
}

const s = StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.background },
    content: { padding: 16, paddingBottom: 40 },
    intro: {
        fontSize: 13, color: colors.textMuted, marginTop: 8,
        lineHeight: 20,
    },
    empty: {
        fontSize: 14, color: colors.textMuted, marginTop: 24,
        textAlign: "center",
    },
    card: {
        backgroundColor: colors.surface, borderWidth: 1,
        borderColor: colors.border, borderRadius: radius.lg,
        padding: 14, marginTop: 12,
    },
    title: { fontSize: 15, fontWeight: "900", color: colors.text },
    body: {
        fontSize: 13, color: colors.textMuted, marginTop: 4,
        lineHeight: 19,
    },
    pin: {
        fontSize: 32, fontWeight: "900", color: colors.text,
        textAlign: "center", letterSpacing: 8, marginVertical: 10,
    },
    input: {
        backgroundColor: colors.surfaceElevated, borderWidth: 1,
        borderColor: colors.border, borderRadius: radius.md,
        paddingHorizontal: 12, paddingVertical: 10,
        color: colors.text, marginTop: 8,
    },
    actionBtn: {
        alignItems: "center", justifyContent: "center",
        backgroundColor: colors.surfaceElevated,
        borderRadius: radius.md, paddingVertical: 12,
        paddingHorizontal: 16, marginTop: 8, minHeight: 44,
    },
    actionText: {
        fontSize: 14, fontWeight: "800", color: colors.text,
    },
    primaryBtn: {
        backgroundColor: colors.primary, borderRadius: radius.md,
        paddingVertical: 13, alignItems: "center", marginTop: 12,
        minHeight: 48,
    },
    primaryBtnText: {
        color: colors.primaryFg, fontSize: 15, fontWeight: "900",
    },
    chipsRow: {
        flexDirection: "row", flexWrap: "wrap", gap: 8,
        paddingVertical: 8,
    },
    chip: {
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.full, paddingHorizontal: 12,
        paddingVertical: 8, minHeight: 44, justifyContent: "center",
    },
    chipActive: {
        backgroundColor: colors.primary,
        borderColor: colors.primary,
    },
    chipText: { fontSize: 13, fontWeight: "800", color: colors.text },
    chipTextActive: { color: colors.primaryFg },
});
