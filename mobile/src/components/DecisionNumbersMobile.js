// Decision numbers strip (competitor-gap batch 2, slice C).
//
// Mobile mirror of web components/listings/DecisionNumbers.js: the
// money figures a buyer decides on — down/installment/term + total
// cost for installments, over/paid + takeover total for EG-style
// takeover — from the backend `decision_numbers` embed
// (seller-declared only).
//
// Inconsistency flags are shown as an honest warning, never hidden:
// if the declared numbers cannot all be true, the buyer sees that
// instead of a silently cleaned-up figure. On cards the warning is a
// visible text line (mobile has no hover title to carry it).
import { View, Text, StyleSheet } from "react-native";
import { AlertTriangle, Calculator } from "lucide-react-native";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const own = (obj, key) => typeof key === "string"
    && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
// String-only: ["EG"] must not coerce into the EG dialect.
const isEG = (countryCode) => typeof countryCode === "string"
    && countryCode.length <= 8 && countryCode.trim().toUpperCase() === "EG";

// Throwing getters / null or throwing contexts must never crash the
// decision strip: reads degrade, text falls back to Arabic.
const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const safeSlice = (v, cap) => {
    try { return Array.isArray(v) ? v.slice(0, cap) : []; } catch { return []; }
};
const safeTOf = (ctx) => {
    const raw = safeGet(ctx, "t");
    return (key) => {
        try {
            const v = typeof raw === "function" ? raw(key) : null;
            return typeof v === "string" && v.trim() ? v.slice(0, 500) : String(key).slice(0, 500);
        } catch { return String(key).slice(0, 500); }
    };
};
const i18nOf = () => { try { const c = useI18n(); return isRecord(c) ? c : {}; } catch { return {}; } };

// Dialect labels mirror backend taxonomy EG wording; other
// markets keep the standard wording.
export function decisionLabelKey(field, countryCode) {
    const eg = isEG(countryCode);
    const labels = {
        down_payment: eg ? "المقدم" : "الدفعة المقدمة", // i18n-data: t() keys
        monthly_installment: eg ? "القسط" : "القسط الشهري", // i18n-data: t() keys
        installment_months: eg ? "مدة التقسيط (شهر)" : "مدة التقسيط", // i18n-data: t() keys
        total_installments: "مجموع الأقساط", // i18n-data: t() key
        total_cost: "إجمالي التكلفة", // i18n-data: t() key
        remaining_after_down: eg ? "المتبقي بعد المقدم" : "المتبقي بعد الدفعة المقدمة", // i18n-data: t() keys
        over_amount: eg ? "الأوفر" : "الأوفر (علاوة التنازل)", // i18n-data: t() keys
        paid_amount: eg ? "المدفوع" : "المدفوع (المسدد)", // i18n-data: t() keys
        takeover_total: "إجمالي المطلوب للتنازل", // i18n-data: t() key
    };
    return own(labels, field) || null;
}

export const DECISION_FLAG_LABELS = {
    down_payment_exceeds_price: "المقدم أكبر من سعر الإعلان — تحقق من البائع", // i18n-data: t() key
    takeover_total_exceeds_price: "الأوفر والمدفوع أكبر من السعر — تحقق من البائع", // i18n-data: t() key
    takeover_amounts_without_takeover: "أرقام تنازل رغم أن الصفقة ليست تنازلاً — تحقق من البائع", // i18n-data: t() key
    installment_term_missing: "قسط بدون مدة تقسيط — تحقق من البائع", // i18n-data: t() key
    monthly_installment_missing: "مدة تقسيط بدون قيمة قسط — تحقق من البائع", // i18n-data: t() key
    installment_term_mismatch: "مدة التقسيط بالأشهر والسنوات مختلفة — تحقق من البائع", // i18n-data: t() key
};

const GENERIC_FLAG_LABEL = "بعض الأرقام غير متسقة — تحقق من البائع قبل الدفع"; // i18n-data: t() key

/** Currency symbols for the supported markets (backend stamps
 *  currency_code; a fallback SAR symbol on EGP figures mixes). */
export const CURRENCY_SYMBOLS = {
    SAR: "ر.س", AED: "د.إ", KWD: "د.ك", QAR: "ر.ق", // i18n-data: currency symbols
    BHD: "د.ب", OMR: "ر.ع", EGP: "ج.م", // i18n-data: currency symbols
};

export function currencySymbol(code, fallback) {
    // String-only, own-key: ["SAR"] must not coerce to a symbol and an
    // object/number code or fallback must never render as a child.
    const clean = typeof code === "string" ? code.trim() : "";
    const symbol = own(CURRENCY_SYMBOLS, clean.toUpperCase());
    if (symbol) return symbol;
    if (typeof fallback === "string" && fallback.trim()
        && fallback.trim().length <= 16) return fallback.trim();
    return clean.length <= 12 ? clean : "";
}

