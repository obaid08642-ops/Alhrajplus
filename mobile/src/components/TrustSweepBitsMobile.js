// Trust-sweep bits (final sweep B): mobile mirror of web
// components/listings/TrustSweepBits.js — fresh possession badge
// (honest basis), public minimum-offer floor, seller verification
// levels, owner possession challenge + offer-to-interested, and
// the post-form minimum-offer field. No payments anywhere.
import { useState } from "react";
import {
    View, Text, TextInput, TouchableOpacity, StyleSheet, Modal,
    ScrollView, ActivityIndicator, Alert, Image,
} from "react-native";
import {
    BadgeCheck, Camera, HandCoins, ShieldCheck, X,
} from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import {
    VERIFICATION_LEVEL_LABELS, VERIFICATION_STATUS_LABELS,
    labelOf, possessionFresh,
} from "../trustSweep";

export function PossessionBadgeMobile({ listing }) {
    const { t } = useI18n();
    if (!possessionFresh(listing)) return null;
    return (
        <View style={s.badge}>
            <BadgeCheck size={11} color={colors.primaryFg} />
            <Text style={s.badgeText}>{t("صورة حيازة حديثة")}</Text>
        </View>
    );
}

export function TrustDetailBlocksMobile({ listing }) {
    const { t } = useI18n();
    if (!listing) return null;
    const possession = possessionFresh(listing)
        ? listing.possession : null;
    const minOffer = listing.min_offer;
    const verification = listing.seller_verification;
    if (!possession && !minOffer && !verification) return null;
    return (
        <View>
            {possession && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <Camera size={16} color={colors.primary} />
                        <Text style={s.title}>
                            {t("صورة حيازة حديثة بتحدي رمز")}</Text>
                    </View>
                    <Image source={{ uri: possession.photo_url }}
                        style={s.photo} resizeMode="cover" />
                    <Text style={s.body}>
                        {t("صوّر البائع السلعة بجانب رمز لمرة واحدة بتاريخ")}
                        {" "}{new Date(possession.completed_at)
                            .toLocaleString()}
                        {" — "}{t("الشارة تنتهي")}
                        {" "}{new Date(possession.badge_expires_at)
                            .toLocaleString()}
                        {". "}{t("المنصة تحققت من الرمز وملكية الرفع، ولم تقرأ الرمز داخل الصورة آليًا — عاين الصورة بنفسك.")}
                    </Text>
                </View>
            )}
            {minOffer && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <HandCoins size={16} color={colors.primary} />
                        <Text style={s.title}>
                            {t("الحد الأدنى للعروض")}</Text>
                    </View>
                    <Text style={s.body}>
                        {t("العروض الأقل من")}
                        {" "}{Number(minOffer.amount).toLocaleString()}
                        {" "}{minOffer.currency_code || ""}
                        {" "}{t("تُرفض تلقائيًا دون إزعاج البائع.")}
                    </Text>
                </View>
            )}
            {verification && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <ShieldCheck size={16} color={colors.primary} />
                        <Text style={s.title}>
                            {t("مستويات توثيق البائع")}</Text>
                    </View>
                    {(verification.levels || []).map((level) => (
                        <Text key={level.key} style={s.body}>
                            {t(labelOf(VERIFICATION_LEVEL_LABELS,
                                level.key) || level.key)}
                            {": "}
                            {t(labelOf(VERIFICATION_STATUS_LABELS,
                                level.status) || level.status)}
                            {level.key === "licence"
                                && level.number_masked
                                ? ` ${level.number_masked}` : ""}
                        </Text>
                    ))}
                </View>
            )}
        </View>
    );
}

function ActionModal({ visible, title, onClose, children, onSubmit,
                       submitLabel, busy }) {
    return (
        <Modal visible={visible} transparent animationType="slide"
            onRequestClose={onClose}>
            <View style={s.overlay}>
                <View style={s.sheet}>
                    <View style={s.titleRow}>
                        <Text style={[s.title, { flex: 1 }]}>{title}</Text>
                        <TouchableOpacity onPress={onClose}
                            accessibilityLabel="close">
                            <X size={20} color={colors.text} />
                        </TouchableOpacity>
                    </View>
                    <ScrollView>{children}</ScrollView>
                    {onSubmit && (
                        <TouchableOpacity style={s.primaryBtn}
                            disabled={busy} onPress={onSubmit}>
                            {busy
                                ? <ActivityIndicator
                                    color={colors.primaryFg} />
                                : <Text style={s.primaryBtnText}>
                                    {submitLabel}</Text>}
                        </TouchableOpacity>
                    )}
                </View>
            </View>
        </Modal>
    );
}

