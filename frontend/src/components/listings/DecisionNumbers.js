import { AlertTriangle, Calculator } from "lucide-react";
import { useI18n, tr } from "@/contexts/I18nContext";

/**
 * Decision numbers strip (competitor-gap batch 2, slice B): the money
 * figures a buyer decides on — down/installment/term + total cost for
 * installments, over/paid + takeover total for EG-style takeover —
 * from the backend `decision_numbers` embed (seller-declared only).
 *
 * Inconsistency flags are shown as an honest warning, never hidden:
 * if the declared numbers cannot all be true, the buyer sees that
 * instead of a silently cleaned-up figure.
 */

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const own = (obj, key) => typeof key === "string"
    && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
// String-only: ["EG"] must not coerce into the EG dialect.
const isEG = (countryCode) => typeof countryCode === "string"
    && countryCode.trim().toUpperCase() === "EG";


// Malformed-payload guards: flag arrays and formatter inputs are not
// trusted shapes; uncapped flags and NaN/Infinity must not render.
const clampNum=(v,lo,hi)=>{const n=typeof v==="string"&&v.trim()?Number(v):v;
    return typeof n==="number"&&Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):null;};
const normFlagCodes=(numbers)=>{
    if(!isRecord(numbers))return[];
    const raw=[...(Array.isArray(numbers.inconsistencies)?numbers.inconsistencies.slice(0,50):[]),
        ...(Array.isArray(numbers.flags)?numbers.flags.slice(0,50):[])];
    return raw.slice(0,100);};
const formatMoneyValue=(n)=>{
    const v=clampNum(n,0,1000000000000);
    return v===null?0:Math.round(v);};

// Dialect labels mirror backend taxonomy EG wording; other
// markets keep the standard wording.
export function decisionLabelKey(field, countryCode) {
    const eg = isEG(countryCode);
    const labels = {
        down_payment: eg ? "المقدم" : "الدفعة المقدمة", // i18n-data: tr() keys
        monthly_installment: eg ? "القسط" : "القسط الشهري", // i18n-data: tr() keys
        installment_months: eg ? "مدة التقسيط (شهر)" : "مدة التقسيط", // i18n-data: tr() keys
        total_installments: "مجموع الأقساط", // i18n-data: tr() key
        total_cost: "إجمالي التكلفة", // i18n-data: tr() key
        remaining_after_down: eg ? "المتبقي بعد المقدم" : "المتبقي بعد الدفعة المقدمة", // i18n-data: tr() keys
        over_amount: eg ? "الأوفر" : "الأوفر (علاوة التنازل)", // i18n-data: tr() keys
        paid_amount: eg ? "المدفوع" : "المدفوع (المسدد)", // i18n-data: tr() keys
        takeover_total: "إجمالي المطلوب للتنازل", // i18n-data: tr() key
    };
    return own(labels, field) || null;
}

export const DECISION_FLAG_LABELS = {
    down_payment_exceeds_price: "المقدم أكبر من سعر الإعلان — تحقق من البائع", // i18n-data: tr() key
    takeover_total_exceeds_price: "الأوفر والمدفوع أكبر من السعر — تحقق من البائع", // i18n-data: tr() key
    takeover_amounts_without_takeover: "أرقام تنازل رغم أن الصفقة ليست تنازلاً — تحقق من البائع", // i18n-data: tr() key
    installment_term_missing: "قسط بدون مدة تقسيط — تحقق من البائع", // i18n-data: tr() key
    monthly_installment_missing: "مدة تقسيط بدون قيمة قسط — تحقق من البائع", // i18n-data: tr() key
    installment_term_mismatch: "مدة التقسيط بالأشهر والسنوات مختلفة — تحقق من البائع", // i18n-data: tr() key
};

const GENERIC_FLAG_LABEL = "بعض الأرقام غير متسقة — تحقق من البائع قبل الدفع"; // i18n-data: tr() key

/** Currency symbols for the supported markets. The backend stamps
 *  currency_code on the embed / valuation payload; labelling EGP
 *  figures with a fallback SAR symbol is a currency mix. */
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
    return /^[A-Za-z]{2,12}$/.test(clean) ? clean.toUpperCase() : "";
}

/** Flags from either contract spelling (`inconsistencies` is what the
 *  backend emits; `flags` tolerated). Unknown/invalid_* codes collapse
 *  to one generic honest warning instead of leaking machine codes. */
