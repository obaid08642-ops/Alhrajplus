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

export const GRADE_LABELS = {
    excellent: "حالة ممتازة", // i18n-data: t() key, see I18nContext tables
    good: "حالة جيدة", // i18n-data: t() key
    fair: "حالة مقبولة", // i18n-data: t() key
    needs_attention: "تحتاج انتباهاً", // i18n-data: t() key
};

const GRADE_STYLE = {
    excellent: { backgroundColor: "rgba(16,185,129,0.15)", borderColor: "rgba(16,185,129,0.4)", color: "#059669" },
    good: { backgroundColor: "rgba(16,185,129,0.1)", borderColor: "rgba(16,185,129,0.3)", color: "#059669" },
    fair: { backgroundColor: "rgba(245,158,11,0.12)", borderColor: "rgba(245,158,11,0.45)", color: "#B45309" },
    needs_attention: { backgroundColor: "rgba(239,68,68,0.1)", borderColor: "rgba(239,68,68,0.4)", color: "#DC2626" },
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

const isEG = (countryCode) => String(countryCode || "").toUpperCase() === "EG";

const ownKey = (o, k) => typeof k === "string"
    && Object.prototype.hasOwnProperty.call(o, k);
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);

export function conditionGradeOf(grade) {
    return ownKey(GRADE_LABELS, grade) ? grade : null;
}

export function conditionBadgeLabelKey(badge, countryCode) {
    if (typeof badge !== "string") return null;
    if (isEG(countryCode) && ownKey(BADGE_LABELS_EG, badge)) return BADGE_LABELS_EG[badge];
    return ownKey(BADGE_LABELS, badge) ? BADGE_LABELS[badge] : null;
}

export function conditionBadgesOf(block) {
    if (!isRecord(block) || !Array.isArray(block.badges)) return [];
    return [...new Set(block.badges.filter((b) => ownKey(BADGE_LABELS, b)))];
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
    const grade = conditionGradeOf(block.grade);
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
    const items = isRecord(block) && Array.isArray(block.items) ? block.items : [];
    const byKey = new Map((Array.isArray(specRows) ? specRows : [])
        .filter((r) => isRecord(r) && typeof r.key === "string")
        .map((r) => [r.key, r]));
    const seen = new Set();
    const rows = [];
    for (const item of items) {
        if (!isRecord(item) || typeof item.key !== "string"
            || !/^[a-z][a-z0-9_]*$/.test(item.key) || seen.has(item.key)) continue;
        seen.add(item.key);
        const spec = byKey.get(item.key);
        const specLabel = typeof spec?.label === "string" && spec.label ? spec.label : null;
        let raw = spec && (typeof spec.value === "string" || typeof spec.value === "number")
            ? spec.value : null;
        if (raw == null || raw === "") {
            raw = (typeof item.value === "string" || typeof item.value === "number")
                ? item.value : null;
        }
        if (raw == null || raw === ""
            || (typeof raw === "number" && !Number.isFinite(raw))) continue;
        let value;
        if (item.key === "battery_health") {
            const num = typeof raw === "number" ? raw
                : (/^\d+(\.\d+)?%?$/.test(String(raw).trim())
                    ? Number(String(raw).trim().replace(/%$/, "")) : NaN);
            if (!Number.isFinite(num) || num < 0 || num > 100) continue;
            value = `${num}%`;
        } else {
            value = String(raw).replace(/_/g, " ");
            if (!value.trim() || value === "[object Object]") continue;
        }
        rows.push({
            key: item.key,
            tone: ownKey(TONE_DOT, item.tone) ? item.tone : "neutral",
            label: specLabel,
            labelKey: specLabel ? null
                : (ownKey(CONDITION_KEY_LABELS, item.key) ? CONDITION_KEY_LABELS[item.key] : null),
            value,
        });
    }
    return rows;
}

function GradeChip({ grade: gradeProp, small = false }) {
    const { t } = useI18n();
    const grade = conditionGradeOf(gradeProp);
    if (!grade) return null;
    const tone = GRADE_STYLE[grade];
    return (
        <View testID={`condition-grade-${grade}`}
            style={[s.chip, small && s.chipSmall,
                { backgroundColor: tone.backgroundColor, borderColor: tone.borderColor }]}>
            <ShieldCheck size={small ? 10 : 14} color={tone.color} />
            <Text style={[s.chipText, small && s.chipTextSmall, { color: tone.color }]}>
                {t(GRADE_LABELS[grade])}
            </Text>
        </View>
    );
}

