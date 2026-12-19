// Novel completion hub (mobile mirror of web Novel3Bits):
// swap chains, moving mode, trust circle, possession renewal,
// smart season, chat guardian, no-fee jobs, waitlist, intent
// inbox, car timeline, deal stories, unit groups, missions.
// No payments/escrow/shipping — meet in public.
import { useCallback, useEffect, useState } from "react";
import {
    View, Text, TouchableOpacity, StyleSheet, TextInput, Alert,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import MyListingPickerMobile from "./MyListingPickerMobile";
import { useNavigation } from "@react-navigation/native";

// Local (not UTC) today as YYYY-MM-DD: toISOString() is UTC, so in
// UTC+2/+3 markets an odometer entry added after local midnight was
// dated the previous day.
function localToday() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function Novel3Hub({ user }) {
    const { t } = useI18n();
    const navigation = useNavigation();
    const [listingId, setListingId] = useState("");
    const [out, setOut] = useState(null);
    const [season, setSeason] = useState(null);
    const [missions, setMissions] = useState([]);
    const [renewals, setRenewals] = useState([]);
    const [guardText, setGuardText] = useState("");
    const [guard, setGuard] = useState(null);
    const [hold, setHold] = useState(0);
    const [otherId, setOtherId] = useState("");
    const [waitCat, setWaitCat] = useState("");
    const [waitPrice, setWaitPrice] = useState("");
    const [waitId, setWaitId] = useState("");
    const [deadline, setDeadline] = useState("");
    const [discount, setDiscount] = useState("");
    const [hours, setHours] = useState("24");
    const [km, setKm] = useState("");
    const [dealId, setDealId] = useState("");
    const [evidence, setEvidence] = useState("");

    const fail = useCallback((e) => Alert.alert(
        formatApiError(e.response?.data?.detail)
        || t("تعذر تنفيذ الإجراء")), [t]);

    useEffect(() => {
        if (!user) return;
        api.get("/market/season")
            .then(({ data }) => setSeason(data)).catch(() => {});
        api.get("/missions")
            .then(({ data }) => setMissions(data.items || []))
            .catch(() => {});
        api.get("/users/me/possession-renewals")
            .then(({ data }) => setRenewals(data.items || []))
            .catch(() => setRenewals([]));
    }, [user]);

    useEffect(() => {
        if (!hold) return undefined;
        const timer = setInterval(
            () => setHold((h) => Math.max(0, h - 1)), 1000);
        return () => clearInterval(timer);
    }, [hold > 0]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!user) {
        // Keep the hub testID in the guest state (Novel2Hub renders its
        // hub for guests too): without it the guest deep link
        // adjacent?tab=novel3 landed on an unidentifiable text node and
        // flow 32 could never see novel3-hub.
        return (
            <View testID="novel3-hub">
                <View style={s.card}>
                    <Text style={s.cardTitle}>{t("أدوات الجدية والثقة")}</Text>
                    <Text style={s.body} testID="novel3-guest">
                        {t("سجّل دخولك لاستخدام هذه الأدوات")}</Text>
                </View>
            </View>
        );
    }
    const lid = listingId.trim();
    const show = (promise) => promise
        .then(({ data }) => setOut(data)).catch(fail);
    const tools = [
        ["سلاسل مقايضة ثلاثية", () => show(api.get( // i18n-data: t() key
            "/barter/swap-chains", { params: { listing_id: lid } })), lid],
        ["وضع المغادرة والنقل", () => show(api.get( // i18n-data: t() key
            `/listings/${lid}/moving-mode`)), lid],
        ["دائرة الثقة", () => show(api.get( // i18n-data: t() key
            `/listings/${lid}/trust-circle`)), lid],
        ["لماذا نحذّرك؟", () => show(api.get( // i18n-data: t() key
            `/listings/${lid}/why-we-warn`)), lid],
        ["وظيفة بلا رسوم أبدًا", () => show(api.get( // i18n-data: t() key
            `/listings/${lid}/no-fee-job`)), lid],
        ["خط زمني العداد", () => show(api.get( // i18n-data: t() key
            `/listings/${lid}/car-timeline`)), lid],
        ["ترجمة الإعلان", () => show(api.post( // i18n-data: t() key
            `/listings/${lid}/translate`, { target_lang: "en" })), lid],
        ["تجديد الحيازة الدوري", () => show(api.get( // i18n-data: t() key
            "/users/me/possession-renewals")), true],
        ["صندوق وارد مصنّف بالنية", () => show(api.get( // i18n-data: t() key
            "/inbox/intents")), true],
        ["قصص صفقات موثقة", () => show(api.get( // i18n-data: t() key
            "/deal-stories")), true],
        ["وحدة واحدة بطاقة واحدة", () => show(api.get( // i18n-data: t() key
            "/real-estate/unit-groups")), true],
    ];
    return (
        <View testID="novel3-hub">
            <View style={s.card}>
                <Text style={s.cardTitle}>{t("أدوات الجدية والثقة")}</Text>
                <Text style={s.body}>
                    {t("لا مدفوعات ولا حجز أموال عندنا — قابل في مكان عام وافحص وادفع بنفسك")}
                </Text>
                {season?.label_ar ? (
                    <Text style={s.body}>
                        {t("موسم ذكي")}: {t(season.label_ar)}
                        {season.categories?.length ? ` · ${season.categories.join(" · ")}` : ""}
                    </Text>
                ) : null}
                {season?.templates?.length ? (
                    <Text style={s.body} testID="season-templates">
                        {t("قوالب الموسم")}: {season.templates.join(" · ")}
                    </Text>
                ) : null}
                {renewals.map((r) => (
                    <TouchableOpacity key={r.listing_id}
                        testID={`possession-renewal-${r.listing_id}`}
                        accessibilityRole="button"
                        accessibilityLabel={t("إعادة تحدي الحيازة")}
                        style={s.btn}
                        onPress={() => navigation.navigate("ListingDetail", { id: r.listing_id })}>
                        <Text style={s.btnText}>
                            {t("إعادة تحدي الحيازة")}: {r.title || r.listing_id}
                        </Text>
                    </TouchableOpacity>
                ))}
                <MyListingPickerMobile value={listingId} onChange={setListingId} />
                <TextInput style={s.input} value={listingId}
                    onChangeText={setListingId}
                    placeholder={t("معرّف الإعلان")} />
                <View style={s.actionsRow}>
                    {tools.map(([label, onPress, enabled]) => (
                        <TouchableOpacity key={label}
                            disabled={!enabled} onPress={onPress}
                            style={[s.btn, !enabled && s.disabled]}>
                            <Text style={s.btnText}>{t(label)}</Text>
                        </TouchableOpacity>
                    ))}
                </View>
                {out ? (
                    <Text style={s.body}>
                        {JSON.stringify(out, null, 1)}
                    </Text>
                ) : null}
            </View>
            <View style={s.card}>
                <Text style={s.cardTitle}>{t("حارس المحادثة")}</Text>
                <TextInput style={s.input} value={guardText}
                    onChangeText={setGuardText} multiline
                    placeholder={t("الصق رسالة للتحقق منها قبل الإرسال")} />
                <TouchableOpacity style={s.primaryBtn}
                    disabled={!guardText.trim()}
                    onPress={async () => {
                        try {
                            const { data } = await api.post(
                                "/chat/guardian/check",
                                { text: guardText });
                            setGuard(data);
                            if (data.risk) {
                                setHold(data.hold_seconds || 10);
                            }
                        } catch (e) { fail(e); }
                    }}>
                    <Text style={s.primaryBtnText}>
                        {t("تحقق قبل الإرسال")}
                    </Text>
                </TouchableOpacity>
                {guard?.risk ? (
                    <View>
                        {guard.patterns.map((p) => (
                            <Text key={p.code} style={s.warn}>
                                {t(p.warning_ar)}
                            </Text>
                        ))}
                        <View style={s.actionsRow}>
                            <TouchableOpacity style={s.btn}
                                onPress={() => api.post(
                                    "/chat/guardian/check",
                                    { text: guardText,
                                      action: "report" })
                                    .then(() => setGuard(null))
                                    .catch(fail)}>
                                <Text style={s.btnText}>{t("إبلاغ")}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                                style={[s.btn, hold > 0 && s.disabled]}
                                disabled={hold > 0}
                                onPress={() => api.post(
                                    "/chat/guardian/check",
                                    { text: guardText,
                                      action: "i_understand_continue" })
                                    .then(() => setGuard(null))
                                    .catch(fail)}>
                                <Text style={s.btnText}>
                                    {t("أفهم، أكمل")}
                                    {hold > 0 ? ` (${hold})` : ""}
                                </Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                ) : null}
                {guard && !guard.risk ? (
                    <Text style={s.body}>
                        {t("لا نمط احتيال معروف في هذه الرسالة")}
                    </Text>
                ) : null}
            </View>
            <View style={s.card}>
                <Text style={s.cardTitle}>{t("ملخص اتفاق قبل اللقاء")}</Text>
                <TextInput style={s.input} value={otherId}
                    onChangeText={setOtherId}
                    placeholder={t("معرّف المستخدم")} />
                <View style={s.actionsRow}>
                    {[
                        ["ملخص اتفاق قبل اللقاء", () => show(api.get( // i18n-data: t()/tr() key or canonical copy
                            "/chat/agreement-summary",
                            { params: { other_user_id: otherId.trim(),
                                        listing_id: lid || undefined } }))],
                        ["تأكيد", () => show(api.post( // i18n-data: t()/tr() key or canonical copy
                            "/chat/agreement-summary/confirm",
                            { other_user_id: otherId.trim(),
                              listing_id: lid || null }))],
                        ["أوصي بهذا المستخدم", () => show(api.post( // i18n-data: t()/tr() key or canonical copy
                            "/trust-circle/vouch",
                            { user_id: otherId.trim() }))],
                        ["إلغاء التوصية", () => show(api.delete( // i18n-data: t()/tr() key or canonical copy
                            `/trust-circle/vouch/${otherId.trim()}`))],
                    ].map(([label, onPress]) => (
                        <TouchableOpacity key={label}
                            disabled={!otherId.trim()} onPress={onPress}
                            style={[s.btn, !otherId.trim() && s.disabled]}>
                            <Text style={s.btnText}>{t(label)}</Text>
                        </TouchableOpacity>
                    ))}
                </View>
            </View>
            <View style={s.card}>
                <Text style={s.cardTitle}>{t("قائمة انتظار السلعة النادرة")}</Text>
                <TextInput style={s.input} value={waitCat}
                    onChangeText={setWaitCat} placeholder={t("الفئة")} />
                <TextInput style={s.input} value={waitPrice}
                    onChangeText={setWaitPrice} keyboardType="numeric"
                    placeholder={t("سقف السعر")} />
                <TextInput style={s.input} value={waitId}
                    onChangeText={setWaitId}
                    placeholder={t("معرّف قائمة الانتظار")} />
                <View style={s.actionsRow}>
                    <TouchableOpacity
                        disabled={!waitCat || !waitPrice}
                        onPress={() => show(api.post("/waitlist",
                            { category: waitCat,
                              max_price: Number(waitPrice) }))}
                        style={[s.primaryBtn,
                                (!waitCat || !waitPrice) && s.disabled]}>
                        <Text style={s.primaryBtnText}>
                            {t("سجّل انتظاري")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                        onPress={() => show(api.get("/waitlist"))}
                        style={s.btn}>
                        <Text style={s.btnText}>{t("قائمة الانتظار")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity disabled={!waitCat}
                        onPress={() => show(api.get("/waitlist/demand",
                            { params: { category: waitCat } }))}
                        style={[s.btn, !waitCat && s.disabled]}>
                        <Text style={s.btnText}>{t("الطلب قبل النشر")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity disabled={!waitId.trim()}
                        onPress={() => show(api.delete(
                            `/waitlist/${waitId.trim()}`))}
                        style={[s.btn, !waitId.trim() && s.disabled]}>
                        <Text style={s.btnText}>
                            {t("مغادرة قائمة الانتظار")}</Text>
                    </TouchableOpacity>
                </View>
            </View>
            <View style={s.card}>
                <Text style={s.cardTitle}>{t("إجراءات على إعلاني")}</Text>
                <TextInput style={s.input} value={deadline}
                    onChangeText={setDeadline}
                    placeholder={t("الموعد النهائي")} />
                <TextInput style={s.input} value={discount}
                    onChangeText={setDiscount} keyboardType="numeric"
                    placeholder={t("أقصى خصم")} />
                <TextInput style={s.input} value={hours}
                    onChangeText={setHours} keyboardType="numeric"
                    placeholder={t("عدد الساعات")} />
                <TextInput style={s.input} value={km}
                    onChangeText={setKm} keyboardType="numeric"
                    placeholder={t("قراءة العداد")} />
                <TextInput style={s.input} value={dealId}
                    onChangeText={setDealId}
                    placeholder={t("معرّف الصفقة")} />
                <View style={s.actionsRow}>
                    {[
                        ["تفعيل وضع المغادرة", () => show(api.put( // i18n-data: t()/tr() key or canonical copy
                            `/listings/${lid}/moving-mode`,
                            { deadline,
                              max_discount_pct: Number(discount) })),
                         lid && deadline && discount],
                        ["إيقاف وضع المغادرة", () => show(api.delete( // i18n-data: t()/tr() key or canonical copy
                            `/listings/${lid}/moving-mode`)), lid],
                        ["عرض خاص للمتابعين", () => show(api.post( // i18n-data: t()/tr() key or canonical copy
                            `/listings/${lid}/follower-offer`,
                            { discount_pct: Number(discount),
                              hours: Number(hours) || 24 })),
                         lid && discount],
                        ["إضافة قراءة عداد", () => show(api.put( // i18n-data: t()/tr() key or canonical copy
                            `/listings/${lid}/car-timeline`,
                            { entries: [{
                                date: localToday(),
                                odometer_km: Number(km) }] })),
                         lid && km.trim() && Number.isFinite(Number(km))
                             && Number(km) >= 0 && Number(km) <= 2000000],
                        ["نشر قصة الصفقة", () => show(api.post( // i18n-data: t()/tr() key or canonical copy
                            `/deal-confirmations/${dealId.trim()}/story`,
                            { note: "", consent_public: true })),
                         dealId.trim()],
                    ].map(([label, onPress, enabled]) => (
                        <TouchableOpacity key={label}
                            disabled={!enabled} onPress={onPress}
                            style={[s.btn, !enabled && s.disabled]}>
                            <Text style={s.btnText}>{t(label)}</Text>
                        </TouchableOpacity>
                    ))}
                </View>
            </View>
            <View style={s.card}>
                <Text style={s.cardTitle}>{t("مهام جودة بالكوينز")}</Text>
                <TextInput style={s.input} value={evidence}
                    onChangeText={setEvidence}
                    placeholder={t("معرّف الدليل")} />
                {missions.map((m) => (
                    <View key={m.key} style={s.actionsRow}>
                        <Text style={s.body}>
                            {t(m.label_ar)} · {m.coins} ·{" "}
                            {m.done_this_week}/{m.weekly_cap}
                        </Text>
                        <TouchableOpacity
                            disabled={!evidence.trim() || !m.available}
                            onPress={() => show(api.post(
                                `/missions/${m.key}/claim`,
                                { evidence_ref: evidence.trim() }))}
                            style={[s.btn, (!evidence.trim()
                                || !m.available) && s.disabled]}>
                            <Text style={s.btnText}>
                                {t("مطالبة بالكوينز")}</Text>
                        </TouchableOpacity>
                    </View>
                ))}
            </View>
        </View>
    );
}

const s = StyleSheet.create({
    card: {
        backgroundColor: colors.surface, borderWidth: 1,
        borderColor: colors.border, borderRadius: radius.lg,
        padding: 14, marginTop: 12,
    },
    cardTitle: {
        fontSize: 15, fontWeight: "900", color: colors.text,
    },
    body: { fontSize: 13, color: colors.textMuted, marginTop: 4 },
    warn: { fontSize: 13, color: "#DC2626", marginTop: 4 },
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
    disabled: { opacity: 0.5 },
    btnText: { fontSize: 13, fontWeight: "800", color: colors.text },
    primaryBtn: {
        backgroundColor: colors.primary, borderRadius: radius.md,
        paddingHorizontal: 14, paddingVertical: 10, minHeight: 44,
        justifyContent: "center", marginTop: 10,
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