/** Flags from either contract spelling (`inconsistencies` is what the
 *  backend emits; `flags` tolerated). Unknown/invalid_* codes collapse
 *  to one generic honest warning instead of leaking machine codes. */
export function decisionFlagLabelKeys(numbers) {
    if (!isRecord(numbers)) return [];
    const raw = [
        ...safeSlice(safeGet(numbers, "inconsistencies"), 1000),
        ...safeSlice(safeGet(numbers, "flags"), 1000),
    ];
    const keys = [];
    raw.forEach((flag) => {
        const key = own(DECISION_FLAG_LABELS, flag) || GENERIC_FLAG_LABEL;
        if (!keys.includes(key)) keys.push(key);
    });
    return keys;
}

const ROW_ORDER = [
    "down_payment", "monthly_installment", "installment_months",
    "total_installments", "remaining_after_down", "total_cost",
    "over_amount", "paid_amount", "takeover_total",
];
const EMPHASIS = new Set(["total_cost", "takeover_total"]);

/** Ordered display rows; absent numbers stay absent (never zero). */
export function resolveDecisionRows(numbers) {
    if (!isRecord(numbers)) return [];
    const rows = [];
    for (const field of ROW_ORDER) {
        const v = safeGet(numbers, field);
        if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) continue;
        // A term is whole months within a sane bound; money figures
        // beyond a trillion are malformed, not a declared price.
        const ok = field === "installment_months"
            ? Number.isInteger(v) && v <= 1200 : v <= 1e12;
        if (ok) {
            rows.push({ field, value: v,
                months: field === "installment_months",
                emphasis: EMPHASIS.has(field) });
        }
    }
    return rows;
}

export function allDecisionLabelKeys() {
    const keys = new Set(Object.values(DECISION_FLAG_LABELS));
    keys.add(GENERIC_FLAG_LABEL);
    ROW_ORDER.forEach((field) => {
        keys.add(decisionLabelKey(field, "EG"));
        keys.add(decisionLabelKey(field, "SA"));
    });
    return [...keys];
}

export function useMoneyFormatter() {
    const langRaw = safeGet(i18nOf(), "lang");
    const lang = typeof langRaw === "string" ? langRaw.slice(0, 16) : "";
    const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR"
        : lang === "hi" ? "hi-IN" : lang === "ur" ? "ur-PK"
        : lang === "bn" ? "bn-BD" : "en-US";
    return (n) => {
        let num;
        try { num = Number(n); } catch { return ""; }
        if (!Number.isFinite(num)) return "";
        try { return num.toLocaleString(locale).slice(0, 64); }
        catch (_) {
            try { return num.toLocaleString().slice(0, 64); }
            catch (_) { return String(num).slice(0, 64); }
        }
    };
}

function FlagWarnings(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = safeTOf(i18nOf());
    const numbers = safeGet(props, "numbers");
    const keys = decisionFlagLabelKeys(numbers);
    if (!keys.length) return null;
    if (safeGet(props, "compact") === true) {
        const text = keys.map((k) => t(k)).join(" — ").slice(0, 1000);
        return (
            <View testID="decision-flags-compact" style={s.flagCompactRow}
                accessible accessibilityRole="text" accessibilityLabel={text}>
                <AlertTriangle size={11} color={palette.warning} />
                <Text style={s.flagCompactText} numberOfLines={2}>{text}</Text>
            </View>
        );
    }
    return (
        <View testID="decision-flags" style={s.flagBox}>
            {keys.map((key) => { const { palette } = useThemeMode();
                const text = t(key);
                return (
                    <View key={key} style={s.flagRow} accessible
                        accessibilityRole="text" accessibilityLabel={text}>
                        <AlertTriangle size={14} color={palette.warning} />
                        <Text style={s.flagText}>{text}</Text>
                    </View>
                );
            })}
        </View>
    );
}

/** Compact summary for listing cards. */
export function DecisionNumbersLineMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = safeTOf(i18nOf());
    const fmt = useMoneyFormatter();
    const numbers = safeGet(props, "numbers");
    const countryCode = safeGet(props, "countryCode");
    const rows = resolveDecisionRows(numbers);
    const currency = currencySymbol(safeGet(numbers, "currency_code"),
        safeGet(props, "currency"));
    if (!rows.length) {
        return decisionFlagLabelKeys(numbers).length
            ? <FlagWarnings numbers={numbers} compact /> : null;
    }
    const byField = Object.fromEntries(rows.map((r) => [r.field, r.value]));
    const parts = [];
    if (byField.down_payment) {
        parts.push(`${t(decisionLabelKey("down_payment", countryCode))} ${fmt(byField.down_payment)}`);
    }
    if (byField.monthly_installment) {
        parts.push(`${t(decisionLabelKey("monthly_installment", countryCode))} ${fmt(byField.monthly_installment)}${byField.installment_months ? ` × ${fmt(byField.installment_months)} ${t("شهر")}` : ""}`);
    } else if (byField.installment_months) {
        parts.push(`${t(decisionLabelKey("installment_months", countryCode))} ${fmt(byField.installment_months)}`);
    }
    if (byField.over_amount) {
        parts.push(`${t(decisionLabelKey("over_amount", countryCode))} ${fmt(byField.over_amount)}`);
    }
    if (byField.paid_amount) {
        parts.push(`${t(decisionLabelKey("paid_amount", countryCode))} ${fmt(byField.paid_amount)}`);
    }
    if (!parts.length) return null;
    const lineText = parts.join(" · ") + (currency ? ` ${currency}` : "");
    return (
        <View testID="decision-numbers-line">
            <View style={s.lineRow} accessible accessibilityRole="text"
                accessibilityLabel={lineText.slice(0, 500)}>
                <Calculator size={11} color={palette.primaryHover} />
                <Text style={s.lineText} numberOfLines={1}>{lineText}</Text>
            </View>
            <FlagWarnings numbers={numbers} compact />
        </View>
    );
}

