// Adjacent hub (final sweep A): mobile mirror of web
// pages/AdjacentPage.js — bundle offers, reservations, rental
// requests with photo verification, sold-price confirmations +
// gated history, vacation mode, barter browse/matches. No
// payments: agreements recorded here, money stays offline.
import { useCallback, useEffect, useRef, useState } from "react";
import {
    View, Text, ScrollView, TouchableOpacity, StyleSheet,
    ActivityIndicator, RefreshControl, Alert, TextInput,
} from "react-native";
import { Camera, Palmtree } from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import ListingCard from "../components/ListingCard";
import { Novel2Hub } from "../components/Novel2Bits";
import { Novel3Hub } from "../components/Novel3Bits";
import {
    BUNDLE_STATUS_LABELS, DEAL_STATUS_LABELS, MATCH_REASON_LABELS,
    RENTAL_STATUS_LABELS, RESERVATION_STATUS_LABELS, labelOf,
} from "../adjacent";

const TABS = [
    ["bundles", "عروض الحزم"], // i18n-data: t() key
    ["reservations", "الحجوزات"], // i18n-data: t() key
    ["rentals", "طلبات الإيجار"], // i18n-data: t() key
    ["deals", "تأكيدات الأسعار"], // i18n-data: t() key
    ["vacation", "وضع الإجازة"], // i18n-data: t() key
    ["barter", "المقايضة"], // i18n-data: t() key
    ["dealtools", "أدوات الصفقة الآمنة"], // i18n-data: t() key
    ["novel3", "أدوات الجدية والثقة"], // i18n-data: t() key
];

