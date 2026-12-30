// Declared condition/inspection block (competitor-gap batch 2, slice C).
//
// Mobile mirror of web components/listings/ConditionBlock.js: renders
// the backend `condition_block` embed — grade chip, earned badges and
// per-signal rows coloured by the server tone. Row labels come from
// the taxonomy spec rows the detail screen already fetched
// (server-localized + dialect-scoped), so no second label table ships.
// Every value is seller-declared (`declared_not_verified`) — the
// disclaimer is part of the block, never optional, so this can never
// read as a platform inspection.
import { View, Text, StyleSheet } from "react-native";
import { ShieldCheck, Info } from "lucide-react-native";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

export const GRADE_LABELS = {
    excellent: "حالة ممتازة", // i18n-data: t() key, see I18nContext tables
    good: "حالة جيدة", // i18n-data: t() key
    fair: "حالة مقبولة", // i18n-data: t() key
    needs_attention: "تحتاج انتباهاً", // i18n-data: t() key
};

const GRADE_STYLE = {
    excellent: { backgroundColor: colors.successBg, borderColor: colors.successBg, color: colors.success },
    good: { backgroundColor: colors.successBg, borderColor: colors.successBg, color: colors.success },
    fair: { backgroundColor: colors.warningBg, borderColor: colors.warningBg, color: colors.warning },
    needs_attention: { backgroundColor: colors.dangerBg, borderColor: colors.dangerBg, color: colors.danger },
};

export const BADGE_LABELS = {
    fabrika: "بدي وكالة", // i18n-data: t() key
    no_accidents: "بدون حوادث", // i18n-data: t() key
    inspected: "فحص حديث", // i18n-data: t() key
    battery_85_plus: "بطارية 85% فأكثر", // i18n-data: t() key
    never_repaired: "لم يُصلح أبداً", // i18n-data: t() key
    warranty_active: "ضمان ساري", // i18n-data: t() key
    documented_service: "صيانة موثقة", // i18n-data: t() key
    lux_finish: "تشطيب لوكس", // i18n-data: t() key
    healthy: "سليم صحياً", // i18n-data: t() key
};

// EG dialect wording mirrors backend taxonomy; other markets
// keep the Gulf wording.
const BADGE_LABELS_EG = {
    fabrika: "فابريكا", // i18n-data: t() key
};

// Fallback row labels only when taxonomy rows are unavailable
// (categories fetch failed); values then humanise raw.
export const CONDITION_KEY_LABELS = {
    condition: "الحالة", // i18n-data: t() key
    paint_status: "حالة البدي والبوية", // i18n-data: t() key
    accident_history: "سجل الحوادث", // i18n-data: t() key
    inspection_status: "حالة الفحص", // i18n-data: t() key
    repair_history: "سجل الإصلاح", // i18n-data: t() key
    battery_health: "صحة البطارية", // i18n-data: t() key
    warranty: "الضمان", // i18n-data: t() key
    service_history: "سجل الصيانة", // i18n-data: t() key
    finishing_level: "مستوى التشطيب", // i18n-data: t() key
    health_status: "الحالة الصحية", // i18n-data: t() key
};

const TONE_DOT = {
    good: colors.success,
    neutral: colors.textMuted,
    warn: colors.warning,
    bad: colors.danger,
};

const isEG = (countryCode) => typeof countryCode === "string"
    && countryCode.length <= 8 && countryCode.toUpperCase() === "EG";

const ownKey = (o, k) => typeof k === "string"
    && Object.prototype.hasOwnProperty.call(o, k);
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);

// Throwing getters / null or throwing contexts must never crash the
// declared-condition block: reads degrade, text falls back to Arabic.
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
const useI18nOf = () => { try { const c = useI18n(); return isRecord(c) ? c : {}; } catch { return {}; } };

export function conditionGradeOf(grade) {
    return ownKey(GRADE_LABELS, grade) ? grade : null;
}

export function conditionBadgeLabelKey(badge, countryCode) {
    if (typeof badge !== "string") return null;
    if (isEG(countryCode) && ownKey(BADGE_LABELS_EG, badge)) return BADGE_LABELS_EG[badge];
    return ownKey(BADGE_LABELS, badge) ? BADGE_LABELS[badge] : null;
}

export function conditionBadgesOf(block) {
    if (!isRecord(block)) return [];
    return [...new Set(safeSlice(safeGet(block, "badges"), 1000)
        .filter((b) => ownKey(BADGE_LABELS, b)))];
}

