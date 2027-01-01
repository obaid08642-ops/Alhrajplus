// Trust-sweep bits (final sweep B): mobile mirror of web
// components/listings/TrustSweepBits.js — fresh possession badge
// (honest basis), public minimum-offer floor, seller verification
// levels, owner possession challenge + offer-to-interested, and
// the post-form minimum-offer field. No payments anywhere.
import { useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, TextInput, TouchableOpacity, Pressable, StyleSheet, Modal,
    ScrollView, ActivityIndicator, Image,
} from "react-native";
import {
    BadgeCheck, Camera, Tag, ShieldCheck, X,
} from "lucide-react-native";
import api, { formatApiError } from "../api";
import { isOcrProviderUnavailable } from "../privacyAck";
import { colors, radius } from "../theme";
import { tr, useI18n } from "../I18nContext";
import { toLatinDigits } from "../latinDigits";
// --- watch-0512 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(typeof v === "string" ? toLatinDigits(v) : v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const pctOf = (v) => Math.round(clampOf(v, 0, 100));
const moneyOf = (v) => { const n = Number(toLatinDigits(String(v ?? "")).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1000000000000) : null; };
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const encId = (v) => encodeURIComponent(idOf(v));
const langOf = (v) => (["ar","en","fr","tr","hi","ur","bn","auto"].includes(v) ? v : "ar"); // language whitelist
const dateTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};
const dateTimeTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
};
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(row[key]);
    if (!k || seen.has(k)) continue; seen.add(k);
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const stringsOf = (v, cap = 128) => { // deduped capped string list
  const seen = new Set(); const out = [];
  for (const x of arrOf(v)) { const s = textOf(x, cap).trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); } if (out.length >= 100) break; }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" ? r : textOf(s, 500); } catch { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const knownLabelOf = (map, key, fallback = "") => // whitelist: unknown never rendered raw
  (Object.prototype.hasOwnProperty.call(recOf(map), key) ? textOf(map[key], 200) : fallback);
const paletteOf = (p) => ({ bg: colors.surface, background: colors.surface, surface: colors.surface,
  surfaceCard: colors.surface, surfaceElevated: colors.surfaceSunken, border: colors.border,
  text: colors.brandBlack, textMuted: colors.textMuted, primary: colors.success, primaryHover: colors.success,
  primaryFg: colors.surface, accent: colors.warning, secondary: colors.brandBlack, danger: colors.danger,
  success: colors.success, ...recOf(p) });
const insetsOf = (v) => { const r = recOf(v); return {
  top: clampOf(r.top, 0, 200), bottom: clampOf(r.bottom, 0, 200),
  left: clampOf(r.left, 0, 200), right: clampOf(r.right, 0, 200) }; };
const safeParse = (v, fallback) => { // corrupt storage: fallback, never throw
  try { const r = JSON.parse(textOf(v, 2000000) || "null"); return r ?? fallback; }
  catch { return fallback; }
};
const detailOf = (e) => textOf(recOf(recOf(recOf(e).response).data).detail, 500); // safe error, no raw e.response
const detailRecOf = (e) => recOf(recOf(recOf(recOf(e).response).data).detail);
const statusOf = (e) => countOf(recOf(recOf(e).response).status);
const urlOf = (v) => { // scheme whitelist: unknown never opened raw
  const u = textOf(v, 2048).trim();
  return /^(https?:\/\/|tel:|mailto:)/i.test(u) ? u : "";
};
const safeOpen = (linking, v) => {
  const u = urlOf(v); if (!u) return Promise.resolve(false);
  try { return Promise.resolve(linking?.openURL?.(u)).then(() => true).catch(() => false); }
  catch { return Promise.resolve(false); }
};
// double-tap guard: same action key inside the window is dropped
const lastTapAt = new Map();
const tapGuard = (key, ms = 600) => {
  const now = Date.now();
  if (now - (lastTapAt.get(key) || 0) < ms) return false;
  lastTapAt.set(key, now); return true;
};
let lastNavAt = 0; let lastNavKey = "";
const goNav = (navigation, route, params) => { // route whitelist + double-tap nav guard
  if (!NAV_ROUTES.includes(route)) return;
  const now = Date.now(); const k = route + JSON.stringify(recOf(params));
  if (k === lastNavKey && now - lastNavAt < 600) return;
  lastNavKey = k; lastNavAt = now;
  try { navigation?.navigate?.(route, params); } catch {}
};

const NAV_ROUTES = [];
const safeColors = { bg: colors.surface, background: colors.surface, surface: colors.surface,
  surfaceCard: colors.surface, surfaceElevated: colors.surfaceSunken, border: colors.border,
  text: colors.brandBlack, textMuted: colors.textMuted, primary: colors.success, primaryDeep: colors.success,
  primaryHover: colors.success, primaryFg: colors.surface, accent: colors.warning,
  secondary: colors.brandBlack, danger: colors.danger, success: colors.success,
  ...recOf(colors) };