/** Full strip for the detail screen. */
export default function DecisionNumbersMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = safeTOf(i18nOf());
    const fmt = useMoneyFormatter();
    const numbers = safeGet(props, "numbers");
    const countryCode = safeGet(props, "countryCode");
    const rows = resolveDecisionRows(numbers);
    const currency = currencySymbol(safeGet(numbers, "currency_code"),
        safeGet(props, "currency"));
    if (!rows.length) {
        return decisionFlagLabelKeys(numbers).length ? (
            <View testID="decision-numbers" style={s.block}>
                <FlagWarnings numbers={numbers} />
            </View>
        ) : null;
    }
    const title = t("أرقام الصفقة");
    const declared = safeGet(numbers, "declared_not_verified") === true;
    const disclaimer = t("أرقام معلنة من البائع — غير موثقة، ولا نتلقى مدفوعات");
    return (
        <View testID="decision-numbers" style={s.block}>
            <View style={s.titleRow}>
                <Calculator size={16} color={palette.primaryHover} />
                <Text style={s.title} accessible accessibilityRole="text"
                    accessibilityLabel={title}>{title}</Text>
            </View>
            <View style={s.grid}>
                {rows.map((row) => {
                    const label = t(decisionLabelKey(row.field, countryCode));
                    const unit = row.months ? t("شهر") : currency;
                    const valueText = fmt(row.value);
                    return (
                        <View key={row.field} testID={`decision-row-${row.field}`}
                            accessible accessibilityRole="text"
                            accessibilityLabel={`${label}: ${valueText} ${unit}`.slice(0, 500)}
                            style={[s.cell, row.emphasis && s.cellEmphasis]}>
                            <Text style={s.cellLabel}>{label}</Text>
                            <Text style={[s.cellValue, row.emphasis && s.cellValueEmphasis]}>
                                {valueText}
                                <Text style={s.cellUnit}>{" "}{unit}</Text>
                            </Text>
                        </View>
                    );
                })}
            </View>
            <FlagWarnings numbers={numbers} />
            {declared && (
                <Text style={s.disclaimer} accessible accessibilityRole="text"
                    accessibilityLabel={disclaimer}>{disclaimer}</Text>
            )}
        </View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    block: {
        backgroundColor: palette.surfaceCard, borderRadius: 20, padding: 14,
        borderWidth: 1, borderColor: palette.border, marginTop: 18,
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 10 },
    title: { fontSize: 16, fontWeight: "900", color: palette.text },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    cell: {
        width: "48.5%", backgroundColor: palette.surfaceElevated, borderRadius: 12,
        borderWidth: 1, borderColor: palette.border,
        paddingHorizontal: 10, paddingVertical: 8,
    },
    cellEmphasis: { backgroundColor: palette.primaryTintBg, borderColor: palette.primaryTintBg },
    cellLabel: { fontSize: 11, color: palette.textMuted, marginBottom: 2 },
    cellValue: { fontSize: 14, fontWeight: "900", color: palette.text },
    cellValueEmphasis: { fontSize: 17, color: palette.primaryHover },
    cellUnit: { fontSize: 11, fontWeight: "800", color: palette.textMuted },
    flagBox: {
        marginTop: 10, borderRadius: 14, borderWidth: 1,
        borderColor: palette.warningBg, backgroundColor: palette.warningBg,
        paddingHorizontal: 10, paddingVertical: 8, gap: 4,
    },
    flagRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
    flagText: { flex: 1, fontSize: 12, color: palette.text, lineHeight: 17 },
    disclaimer: { marginTop: 10, fontSize: 11, color: palette.textMuted, lineHeight: 16 },
    lineRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 },
    lineText: { flex: 1, fontSize: 11, fontWeight: "800", color: palette.primaryHover },
    flagCompactRow: { flexDirection: "row", alignItems: "flex-start", gap: 4, marginTop: 2 },
    flagCompactText: { flex: 1, fontSize: 11, fontWeight: "800", color: palette.warning, lineHeight: 12 },
});
