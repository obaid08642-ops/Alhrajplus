import { ShieldCheck, BadgeCheck, PhoneCall } from "lucide-react";
import { tr } from "@/contexts/I18nContext";

/**
 * Honest trust tiers (Phase 5 slice 5B). The badge renders ONLY when the
 * server computed an earned tier from real signals (phone/email
 * verification, account age, completed sales, ratings, reports).
 * Verification is labelled honestly — it is not a guarantee.
 */
export const TRUST_TIER_LABELS = {
    trusted: "بائع موثوق", // i18n-data: tr() key, translated in auto_translations.json
    established: "بائع راسخ", // i18n-data: tr() key, translated in auto_translations.json
    contact_verified: "تواصل موثّق", // i18n-data: tr() key, translated in auto_translations.json
    new: "بائع جديد", // i18n-data: tr() key, translated in auto_translations.json
};

export const TRUST_CRITERION_LABELS = {
    phone_verified: "جوال موثّق", // i18n-data: tr() key, translated in auto_translations.json
    email_verified: "بريد موثّق", // i18n-data: tr() key, translated in auto_translations.json
    identity_verified: "حساب موثّق من الإدارة", // i18n-data: tr() key, translated in auto_translations.json
    account_age: "عمر الحساب", // i18n-data: tr() key, translated in auto_translations.json
    completed_listings: "صفقات مكتملة", // i18n-data: tr() key, translated in auto_translations.json
    ratings: "تقييمات المشترين", // i18n-data: tr() key, translated in auto_translations.json
    open_reports: "بلاغات مفتوحة", // i18n-data: tr() key, translated in auto_translations.json
};

const TIER_STYLE = {
    trusted: "bg-emerald-600/95 text-white", // i18n-data: tr() key, translated in auto_translations.json
    established: "bg-[var(--primary)]/95 text-[var(--primary-fg)]", // i18n-data: tr() key, translated in auto_translations.json
    contact_verified: "bg-sky-600/95 text-white", // i18n-data: tr() key, translated in auto_translations.json
};

const TIER_ICON = {
    trusted: ShieldCheck, // i18n-data: tr() key, translated in auto_translations.json
    established: BadgeCheck, // i18n-data: tr() key, translated in auto_translations.json
    contact_verified: PhoneCall, // i18n-data: tr() key, translated in auto_translations.json
};

// trust is a server payload: prototype keys ("toString", "constructor")
// must not pass the tier/criterion lookups (they resolved to inherited
// functions, leaving Icon/label undefined), and a non-array or duplicated
// `earned` must not crash (.filter on a string) or flood the card.
const safeClassName = (v) => (typeof v === "string" ? v.slice(0, 200) : "");
// open_reports is a negative signal, never an earned positive: it must
// not render as a green "earned" chip next to verification criteria.
const safeEarned = (v) => (Array.isArray(v)
    ? [...new Set(v.filter((k) => typeof k === "string" && k !== "open_reports"
        && Object.hasOwn(TRUST_CRITERION_LABELS, k)))].slice(0, 7)
    : []);

export default function TrustBadge({ trust, className = "" }) {
    if (!trust || typeof trust !== "object" || Array.isArray(trust) || !trust.badge
        || typeof trust.tier !== "string" || !Object.hasOwn(TIER_STYLE, trust.tier)
        || !Object.hasOwn(TRUST_TIER_LABELS, trust.tier)) return null;
    const Icon = TIER_ICON[trust.tier];
    if (!Icon) return null;
    return (
        <span
            data-testid={`trust-badge-${trust.tier}`}
            role="img"
            aria-label={tr(TRUST_TIER_LABELS[trust.tier])}
            title={tr("مستوى مبني على التوثيق والصفقات والتقييمات — التوثيق لا يعني ضمانًا")}
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-black font-arabic ${TIER_STYLE[trust.tier]} ${safeClassName(className)}`}
        >
            <Icon aria-hidden="true" className="w-3 h-3" />
            {tr(TRUST_TIER_LABELS[trust.tier])}
        </span>
    );
}

export function TrustEarnedChips({ trust }) {
    const earned = safeEarned(trust && typeof trust === "object" ? trust.earned : null);
    if (!earned.length) return null;
    return (
        <div className="flex flex-wrap gap-1.5" data-testid="trust-earned-chips">
            {earned.map((key) => (
                <span key={key} className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 text-xs font-arabic font-bold">
                    <BadgeCheck aria-hidden="true" className="w-3 h-3" />
                    {tr(TRUST_CRITERION_LABELS[key])}
                </span>
            ))}
        </div>
    );
}
