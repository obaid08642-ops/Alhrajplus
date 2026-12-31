import { Icon } from "../../components/ui";
import { tr } from "@/contexts/I18nContext";

/**
 * Declared condition/inspection block (competitor-gap batch 2, slice B).
 *
 * Renders the backend `condition_block` embed: grade chip, earned
 * badges and per-signal rows coloured by the server tone. Row labels
 * come from the taxonomy spec rows the detail page already fetched
 * (server-localized + dialect-scoped), so no second label table ships.
 * Every value is seller-declared (`declared_not_verified`) — the
 * disclaimer is part of the block, never optional, so this can never
 * read as a platform inspection.
 */

export const GRADE_LABELS = {
    excellent: "حالة ممتازة", // i18n-data: tr() key, see auto_translations
    good: "حالة جيدة", // i18n-data: tr() key
    fair: "حالة مقبولة", // i18n-data: tr() key
    needs_attention: "تحتاج انتباهاً", // i18n-data: tr() key
};

const GRADE_STYLE = {
    excellent: "bg-[var(--success)]/15 text-[var(--success)] border-[var(--success)]/40",
    good: "bg-[var(--success)]/10 text-[var(--success)] border-[var(--success)]/30",
    fair: "bg-[var(--warning)]/10 text-[var(--warning)] border-[var(--warning)]/40",
    needs_attention: "bg-[var(--danger)]/10 text-[var(--danger)] border-[var(--danger)]/40",
};

export const BADGE_LABELS = {
    fabrika: "بدي وكالة", // i18n-data: tr() key
    no_accidents: "بدون حوادث", // i18n-data: tr() key
    inspected: "فحص حديث", // i18n-data: tr() key
    battery_85_plus: "بطارية 85% فأكثر", // i18n-data: tr() key
    never_repaired: "لم يُصلح أبداً", // i18n-data: tr() key
    warranty_active: "ضمان ساري", // i18n-data: tr() key
    documented_service: "صيانة موثقة", // i18n-data: tr() key
    lux_finish: "تشطيب لوكس", // i18n-data: tr() key
    healthy: "سليم صحياً", // i18n-data: tr() key
};

// EG dialect wording mirrors backend taxonomy; other markets
// keep the Gulf wording.
const BADGE_LABELS_EG = {
    fabrika: "فابريكا", // i18n-data: tr() key
};

// Fallback row labels only when taxonomy rows are unavailable
// (categories fetch failed); values then humanise raw.
export const CONDITION_KEY_LABELS = {
    condition: "الحالة", // i18n-data: tr() key
    paint_status: "حالة البدي والبوية", // i18n-data: tr() key
    accident_history: "سجل الحوادث", // i18n-data: tr() key
    inspection_status: "حالة الفحص", // i18n-data: tr() key
    repair_history: "سجل الإصلاح", // i18n-data: tr() key
    battery_health: "صحة البطارية", // i18n-data: tr() key
    warranty: "الضمان", // i18n-data: tr() key
    service_history: "سجل الصيانة", // i18n-data: tr() key
    finishing_level: "مستوى التشطيب", // i18n-data: tr() key
    health_status: "الحالة الصحية", // i18n-data: tr() key
};

const TONE_DOT = {
    good: "bg-[var(--success)]",
    neutral: "bg-[var(--text-muted)]",
    warn: "bg-[var(--warning)]",
    bad: "bg-[var(--danger)]",
};


// Malformed-payload guards: grade/badge/tone/key lookups must not leak
// prototype members ("constructor") and rows are not trusted shapes.
const isRecord=(v)=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,cap)=>{const t=typeof v==="string"?v:(typeof v==="number"&&Number.isFinite(v)?String(v):"");return t.slice(0,cap);};
const has=(map,k)=>typeof k==="string"&&Object.prototype.hasOwnProperty.call(map,k);
const gradeKey=(g)=>has(GRADE_LABELS,g)?g:null;
const badgeKey=(b)=>has(BADGE_LABELS,b)?b:null;
const toneKey=(t)=>has(TONE_DOT,t)?t:"neutral";
const clampInt=(v,lo,hi,fb)=>{const n=typeof v==="string"&&v.trim()?Number(v):v;return typeof n==="number"&&Number.isFinite(n)?Math.min(hi,Math.max(lo,Math.floor(n))):fb;};
const normBadges=(v,cap=12)=>{
    if(!Array.isArray(v))return[];
    const seen=new Set(),out=[];
    for(const b of v){const k=badgeKey(b);if(!k||seen.has(k))continue;
        seen.add(k);out.push(k);if(out.length>=cap)break;}
    return out;};
const normConditionBlock=(b)=>{
    const r=isRecord(b)?b:{};
    return{grade:gradeKey(r.grade),badges:normBadges(r.badges),
        declared_not_verified:Boolean(r.declared_not_verified),
        items:Array.isArray(r.items)?r.items:[]};};

const isEG = (countryCode) => String(countryCode || "").toUpperCase() === "EG";

export function conditionBadgeLabelKey(badge, countryCode) {
    if (!badgeKey(badge)) return null;
    if (isEG(countryCode) && has(BADGE_LABELS_EG, badge)) return BADGE_LABELS_EG[badge];
    return BADGE_LABELS[badge];
}

/** Every Arabic key this module can render (i18n coverage test). */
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
    const safe = normConditionBlock(block);
    const chips = [];
    if (safe.grade) chips.push({ kind: "grade", key: safe.grade });
    safe.badges.slice(0, chips.length ? 2 : 3)
        .forEach((b) => chips.push({ kind: "badge", key: b }));
    return chips;
}