/** Every Arabic key this module can render (i18n coverage check). */
export function allConditionLabelKeys() {
    return [...new Set([
        ...Object.values(GRADE_LABELS),
        ...Object.values(BADGE_LABELS),
        ...Object.values(BADGE_LABELS_EG),
        ...Object.values(CONDITION_KEY_LABELS),
    ])];
}

/** Lean card chips: grade first, then top badges (cap 3 total). */
export function conditionCardChips(block) {
    if (!isRecord(block)) return [];
    const chips = [];
    const grade = conditionGradeOf(safeGet(block, "grade"));
    if (grade) chips.push({ kind: "grade", key: grade });
    conditionBadgesOf(block)
        .slice(0, chips.length ? 2 : 3)
        .forEach((b) => chips.push({ kind: "badge", key: b }));
    return chips;
}

/**
 * Display rows: label/value resolved from taxonomy spec rows when
 * available (localized + dialect), else fallback label + raw value.
 * `labelKey` is set only for the fallback path (needs t()).
 */
export function resolveConditionRows(block, specRows) {
    const items = isRecord(block) ? safeSlice(safeGet(block, "items"), 200) : [];
    const byKey = new Map();
    for (const r of safeSlice(specRows, 500)) {
        try {
            const key = safeGet(r, "key");
            if (isRecord(r) && typeof key === "string" && key.length <= 64) {
                byKey.set(key, r);
            }
        } catch { /* skip malformed spec row */ }
    }
    const seen = new Set();
    const rows = [];
    for (const item of items) {
        if (rows.length >= 50) break;
        try {
            const key = safeGet(item, "key");
            if (!isRecord(item) || typeof key !== "string"
                || !/^[a-z][a-z0-9_]{0,63}$/.test(key) || seen.has(key)) continue;
            seen.add(key);
            const spec = byKey.get(key);
            const rawLabel = safeGet(spec, "label");
            const specLabel = typeof rawLabel === "string" && rawLabel
                ? rawLabel.slice(0, 200) : null;
            const specValue = safeGet(spec, "value");
            let raw = (typeof specValue === "string" || typeof specValue === "number")
                ? specValue : null;
            if (raw == null || raw === "") {
                const itemValue = safeGet(item, "value");
                raw = (typeof itemValue === "string" || typeof itemValue === "number")
                    ? itemValue : null;
            }
            if (raw == null || raw === ""
                || (typeof raw === "number" && !Number.isFinite(raw))) continue;
            let value;
            if (key === "battery_health") {
                const num = typeof raw === "number" ? raw
                    : (/^\d+(\.\d+)?%?$/.test(String(raw).trim().slice(0, 32))
                        ? Number(String(raw).trim().slice(0, 32).replace(/%$/, "")) : NaN);
                if (!Number.isFinite(num) || num < 0 || num > 100) continue;
                value = `${num}%`;
            } else {
                value = String(raw).slice(0, 500).replace(/_/g, " ");
                if (!value.trim() || value === "[object Object]") continue;
            }
            const tone = safeGet(item, "tone");
            rows.push({
                key,
                tone: ownKey(TONE_DOT, tone) ? tone : "neutral",
                label: specLabel,
                labelKey: specLabel ? null
                    : (ownKey(CONDITION_KEY_LABELS, key) ? CONDITION_KEY_LABELS[key] : null),
                value,
            });
        } catch { /* skip malformed item */ }
    }
    return rows;
}

function GradeChip(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = safeTOf(useI18nOf());
    const grade = conditionGradeOf(safeGet(props, "grade"));
    const small = safeGet(props, "small") === true;
    if (!grade) return null;
    const tone = GRADE_STYLE[grade];
    const text = t(GRADE_LABELS[grade]);
    return (
        <View testID={`condition-grade-${grade}`} accessible accessibilityRole="text"
            accessibilityLabel={text}
            style={[s.chip, small && s.chipSmall,
                { backgroundColor: tone.backgroundColor, borderColor: tone.borderColor }]}>
            <ShieldCheck size={small ? 10 : 14} color={tone.color} />
            <Text style={[s.chipText, small && s.chipTextSmall, { color: tone.color }]}>
                {text}
            </Text>
        </View>
    );
}

function BadgeChip(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = safeTOf(useI18nOf());
    const badge = safeGet(props, "badge");
    const small = safeGet(props, "small") === true;
    const labelKey = conditionBadgeLabelKey(badge, safeGet(props, "countryCode"));
    if (!labelKey) return null;
    const text = t(labelKey);
    return (
        <View testID={`condition-badge-${badge}`} accessible accessibilityRole="text"
            accessibilityLabel={text}
            style={[s.chip, s.badgeChip, small && s.chipSmall]}>
            <Text style={[s.chipText, s.badgeChipText, small && s.chipTextSmall]}>
                {text}
            </Text>
        </View>
    );
}

