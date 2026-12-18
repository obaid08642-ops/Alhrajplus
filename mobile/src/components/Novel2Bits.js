// Novel features round 2 (mobile mirror of web Novel2Bits):
// QR deal receipt (dual-confirm; code shown as text — no QR
// renderer in the mobile bundle yet), joint inspection
// checklist, community price vote, neighborhood heat,
// structured haggle. No money moves through the platform; the
// haggle floor and vote weights are never shown to buyers.
import { useCallback, useEffect, useState } from "react";
import {
    View, Text, TouchableOpacity, StyleSheet, TextInput,
    Alert,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import MyListingPickerMobile from "./MyListingPickerMobile";
import QrScanModalMobile from "./QrScanModalMobile";

const CONDITION_LABELS = {
    new: "جديد", // i18n-data: t() key
    like_new: "كالجديد", // i18n-data: t() key
    excellent: "ممتازة", // i18n-data: t() key
    good: "جيدة", // i18n-data: t() key
    fair: "مقبولة", // i18n-data: t() key
    for_parts: "للقطع أو الصيانة", // i18n-data: t() key
};

function useFail() {
    const { t } = useI18n();
    return (e) => Alert.alert(
        formatApiError(e.response?.data?.detail)
        || t("تعذر تنفيذ الإجراء"));
}

function Btn({ label, onPress, primary, testID }) {
    return (
        <TouchableOpacity testID={testID} onPress={onPress}
            style={primary ? s.primaryBtn : s.btn}>
            <Text style={primary ? s.primaryBtnText : s.btnText}>
                {label}
            </Text>
        </TouchableOpacity>
    );
}

export function Novel2Hub({ user, countryCode, initialListingId }) {
    const { t } = useI18n();
    const fail = useFail();
    const [listingId, setListingId] = useState(
        initialListingId || "");
    const [listing, setListing] = useState(null);
    const loadListing = useCallback(async (id, silent) => {
        if (!id) return;
        try {
            const { data } = await api.get(`/listings/${id}`, {
                params: { country_code: countryCode },
            });
            setListing(data);
        } catch (e) {
            // Deep-link auto-load must never pop a blocking Alert
            // over the hub (stale/foreign listing id): fail inline
            // by leaving the hub empty. Manual open keeps the Alert.
            if (!silent) fail(e);
            setListing(null);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [countryCode]);
    useEffect(() => {
        if (initialListingId) loadListing(initialListingId, true);
    }, [initialListingId, loadListing]);
    return (
        <View testID="novel2-hub">
            <View style={s.card}>
                <Text style={s.cardTitle}>
                    {t("أدوات الصفقة الآمنة")}
                </Text>
                <Text style={s.body}>
                    {t("أدخل معرّف الإعلان لاستخدام إيصال QR وقائمة الفحص وتصويت السعر وحرارة الطلب والتفاوض المنظم")}
                </Text>
                <MyListingPickerMobile value={listingId} countryCode={countryCode}
                    onChange={(id) => { setListingId(id); if (id) loadListing(id); }} />
                <TextInput style={s.input} value={listingId}
                    accessibilityLabel={t("معرّف الإعلان")}
                    placeholder={t("معرّف الإعلان")}
                    placeholderTextColor={colors.textMuted}
                    onChangeText={setListingId} />
                <View style={s.actionsRow}>
                    <Btn primary label={t("فتح أدوات الإعلان")}
                        onPress={() => loadListing(
                            listingId.trim())} />
                </View>
                {listing && (
                    <Text style={s.body}>
                        {listing.title} · {listing.price}{" "}
                        {listing.currency || ""}
                    </Text>
                )}
            </View>
            {listing && (
                <>
                    <PriceVotePanel listing={listing} user={user} />
                    <HeatPanel listing={listing} />
                    <HagglePanel listing={listing} user={user} />
                    <DealReceiptPanel listing={listing}
                        user={user} />
                    <InspectionPanel listing={listing} user={user} />
                    <HeatTopPanel city={listing.city}
                        countryCode={countryCode} />
                </>
            )}
        </View>
    );
}

function PriceVotePanel({ listing, user }) {
    const { t } = useI18n();
    const fail = useFail();
    const [data, setData] = useState(null);
    const load = useCallback(() => {
        const req = user
            ? api.get(`/listings/${listing.id}/price-vote/mine`)
            : api.get(`/listings/${listing.id}/price-vote`, {
                params: { country_code: listing.country_code },
            });
        req.then(({ data: d }) => setData(d))
            .catch(() => setData(null));
    }, [listing.id, listing.country_code, user]);
    useEffect(() => { load(); }, [load]);
    const vote = async (value) => {
        try {
            const { data: d } = data?.my_vote === value
                ? await api.delete(
                    `/listings/${listing.id}/price-vote`)
                : await api.post(
                    `/listings/${listing.id}/price-vote`,
                    { vote: value });
            setData(d);
        } catch (e) { fail(e); }
    };
    const isOwner = user
        && (listing.user_id || listing.seller?.id) === user.id;
    return (
        <View style={s.card} testID="price-vote-panel">
            <Text style={s.cardTitle}>
                {t("رأي المجتمع في السعر")}
            </Text>
            <Text style={s.body}>
                {data?.available
                    ? `${t("عادل")}: ${data.fair_pct}% · `
                        + `${t("غالٍ")}: ${data.expensive_pct}% `
                        + `(${data.distinct_voters} ${t("مصوّت")})`
                    : t("لا أصوات كافية بعد لعرض نسبة موثوقة")}
            </Text>
            {user && !isOwner && (
                <View style={s.actionsRow}>
                    <Btn testID="price-vote-fair"
                        primary={data?.my_vote === "fair"}
                        label={t("السعر عادل")}
                        onPress={() => vote("fair")} />
                    <Btn testID="price-vote-expensive"
                        primary={data?.my_vote === "expensive"}
                        label={t("السعر غالٍ")}
                        onPress={() => vote("expensive")} />
                </View>
            )}
            <Text style={s.body}>
                {t("صوت واحد لكل مستخدم، ويُرجَّح بسجل الجدية، ولا تظهر النسبة إلا بعد حد أدنى من المصوّتين")}
            </Text>
        </View>
    );
}

function HeatPanel({ listing }) {
    const { t } = useI18n();
    const [data, setData] = useState(null);
    useEffect(() => {
        if (!listing?.category || !listing?.city) return;
        api.get("/market/heat", {
            params: {
                category: listing.category, city: listing.city,
                country_code: listing.country_code,
            },
        }).then(({ data: d }) => setData(d))
            .catch(() => setData(null));
    }, [listing?.category, listing?.city, listing?.country_code]);
    if (!data) return null;
    const levels = {
        very_hot: "طلب مرتفع جدًا", // i18n-data: t() key
        hot: "طلب مرتفع", // i18n-data: t() key
        warm: "طلب متوسط", // i18n-data: t() key
        cold: "طلب منخفض", // i18n-data: t() key
    };
    return (
        <View style={s.card} testID="heat-panel">
            <Text style={s.cardTitle}>
                {t("حرارة الطلب في الحي")}
            </Text>
            <Text style={s.body}>
                {data.available
                    ? `${t(levels[data.level] || data.level)} · `
                        + `${data.heat_index}/100 · ${t("عينة")} `
                        + `${data.sample_band} · `
                        + `${t("إعلانات نشطة")}: `
                        + `${data.active_supply}`
                    : t("لا بيانات طلب كافية في هذه المدينة والفئة بعد")}
            </Text>
            <Text style={s.body}>
                {t("من البحوث المحفوظة وطلبات الشراء في آخر 30 يومًا، ولا يُعرض إلا بعد حد أدنى من المستخدمين")}
            </Text>
        </View>
    );
}

function HeatTopPanel({ city, countryCode }) {
    const { t } = useI18n();
    const [items, setItems] = useState(null);
    useEffect(() => {
        if (!city) return;
        api.get("/market/heat/top", {
            params: { city, country_code: countryCode },
        }).then(({ data }) => setItems(data?.items || []))
            .catch(() => setItems([]));
    }, [city, countryCode]);
    if (!items?.length) return null;
    return (
        <View style={s.card} testID="heat-top-panel">
            <Text style={s.cardTitle}>
                {t("الأكثر طلبًا في مدينتك")}
            </Text>
            {items.map((item) => (
                <Text key={item.category} style={s.body}>
                    {item.category} · {item.heat_index}/100
                </Text>
            ))}
        </View>
    );
}

function HagglePanel({ listing, user }) {
    const { t } = useI18n();
    const fail = useFail();
    const [rule, setRule] = useState(null);
    const [mode, setMode] = useState("pct");
    const [value, setValue] = useState("");
    const [autoCounter, setAutoCounter] = useState(true);
    const isOwner = user
        && (listing.user_id || listing.seller?.id) === user.id;
    const load = useCallback(() => {
        if (!user) return;
        api.get(`/listings/${listing.id}/haggle-rule`)
            .then(({ data }) => setRule(data))
            .catch(() => setRule(null));
    }, [listing.id, user]);
    useEffect(() => { load(); }, [load]);
    if (!user) return null;
    const save = async () => {
        try {
            const body = mode === "pct"
                ? { max_discount_pct: Number(value),
                    auto_counter: autoCounter }
                : { floor_price: Number(value),
                    auto_counter: autoCounter };
            const { data } = await api.put(
                `/listings/${listing.id}/haggle-rule`, body);
            setRule(data);
            Alert.alert(t("تم تفعيل التفاوض المنظم"));
        } catch (e) { fail(e); }
    };
    const remove = async () => {
        try {
            const { data } = await api.delete(
                `/listings/${listing.id}/haggle-rule`);
            setRule(data);
        } catch (e) { fail(e); }
    };
    return (
        <View style={s.card} testID="haggle-panel">
            <Text style={s.cardTitle}>{t("التفاوض المنظم")}</Text>
            {!isOwner && (
                <Text style={s.body}>
                    {rule?.enabled
                        ? t("هذا البائع يستخدم التفاوض المنظم: العروض الأقل مما يقبله تُقابل بعرض مضاد تلقائي أو اعتذار مهذب")
                        : t("قدّم عرضك من زر العروض في الإعلان")}
                </Text>
            )}
            {isOwner && (
                <>
                    <Text style={s.body}>
                        {t("حدّد أقصى خصم أو حدًا أدنى سريًا؛ العروض الأقل منه تُقابل تلقائيًا بعرض مضاد أو اعتذار، دون إظهار حدك للمشترين")}
                    </Text>
                    {rule?.enabled && (
                        <Text style={s.body}>
                            {t("الحد الأدنى السري")}:{" "}
                            {rule.floor_price} · {t("أقصى خصم")}:{" "}
                            {rule.max_discount_pct}%
                        </Text>
                    )}
                    <View style={s.actionsRow}>
                        <Btn primary={mode === "pct"}
                            label={t("أقصى خصم %")}
                            onPress={() => setMode("pct")} />
                        <Btn primary={mode === "floor"}
                            label={t("حد أدنى للسعر")}
                            onPress={() => setMode("floor")} />
                        <Btn primary={autoCounter}
                            label={t("عرض مضاد تلقائي بدل الاعتذار")}
                            onPress={() => setAutoCounter(
                                !autoCounter)} />
                    </View>
                    <TextInput style={s.input} value={value}
                        keyboardType="numeric"
                        accessibilityLabel={t("القيمة")}
                        placeholder={t("القيمة")}
                        placeholderTextColor={colors.textMuted}
                        onChangeText={setValue} />
                    <View style={s.actionsRow}>
                        <Btn primary testID="haggle-save"
                            label={t("تفعيل التفاوض المنظم")}
                            onPress={save} />
                        {rule?.enabled && (
                            <Btn label={t("إلغاء التفاوض المنظم")}
                                onPress={remove} />
                        )}
                    </View>
                </>
            )}
        </View>
    );
}

function DealReceiptPanel({ listing, user }) {
    const { t } = useI18n();
    const fail = useFail();
    const [items, setItems] = useState([]);
    const [issued, setIssued] = useState(null);
    const [counterparty, setCounterparty] = useState("");
    const [price, setPrice] = useState(
        String(listing?.price || ""));
    const [condition, setCondition] = useState("good");
    const [consent, setConsent] = useState(false);
    const [codes, setCodes] = useState({});
    const [scanFor, setScanFor] = useState(null);
    const load = useCallback(() => {
        api.get("/deal-receipts/mine")
            .then(({ data }) => setItems(data?.items || []))
            .catch(() => setItems([]));
    }, []);
    useEffect(() => { load(); }, [load]);
    const issue = async () => {
        try {
            const { data } = await api.post(
                `/listings/${listing.id}/deal-receipt`, {
                    counterparty_id: counterparty.trim(),
                    final_price: Number(price), condition,
                    consent_public: consent,
                });
            setIssued(data);
            load();
        } catch (e) { fail(e); }
    };
    const act = async (item, kind) => {
        try {
            if (kind === "cancel") {
                await api.post(
                    `/deal-receipts/${item.id}/cancel`, {});
            } else {
                await api.post(
                    `/deal-receipts/${item.id}/confirm`, {
                        code: codes[item.id] || undefined,
                        final_price: item.final_price,
                        condition: item.condition,
                        consent_public: consent,
                    });
            }
            load();
        } catch (e) { fail(e); }
    };
    const mine = items.filter((i) => i.listing_id === listing.id);
    return (
        <View style={s.card} testID="deal-receipt-panel">
            <Text style={s.cardTitle}>
                {t("إيصال صفقة برمز QR")}
            </Text>
            <Text style={s.body}>
                {t("عند المقابلة: أنشئ الإيصال وأظهر رمز QR للطرف الآخر، ويؤكد الطرفان نفس السعر والحالة. الدفع خارج المنصة دائمًا")}
            </Text>
            <TextInput style={s.input} value={counterparty}
                accessibilityLabel={t("معرّف الطرف الآخر")}
                placeholder={t("معرّف الطرف الآخر")}
                placeholderTextColor={colors.textMuted}
                onChangeText={setCounterparty} />
            <TextInput style={s.input} value={price}
                keyboardType="numeric"
                accessibilityLabel={t("السعر النهائي المتفق عليه")}
                placeholder={t("السعر النهائي المتفق عليه")}
                placeholderTextColor={colors.textMuted}
                onChangeText={setPrice} />
            <View style={s.actionsRow}>
                {Object.entries(CONDITION_LABELS).map(
                    ([k, label]) => (
                        <Btn key={k} primary={condition === k}
                            label={t(label)}
                            onPress={() => setCondition(k)} />
                    ))}
                <Btn primary={consent}
                    label={t("أوافق على عرض سعر البيع المؤكد")}
                    onPress={() => setConsent(!consent)} />
            </View>
            <View style={s.actionsRow}>
                <Btn primary testID="deal-receipt-issue"
                    label={t("إنشاء إيصال الصفقة")} onPress={issue} />
            </View>
            {issued?.code && (
                <Text style={s.body}>
                    {t("رمز الإيصال")}: {issued.code}
                    {"\n"}
                    {t("يظهر مرة واحدة — أظهره للطرف الآخر عند المقابلة فقط")}
                </Text>
            )}
            {mine.map((item) => (
                <View key={item.id} style={s.innerCard}>
                    <Text style={s.body}>
                        {item.final_price} {item.currency_code}
                        {" · "}
                        {t(CONDITION_LABELS[item.condition]
                            || item.condition)}
                        {" · "}{item.status}
                    </Text>
                    {item.status === "pending"
                        && !item.my_confirmed && (
                        <>
                            {item.initiator_id !== user?.id && (
                                <TextInput style={s.input}
                                    accessibilityLabel={
                                        t("رمز الإيصال")}
                                    placeholder={t("رمز الإيصال")}
                                    placeholderTextColor={
                                        colors.textMuted}
                                    onChangeText={(v) => setCodes({
                                        ...codes,
                                        [item.id]: v })} />
                            )}
                            {item.initiator_id !== user?.id && (
                                <Btn testID={`deal-receipt-scan-${item.id}`}
                                    label={t("امسح رمز QR")}
                                    onPress={() => setScanFor(item.id)} />
                            )}
                            <View style={s.actionsRow}>
                                <Btn primary
                                    label={t("أؤكد السعر والحالة")}
                                    onPress={() => act(
                                        item, "confirm")} />
                                <Btn label={t("إلغاء الإيصال")}
                                    onPress={() => act(
                                        item, "cancel")} />
                            </View>
                        </>
                    )}
                </View>
            ))}
            <QrScanModalMobile visible={!!scanFor}
                onClose={() => setScanFor(null)}
                onCode={(code) => {
                    if (scanFor) setCodes({ ...codes, [scanFor]: code });
                    setScanFor(null);
                }} />
        </View>
    );
}

function InspectionPanel({ listing, user }) {
    const { t } = useI18n();
    const fail = useFail();
    const [template, setTemplate] = useState(null);
    const [items, setItems] = useState([]);
    const [answers, setAnswers] = useState({});
    const [counterparty, setCounterparty] = useState("");
    const [notes, setNotes] = useState("");
    const [editing, setEditing] = useState(null);
    const load = useCallback(() => {
        api.get(`/listings/${listing.id}/inspection-template`)
            .then(({ data }) => {
                setTemplate(data);
                setAnswers(Object.fromEntries(
                    (data.items || []).map((i) => [i.key, "pass"])));
            }).catch(() => setTemplate(null));
        api.get("/inspections/mine")
            .then(({ data }) => setItems(data?.items || []))
            .catch(() => setItems([]));
    }, [listing.id]);
    useEffect(() => { load(); }, [load]);
    const submit = async () => {
        try {
            if (editing) {
                await api.put(`/inspections/${editing}`, {
                    answers, notes,
                });
                setEditing(null);
            } else {
                await api.post(
                    `/listings/${listing.id}/inspections`, {
                        counterparty_id: counterparty.trim(),
                        answers, notes,
                    });
            }
            load();
        } catch (e) { fail(e); }
    };
    const respond = async (item, action) => {
        try {
            await api.post(`/inspections/${item.id}/respond`, {
                action, version: item.version,
                content_hash: item.content_hash,
            });
            load();
        } catch (e) { fail(e); }
    };
    const mine = items.filter((i) => i.listing_id === listing.id);
    const answerLabels = {
        pass: "سليم", // i18n-data: t() key
        fail: "فيه عيب", // i18n-data: t() key
        na: "لا ينطبق", // i18n-data: t() key
    };
    return (
        <View style={s.card} testID="inspection-panel">
            <Text style={s.cardTitle}>
                {t("قائمة فحص مشتركة موقّعة")}
            </Text>
            <Text style={s.body}>
                {t("افحصا معًا عند المقابلة ووقّعا نفس النسخة؛ أي تعديل يلغي توقيع الطرف الآخر حتى يراجع من جديد")}
            </Text>
            {!editing && (
                <TextInput style={s.input} value={counterparty}
                    accessibilityLabel={t("معرّف الطرف الآخر")}
                    placeholder={t("معرّف الطرف الآخر")}
                    placeholderTextColor={colors.textMuted}
                    onChangeText={setCounterparty} />
            )}
            {(template?.items || []).map((item) => (
                <View key={item.key}>
                    <Text style={s.body}>{t(item.label_ar)}</Text>
                    <View style={s.actionsRow}>
                        {Object.entries(answerLabels).map(
                            ([k, label]) => (
                                <Btn key={k}
                                    primary={answers[item.key] === k}
                                    label={t(label)}
                                    onPress={() => setAnswers({
                                        ...answers,
                                        [item.key]: k })} />
                            ))}
                    </View>
                </View>
            ))}
            <TextInput style={s.input} value={notes} maxLength={500}
                accessibilityLabel={t("ملاحظات الفحص")}
                placeholder={t("ملاحظات الفحص")}
                placeholderTextColor={colors.textMuted}
                onChangeText={setNotes} />
            <View style={s.actionsRow}>
                <Btn primary testID="inspection-submit"
                    label={editing
                        ? t("حفظ التعديل والتوقيع")
                        : t("إنشاء القائمة وتوقيعها")}
                    onPress={submit} />
            </View>
            {mine.map((item) => (
                <View key={item.id} style={s.innerCard}>
                    <Text style={s.body}>
                        {item.status} · {t("النسخة")} {item.version}
                        {" · "}{t("وقّع")}: {item.signed_by.length}/2
                    </Text>
                    {item.status === "pending_signatures" && (
                        <View style={s.actionsRow}>
                            {!item.my_signed && (
                                <>
                                    <Btn primary
                                        label={t("أوقّع هذه النسخة")}
                                        onPress={() => respond(
                                            item, "sign")} />
                                    <Btn label={t("رفض القائمة")}
                                        onPress={() => respond(
                                            item, "reject")} />
                                </>
                            )}
                            <Btn label={t("تعديل القائمة")}
                                onPress={() => {
                                    setEditing(item.id);
                                    setAnswers(item.answers);
                                    setNotes(item.notes || "");
                                }} />
                            {item.creator_id === user?.id && (
                                <Btn label={t("إلغاء القائمة")}
                                    onPress={() => respond(
                                        item, "cancel")} />
                            )}
                        </View>
                    )}
                </View>
            ))}
        </View>
    );
}

const s = StyleSheet.create({
    card: {
        backgroundColor: colors.surface, borderWidth: 1,
        borderColor: colors.border, borderRadius: radius.lg,
        padding: 14, marginTop: 12,
    },
    innerCard: {
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.md, padding: 10, marginTop: 8,
    },
    cardTitle: {
        fontSize: 15, fontWeight: "900", color: colors.text,
    },
    body: { fontSize: 13, color: colors.textMuted, marginTop: 4 },
    actionsRow: {
        flexDirection: "row", flexWrap: "wrap", gap: 8,
        marginTop: 10,
    },
    btn: {
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.md, paddingHorizontal: 14,
        paddingVertical: 10, minHeight: 44,
        justifyContent: "center",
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
        paddingHorizontal: 12, paddingVertical: 10,
        color: colors.text, marginTop: 8,
    },
});