export function PossessionActionMobile({ listing }) {
    const { t } = useI18n();
    const [open, setOpen] = useState(false);
    const [challenge, setChallenge] = useState(null);
    const [photoUrl, setPhotoUrl] = useState("");
    const [busy, setBusy] = useState(false);
    if (listing.status !== "active") return null;

    const start = async () => {
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${listing.id}/possession-challenge`, {});
            setChallenge(data);
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر بدء التحدي"));
        } finally { setBusy(false); }
    };
    const complete = async () => {
        setBusy(true);
        try {
            await api.post(
                `/listings/${listing.id}/possession-challenge/complete`,
                { code: challenge.code, photo_url: photoUrl });
            Alert.alert(t("ظهرت شارة الحيازة الحديثة على إعلانك"));
            setOpen(false);
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر إكمال التحدي"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <TouchableOpacity style={s.smallBtn}
                onPress={() => setOpen(true)}>
                <Camera size={13} color={colors.primary} />
                <Text style={s.smallBtnText}>
                    {t("تحدي الحيازة بالصورة")}</Text>
            </TouchableOpacity>
            <ActionModal visible={open}
                title={t("تحدي الحيازة بالصورة")}
                onClose={() => setOpen(false)}
                onSubmit={challenge ? complete : start}
                submitLabel={challenge
                    ? t("إرسال الصورة وإظهار الشارة")
                    : t("ابدأ التحدي وأظهر الرمز")}
                busy={busy}>
                {!challenge ? (
                    <Text style={s.body}>
                        {t("سنعطيك رمزًا لمرة واحدة: اكتبه على ورقة وصوّر السلعة بجانبه ثم ارفع الصورة خلال ٣٠ دقيقة. الشارة حديثة لأسبوع واحد فقط.")}
                    </Text>
                ) : (
                    <View>
                        <Text style={s.body}>
                            {t("اكتب هذا الرمز على ورقة بجانب السلعة وصوّرهما معًا")}:
                        </Text>
                        <Text style={s.code}>{challenge.code}</Text>
                        <Text style={s.label}>{t("رابط الصورة")}</Text>
                        <TextInput value={photoUrl}
                            onChangeText={setPhotoUrl}
                            placeholder="https://…"
                            autoCapitalize="none" style={s.input} />
                    </View>
                )}
            </ActionModal>
        </>
    );
}

export function OfferToInterestedActionMobile({ listing }) {
    const { t } = useI18n();
    const [open, setOpen] = useState(false);
    const [percent, setPercent] = useState("10");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    if (listing.status !== "active"
        || (listing.listing_mode || "standard") !== "standard"
        || !listing.price) return null;
    const submit = async () => {
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${listing.id}/offer-to-interested`, {
                    discount_percent: Number(percent), message,
                });
            Alert.alert(
                `${t("أُرسل العرض إلى المهتمين")}: ${data.sent}`);
            setOpen(false);
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر إرسال العرض"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <TouchableOpacity style={s.smallBtn}
                onPress={() => setOpen(true)}>
                <HandCoins size={13} color={colors.primary} />
                <Text style={s.smallBtnText}>
                    {t("عرض خاص للمهتمين")}</Text>
            </TouchableOpacity>
            <ActionModal visible={open}
                title={t("عرض خاص للمهتمين")}
                onClose={() => setOpen(false)}
                onSubmit={submit}
                submitLabel={t("إرسال العرض للمهتمين")}
                busy={busy}>
                <Text style={s.body}>
                    {t("يصل العرض فقط لمن فضّل إعلانك أو تابعه أو قدّم عرضًا عليه في دولتك — ليس إعلانًا عامًا. الدفع خارج المنصة.")}
                </Text>
                <Text style={s.label}>{t("نسبة الخصم ٪")}</Text>
                <TextInput keyboardType="numeric" value={percent}
                    onChangeText={setPercent} style={s.input} />
                <Text style={s.label}>
                    {t("رسالة للمهتمين (اختياري — دون بيانات تواصل)")}</Text>
                <TextInput value={message} maxLength={500}
                    onChangeText={setMessage} style={s.input} />
            </ActionModal>
        </>
    );
}