/**
 * Display rows: label/value resolved from taxonomy spec rows when
 * available (localized + dialect), else fallback label + raw value.
 * `labelKey` is set only for the fallback path (needs tr()).
 */
export function resolveConditionRows(block, specRows) {
    const items = normConditionBlock(block).items;
    const byKey = new Map();
    for (const r of (Array.isArray(specRows) ? specRows : [])) {
        if (!isRecord(r)) continue;
        const k = safeText(r.key, 64).trim();
        if (k && !byKey.has(k)) byKey.set(k, r);
    }
    const seen = new Set(), out = [];
    for (const item of items) {
        if (out.length >= 30) break;
        if (!isRecord(item)) continue;
        const key = safeText(item.key, 64).trim();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const spec = byKey.get(key);
        const specLabel = safeText(spec?.label, 120).trim();
        const specValue = safeText(spec?.value, 200);
        let value;
        if (key === "battery_health") {
            const raw = specValue !== "" ? specValue : safeText(item.value, 200);
            value = `${clampInt(String(raw).replace(/%/g, ""), 0, 100, 0)}%`;
        } else if (specValue !== "") {
            value = specValue;
        } else {
            value = safeText(item.value, 200).replace(/_/g, " ");
        }
        out.push({
            key,
            tone: toneKey(item.tone),
            label: specLabel || null,
            labelKey: specLabel ? null
                : (has(CONDITION_KEY_LABELS, key) ? CONDITION_KEY_LABELS[key] : null),
            value,
        });
    }
    return out;
}

function GradeChip({ grade, small = false }) {
    const g = gradeKey(grade);
    if (!g) return null;
    return (
        <span data-testid={`condition-grade-${g}`}
            className={`inline-flex items-center gap-1 rounded-full border font-arabic font-bold ${GRADE_STYLE[g]} ${small ? "px-1.5 py-px text-xs" : "px-2.5 py-1 text-xs"}`}>
            <Icon name="shield" className={small ? "w-2.5 h-2.5" : "w-3.5 h-3.5"} />
            {tr(GRADE_LABELS[g])}
        </span>
    );
}

function BadgeChip({ badge, countryCode, small = false }) {
    const labelKey = conditionBadgeLabelKey(badge, countryCode);
    if (!labelKey) return null;
    return (
        <span data-testid={`condition-badge-${badge}`}
            className={`inline-flex items-center rounded-full border border-[var(--primary)]/30 bg-[var(--primary)]/10 text-[var(--primary-text)] font-arabic font-bold ${small ? "px-1.5 py-px text-xs" : "px-2.5 py-1 text-xs"}`}>
            {tr(labelKey)}
        </span>
    );
}

/** Card badge row (lean embed: grade + badges only). The declared
 *  qualifier is VISIBLE text, not a hover title: on touch devices a
 *  title never shows, and a no-accidents chip without it reads as a
 *  verification (re-review batch2). */
export function ConditionBadgeRow({ block, countryCode }) {
    const chips = conditionCardChips(block);
    if (!chips.length) return null;
    return (
        <div data-testid="condition-badge-row"
            title={tr("معلنة من البائع — غير موثقة من المنصة")}
            className="flex flex-wrap items-center gap-1 mb-1">
            {chips.map((chip) => chip.kind === "grade"
                ? <GradeChip key={`g-${chip.key}`} grade={chip.key} small />
                : <BadgeChip key={`b-${chip.key}`} badge={chip.key} countryCode={countryCode} small />)}
            <span data-testid="condition-declared-qualifier"
                className="text-xs font-arabic-body text-[var(--text-muted)]">
                {tr("حسب إعلان البائع")}
            </span>
        </div>
    );
}

/** Full detail block: grade, badges, signal rows, disclaimer. */
export default function ConditionBlock({ block, countryCode, specRows }) {
    const rows = resolveConditionRows(block, specRows);
    if (!rows.length) return null;
    const safeBlock = normConditionBlock(block);
    const badges = safeBlock.badges;
    return (
        <div data-testid="condition-block"
            className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
            <div className="flex items-center gap-2 flex-wrap mb-3">
                <h2 className="font-arabic font-bold text-lg text-[var(--text)] me-auto">
                    {tr("الحالة والفحص المعلنة")}
                </h2>
                <GradeChip grade={safeBlock.grade} />
                {badges.map((b) => (
                    <BadgeChip key={b} badge={b} countryCode={countryCode} />
                ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {rows.map((row) => (
                    <div key={row.key} data-testid={`condition-item-${row.key}`}
                        className="flex items-center gap-2 bg-[var(--surface-elevated)] rounded-xl px-3 py-2 border border-[var(--border)]">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${TONE_DOT[row.tone] || TONE_DOT.neutral}`} />
                        <span className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {row.label || (row.labelKey ? tr(row.labelKey) : row.key.replace(/_/g, " "))}
                        </span>
                        <span className="text-sm font-bold text-[var(--text)] font-arabic ms-auto text-end">
                            {row.value}
                        </span>
                    </div>
                ))}
            </div>
            {safeBlock.declared_not_verified && (
                <p data-testid="condition-disclaimer"
                    className="mt-3 flex items-start gap-1.5 text-xs text-[var(--text-muted)] font-arabic-body leading-relaxed">
                    <Icon name="info" className="w-3.5 h-3.5 shrink-0 mt-px" />
                    {tr("معلنة من البائع — غير موثقة من المنصة")}
                </p>
            )}
        </div>
    );
}
