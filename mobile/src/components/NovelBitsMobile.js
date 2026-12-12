// Novel features (mobile): coin-stake meetup commitment +
// price-drop label. Mirrors web components/NovelBits.js; coins are
// earned-only and a burned stake goes to the community pool,
// never to the counterparty.
import { useState } from "react";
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
                </Text>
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
    dropLabel: {
        fontSize: 12, fontWeight: "800", color: colors.primary,
    },
});