/** Card badge row (lean embed: grade + badges only). The declared
 *  qualifier is visible text — mobile has no hover title, and
 *  a no-accidents chip without it reads as verified. */
export function ConditionBadgeRowMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = safeTOf(useI18nOf());
    const block = safeGet(props, "block");
    const countryCode = safeGet(props, "countryCode");
    const chips = conditionCardChips(block);
    if (!chips.length) return null;
    const qualifier = t("حسب إعلان البائع");
    return (
        <View testID="condition-badge-row" style={s.cardRow}>
            {chips.map((chip) => chip.kind === "grade"
                ? <GradeChip key={`g-${chip.key}`} grade={chip.key} small />
                : <BadgeChip key={`b-${chip.key}`} badge={chip.key} countryCode={countryCode} small />)}
            <Text testID="condition-declared-qualifier" style={s.qualifier}
                accessible accessibilityRole="text" accessibilityLabel={qualifier}>
                {qualifier}
            </Text>
        </View>
    );
}

/** Full detail block: grade, badges, signal rows, disclaimer. */
export default function ConditionBlockMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = safeTOf(useI18nOf());
    const block = safeGet(props, "block");
    const countryCode = safeGet(props, "countryCode");
    const rows = resolveConditionRows(block, safeGet(props, "specRows"));
    if (!rows.length) return null;
    const badges = conditionBadgesOf(block);
    const grade = safeGet(block, "grade");
    const title = t("الحالة والفحص المعلنة");
    const disclaimer = t("معلنة من البائع — غير موثقة من المنصة");
    return (
        <View testID="condition-block" style={s.block}>
            <View style={s.headRow}>
                <Text style={s.title} accessible accessibilityRole="text"
                    accessibilityLabel={title}>{title}</Text>
                <GradeChip grade={grade} />
                {badges.map((b) => (
                    <BadgeChip key={b} badge={b} countryCode={countryCode} />
                ))}
            </View>
            <View style={s.grid}>
                {rows.map((row) => {
                    const labelText = row.label
                        || (row.labelKey ? t(row.labelKey) : row.key.replace(/_/g, " "));
                    return (
                        <View key={row.key} testID={`condition-item-${row.key}`} style={s.cell}
                            accessible accessibilityRole="text"
                            accessibilityLabel={`${labelText}: ${row.value}`.slice(0, 500)}>
                            <View style={[s.dot, { backgroundColor: TONE_DOT[row.tone] || TONE_DOT.neutral }]} />
                            <Text style={s.cellLabel}>{labelText}</Text>
                            <Text style={s.cellValue}>{row.value}</Text>
                        </View>
                    );
                })}
            </View>
            <View testID="condition-disclaimer" style={s.disclaimerRow}
                accessible accessibilityRole="text" accessibilityLabel={disclaimer}>
                <Info size={14} color={palette.textMuted} />
                <Text style={s.disclaimer}>{disclaimer}</Text>
            </View>
        </View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    block: {
        backgroundColor: palette.surfaceCard, borderRadius: 20, padding: 14,
        borderWidth: 1, borderColor: palette.border, marginTop: 18,
    },
    headRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 10 },
    title: { fontSize: 16, fontWeight: "900", color: palette.text, marginEnd: "auto" },
    chip: {
        flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 999,
        borderWidth: 1, paddingHorizontal: 10, paddingVertical: 4,
    },
    chipSmall: { paddingHorizontal: 6, paddingVertical: 1 },
    chipText: { fontSize: 12, fontWeight: "900" },
    chipTextSmall: { fontSize: 11 },
    badgeChip: { backgroundColor: palette.primaryTintBg, borderColor: palette.primaryTintBg },
    badgeChipText: { color: palette.primaryHover, fontWeight: "800" },
    cardRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, marginTop: 4 },
    qualifier: { fontSize: 11, color: palette.textMuted },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    cell: {
        width: "48.5%", flexDirection: "row", alignItems: "center", gap: 6,
        backgroundColor: palette.surfaceElevated, borderRadius: 12,
        borderWidth: 1, borderColor: palette.border,
        paddingHorizontal: 10, paddingVertical: 8,
    },
    dot: { width: 8, height: 8, borderRadius: 999 },
    cellLabel: { fontSize: 11, color: palette.textMuted, flexShrink: 1 },
    cellValue: { fontSize: 13, fontWeight: "800", color: palette.text, marginStart: "auto", textAlign: "right" },
    disclaimerRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 10 },
    disclaimer: { flex: 1, fontSize: 11, color: palette.textMuted, lineHeight: 16 },
});
