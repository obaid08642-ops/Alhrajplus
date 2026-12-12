// Trust bits (competitor-gap batch 4, slice B): mobile mirror of
// web components/listings/TrustBits.js — defect disclosure field,
// optional masked identifier, pre-publish risk preview, detail
// disclosure/identifier/percentile blocks, safety tips and the
// safe-meeting viewing proposal modal. Declared is always labelled
// declared/unverified; unknown codes render nothing invented.
import { useEffect, useRef, useState } from "react";
import {
    View, Text, TextInput, TouchableOpacity, StyleSheet, Modal,
    ScrollView, Platform, ActivityIndicator,
} from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";
import {
    ShieldCheck, ShieldAlert, TriangleAlert, CalendarClock, X,
} from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import {
    DEFECT_LABELS, RISK_LEVEL_LABELS, RISK_REASON_LABELS,
    SAFETY_TIP_LABELS, defectCodesFor, labelOf, percentileScopeKey,
} from "../trust";

export function DisclosureFieldMobile({ category, declaration, onChange, error }) {
    const { t } = useI18n();
    const status = declaration?.status || "";
    const items = Array.isArray(declaration?.items)
        ? declaration.items : [];
    const toggle = (code) => {
        const has = items.some((i) => i.code === code);
        onChange({
            status: "has_defects",
            items: has ? items.filter((i) => i.code !== code)
                : [...items, { code, note: "" }],
        });
    };
    const radio = (value, label, testID) => (
        <TouchableOpacity testID={testID}
            accessibilityState={{ selected: status === value }}
            onPress={() => onChange(value === "none_declared"
                ? { status: value, items: [] }
                : { status: value, items })}
            style={[s.radio, status === value && s.radioActive]}>
            <Text style={[s.radioText,
                status === value && s.radioTextActive]}>{label}</Text>
        </TouchableOpacity>
    );
    return (
        <View testID="disclosure-field" style={s.card}>
            <View style={s.titleRow}>
                <ShieldCheck size={16} color={colors.primary} />
                <Text style={s.title}>{t("الإفصاح عن العيوب")}</Text>
            </View>
            <Text style={s.hint}>
                {t("إجابتك تظهر للمشترين كما كتبتها — إفصاح البائع، غير موثّق من المنصة. الصدق هنا يبني ثقة ويقلل النزاعات.")}
            </Text>
            <View style={s.radioRow}>
                {radio("none_declared", t("لا عيوب مُعلنة"), "disclosure-none")}
                {radio("has_defects", t("يوجد عيوب مُعلنة"), "disclosure-has")}
            </View>
            {status === "has_defects" && (
                <View>
                    <View style={s.chipRow}>
                        {defectCodesFor(category).map((code) => {
                            const active = items.some((i) => i.code === code);
                            return (
                                <TouchableOpacity key={code}
                                    testID={`defect-${code}`}
                                    accessibilityState={{ selected: active }}
                                    onPress={() => toggle(code)}
                                    style={[s.chip, active && s.chipActive]}>
                                    <Text style={[s.chipText,
                                        active && s.chipTextActive]}>
                                        {t(DEFECT_LABELS[code])}
                                    </Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                    {items.map((item) => (
                        <View key={item.code} style={{ marginTop: 8 }}>
                            <Text style={s.hint}>
                                {t(DEFECT_LABELS[item.code])}
                                {item.code === "other" ? " *" : ""}
                            </Text>
                            <TextInput testID={`defect-note-${item.code}`}
                                value={item.note || ""} maxLength={300}
                                onChangeText={(note) => onChange({
                                    status: "has_defects",
                                    items: items.map((i) => (
                                        i.code === item.code
                                            ? { ...i, note } : i)),
                                })}
                                placeholder={t("تفصيل قصير (اختياري) — سيظهر للمشترين")}
                                placeholderTextColor={colors.textMuted}
                                style={s.input} />
                        </View>
                    ))}
                </View>
            )}
            {!!error && (
                <Text testID="disclosure-error" style={s.error}>{error}</Text>
            )}
        </View>
    );
}

export function IdentifierFieldMobile({ kind, value, onChange, existingMasked, onClearExisting }) {
    const { t } = useI18n();
    if (!kind) return null;
    return (
        <View testID={`identifier-field-${kind}`} style={s.card}>
            <Text style={s.title}>
                {kind === "imei"
                    ? t("رقم IMEI (مُدخل من البائع) — اختياري")
                    : t("رقم الهيكل/الشاسيه (مُدخل من البائع) — اختياري")}
            </Text>
            <TextInput testID={`identifier-input-${kind}`}
                value={value || ""} onChangeText={onChange}
                keyboardType={kind === "imei" ? "numeric" : "default"}
                autoCapitalize="characters"
                maxLength={kind === "imei" ? 20 : 17}
                placeholder={kind === "imei" ? "15" : "17"}
                placeholderTextColor={colors.textMuted}
                style={[s.input, { textAlign: "left", marginTop: 8 }]} />
            {!!existingMasked && !value && (
                <View style={{ marginTop: 6 }}>
                    <Text style={s.hint}>
                        {t("المُعلن حاليًا")}: {existingMasked}
                        {" — "}{t("اتركه فارغًا للإبقاء عليه، أو اكتب رقمًا جديدًا لاستبداله.")}
                    </Text>
                    <TouchableOpacity testID="identifier-clear"
                        onPress={onClearExisting}>
                        <Text style={[s.hint, { color: "#DC2626", fontWeight: "800" }]}>
                            {t("حذف الرقم المُعلن")}
                        </Text>
                    </TouchableOpacity>
                </View>
            )}
            <Text style={[s.hint, { marginTop: 6 }]}>
                {t("يُحفظ مقنّعًا فقط (لا يُخزَّن الرقم الكامل) ويظهر للمشترين مقنّعًا مع وسم «غير موثّق من المنصة». يساعد على كشف إعادة استخدام الرقم في إعلانات أخرى.")}
            </Text>
        </View>
    );
}

export function RiskPreviewMobile({ draft, countryCode }) {
    const { t } = useI18n();
    const [result, setResult] = useState(null);
    const seqRef = useRef(0);
    const draftKey = JSON.stringify(draft || {});
    const ready = Boolean(draft?.category);
    useEffect(() => {
        if (!ready) { setResult(null); return undefined; }
        const seq = ++seqRef.current;
        const tid = setTimeout(() => {
            let body;
            try { body = JSON.parse(draftKey); } catch (_) { return; }
            api.post("/listings/risk-preview",
                { ...body, country_code: countryCode || undefined })
                .then(({ data }) => {
                    if (seqRef.current === seq) setResult(data || null);
                })
                .catch(() => {
                    if (seqRef.current === seq) setResult(null);
                });
        }, 700);
        return () => clearTimeout(tid);
    }, [draftKey, countryCode, ready]);
    if (!result) return null;
    const levelKey = labelOf(RISK_LEVEL_LABELS, result.level);
    const reasons = (Array.isArray(result.reasons) ? result.reasons : [])
        .map((r) => labelOf(RISK_REASON_LABELS, r?.code)).filter(Boolean);
    return (
        <View testID="risk-preview-panel"
            style={[s.card, result.level === "high" && s.cardWarn]}>
            <View style={s.titleRow}>
                <ShieldAlert size={16} color={colors.primary} />
                <Text style={s.title}>{t("فحص الثقة قبل النشر")}</Text>
                {!!levelKey && (
                    <Text testID="risk-level" style={s.hint}>{t(levelKey)}</Text>
                )}
            </View>
            {reasons.length > 0 ? reasons.map((key) => (
                <View key={key} style={s.tipRow}>
                    <TriangleAlert size={13} color="#B45309" />
                    <Text style={[s.tipText, { flex: 1 }]}>{t(key)}</Text>
                </View>
            )) : (
                <Text style={s.hint}>
                    {t("لا ملاحظات ثقة على إعلانك حتى الآن.")}
                </Text>
            )}
            {!!result.routes_to_review && (
                <Text testID="risk-review-note"
                    style={[s.hint, { color: "#B45309", fontWeight: "800" }]}>
                    {t("قد يحتاج إعلانك مراجعة يدوية قبل النشر — عدّل النقاط أعلاه لتسريع النشر. المراجعة ليست رفضًا.")}
                </Text>
            )}
        </View>
    );
}

export function DisclosureBlockMobile({ disclosure }) {
    const { t } = useI18n();
    if (!disclosure || disclosure.status === "not_required") return null;
    const items = Array.isArray(disclosure.items) ? disclosure.items : [];
    return (
        <View testID="disclosure-block" style={s.detailCard}>
            <View style={s.titleRow}>
                <ShieldCheck size={17} color={colors.primary} />
                <Text style={s.detailTitle}>{t("الإفصاح عن العيوب")}</Text>
            </View>
            <Text style={s.hint}>
                {t("إفصاح البائع — غير موثّق من المنصة")}
            </Text>
            {disclosure.status === "not_declared" && (
                <Text testID="disclosure-not-declared"
                    style={[s.body, { color: "#B45309", fontWeight: "800" }]}>
                    {t("لم يُفصح البائع عن العيوب — اسأله عن حالة السلعة قبل الشراء.")}
                </Text>
            )}
            {disclosure.status === "none_declared" && (
                <Text testID="disclosure-none-declared" style={s.body}>
                    {t("صرّح البائع أنه لا توجد عيوب مُعلنة.")}
                </Text>
            )}
            {disclosure.status === "has_defects" && items.map((item) => {
                const key = labelOf(DEFECT_LABELS, item.code);
                return (
                    <View key={item.code} style={{ marginTop: 6 }}>
                        <View style={[s.chip, s.chipActive, { alignSelf: "flex-start" }]}>
                            <Text style={[s.chipText, s.chipTextActive]}>
                                {key ? t(key) : item.code}
                            </Text>
                        </View>
                        {!!item.note && <Text style={s.body}>{item.note}</Text>}
                    </View>
                );
            })}
        </View>
    );
}

export function IdentifiersBlockMobile({ identifiers }) {
    const { t } = useI18n();
    const rows = ["imei", "vin"]
        .filter((kind) => identifiers?.[kind]?.masked)
        .map((kind) => ({ kind, ...identifiers[kind] }));
    if (!rows.length) return null;
    return (
        <View testID="identifiers-block" style={s.detailCard}>
            <Text style={s.detailTitle}>{t("أرقام مُعلنة من البائع")}</Text>
            {rows.map((row) => (
                <Text key={row.kind} style={[s.body, { marginTop: 4 }]}>
                    {row.kind === "imei"
                        ? t("رقم IMEI (مُدخل من البائع)")
                        : t("رقم الهيكل/الشاسيه (مُدخل من البائع)")}
                    {"  "}{row.masked}
                    {"  · "}{t("غير موثّق من المنصة")}
                </Text>
            ))}
            <Text style={[s.hint, { marginTop: 4 }]}>
                {t("قارن الرقم الكامل على السلعة وأوراقها عند المعاينة قبل أي دفع.")}
            </Text>
        </View>
    );
}

export function PricePercentileBadgeMobile({ block, onPress }) {
    const { t } = useI18n();
    if (!block || typeof block.cheaper_than_pct !== "number"
        || !block.samples) return null;
    const pct = Math.round(block.cheaper_than_pct);
    const computed = block.computed_at
        ? new Date(block.computed_at) : null;
    const dateText = computed && Number.isFinite(computed.getTime())
        ? computed.toLocaleDateString() : "";
    const inner = (
        <View>
            <Text style={[s.body, { fontWeight: "900" }]}>
                {t("أقل من {pct}٪ من مشابهات {scope}")
                    .replace("{pct}", String(pct))
                    .replace("{scope}", t(percentileScopeKey(block.scope)))}
            </Text>
            <Text style={s.hint}>
                {t("بناءً على {samples} إعلانًا مشابهًا")
                    .replace("{samples}", String(block.samples))}
                {dateText ? ` · ${t("حُسب في")} ${dateText}` : ""}
            </Text>
            {!!block.warning && (
                <View style={s.tipRow}>
                    <TriangleAlert size={14} color="#B45309" />
                    <Text testID="price-percentile-warning"
                        style={[s.tipText, { flex: 1, color: "#B45309", fontWeight: "800" }]}>
                        {t("سعر أقل بكثير من السوق — تحقق جيدًا قبل أي تحويل")}
                    </Text>
                </View>
            )}
        </View>
    );
    const style = [s.detailCard, block.warning && s.cardWarn];
    return block.warning && onPress ? (
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("السعر مقارنة بالسوق")} testID="price-percentile-badge"
            onPress={onPress} style={style}>{inner}</TouchableOpacity>
    ) : (
        <View testID="price-percentile-badge" style={style}>{inner}</View>
    );
}

export function SafetyTipsMobile({ tips }) {
    const { t } = useI18n();
    const rows = (Array.isArray(tips) ? tips : [])
        .map((tip) => labelOf(SAFETY_TIP_LABELS, tip?.code || tip))
        .filter(Boolean);
    const shown = rows.length ? rows : Object.values(SAFETY_TIP_LABELS);
    return (
        <View testID="safety-tips">
            {shown.map((key) => (
                <View key={key} style={s.tipRow}>
                    <ShieldCheck size={13} color={colors.primary} />
                    <Text style={[s.tipText, { flex: 1 }]}>{t(key)}</Text>
                </View>
            ))}
        </View>
    );
}

export function ViewingProposeModal({ visible, listing, countryCode, conversationId, onClose, onDone }) {
    const { t } = useI18n();
    const [when, setWhen] = useState(
        () => new Date(Date.now() + 2 * 60 * 60 * 1000));
    const [pickerMode, setPickerMode] = useState(null);
    const [place, setPlace] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const [tips, setTips] = useState(null);
    useEffect(() => {
        if (!visible) return;
        api.get("/viewings/safety-tips",
            { params: { country_code: countryCode || undefined } })
            .then(({ data }) => setTips(data?.tips || null))
            .catch(() => setTips(null));
    }, [visible, countryCode]);
    const submit = async () => {
        setErr("");
        if (when.getTime() < Date.now() + 30 * 60 * 1000) {
            setErr(t("اختر موعدًا بعد 30 دقيقة على الأقل من الآن"));
            return;
        }
        if (place.trim().length < 3) {
            setErr(t("اكتب اسم مكان عام للمقابلة"));
            return;
        }
        setBusy(true);
        try {
            await api.post("/viewings", {
                listing_id: listing.id,
                proposed_at: when.toISOString(),
                place_name: place.trim(),
                note: note.trim() || undefined,
                conversation_id: conversationId || undefined,
                country_code: countryCode || undefined,
            });
            onDone?.();
            onClose?.();
        } catch (e) {
            setErr(formatApiError(e) || t("تعذر إرسال اقتراح المعاينة"));
        } finally { setBusy(false); }
    };
    return (
        <Modal visible={visible} transparent animationType="slide"
            onRequestClose={onClose}>
            <View style={s.modalBg}>
                <ScrollView style={s.modalSheet}
                    contentContainerStyle={{ padding: 18, gap: 10 }}>
                    <View style={[s.titleRow, { justifyContent: "space-between" }]}>
                        <View style={s.titleRow}>
                            <CalendarClock size={18} color={colors.primary} />
                            <Text style={s.detailTitle}>
                                {t("موعد معاينة آمن")}
                            </Text>
                        </View>
                        <TouchableOpacity onPress={onClose}
                            accessibilityLabel={t("إغلاق")} testID="viewing-close">
                            <X size={20} color={colors.textMuted} />
                        </TouchableOpacity>
                    </View>
                    <Text style={s.hint}>
                        {t("اقترح موعدًا ومكانًا عامًا لمعاينة السلعة. لا دفع ولا تحويل عبر المنصة — المعاينة أولًا.")}
                    </Text>
                    <Text style={s.label}>{t("موعد المعاينة")}</Text>
                    <View style={{ flexDirection: "row", gap: 8 }}>
                        <TouchableOpacity testID="viewing-date"
                            style={[s.input, { flex: 1 }]}
                            onPress={() => setPickerMode("date")}>
                            <Text style={s.body}>
                                {when.toLocaleDateString()}
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity testID="viewing-time"
                            style={[s.input, { flex: 1 }]}
                            onPress={() => setPickerMode("time")}>
                            <Text style={s.body}>
                                {when.toLocaleTimeString([], {
                                    hour: "2-digit", minute: "2-digit",
                                })}
                            </Text>
                        </TouchableOpacity>
                    </View>
                    {!!pickerMode && (
                        <DateTimePicker value={when} mode={pickerMode}
                            display={Platform.OS === "ios"
                                ? "spinner" : "default"}
                            minimumDate={new Date()}
                            onChange={(_e, selected) => {
                                setPickerMode(null);
                                if (selected) setWhen(selected);
                            }} />
                    )}
                    <Text style={s.label}>{t("مكان عام للمقابلة")}</Text>
                    <TextInput testID="viewing-place" value={place}
                        maxLength={120} onChangeText={setPlace}
                        placeholder={t("اسم مكان عام فقط — لا تكتب عنوان منزلك")}
                        placeholderTextColor={colors.textMuted}
                        style={s.input} />
                    <Text style={s.label}>{t("ملاحظة (اختياري)")}</Text>
                    <TextInput testID="viewing-note" value={note}
                        maxLength={500} onChangeText={setNote}
                        style={s.input} />
                    <SafetyTipsMobile tips={tips} />
                    {!!err && (
                        <Text testID="viewing-error" style={s.error}>
                            {err}
                        </Text>
                    )}
                    <TouchableOpacity testID="viewing-submit"
                        disabled={busy} onPress={submit}
                        style={[s.submitBtn, busy && { opacity: 0.5 }]}>
                        {busy
                            ? <ActivityIndicator color={colors.primaryFg} />
                            : <Text style={s.submitText}>
                                {t("اقترح موعد معاينة")}
                            </Text>}
                    </TouchableOpacity>
                </ScrollView>
            </View>
        </Modal>
    );
}

const s = StyleSheet.create({
    card: {
        backgroundColor: colors.surface, borderWidth: 1,
        borderColor: colors.border || "#DCE6EF",
        borderRadius: radius.lg, padding: 12, marginTop: 12, gap: 8,
    },
    detailCard: {
        backgroundColor: colors.surface, borderWidth: 1,
        borderColor: colors.border || "#DCE6EF",
        borderRadius: radius.lg, padding: 14, marginTop: 12, gap: 4,
    },
    cardWarn: {
        borderColor: "rgba(245,158,11,0.6)",
        backgroundColor: "rgba(245,158,11,0.08)",
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    title: { fontSize: 14, fontWeight: "900", color: colors.text },
    detailTitle: { fontSize: 16, fontWeight: "900", color: colors.text },
    label: { fontSize: 12, fontWeight: "800", color: colors.text },
    hint: { fontSize: 11, color: colors.textMuted, lineHeight: 16 },
    body: { fontSize: 13, color: colors.text, lineHeight: 19 },
    error: { fontSize: 12, fontWeight: "800", color: "#DC2626" },
    radioRow: { flexDirection: "row", gap: 8 },
    radio: {
        flex: 1, paddingVertical: 10, borderRadius: radius.md,
        borderWidth: 1, borderColor: colors.border || "#DCE6EF",
        backgroundColor: colors.surfaceElevated, alignItems: "center",
    },
    radioActive: {
        backgroundColor: colors.primary, borderColor: colors.primary,
    },
    radioText: { fontSize: 13, fontWeight: "800", color: colors.text },
    radioTextActive: { color: colors.primaryFg },
    chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    chip: {
        paddingHorizontal: 10, paddingVertical: 6,
        borderRadius: radius.full, borderWidth: 1,
        borderColor: colors.border || "#DCE6EF",
        backgroundColor: colors.surfaceElevated,
    },
    chipActive: {
        backgroundColor: "rgba(245,158,11,0.15)",
        borderColor: "rgba(245,158,11,0.55)",
    },
    chipText: { fontSize: 12, fontWeight: "800", color: colors.text },
    chipTextActive: { color: "#B45309" },
    input: {
        backgroundColor: colors.surfaceElevated, borderWidth: 1,
        borderColor: colors.border || "#DCE6EF",
        borderRadius: radius.md, paddingHorizontal: 12,
        paddingVertical: 10, fontSize: 14, color: colors.text,
    },
    tipRow: {
        flexDirection: "row", alignItems: "flex-start", gap: 6,
        marginTop: 4,
    },
    tipText: { fontSize: 11, color: colors.text, lineHeight: 16 },
    modalBg: {
        flex: 1, backgroundColor: "rgba(0,0,0,0.5)",
        justifyContent: "flex-end",
    },
    modalSheet: {
        backgroundColor: colors.surface,
        borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl,
        maxHeight: "92%",
    },
    submitBtn: {
        backgroundColor: colors.primary, borderRadius: radius.lg,
        paddingVertical: 14, alignItems: "center",
    },
    submitText: {
        color: colors.primaryFg, fontSize: 15, fontWeight: "900",
    },
});
