// Novel features (mobile): coin-stake meetup commitment,
// price-drop label + owner schedule panel, wanted-ads matches.
// Mirrors web components/NovelBits.js; coins are
// earned-only and a burned stake goes to the community pool,
// never to the counterparty.
import { useCallback, useEffect, useState } from "react";
import {
    View, Text, TextInput, TouchableOpacity, StyleSheet, Alert,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";

export function StakePanelMobile({ viewing, onChanged }) {
    const { t } = useI18n();
    const [busy, setBusy] = useState(false);
    const [myCode, setMyCode] = useState("");
    const [otherCode, setOtherCode] = useState("");
    const [disputeReason, setDisputeReason] = useState("");
    const stake = viewing.stake;
    if (viewing.status !== "accepted" && !stake) return null;
    const past = viewing.proposed_at
        && new Date(viewing.proposed_at).getTime() <= Date.now();
    const act = async (path, body, successKey) => {
        setBusy(true);
        try {
            const { data } = await api.post(path, body || {});
            if (data?.stake?.my_checkin_code) {
                setMyCode(data.stake.my_checkin_code);
            }
            if (data?.my_checkin_code) setMyCode(data.my_checkin_code);
            Alert.alert(t(successKey));
            onChanged?.();
        } catch (e) {
            Alert.alert(formatApiError(e) || t("تعذر تنفيذ الإجراء"));
        } finally { setBusy(false); }
    };
    return (
        <View testID={`stake-${viewing.id}`} style={s.box}>
            <Text style={s.title}>{t("رهان الجدية بالـCoins")}</Text>
            <Text style={s.hint}>
                {t("احجز Coins مكتسبة لتأكيد حضورك؛ تُسترد كاملة عند تسجيل الحضور، وتُحرق لصالح صندوق المجتمع عند عدم الحضور بعد فترة السماح، مع مهلة اعتراض. لا تذهب أبدًا للطرف الآخر.")}
            </Text>
            {!!stake && (
                <Text style={s.body}>
                    {t("رهانك")}: {stake.mine.staked
                        ? `${stake.mine.amount} Coins · ${stake.mine.status}`
                        : t("لا رهان")}
                    {" · "}{t("رهان الطرف الآخر")}: {stake.theirs.staked
                        ? `${stake.theirs.amount} Coins · ${stake.theirs.status}`
                        : t("لا رهان")}
                    {stake.dispute_until && stake.mine.status === "pending_burn"
                        ? ` · ${t("الاعتراض حتى")} ${new Date(stake.dispute_until).toLocaleString()}`
                        : ""}
                </Text>
            )}
            {stake?.mine?.status === "pending_burn" && (
                <View style={s.row}>
                    <TextInput value={disputeReason}
                        onChangeText={setDisputeReason}
                        accessibilityLabel={t("سبب الاعتراض على حرق رهان الجدية")}
                        placeholder={t("سبب الاعتراض على حرق رهان الجدية")}
                        placeholderTextColor={colors.textMuted}
                        style={s.input} />
                    <TouchableOpacity disabled={busy || !disputeReason.trim()}
                        testID={`stake-dispute-${viewing.id}`}
                        style={s.btn}
                        onPress={() => act(`/viewings/${viewing.id}/stake/dispute`,
                            { reason: disputeReason.trim() },
                            "تم إرسال الاعتراض")}> // i18n-data: t() key
                        <Text style={s.btnText}>{t("اعترض على الحرق")}</Text>
                    </TouchableOpacity>
                </View>
            )}
            {!!myCode && (
                <Text style={s.title}>
                    {t("رمز حضورك")}: {myCode}
                </Text>
            )}
            <View style={s.row}>
                {!past && viewing.status === "accepted"
                    && !stake?.mine?.staked
                    && (stake?.tiers || [5, 10, 20])
                        .filter((tier) => !stake || tier === stake.tier)
                        .map((tier) => (
                            <TouchableOpacity key={tier} disabled={busy}
                                testID={`stake-place-${viewing.id}-${tier}`}
                                style={[s.btn, s.btnPrimary]}
                                onPress={() => act(`/viewings/${viewing.id}/stake`, { tier },
                                    "تم حجز رهان الجدية")}> // i18n-data: t() key
                                <Text style={s.btnPrimaryText}>
                                    {t("احجز")} {tier} Coins
                                </Text>
                            </TouchableOpacity>
                        ))}
                {!!stake?.mine?.staked && !past && (
                    <TouchableOpacity disabled={busy} style={s.btn}
                        onPress={() => act(`/viewings/${viewing.id}/stake/code`, {},
                            "تم إنشاء رمز حضور جديد")}> // i18n-data: t() key
                        <Text style={s.btnText}>
                            {t("إظهار رمز حضوري")}
                        </Text>
                    </TouchableOpacity>
                )}
            </View>
            {!!stake && viewing.status === "accepted" && (
                <View style={s.row}>
                    <TextInput value={otherCode}
                        onChangeText={setOtherCode}
                        keyboardType="numeric" maxLength={6}
                        accessibilityLabel={t("رمز حضور الطرف الآخر")}
                        placeholder={t("رمز حضور الطرف الآخر")}
                        placeholderTextColor={colors.textMuted}
                        style={s.input} />
                    <TouchableOpacity disabled={busy}
                        testID={`stake-checkin-${viewing.id}`}
                        style={[s.btn, s.btnPrimary]}
                        onPress={() => act(`/viewings/${viewing.id}/check-in`,
                            otherCode.trim()
                                ? { code: otherCode.trim() } : {},
                            "تم تسجيل حضورك")}> // i18n-data: t() key
                        <Text style={s.btnPrimaryText}>
                            {t("سجّل حضوري")}
                        </Text>
                    </TouchableOpacity>
                </View>
            )}
        </View>
    );
}

export function PriceDropLabelMobile({ listing }) {
    const { t } = useI18n();
    const label = listing?.auto_price_drop;
    if (!label?.active) return null;
    return (
        <Text testID="price-drop-label" style={s.dropLabel}>
            {t("السعر ينخفض تلقائيًا")} {label.pct}% {t("كل")}{" "}
            {label.interval_days} {t("يوم")}
            {label.next_drop_at
                ? ` · ${t("التخفيض القادم")} ${new Date(
                    label.next_drop_at).toLocaleDateString()}`
                : ""}
        </Text>
    );
}

export function PriceDropPanelMobile({ listing }) {
    const { t } = useI18n();
    const [schedule, setSchedule] = useState(null);
    const [form, setForm] = useState({ pct: "5", interval_days: "7", floor_price: "" });
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        api.get(`/listings/${listing.id}/price-drop-schedule`)
            .then(({ data }) => setSchedule(data?.schedule || null))
            .catch(() => setSchedule(null));
    }, [listing.id]);
    useEffect(() => { load(); }, [load]);
    const run = async (fn, successKey) => {
        setBusy(true);
        try { await fn(); Alert.alert(t(successKey)); load(); }
        catch (e) { Alert.alert(formatApiError(e) || t("تعذر تنفيذ الإجراء")); }
        finally { setBusy(false); }
    };
    const numField = (key, label) => (
        <View style={s.numWrap}>
            <Text style={s.hint}>{label}</Text>
            <TextInput value={form[key]} keyboardType="numeric"
                accessibilityLabel={label}
                onChangeText={(v) => setForm({ ...form, [key]: v })}
                placeholderTextColor={colors.textMuted} style={s.input} />
        </View>
    );
    return (
        <View testID="price-drop-panel" style={s.box}>
            <Text style={s.title}>{t("جدولة تخفيض السعر تلقائيًا")}</Text>
            <Text style={s.hint}>
                {t("اختر نسبة ومدة وحدًا أدنى للسعر؛ يُخفَّض السعر تلقائيًا ويُبلَّغ المهتمون، وتتوقف الجدولة عند الحجز أو البيع. الحد الأدنى لا يظهر للمشترين.")}
            </Text>
            {!!schedule && (
                <Text style={s.body}>
                    {schedule.pct}% {t("كل")} {schedule.interval_days} {t("يوم")}
                    {" · "}{t("الحد الأدنى")}: {schedule.floor_price}
                    {" · "}{schedule.status}
                    {schedule.next_drop_at && schedule.status === "active"
                        ? ` · ${t("التخفيض القادم")} ${new Date(schedule.next_drop_at).toLocaleString()}`
                        : ""}
                </Text>
            )}
            <View style={s.row}>
                {numField("pct", t("النسبة %"))}
                {numField("interval_days", t("كل كم يوم"))}
                {numField("floor_price", t("الحد الأدنى للسعر"))}
            </View>
            <View style={s.row}>
                <TouchableOpacity disabled={busy} testID="price-drop-save"
                    style={[s.btn, s.btnPrimary]}
                    onPress={() => run(() => api.put(
                        `/listings/${listing.id}/price-drop-schedule`, {
                            pct: Number(form.pct),
                            interval_days: Number(form.interval_days),
                            floor_price: Number(form.floor_price),
                        }), "تم تفعيل جدولة التخفيض")}> // i18n-data: t() key
                    <Text style={s.btnPrimaryText}>{t("تفعيل الجدولة")}</Text>
                </TouchableOpacity>
                {schedule?.status === "active" && (
                    <TouchableOpacity disabled={busy} style={s.btn}
                        onPress={() => run(() => api.post(
                            `/listings/${listing.id}/price-drop-schedule/pause`),
                            "تم إيقاف الجدولة مؤقتًا")}> // i18n-data: t() key
                        <Text style={s.btnText}>{t("إيقاف مؤقت")}</Text>
                    </TouchableOpacity>
                )}
                {schedule?.status === "paused" && (
                    <TouchableOpacity disabled={busy} style={s.btn}
                        onPress={() => run(() => api.post(
                            `/listings/${listing.id}/price-drop-schedule/resume`),
                            "تم استئناف الجدولة")}> // i18n-data: t() key
                        <Text style={s.btnText}>{t("استئناف")}</Text>
                    </TouchableOpacity>
                )}
                {!!schedule && (
                    <TouchableOpacity disabled={busy} style={s.btn}
                        onPress={() => run(() => api.delete(
                            `/listings/${listing.id}/price-drop-schedule`),
                            "تم إلغاء الجدولة")}> // i18n-data: t() key
                        <Text style={s.btnText}>{t("إلغاء الجدولة")}</Text>
                    </TouchableOpacity>
                )}
            </View>
        </View>
    );
}

