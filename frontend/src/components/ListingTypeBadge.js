/**
 * Compact overlay badge that surfaces intent on listing cards.
 *
 *   <ListingTypeBadge listing={listing} />
 *
 * Recognised signals (in order), stable taxonomy keys first with legacy
 * Arabic stored values still accepted (pre-Phase-1 listings):
 *   1. `listing.custom_fields.post_type`
 *        jobs:     "offer" | "seeker"   (legacy "عرض وظيفة" | "باحث عن عمل") // i18n-data: legacy stored value / tr() source label
 *        services: "offer" | "request"  (legacy "تقديم خدمة" | "طلب خدمة") // i18n-data: legacy stored value / tr() source label
 *   2. `listing.custom_fields.deal_type`
 *        "sale" | "rent" | "takeover"
 *        (legacy "للبيع" | "للإيجار" | "للتقبيل / تنازل" | "للتقبيل") // i18n-data: legacy stored value / tr() source label
 *
 * Renders a coloured pill — green for "offer/sale", blue for "request/rent",
 * amber for "transfer/تنازل". Returns null when no recognised tag is set. // i18n-data: legacy stored value / tr() source label
 * Labels render through tr() in the UI language.
 */
import { BriefcaseBusiness, Wrench, House } from "lucide-react";
import { tr } from "@/contexts/I18nContext";

const POST_TYPE = {
    // stable key or legacy value -> [label source string, tone, icon kind]
    offer: null, // resolved by category below (jobs vs services)
    seeker: ["باحث عن عمل", "request", "jobs"], // i18n-data: legacy stored value / tr() source label
    "عرض وظيفة": ["عرض وظيفة", "offer", "jobs"], // i18n-data: legacy stored value / tr() source label
    "باحث عن عمل": ["باحث عن عمل", "request", "jobs"], // i18n-data: legacy stored value / tr() source label
    request: ["طلب خدمة", "request", "services"], // i18n-data: legacy stored value / tr() source label
    "تقديم خدمة": ["تقديم خدمة", "offer", "services"], // i18n-data: legacy stored value / tr() source label
    "طلب خدمة": ["طلب خدمة", "request", "services"], // i18n-data: legacy stored value / tr() source label
};

const DEAL_TYPE = {
    sale: ["للبيع", "offer"], // i18n-data: legacy stored value / tr() source label
    rent: ["للإيجار", "request"], // i18n-data: legacy stored value / tr() source label
    takeover: ["للتقبيل", "transfer"], // i18n-data: legacy stored value / tr() source label
    "للبيع": ["للبيع", "offer"], // i18n-data: legacy stored value / tr() source label
    "للإيجار": ["للإيجار", "request"], // i18n-data: legacy stored value / tr() source label
    "للتقبيل / تنازل": ["للتقبيل", "transfer"], // i18n-data: legacy stored value / tr() source label
    "للتقبيل": ["للتقبيل", "transfer"], // i18n-data: legacy stored value / tr() source label
};

const ICONS = { jobs: BriefcaseBusiness, services: Wrench, realestate: House };

export default function ListingTypeBadge({ listing, className = "", size = "sm" }) {
    const pt = listing?.custom_fields?.post_type;
    const dt = listing?.custom_fields?.deal_type;
    const category = listing?.category;

    let label = null;
    let tone = "neutral"; // "offer" | "request" | "transfer"
    let iconKind = null;

    if (pt === "offer") {
        // Same stable key in jobs and services; category disambiguates.
        if (category === "services") {
            label = "تقديم خدمة"; // i18n-data: legacy stored value / tr() source label
            iconKind = "services";
        } else {
            label = "عرض وظيفة"; // i18n-data: legacy stored value / tr() source label
            iconKind = "jobs";
        }
        tone = "offer";
    } else if (typeof pt === "string" && Object.hasOwn(POST_TYPE, pt) && POST_TYPE[pt]) {
        [label, tone, iconKind] = POST_TYPE[pt];
    } else if (typeof dt === "string" && Object.hasOwn(DEAL_TYPE, dt)) {
        [label, tone] = DEAL_TYPE[dt];
        iconKind = "realestate";
    } else {
        return null;
    }

    const Icon = ICONS[iconKind];
    const toneCls = tone === "offer"
        ? "bg-[var(--success)] text-[var(--on-success)]"
        : tone === "request"
            ? "bg-[var(--primary)] text-[var(--on-primary)]"
            : "bg-[var(--warning)] text-[var(--on-warning)]";

    const sizeCls = size === "lg"
        ? "text-xs px-2.5 py-1"
        : "text-[11px] px-1.5 py-0.5";

    return (
        <span
            data-testid={`listing-type-${tone}`}
            className={`inline-flex items-center gap-0.5 ${sizeCls} ${toneCls} rounded-full font-arabic font-bold shadow-sm ${typeof className === "string" ? className.slice(0, 200) : ""}`}
        >
            {Icon && <Icon className={size === "lg" ? "w-3.5 h-3.5" : "w-3 h-3"} strokeWidth={2.2} aria-hidden="true" />}
            <span>{tr(label)}</span>
        </span>
    );
}