function BadgeChip({ badge, countryCode, small = false }) {
    const { t } = useI18n();
    const labelKey = conditionBadgeLabelKey(badge, countryCode);
    if (!labelKey) return null;
    return (
        <View testID={`condition-badge-${badge}`} style={[s.chip, s.badgeChip, small && s.chipSmall]}>
            <Text style={[s.chipText, s.badgeChipText, small && s.chipTextSmall]}>
                {t(labelKey)}
            </Text>
        </View>
    );
}

/** Card badge row (lean embed: grade + badges only). The declared
 *  qualifier is visible text — mobile has no hover title, and
 *  a no-accidents chip without it reads as verified. */
export function ConditionBadgeRowMobile({ block, countryCode }) {
    const { t } = useI18n();
    const chips = conditionCardChips(block);
    if (!chips.length) return null;
    return (
        <View testID="condition-badge-row" style={s.cardRow}>
            {chips.map((chip) => chip.kind === "grade"
                ? <GradeChip key={`g-${chip.key}`} grade={chip.key} small />
                : <BadgeChip key={`b-${chip.key}`} badge={chip.key} countryCode={countryCode} small />)}
            <Text testID="condition-declared-qualifier" style={s.qualifier}>
                {t("حسب إعلان البائع")}
            </Text>
        </View>
    );
}

/** Full detail block: grade, badges, signal rows, disclaimer. */
export default function ConditionBlockMobile({ block, countryCode, specRows }) {
    const { t } = useI18n();
    const rows = resolveConditionRows(block, specRows);
    if (!rows.length) return null;
    const badges = conditionBadgesOf(block);
    return (
        <View testID="condition-block" style={s.block}>
            <View style={s.headRow}>
                <Text style={s.title}>{t("الحالة والفحص المعلنة")}</Text>
                <GradeChip grade={block.grade} />
                {badges.map((b) => (
                    <BadgeChip key={b} badge={b} countryCode={countryCode} />
                ))}
            </View>
            <View style={s.grid}>
                {rows.map((row) => (
                    <View key={row.key} testID={`condition-item-${row.key}`} style={s.cell}>
                        <View style={[s.dot, { backgroundColor: TONE_DOT[row.tone] || TONE_DOT.neutral }]} />
                        <Text style={s.cellLabel}>
                            {row.label || (row.labelKey ? t(row.labelKey) : row.key.replace(/_/g, " "))}
                        </Text>
                        <Text style={s.cellValue}>{row.value}</Text>
                    </View>
                ))}
            </View>
            {(
                <View testID="condition-disclaimer" style={s.disclaimerRow}>
                    <Info size={14} color={colors.textMuted} />
                    <Text style={s.disclaimer}>
                        {t("معلنة من البائع — غير موثقة من المنصة")}
                    </Text>
                </View>
            )}
        </View>
    );
}

const s = StyleSheet.create({
    block: {
        backgroundColor: colors.surfaceCard, borderRadius: 20, padding: 14,
        borderWidth: 1, borderColor: colors.border, marginTop: 18,
    },
    headRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 10 },
    title: { fontSize: 16, fontWeight: "900", color: colors.text, marginEnd: "auto" },
    chip: {
        flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 999,
        borderWidth: 1, paddingHorizontal: 10, paddingVertical: 4,
    },
    chipSmall: { paddingHorizontal: 6, paddingVertical: 1 },
    chipText: { fontSize: 12, fontWeight: "900" },
    chipTextSmall: { fontSize: 9 },
    badgeChip: { backgroundColor: "rgba(79,182,230,0.12)", borderColor: "rgba(79,182,230,0.35)" },
    badgeChipText: { color: colors.primaryHover, fontWeight: "800" },
    cardRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, marginTop: 4 },
    qualifier: { fontSize: 9, color: colors.textMuted },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    cell: {
        width: "48.5%", flexDirection: "row", alignItems: "center", gap: 6,
        backgroundColor: colors.surfaceElevated, borderRadius: 12,
        borderWidth: 1, borderColor: colors.border,
        paddingHorizontal: 10, paddingVertical: 8,
    },
    dot: { width: 8, height: 8, borderRadius: 999 },
    cellLabel: { fontSize: 11, color: colors.textMuted, flexShrink: 1 },
    cellValue: { fontSize: 13, fontWeight: "800", color: colors.text, marginStart: "auto", textAlign: "right" },
    disclaimerRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 10 },
    disclaimer: { flex: 1, fontSize: 11, color: colors.textMuted, lineHeight: 16 },
});