export function AdjacentScreen({ navigation, route }) {
    const { t } = useI18n();
    const { user } = useAuth();
    const { current: country } = useCountry();
    const [tab, setTab] = useState(
        TABS.some(([k]) => k === route?.params?.tab)
            ? route.params.tab : "bundles");
    // Deep link harajplus://adjacent?tab=<key> must switch the tab even
    // when this screen is already mounted (useState initial value only
    // runs once). Horizontal chip strip is off-screen for later tabs.
    useEffect(() => {
        if (TABS.some(([k]) => k === route?.params?.tab)) setTab(route.params.tab);
    }, [route?.params?.tab]);
    const [items, setItems] = useState(null);
    const [busyId, setBusyId] = useState("");
    const [refreshing, setRefreshing] = useState(false);
    const [vacation, setVacation] = useState(null);
    const [vacDays, setVacDays] = useState("7");
    const [vacMessage, setVacMessage] = useState("");
    const [vacPauseNotifs, setVacPauseNotifs] = useState(true);
    const [barterItems, setBarterItems] = useState(null);
    const [matchItems, setMatchItems] = useState(null);
    const [categories, setCategories] = useState([]);
    const [haveCat, setHaveCat] = useState("");
    const [wantCat, setWantCat] = useState("");
    const [historyCat, setHistoryCat] = useState("");
    const [history, setHistory] = useState(null);
    const [photoUrls, setPhotoUrls] = useState({});
    const [counterPct, setCounterPct] = useState({});
    const seqRef = useRef(0);

    const endpoint = {
        bundles: "/bundle-offers/mine",
        reservations: "/reservations/mine",
        rentals: "/rental-requests/mine",
        deals: "/deal-confirmations/mine",
    }[tab];

    const load = useCallback(() => {
        // Guests: barter browse + deal-price history categories are
        // public; bundles/reservations/rentals/deals/vacation are
        // account-only and must not fire authed loads (401).
        if (!user && tab !== "barter" && tab !== "deals") {
            setItems([]); return Promise.resolve();
        }
        const seq = ++seqRef.current;
        const jobs = [];
        if (endpoint && user) {
            setItems(null);
            jobs.push(api.get(endpoint).then(({ data }) => {
                if (seqRef.current === seq) {
                    setItems(data?.items || []);
                }
            }).catch(() => {
                if (seqRef.current === seq) setItems([]);
            }));
        }
        if (tab === "vacation" && user) {
            jobs.push(api.get("/users/me/vacation")
                .then(({ data }) => {
                    if (seqRef.current !== seq) return;
                    setVacation(data);
                    setVacMessage(data?.message || "");
                    setVacPauseNotifs(
                        data?.pause_notifications !== false);
                }).catch(() => setVacation(null)));
        }
        if (tab === "barter" || tab === "deals") {
            jobs.push(api.get("/meta/categories")
                .then(({ data }) => {
                    const rows = Array.isArray(data) ? data
                        : (data?.items || []);
                    setCategories(rows.filter((c) => c.key !== "all"));
                }).catch(() => setCategories([])));
        }
        if (tab === "barter") {
            jobs.push(api.get("/barter/listings",
                { params: { limit: 20 } }).then(({ data }) => {
                if (seqRef.current === seq) {
                    setBarterItems(data?.items || []);
                }
            }).catch(() => setBarterItems([])));
        }
        return Promise.all(jobs);
    }, [user, tab, endpoint, country?.code]);

    useEffect(() => { load(); }, [load]);

    const act = async (id, run) => {
        setBusyId(id);
        try {
            await run();
            Alert.alert(t("تم التحديث"));
            await load();
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر التحديث"));
        } finally { setBusyId(""); }
    };

    const saveVacation = async () => {
        const days = Number(vacDays);
        if (!days || days < 1) {
            Alert.alert(t("أدخل عدد أيام صحيحًا"));
            return;
        }
        setBusyId("vacation");
        try {
            const { data } = await api.put("/users/me/vacation", {
                ends_at: new Date(
                    Date.now() + days * 86400000).toISOString(),
                message: vacMessage,
                pause_notifications: vacPauseNotifs,
            });
            setVacation(data);
            Alert.alert(t("فُعّل وضع الإجازة"));
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر تفعيل وضع الإجازة"));
        } finally { setBusyId(""); }
    };

    const endVacation = async () => {
        setBusyId("vacation");
        try {
            const { data } = await api.delete("/users/me/vacation");
            setVacation(data);
            Alert.alert(t("انتهى وضع الإجازة وعادت إعلاناتك"));
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر إنهاء وضع الإجازة"));
        } finally { setBusyId(""); }
    };

    const loadMatches = async () => {
        if (!haveCat || !wantCat) {
            Alert.alert(t("اختر فئتي عندي وأريد بدلًا"));
            return;
        }
        try {
            const { data } = await api.get("/barter/matches", {
                params: { have_category: haveCat,
                          want_category: wantCat },
            });
            setMatchItems(data?.items || []);
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر جلب المطابقات"));
            setMatchItems([]);
        }
    };

    const loadHistory = async () => {
        if (!historyCat) {
            Alert.alert(t("اختر الفئة"));
            return;
        }
        try {
            const { data } = await api.get("/sold-prices/history", {
                params: { category: historyCat },
            });
            setHistory(data);
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر جلب سجل الأسعار"));
            setHistory(null);
        }
    };

    const photoStep = (item, step) => {
        const urls = String(photoUrls[item.id] || "")
            .split(/\s+/).map((u) => u.trim()).filter(Boolean);
        act(item.id, () => api.post(
            step === "handover"
                ? `/rental-requests/${item.id}/handover`
                : `/rental-requests/${item.id}/return`,
            { photo_urls: urls }));
    };

    const btn = (label, onPress, primary, id) => (
        <TouchableOpacity key={label}
            style={primary ? s.primaryBtn : s.btn}
            disabled={busyId === id} onPress={onPress}>
            <Text style={primary ? s.primaryBtnText : s.btnText}>
                {label}</Text>
        </TouchableOpacity>
    );

    const card = (item, title, status, body, actions) => (
        <View key={item.id} style={s.card}>
            <View style={s.titleRow}>
                <Text style={[s.cardTitle, { flex: 1 }]}
                    numberOfLines={1}>{title}</Text>
                {status ? (
                    <Text style={s.statusPill}>{status}</Text>
                ) : null}
            </View>
            {body}
            {actions?.length ? (
                <View style={s.actionsRow}>{actions}</View>
            ) : null}
        </View>
    );

    const categoryChips = (value, setValue) => (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.chipsRow}>
            {categories.map((c) => (
                <TouchableOpacity key={c.key}
                    onPress={() => setValue(c.key)}
                    style={[s.chip, value === c.key && s.chipActive]}>
                    <Text style={[s.chipText,
                        value === c.key && s.chipTextActive]}>
                        {c.name_ar || c.name_en || c.key}</Text>
                </TouchableOpacity>
            ))}
        </ScrollView>
    );

    return (
        <ScrollView testID="adjacent-screen" style={s.screen}
            contentContainerStyle={s.content}
            refreshControl={(
                <RefreshControl refreshing={refreshing}
                    onRefresh={async () => {
                        setRefreshing(true);
                        await load();
                        setRefreshing(false);
                    }} />
            )}>
            <Text style={s.h1}>
                {t("الحزم والحجز والإيجار والمقايضة")}</Text>
            <Text style={s.body}>
                {t("اتفاقات تُسجَّل هنا والدفع دائمًا خارج المنصة بين الطرفين — لا مدفوعات ولا حجز أموال.")}
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={s.chipsRow}>
                {TABS.map(([key, label]) => (
                    <TouchableOpacity key={key} testID={`adjacent-tab-${key}`}
                        onPress={() => setTab(key)}
                        style={[s.chip, tab === key && s.chipActive]}>
                        <Text style={[s.chipText,
                            tab === key && s.chipTextActive]}>
                            {t(label)}</Text>
                    </TouchableOpacity>
                ))}
            </ScrollView>

            {tab === "dealtools" && (
                <Novel2Hub user={user} countryCode={country?.code}
                    initialListingId={route?.params?.listing || ""} />
            )}
            {tab === "novel3" && <Novel3Hub user={user} />}

            {!user && ["bundles", "reservations", "rentals", "vacation"].includes(tab) && (
                <View testID="adjacent-guest" style={s.card}>
                    <Text style={s.body}>{t("يجب تسجيل الدخول أولاً")}</Text>
                    <View style={s.actionsRow}>
                        <TouchableOpacity testID="adjacent-guest-login-btn"
                            onPress={() => navigation.navigate("Login")}
                            style={s.primaryBtn}>
                            <Text style={s.primaryBtnText}>{t("تسجيل الدخول")}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            )}

            {endpoint && user && (items === null ? (
                <ActivityIndicator color={colors.primary} />
            ) : items.length === 0 ? (
                <Text style={s.body}>{t("لا عناصر هنا بعد")}</Text>
            ) : (
                <View>
                    {tab === "bundles" && items.map((item) => card(
                        item,
                        (item.items || []).map((i) => i.title).join(" + "),
                        t(labelOf(BUNDLE_STATUS_LABELS, item.status) || ""),
                        <View>
                            <Text style={s.body}>
                                {t("المجموع قبل الخصم")}: {Number(item.subtotal).toLocaleString()}
                                {" · "}{t("الخصم")}: {item.counter_discount_percent ?? item.discount_percent}٪
                                {" · "}{t("الإجمالي المتفق عليه")}: {Number(item.total).toLocaleString()} {item.currency_code || ""}
                            </Text>
                            {item.message
                                ? <Text style={s.body}>{item.message}</Text>
                                : null}
                            {item.status === "pending"
                                && item.role === "seller" && (
                                <View style={s.counterRow}>
                                    <TextInput
                                        value={counterPct[item.id] || ""}
                                        onChangeText={(v) => setCounterPct(
                                            (prev) => ({ ...prev,
                                                [item.id]: v }))}
                                        keyboardType="numeric"
                                        placeholder={t("نسبة الخصم المضادة ٪")}
                                        style={[s.input, { flex: 1 }]} />
                                    {btn(t("عرض مضاد"), () => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "counter",
                                          counter_discount_percent:
                                              Number(counterPct[item.id]) })),
                                        false, item.id)}
                                </View>
                            )}
                        </View>,
                        [
                            ...(item.status === "pending"
                                && item.role === "seller" ? [
                                btn(t("قبول الحزمة"), () => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "accept" })), true, item.id),
                                btn(t("رفض"), () => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "reject" })), false, item.id),
                            ] : []),
                            ...(item.status === "countered"
                                && item.role === "buyer" ? [
                                btn(t("قبول العرض المضاد"), () => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "accept" })), true, item.id),
                                btn(t("رفض"), () => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "reject" })), false, item.id),
                            ] : []),
                            ...(["pending", "countered"].includes(item.status)
                                && item.role === "buyer" ? [
                                btn(t("إلغاء العرض"), () => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "cancel" })), false, item.id),
                            ] : []),
                        ],
                    ))}
                    {tab === "reservations" && items.map((item) => card(
                        item, item.listing_title,
                        t(labelOf(RESERVATION_STATUS_LABELS,
                            item.status) || ""),
                        <View>
                            <Text style={s.body}>
                                {t("مدة الحجز")}: {item.hold_hours} {t("ساعة")}
                                {item.expires_at
                                    ? ` · ${t("ينتهي")}: ${new Date(item.expires_at).toLocaleString()}`
                                    : ""}
                            </Text>
                            {item.message
                                ? <Text style={s.body}>{item.message}</Text>
                                : null}
                        </View>,
                        [
                            btn(t("عرض الإعلان"), () => navigation.navigate(
                                "ListingDetail",
                                { id: item.listing_id }), false, item.id),
                            ...(item.status === "requested"
                                && item.role === "seller" ? [
                                btn(t("قبول الحجز"), () => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "accept" })), true, item.id),
                                btn(t("رفض"), () => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "reject" })), false, item.id),
                            ] : []),
                            ...(item.status === "reserved"
                                && item.role === "seller" ? [
                                btn(t("اكتملت الصفقة"), () => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "complete" })), true, item.id),
                                btn(t("تحرير الحجز"), () => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "release" })), false, item.id),
                            ] : []),
                            ...(["requested", "reserved"].includes(item.status)
                                && item.role === "buyer" ? [
                                btn(t("إلغاء الحجز"), () => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "cancel" })), false, item.id),
                            ] : []),
                        ],
                    ))}
                    {tab === "rentals" && items.map((item) => card(
                        item, item.listing_title,
                        t(labelOf(RENTAL_STATUS_LABELS,
                            item.status) || ""),
                        <View>
                            <Text style={s.body}>
                                {item.start_date} ← {item.end_date}
                                {" · "}{item.days} {t("يوم")}
                                {" · "}{t("الإجمالي التقديري")}: {Number(item.total_estimate).toLocaleString()} {item.currency_code || ""}
                            </Text>
                            <Text style={s.body}>
                                {t("التسليم بالصور")}: {item.handover?.mine_confirmed ? t("أكّدت") : t("لم تؤكد بعد")}
                                {" / "}{item.handover?.other_confirmed ? t("أكّد الطرف الآخر") : t("بانتظار الطرف الآخر")}
                                {" · "}{t("الإرجاع بالصور")}: {item.return?.mine_confirmed ? t("أكّدت") : t("لم تؤكد بعد")}
                                {" / "}{item.return?.other_confirmed ? t("أكّد الطرف الآخر") : t("بانتظار الطرف الآخر")}
                            </Text>
                            {["accepted", "handover_pending", "active",
                              "return_pending"].includes(item.status) && (
                                <View>
                                    <View style={s.titleRow}>
                                        <Camera size={14}
                                            color={colors.primary} />
                                        <Text style={s.label}>
                                            {t("روابط صور الحالة (رابط في كل سطر)")}
                                        </Text>
                                    </View>
                                    <TextInput multiline
                                        value={photoUrls[item.id] || ""}
                                        onChangeText={(v) => setPhotoUrls(
                                            (prev) => ({ ...prev,
                                                [item.id]: v }))}
                                        placeholder="https://…"
                                        style={s.input} />
                                    <View style={s.actionsRow}>
                                        {["accepted", "handover_pending"]
                                            .includes(item.status)
                                            && !item.handover?.mine_confirmed
                                            && btn(t("تأكيد التسليم بالصور"),
                                                () => photoStep(item, "handover"),
                                                true, item.id)}
                                        {["active", "return_pending"]
                                            .includes(item.status)
                                            && !item.return?.mine_confirmed
                                            && btn(t("تأكيد الإرجاع بالصور"),
                                                () => photoStep(item, "return"),
                                                true, item.id)}
                                    </View>
                                </View>
                            )}
                        </View>,
                        [
                            btn(t("عرض الإعلان"), () => navigation.navigate(
                                "ListingDetail",
                                { id: item.listing_id }), false, item.id),
                            ...(item.status === "requested"
                                && item.role === "owner" ? [
                                btn(t("قبول الإيجار"), () => act(item.id, () => api.post(`/rental-requests/${item.id}/respond`, { action: "accept" })), true, item.id),
                                btn(t("رفض"), () => act(item.id, () => api.post(`/rental-requests/${item.id}/respond`, { action: "reject" })), false, item.id),
                            ] : []),
                            ...(["requested", "accepted"].includes(item.status)
                                && (item.role === "renter"
                                    || item.status === "accepted") ? [
                                btn(t("إلغاء"), () => act(item.id, () => api.post(`/rental-requests/${item.id}/respond`, { action: "cancel" })), false, item.id),
                            ] : []),
                        ],
                    ))}
                    {tab === "deals" && items.map((item) => card(
                        item, item.listing_title,
                        t(labelOf(DEAL_STATUS_LABELS, item.status) || ""),
                        <Text style={s.body}>
                            {t("السعر النهائي")}: {Number(item.final_price).toLocaleString()} {item.currency_code || ""}
                            {item.public_display
                                ? ` · ${t("معروض علنًا بموافقة الطرفين")}` : ""}
                        </Text>,
                        [
                            btn(t("عرض الإعلان"), () => navigation.navigate(
                                "ListingDetail",
                                { id: item.listing_id }), false, item.id),
                            ...(item.status === "pending"
                                && item.initiator_id !== user?.id ? [
                                btn(t("تأكيد نفس السعر"), () => act(item.id, () => api.post(`/deal-confirmations/${item.id}/respond`, { action: "confirm",
                                      final_price: item.final_price,
                                      consent_public: true })),
                                    true, item.id),
                                btn(t("رفض"), () => act(item.id, () => api.post(`/deal-confirmations/${item.id}/respond`, { action: "reject" })), false, item.id),
                            ] : []),
                            ...(item.status === "pending"
                                && item.initiator_id === user?.id ? [
                                btn(t("إلغاء التأكيد"), () => act(item.id, () => api.post(`/deal-confirmations/${item.id}/respond`, { action: "cancel" })), false, item.id),
                            ] : []),
                        ],
                    ))}
                </View>
            ))}

            {tab === "deals" && (
                <View style={s.card}>
                    <Text style={s.cardTitle}>
                        {t("سجل أسعار البيع المؤكدة")}</Text>
                    <Text style={s.body}>
                        {t("يظهر الوسيط فقط عند توفر صفقات مؤكدة من الطرفين بما يكفي في دولتك — دون أسماء أو أسعار فردية.")}
                    </Text>
                    <Text style={s.label}>{t("الفئة")}</Text>
                    {categoryChips(historyCat, setHistoryCat)}
                    <View style={s.actionsRow}>
                        {btn(t("عرض"), loadHistory, true, "history")}
                    </View>
                    {history && (history.available ? (
                        <Text style={s.body}>
                            {t("الوسيط")}: {Number(history.aggregate.median).toLocaleString()}
                            {" · "}{t("النطاق الأوسط")}: {Number(history.aggregate.p25).toLocaleString()}
                            –{Number(history.aggregate.p75).toLocaleString()}
                            {" · "}{history.aggregate.samples} {t("صفقة مؤكدة")}
                        </Text>
                    ) : (
                        <Text style={s.body}>
                            {t("لا توجد صفقات مؤكدة كافية بعد لعرض سجل موثوق لهذه الفئة في دولتك.")}
                        </Text>
                    ))}
                </View>
            )}

            {tab === "vacation" && user && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <Palmtree size={18} color={colors.primary} />
                        <Text style={s.cardTitle}>{t("وضع الإجازة")}</Text>
                    </View>
                    <Text style={s.body}>
                        {t("يوقف إعلاناتك النشطة في دولتك الحالية (عدا المزادات المباشرة) ويصمت الإشعارات غير الأساسية حتى موعد عودتك، ثم تعود تلقائيًا.")}
                    </Text>
                    {vacation?.active ? (
                        <View>
                            <Text style={s.body}>
                                {t("مفعّل حتى")}: {new Date(vacation.ends_at).toLocaleString()}
                                {" · "}{t("إعلانات موقوفة")}: {vacation.paused_listings}
                            </Text>
                            {vacation.message
                                ? <Text style={s.body}>{vacation.message}</Text>
                                : null}
                            <View style={s.actionsRow}>
                                {btn(t("إنهاء الإجازة الآن واستئناف الإعلانات"),
                                    endVacation, true, "vacation")}
                            </View>
                        </View>
                    ) : (
                        <View>
                            <Text style={s.label}>
                                {t("مدة الإجازة (أيام)")}</Text>
                            <TextInput value={vacDays}
                                onChangeText={setVacDays}
                                keyboardType="numeric" style={s.input} />
                            <Text style={s.label}>
                                {t("رسالة للزوار (اختياري)")}</Text>
                            <TextInput value={vacMessage}
                                onChangeText={setVacMessage}
                                maxLength={200} style={s.input}
                                placeholder={t("في إجازة — أرد عند العودة")} />
                            <TouchableOpacity style={s.checkRow}
                                onPress={() => setVacPauseNotifs(
                                    (v) => !v)}>
                                <Text style={s.checkMark}>
                                    {vacPauseNotifs ? "☑" : "☐"}</Text>
                                <Text style={[s.body, { flex: 1 }]}>
                                    {t("إيقاف الإشعارات غير الأساسية أثناء الإجازة")}
                                </Text>
                            </TouchableOpacity>
                            <View style={s.actionsRow}>
                                {btn(t("تفعيل وضع الإجازة"),
                                    saveVacation, true, "vacation")}
                            </View>
                        </View>
                    )}
                </View>
            )}

            {tab === "barter" && (
                <View>
                    <View style={s.card}>
                        <Text style={s.cardTitle}>
                            {t("مطابقات المقايضة")}</Text>
                        <Text style={s.body}>
                            {t("من عنده ما تريد ويريد ما عندك — في دولتك فقط.")}
                        </Text>
                        <Text style={s.label}>{t("عندي — الفئة")}</Text>
                        {categoryChips(haveCat, setHaveCat)}
                        <Text style={s.label}>{t("أريد بدلًا — الفئة")}</Text>
                        {categoryChips(wantCat, setWantCat)}
                        <View style={s.actionsRow}>
                            {btn(t("ابحث عن مطابقات"), loadMatches,
                                true, "matches")}
                        </View>
                        {matchItems && (matchItems.length === 0 ? (
                            <Text style={s.body}>
                                {t("لا مطابقات بعد — انشر إعلان مقايضة ليجدك الآخرون.")}
                            </Text>
                        ) : matchItems.map((item) => (
                            <View key={item.id}>
                                <ListingCard listing={item}
                                    navigation={navigation} />
                                <Text style={s.body}>
                                    {(item.match_reasons || [])
                                        .map((r) => t(labelOf(
                                            MATCH_REASON_LABELS, r) || ""))
                                        .filter(Boolean).join(" · ")}
                                </Text>
                            </View>
                        )))}
                    </View>
                    <Text style={[s.cardTitle, { marginTop: 16 }]}>
                        {t("أحدث إعلانات المقايضة")}</Text>
                    {barterItems === null ? (
                        <ActivityIndicator color={colors.primary} />
                    ) : barterItems.length === 0 ? (
                        <Text style={s.body}>
                            {t("لا إعلانات مقايضة بعد في دولتك")}</Text>
                    ) : barterItems.map((item) => (
                        <ListingCard key={item.id} listing={item}
                            navigation={navigation} />
                    ))}
                </View>
            )}
        </ScrollView>
    );
}