export function decisionFlagLabelKeys(numbers) {
    const raw = normFlagCodes(numbers);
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
    return ROW_ORDER
        .filter((field) => {
            const v = numbers[field];
            // Numbers only: Number(true) === 1 must never mint a row.
            if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return false;
            // A term is whole months within a sane bound; money figures
            // beyond a trillion are malformed, not a declared price.
            return field === "installment_months"
                ? Number.isInteger(v) && v <= 1200 : v <= 1e12;
        })
        .map((field) => ({
            field,
            value: Number(numbers[field]),
            months: field === "installment_months",
            emphasis: EMPHASIS.has(field),
        }));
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

function useMoneyFormatter() {
    const { lang } = useI18n();
    const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR"
        : lang === "tr" ? "tr-TR" : "en-US";
    return (n) => formatMoneyValue(n).toLocaleString(locale);
}

function FlagWarnings({ numbers, compact = false }) {
    const keys = decisionFlagLabelKeys(numbers);
    if (!keys.length) return null;
    if (compact === true) {
        return (
            <span data-testid="decision-flags-compact"
                title={keys.map((k) => tr(k)).join(" — ")}
                className="inline-flex items-center text-[var(--warning)] shrink-0">
                <AlertTriangle className="w-3.5 h-3.5" />
            </span>
        );
    }
    return (
        <div data-testid="decision-flags"
            className="mt-3 rounded-2xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-3 py-2.5 space-y-1">
            {keys.map((key) => (
                <p key={key} className="flex items-start gap-1.5 text-xs font-arabic-body text-[var(--text)] leading-relaxed">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-px text-[var(--warning)]" />
                    {tr(key)}
                </p>
            ))}
        </div>
    );
}

/** Compact one-line summary for listing cards. */
export function DecisionNumbersLine({ numbers, currency, countryCode }) {
    const fmt = useMoneyFormatter();
    const rows = resolveDecisionRows(numbers);
    currency = currencySymbol(isRecord(numbers) ? numbers.currency_code : null, currency);
    if (!rows.length) {
        // Flag-only embed (every declared figure invalid): the warning
        // is the content — never render nothing (re-review batch2).
        return decisionFlagLabelKeys(numbers).length
            ? <div className="mb-1"><FlagWarnings numbers={numbers} compact /></div>
            : null;
    }
    const byField = Object.fromEntries(rows.map((r) => [r.field, r.value]));
    const parts = [];
    if (byField.down_payment) {
        parts.push(`${tr(decisionLabelKey("down_payment", countryCode))} ${fmt(byField.down_payment)}`);
    }
    if (byField.monthly_installment) {
        parts.push(`${tr(decisionLabelKey("monthly_installment", countryCode))} ${fmt(byField.monthly_installment)}${byField.installment_months ? ` × ${fmt(byField.installment_months)} ${tr("شهر")}` : ""}`);
    } else if (byField.installment_months) {
        parts.push(`${tr(decisionLabelKey("installment_months", countryCode))} ${fmt(byField.installment_months)}`);
    }
    if (byField.over_amount) {
        parts.push(`${tr(decisionLabelKey("over_amount", countryCode))} ${fmt(byField.over_amount)}`);
    }
    if (byField.paid_amount) {
        parts.push(`${tr(decisionLabelKey("paid_amount", countryCode))} ${fmt(byField.paid_amount)}`);
    }
    if (!parts.length) return null;
    return (
        <div data-testid="decision-numbers-line"
            className="flex items-center gap-1 text-xs font-arabic-body font-bold text-[var(--primary-text)] truncate mb-1">
            <Calculator className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{parts.join(" · ")}{currency ? ` ${currency}` : ""}</span>
            <FlagWarnings numbers={numbers} compact />
        </div>
    );
}

/** Full strip for the detail page. */
export default function DecisionNumbers({ numbers, currency, countryCode }) {
    const fmt = useMoneyFormatter();
    const rows = resolveDecisionRows(numbers);
    currency = currencySymbol(isRecord(numbers) ? numbers.currency_code : null, currency);
    if (!rows.length) {
        return decisionFlagLabelKeys(numbers).length ? (
            <div data-testid="decision-numbers"
                className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
                <FlagWarnings numbers={numbers} />
            </div>
        ) : null;
    }
    return (
        <div data-testid="decision-numbers"
            className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3 flex items-center gap-2">
                <Calculator className="w-4 h-4 text-[var(--primary-text)]" />
                {tr("أرقام الصفقة")}
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {rows.map((row) => (
                    <div key={row.field} data-testid={`decision-row-${row.field}`}
                        className={`rounded-xl px-3 py-2 border ${row.emphasis
                            ? "bg-[var(--primary)]/10 border-[var(--primary)]/30"
                            : "bg-[var(--surface-elevated)] border-[var(--border)]"}`}>
                        <div className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {tr(decisionLabelKey(row.field, countryCode))}
                        </div>
                        <div className={`font-latin font-bold ${row.emphasis ? "text-lg text-[var(--primary-text)]" : "text-sm text-[var(--text)]"}`}>
                            {fmt(row.value)}
                            <span className="text-xs font-arabic-body font-bold text-[var(--text-muted)] ms-1">
                                {row.months ? tr("شهر") : currency}
                            </span>
                        </div>
                    </div>
                ))}
            </div>
            <FlagWarnings numbers={numbers} />
            {numbers.declared_not_verified === true && (
                <p className="mt-3 text-xs text-[var(--text-muted)] font-arabic-body leading-relaxed">
                    {tr("أرقام معلنة من البائع — غير موثقة، ولا نتلقى مدفوعات")}
                </p>
            )}
        </div>
    );
}