const safeRadius = { sm: 6, md: 10, lg: 14, xl: 20, full: 999, ...recOf(radius) };

import {
    VERIFICATION_LEVEL_LABELS, VERIFICATION_STATUS_LABELS,
    labelOf, possessionFresh,
} from "../trustSweep";
import { useThemeMode } from "../ThemeContext";

export function PossessionBadgeMobile({ listing }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = tOf(recOf(useI18n()).t);
    if (!possessionFresh(recOf(listing))) return null;
    return (
        <View style={s.badge}>
            <BadgeCheck size={16} color={palette.primaryFg} />
            <Text style={s.badgeText}>{t("صورة حيازة حديثة")}</Text>
        </View>
    );
}

export function TrustDetailBlocksMobile({ listing }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = tOf(recOf(useI18n()).t);
    const listingRec = recOf(listing);
    if (!listing) return null;
    const possession = possessionFresh(listingRec)
        ? recOf(listingRec.possession) : null;
    const possessionPhoto = possession ? urlOf(possession.photo_url) : "";
    const minOffer = listingRec.min_offer ? recOf(listingRec.min_offer) : null;
    const verification = listingRec.seller_verification
        ? recOf(listingRec.seller_verification) : null;
    if (!possession && !minOffer && !verification) return null;
    return (
        <View>
            {possession && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <Camera size={18} color={palette.primary} />
                        <Text style={s.title}>
                            {t("صورة حيازة حديثة بتحدي رمز")}</Text>
                    </View>
                    {!!possessionPhoto && <Image source={{ uri: possessionPhoto }}
                        style={s.photo} resizeMode="cover" />}
                    <Text style={s.body}>
                        {t("صوّر البائع السلعة بجانب رمز لمرة واحدة بتاريخ")}
                        {" "}{dateTimeTextOf(possession.completed_at)}
                        {" — "}{t("الشارة تنتهي")}
                        {" "}{dateTimeTextOf(possession.badge_expires_at)}
                        {". "}{t("المنصة تحققت من الرمز وملكية الرفع، ولم تقرأ الرمز داخل الصورة آليًا — عاين الصورة بنفسك.")}
                    </Text>
                </View>
            )}
            {minOffer && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <Tag size={18} color={palette.primary} />
                        <Text style={s.title}>
                            {t("الحد الأدنى للعروض")}</Text>
                    </View>
                    <Text style={s.body}>
                        {t("العروض الأقل من")}
                        {" "}{(moneyOf(minOffer.amount) ?? 0).toLocaleString()}
                        {" "}{textOf(minOffer.currency_code, 8)}
                        {" "}{t("تُرفض تلقائيًا دون إزعاج البائع.")}
                    </Text>
                </View>
            )}
            {verification && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <ShieldCheck size={18} color={palette.primary} />
                        <Text style={s.title}>
                            {t("مستويات توثيق البائع")}</Text>
                    </View>
                    {rowsOf(verification.levels, "key").map((level) => (
                        <Text key={textOf(level.key, 64)} style={s.body}>
                            {t(labelOf(VERIFICATION_LEVEL_LABELS,
                                level.key) || t("مستوى توثيق"))}
                            {": "}
                            {t(labelOf(VERIFICATION_STATUS_LABELS,
                                level.status) || t("حالة التوثيق"))}
                            {level.key === "licence"
                                && level.number_masked
                                ? ` ${textOf(level.number_masked, 32)}` : ""}
                        </Text>
                    ))}
                </View>
            )}
        </View>
    );
}

function ActionModal({ visible, title, onClose, children, onSubmit,
                       submitLabel, busy }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const close = fnOf(onClose);
    const submit = typeof onSubmit === "function"
        ? () => { if (!busy && tapGuard("trust-modal-submit")) onSubmit(); }
        : null; // double-tap guard
    return (
        <Modal visible={visible === true} transparent animationType="slide"
            onRequestClose={close}>
            <View style={s.overlay}>
                <Pressable accessibilityRole="button" accessibilityLabel={tr("إغلاق")} onPress={close} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                <View style={s.sheet}>
                    <View style={s.titleRow}>
                        <Text style={[s.title, { flex: 1 }]}>{textOf(title, 200)}</Text>
                        <TouchableOpacity onPress={close}
                            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
                            accessibilityLabel={tr("إغلاق")} accessibilityRole="button">
                            <X size={22} color={palette.text} />
                        </TouchableOpacity>
                    </View>
                    <ScrollView>{children}</ScrollView>
                    {submit && (
                        <TouchableOpacity style={s.primaryBtn}
                            disabled={busy === true} onPress={submit} accessibilityRole="button">
                            {busy
                                ? <ActivityIndicator
                                    color={palette.primaryFg} />
                                : <Text style={s.primaryBtnText}>
                                    {textOf(submitLabel, 200)}</Text>}
                        </TouchableOpacity>
                    )}
                </View>
            </View>
        </Modal>
    );
}