export function MinOfferFieldMobile({ form, setForm }) {
    const { t } = useI18n();
    if (form.listing_mode && form.listing_mode !== "standard") {
        return null;
    }
    const chip = (value, label) => (
        <TouchableOpacity key={value}
            onPress={() => setForm((f) => ({
                ...f, min_offer_visibility: value }))}
            style={[s.chip,
                (form.min_offer_visibility || "public") === value
                    && s.chipActive]}>
            <Text style={[s.chipText,
                (form.min_offer_visibility || "public") === value
                    && s.chipTextActive]}>{label}</Text>
        </TouchableOpacity>
    );
    return (
        <View style={s.card}>
            <Text style={s.title}>
                {t("الحد الأدنى للعروض (اختياري)")}</Text>
            <TextInput keyboardType="numeric"
                value={form.min_offer_amount != null
                    ? String(form.min_offer_amount) : ""}
                placeholder={t("العروض الأقل تُرفض تلقائيًا")}
                onChangeText={(v) => setForm((f) => ({
                    ...f, min_offer_amount: v }))} style={s.input} />
            <Text style={s.label}>{t("ظهور الحد الأدنى")}</Text>
            <View style={s.chipsRow}>
                {chip("public", t("ظاهر للمشترين"))}
                {chip("hidden",
                    t("مخفي — يُرفض العرض دون كشف المبلغ"))}
            </View>
        </View>
    );
}

const s = StyleSheet.create({
    badge: {
        flexDirection: "row", alignItems: "center", gap: 4,
        backgroundColor: colors.primary, borderRadius: radius.full,
        paddingHorizontal: 8, paddingVertical: 3,
    },
    badgeText: {
        color: colors.primaryFg, fontSize: 11, fontWeight: "800",
    },
    card: {
        backgroundColor: colors.surface, borderWidth: 1,
        borderColor: colors.border, borderRadius: radius.lg,
        padding: 14, marginTop: 12,
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    title: { fontSize: 15, fontWeight: "900", color: colors.text },
    body: { fontSize: 13, color: colors.textMuted, marginTop: 4 },
    label: {
        fontSize: 13, fontWeight: "800", color: colors.text,
        marginTop: 10, marginBottom: 4,
    },
    input: {
        backgroundColor: colors.surfaceElevated, borderWidth: 1,
        borderColor: colors.border, borderRadius: radius.md,
        paddingHorizontal: 12, paddingVertical: 10,
        color: colors.text, marginTop: 6,
    },
    photo: {
        width: "100%", height: 200, borderRadius: radius.md,
        marginTop: 8,
    },
    code: {
        fontSize: 32, fontWeight: "900", color: colors.text,
        textAlign: "center", letterSpacing: 6, marginVertical: 12,
    },
    overlay: {
        flex: 1, backgroundColor: "rgba(0,0,0,0.45)",
        justifyContent: "flex-end",
    },
    sheet: {
        backgroundColor: colors.surface, borderTopLeftRadius: 20,
        borderTopRightRadius: 20, padding: 16, maxHeight: "88%",
    },
    primaryBtn: {
        backgroundColor: colors.primary, borderRadius: radius.md,
        paddingVertical: 13, alignItems: "center", marginTop: 12,
        minHeight: 48,
    },
    primaryBtnText: {
        color: colors.primaryFg, fontSize: 15, fontWeight: "900",
    },
    smallBtn: {
        flexDirection: "row", alignItems: "center", gap: 4,
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.full, paddingHorizontal: 12,
        paddingVertical: 8, minHeight: 40,
    },
    smallBtnText: {
        fontSize: 12, fontWeight: "800", color: colors.text,
    },
    chipsRow: {
        flexDirection: "row", flexWrap: "wrap", gap: 8,
        paddingVertical: 8,
    },
    chip: {
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.full, paddingHorizontal: 12,
        paddingVertical: 8, minHeight: 40, justifyContent: "center",
    },
    chipActive: {
        backgroundColor: colors.primary,
        borderColor: colors.primary,
    },
    chipText: { fontSize: 13, fontWeight: "800", color: colors.text },
    chipTextActive: { color: colors.primaryFg },
});