export function WantedMatchesMobile({ request, navigation, onChanged }) {
    const { t } = useI18n();
    const [items, setItems] = useState(null);
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        api.get(`/buy-requests/${request.id}/matches`)
            .then(({ data }) => setItems(data?.items || []))
            .catch(() => setItems([]));
    }, [request.id]);
    useEffect(() => { load(); }, [load]);
    const run = async (fn, successKey) => {
        setBusy(true);
        try {
            await fn(); Alert.alert(t(successKey));
            load(); onChanged?.();
        } catch (e) { Alert.alert(formatApiError(e) || t("تعذر تنفيذ الإجراء")); }
        finally { setBusy(false); }
    };
    return (
        <View testID={`wanted-matches-${request.id}`} style={s.box}>
            <Text style={s.title}>
                {t("إعلانات مطابقة لطلبك")}
                {items !== null ? ` (${items.length})` : ""}
            </Text>
            {items?.length === 0 && (
                <Text style={s.hint}>
                    {t("لا مطابقات بعد؛ سنبلّغك عند ظهور إعلان مطابق في دولتك")}
                </Text>
            )}
            {(items || []).map((m) => (
                <TouchableOpacity key={m.id}
                    onPress={() => navigation?.navigate?.(
                        "ListingDetail", { id: m.listing_id })}>
                    <Text style={s.body}>
                        {m.listing?.title || m.listing_title}
                        {m.listing?.price != null
                            ? ` · ${m.listing.price} ${m.listing.currency || ""}`
                            : ""}
                    </Text>
                </TouchableOpacity>
            ))}
            <View style={s.row}>
                <TouchableOpacity disabled={busy} style={s.btn}
                    onPress={() => run(() => api.put(
                        `/buy-requests/${request.id}/alerts`, {
                            alerts_enabled: request.alerts_enabled === false,
                        }), "تم حفظ إعداد التنبيهات")}> // i18n-data: t() key
                    <Text style={s.btnText}>
                        {request.alerts_enabled === false
                            ? t("تفعيل تنبيهات المطابقة")
                            : t("إيقاف تنبيهات المطابقة")}
                    </Text>
                </TouchableOpacity>
                {request.status === "open" && (
                    <TouchableOpacity disabled={busy} style={s.btn}
                        onPress={() => run(() => api.post(
                            `/buy-requests/${request.id}/close`),
                            "تم إغلاق طلب الشراء")}> // i18n-data: t() key
                        <Text style={s.btnText}>{t("وجدته — إغلاق الطلب")}</Text>
                    </TouchableOpacity>
                )}
                <TouchableOpacity disabled={busy} style={s.btn}
                    testID={`buy-request-delete-${request.id}`}
                    onPress={() => run(() => api.delete(
                        `/buy-requests/${request.id}`),
                        "تم حذف طلب الشراء")}> // i18n-data: t() key
                    <Text style={s.btnText}>{t("حذف الطلب")}</Text>
                </TouchableOpacity>
            </View>
        </View>
    );
}

const s = StyleSheet.create({
    box: {
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.lg, padding: 10, gap: 6,
        backgroundColor: colors.surfaceElevated,
    },
    title: { fontSize: 13, fontWeight: "900", color: colors.text },
    hint: { fontSize: 12, color: colors.textMuted, lineHeight: 17 },
    body: { fontSize: 12, color: colors.text, lineHeight: 17 },
    row: { flexDirection: "row", flexWrap: "wrap", gap: 6,
           alignItems: "center" },
    btn: {
        paddingHorizontal: 12, paddingVertical: 7,
        borderRadius: radius.full, borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface,
    },
    btnPrimary: {
        backgroundColor: colors.primary, borderColor: colors.primary,
    },
    btnText: { fontSize: 12, fontWeight: "800", color: colors.text },
    btnPrimaryText: {
        fontSize: 12, fontWeight: "800", color: colors.primaryFg,
    },
    input: {
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.full, paddingHorizontal: 12,
        paddingVertical: 7, fontSize: 12, color: colors.text,
        backgroundColor: colors.surface, minWidth: 140,
    },
    numWrap: { flex: 1, gap: 4, minWidth: 90 },
    dropLabel: {
        fontSize: 12, fontWeight: "800", color: colors.primary,
    },
});