export function PossessionActionMobile({ listing }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = tOf(recOf(useI18n()).t);
    const [open, setOpen] = useState(false);
    const [challenge, setChallenge] = useState(null);
    const [photoUrl, setPhotoUrl] = useState("");
    const [busy, setBusy] = useState(false);
    const listingRec = recOf(listing);
    const listingId = idOf(listingRec.id); // missing-id: no action
    if (listingRec.status !== "active" || !listingId) return null;

    const start = async () => {
        if (busy || !tapGuard("trust-possession-start")) return; // double-tap guard
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${encId(listingId)}/possession-challenge`, {});
            setChallenge(recOf(data));
        } catch (e) {
            showFeedback(formatApiError(detailOf(e))
                || t("تعذر بدء التحدي"));
        } finally { setBusy(false); }
    };
    const complete = async () => {
        if (busy || !tapGuard("trust-possession-complete")) return; // double-tap guard
        if (!urlOf(photoUrl)) {
            showFeedback(t("رابط الصورة غير صالح")); return;
        }
        setBusy(true);
        try {
            await api.post(
                `/listings/${encId(listingId)}/possession-challenge/complete`,
                { code: textOf(recOf(challenge).code, 64), photo_url: urlOf(photoUrl) });
            showFeedback(t("ظهرت شارة الحيازة الحديثة على إعلانك"));
            setOpen(false);
        } catch (e) {
            // Honest server 501 when OCR is required but no
            // provider is wired: no badge was granted.
            showFeedback(isOcrProviderUnavailable(e)
                ? t("التحقق الآلي من رمز الصورة (OCR) غير مفعّل حاليًا — لم تُمنح الشارة. حاول لاحقًا أو تواصل مع الدعم.")
                : formatApiError(detailOf(e))
                || t("تعذر إكمال التحدي"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <TouchableOpacity style={s.smallBtn}
                onPress={() => setOpen(true)} accessibilityRole="button">
                <Camera size={16} color={palette.primary} />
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
                        <Text style={s.code} accessibilityLiveRegion="polite">{textOf(recOf(challenge).code, 64)}</Text>
                        <Text style={s.label}>{t("رابط الصورة")}</Text>
                        <TextInput placeholderTextColor={palette.textMuted} value={photoUrl}
                            onChangeText={(v) => setPhotoUrl(textOf(v, 2000))}
                            placeholder="https://…" accessibilityLabel={t("رابط الصورة")}
                            autoCapitalize="none" style={s.input} maxLength={2000} />
                    </View>
                )}
            </ActionModal>
        </>
    );
}

export function OfferToInterestedActionMobile({ listing }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = tOf(recOf(useI18n()).t);
    const [open, setOpen] = useState(false);
    const [percent, setPercent] = useState("10");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const listingRec = recOf(listing);
    const listingId = idOf(listingRec.id); // missing-id: no action
    if (listingRec.status !== "active" || !listingId
        || (listingRec.listing_mode || "standard") !== "standard"
        || moneyOf(listingRec.price) == null) return null;
    const submit = async () => {
        if (busy || !tapGuard("trust-offer-submit")) return; // double-tap guard
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${encId(listingId)}/offer-to-interested`, {
                    discount_percent: Math.round(clampOf(percent, 1, 90)),
                    message: textOf(message, 500),
                });
            showFeedback(
                `${t("أُرسل العرض إلى المهتمين")}: ${countOf(recOf(data).sent)}`);
            setOpen(false);
        } catch (e) {
            showFeedback(formatApiError(detailOf(e))
                || t("تعذر إرسال العرض"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <TouchableOpacity style={s.smallBtn}
                onPress={() => setOpen(true)} accessibilityRole="button">
                <Tag size={16} color={palette.primary} />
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
                <TextInput keyboardType="numeric" value={percent} accessibilityLabel={t("نسبة الخصم ٪")}
                    onChangeText={(v) => setPercent(textOf(v, 2000))} style={s.input} maxLength={2000} />
                <Text style={s.label}>
                    {t("رسالة للمهتمين (اختياري — دون بيانات تواصل)")}</Text>
                <TextInput value={message} maxLength={500} accessibilityLabel={t("رسالة للمهتمين (اختياري — دون بيانات تواصل)")}
                    onChangeText={(v) => setMessage(textOf(v, 2000))} style={s.input} />
            </ActionModal>
        </>
    );
}

export function MinOfferFieldMobile({ form, setForm }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = tOf(recOf(useI18n()).t);
    const formRec = recOf(form);
    const updateForm = fnOf(setForm);
    if (formRec.listing_mode && formRec.listing_mode !== "standard") {
        return null;
    }
    const visibility = ["public", "hidden"].includes(formRec.min_offer_visibility)
        ? formRec.min_offer_visibility : "public"; // visibility whitelist
    const chip = (value, label) => (
        <TouchableOpacity key={value}
            accessibilityState={{ selected: visibility === value }}
            onPress={() => { if (["public", "hidden"].includes(value)) updateForm((f) => ({
                ...recOf(f), min_offer_visibility: value })); }}
            style={[s.chip, visibility === value && s.chipActive]} accessibilityRole="button">
            <Text style={[s.chipText,
                visibility === value && s.chipTextActive]}>{textOf(label, 200)}</Text>
        </TouchableOpacity>
    );
    return (
        <View style={s.card}>
            <Text style={s.title}>
                {t("الحد الأدنى للعروض (اختياري)")}</Text>
            <TextInput placeholderTextColor={palette.textMuted} keyboardType="numeric"
                value={formRec.min_offer_amount != null
                    ? textOf(formRec.min_offer_amount, 20) : ""}
                placeholder={t("العروض الأقل تُرفض تلقائيًا")} accessibilityLabel={t("الحد الأدنى للعروض (اختياري)")}
                onChangeText={(v) => updateForm((f) => ({ ...recOf(f), min_offer_amount: textOf(v, 20) }))} style={s.input} maxLength={2000} />
            <Text style={s.label}>{t("ظهور الحد الأدنى")}</Text>
            <View style={s.chipsRow}>
                {chip("public", t("ظاهر للمشترين"))}
                {chip("hidden",
                    t("مخفي — يُرفض العرض دون كشف المبلغ"))}
            </View>
        </View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    badge: {
        flexDirection: "row", alignItems: "center", gap: 4,
        backgroundColor: palette.primary, borderRadius: safeRadius.full,
        paddingHorizontal: 8, paddingVertical: 3,
    },
    badgeText: {
        color: palette.primaryFg, fontSize: 12, fontWeight: "700",
    },
    card: {
        backgroundColor: palette.surface, borderWidth: 1,
        borderColor: palette.border, borderRadius: safeRadius.lg,
        padding: 14, marginTop: 12,
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    title: { fontSize: 16, fontWeight: "700", color: palette.text },
    body: { fontSize: 14, color: palette.textMuted, marginTop: 4 },
    label: {
        fontSize: 14, fontWeight: "700", color: palette.text,
        marginTop: 10, marginBottom: 4,
    },
    input: {
        backgroundColor: palette.surfaceElevated, borderWidth: 1,
        borderColor: palette.border, borderRadius: safeRadius.md,
        paddingHorizontal: 12, paddingVertical: 10,
        color: palette.text, marginTop: 6,
    },
    photo: {
        width: "100%", height: 200, borderRadius: safeRadius.md,
        marginTop: 8,
    },
    code: {
        fontSize: 32, fontWeight: "900", color: palette.text,
        textAlign: "center", letterSpacing: 6, marginVertical: 12,
    },
    overlay: {
        flex: 1, backgroundColor: palette.mediaOverlay,
        justifyContent: "flex-end",
    },
    sheet: {
        backgroundColor: palette.surface, borderTopLeftRadius: 20,
        borderTopRightRadius: 20, padding: 16, maxHeight: "88%",
    },
    primaryBtn: {
        backgroundColor: palette.primary, borderRadius: safeRadius.md,
        paddingVertical: 13, alignItems: "center", marginTop: 12,
        minHeight: 48,
    },
    primaryBtnText: {
        color: palette.primaryFg, fontSize: 16, fontWeight: "700",
    },
    smallBtn: {
        flexDirection: "row", alignItems: "center", gap: 4,
        borderWidth: 1, borderColor: palette.border,
        borderRadius: safeRadius.full, paddingHorizontal: 12,
        paddingVertical: 8, minHeight: 48,
    },
    smallBtnText: {
        fontSize: 12, fontWeight: "700", color: palette.text,
    },
    chipsRow: {
        flexDirection: "row", flexWrap: "wrap", gap: 8,
        paddingVertical: 8,
    },
    chip: {
        borderWidth: 1, borderColor: palette.border,
        borderRadius: safeRadius.full, paddingHorizontal: 12,
        paddingVertical: 8, minHeight: 48, justifyContent: "center",
    },
    chipActive: {
        backgroundColor: palette.primary,
        borderColor: palette.primary,
    },
    chipText: { fontSize: 14, fontWeight: "700", color: palette.text },
    chipTextActive: { color: palette.primaryFg },
});