const s = StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    content: { padding: 16, paddingBottom: 48 },
    h1: { fontSize: 20, fontWeight: "900", color: colors.text },
    body: { fontSize: 13, color: colors.textMuted, marginTop: 4 },
    label: {
        fontSize: 13, fontWeight: "800", color: colors.text,
        marginTop: 10, marginBottom: 4,
    },
    chipsRow: { gap: 8, paddingVertical: 10 },
    chip: {
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.full, paddingHorizontal: 14,
        paddingVertical: 9, minHeight: 44, justifyContent: "center",
        backgroundColor: colors.surface,
    },
    chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
    chipText: { fontSize: 13, fontWeight: "800", color: colors.text },
    chipTextActive: { color: colors.primaryFg },
    card: {
        backgroundColor: colors.surface, borderWidth: 1,
        borderColor: colors.border, borderRadius: radius.lg,
        padding: 14, marginTop: 12,
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    cardTitle: { fontSize: 15, fontWeight: "900", color: colors.text },
    statusPill: {
        fontSize: 11, fontWeight: "900", color: colors.primary,
        backgroundColor: colors.surfaceElevated, borderRadius: radius.full,
        paddingHorizontal: 8, paddingVertical: 3, overflow: "hidden",
    },
    actionsRow: {
        flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10,
    },
    btn: {
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.md, paddingHorizontal: 14,
        paddingVertical: 10, minHeight: 44, justifyContent: "center",
    },
    btnText: { fontSize: 13, fontWeight: "800", color: colors.text },
    primaryBtn: {
        backgroundColor: colors.primary, borderRadius: radius.md,
        paddingHorizontal: 14, paddingVertical: 10, minHeight: 44,
        justifyContent: "center",
    },
    primaryBtnText: {
        fontSize: 13, fontWeight: "900", color: colors.primaryFg,
    },
    input: {
        backgroundColor: colors.surfaceElevated, borderWidth: 1,
        borderColor: colors.border, borderRadius: radius.md,
        paddingHorizontal: 12, paddingVertical: 10, color: colors.text,
    },
    counterRow: {
        flexDirection: "row", gap: 8, marginTop: 10,
        alignItems: "center",
    },
    checkRow: {
        flexDirection: "row", alignItems: "center", gap: 8,
        paddingVertical: 8,
    },
    checkMark: { fontSize: 18, color: colors.primary },
});
