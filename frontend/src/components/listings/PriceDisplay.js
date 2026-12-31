import { useI18n, tr } from "@/contexts/I18nContext";
import { currencyCodeFor, currencyExponent, currencyLabelFor } from "../../lib/currency";
import AnimatedNumber, { animatedNumberLocales } from "@/components/ui/AnimatedNumber";

/**
 * Single honest price renderer (Phase 4 slices 4D-1/4D-2).
 *
 * One logic for card, detail, home, similar and favorites. The pure
 * resolver is exported for tests; the component only formats its result.
 *
 * Rules (audit §7.1):
 *  - jobs: salary amount/range + period + currency, or
 *    «يُحدد بعد المقابلة» — never «على السوم». // i18n-data: source key rendered via tr()/t() or test fixture
 *  - services: «يبدأ من X» when a rate/price exists, else «حسب الطلب». // i18n-data: source key rendered via tr()/t() or test fixture
 *  - free: «مجاني» green badge. on_request: «السعر عند التواصل». // i18n-data: source key rendered via tr()/t() or test fixture
 *  - negotiable + price: price + «قابل للتفاوض». fixed + price: price. // i18n-data: source key rendered via tr()/t() or test fixture
 *  - legacy empty price: «على السوم» ONLY for standard sale categories. // i18n-data: source key rendered via tr()/t() or test fixture
 *
 * Degradation: slim list projections may not carry
 * custom_fields.price_mode / salary_* yet (backend gap, reported).
 * Category alone still routes jobs/services away from «على السوم», and a // i18n-data: source key rendered via tr()/t() or test fixture
 * missing mode with a real price renders the plain price — never a
 * fabricated mode.
 */

const PRICE_MODES = ["fixed", "negotiable", "on_request", "free"];

const PERIOD_KEYS = {
    monthly: "شهرياً", // i18n-data: source key rendered via tr()/t() or test fixture
    annual: "سنوياً", // i18n-data: source key rendered via tr()/t() or test fixture
    yearly: "سنوياً", // i18n-data: source key rendered via tr()/t() or test fixture
    daily: "يومياً", // i18n-data: source key rendered via tr()/t() or test fixture
    hourly: "بالساعة", // i18n-data: source key rendered via tr()/t() or test fixture
    per_visit: "للزيارة", // i18n-data: source key rendered via tr()/t() or test fixture
    per_task: "للمهمة", // i18n-data: source key rendered via tr()/t() or test fixture
    per_m2: "للمتر المربع", // i18n-data: source key rendered via tr()/t() or test fixture
    subscription: "اشتراك", // i18n-data: source key rendered via tr()/t() or test fixture
    // legacy Arabic stored values
    "شهري": "شهرياً", // i18n-data: legacy stored value
    "سنوي": "سنوياً", // i18n-data: legacy stored value
    "يومي": "يومياً", // i18n-data: legacy stored value
    "بالساعة": "بالساعة", // i18n-data: legacy stored value
};

const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
};

export function resolvePriceDisplay(listing) {
    const cf = (listing && listing.custom_fields && typeof listing.custom_fields === "object" && !Array.isArray(listing.custom_fields)) ? listing.custom_fields : {};
    const category = listing?.category || "";
    const subcategory = listing?.subcategory || "";
    const postType = cf.post_type || listing?.post_type || "";
    const isJob = category === "jobs"
        || subcategory === "job_offer" || subcategory === "job_seeker";
    const isService = category === "services";
    // Never another country's currency: explicit label, else the
    // listing's own country, else omit (see lib/currency).
    const currency = currencyLabelFor({
        currency: (isJob && cf.salary_currency) || listing?.currency || cf.salary_currency,
        currency_code: listing?.currency_code,
        country_code: listing?.country_code,
    });
    const price = num(listing?.price);
    let mode = PRICE_MODES.includes(cf.price_mode) ? cf.price_mode : null;
    if (!mode && (cf.negotiable === true || cf.negotiable === "yes")) {
        mode = "negotiable";
    }
    const base = { currency, currencyCode: currencyCodeFor(listing), mode, isJob, isService, postType, amount: null, amountMax: null, period: null };

    if (isJob) {
        const min = num(cf.salary_min) ?? num(cf.expected_salary_min)
            ?? num(cf.expected_salary) ?? price;
        const max = num(cf.salary_max) ?? num(cf.expected_salary_max);
        const period = PERIOD_KEYS[cf.salary_period] || null;
        if (min || max) {
            return { ...base, kind: "salary", amount: min || max, amountMax: min && max && max !== min ? max : null, period };
        }
        return { ...base, kind: "salary_unknown" };
    }

    if (mode === "free") return { ...base, kind: "free" };
    if (mode === "on_request") return { ...base, kind: "on_request" };

    if (isService) {
        const rate = price ?? num(cf.rate);
        const period = PERIOD_KEYS[cf.pricing_type] || null;
        if (rate) return { ...base, kind: "service_from", amount: rate, period };
        return { ...base, kind: "service_on_request" };
    }

    if (price) {
        return { ...base, kind: mode === "negotiable" ? "negotiable" : "fixed", amount: price };
    }
    // No price and no explicit mode: legacy «على السوم» for standard sale // i18n-data: source key rendered via tr()/t() or test fixture
    // categories only (jobs/services/free/on_request handled above).
    return { ...base, kind: "legacy_som" };
}

/** Offer + price-alert make sense only with a real, negotiable-or-fixed
 *  amount outside jobs/free/on_request. */
export function priceActionsAllowed(listing) {
    // Auctions take bids, not offers/alerts — never both at once.
    const cf = (listing && listing.custom_fields) || {};
    if (listing?.category === "auctions" || listing?.listing_format === "auction"
        || cf.is_auction === true || cf.is_auction === "yes") return false;
    const r = resolvePriceDisplay(listing);
    return ["fixed", "negotiable", "service_from"].includes(r.kind);
}

const LABEL_KINDS = {
    salary_unknown: "يُحدد بعد المقابلة", // i18n-data: source key rendered via tr()/t() or test fixture
    service_on_request: "حسب الطلب", // i18n-data: source key rendered via tr()/t() or test fixture
    on_request: "السعر عند التواصل", // i18n-data: source key rendered via tr()/t() or test fixture
    legacy_som: "على السوم", // i18n-data: source key rendered via tr()/t() or test fixture
};

export default function PriceDisplay({ listing, size = "card", className = "" }) {
    const { lang } = useI18n();
    const r = resolvePriceDisplay(listing);
    // Latin digits + grouping (86,500) per identity; NumberFlow
    // cannot render RTL locales, and the currency label is a
    // sibling, so the number itself is always an LTR island.
    const locales = animatedNumberLocales(lang);
    const maxFraction = currencyExponent(r.currencyCode) ?? 2;
    const formatOptions = { minimumFractionDigits: 0, maximumFractionDigits: maxFraction };
    const detail = size === "detail";
    const amountCls = detail
        ? "font-heading font-bold text-[24px] text-[var(--text)]"
        : size === "wide"
            ? "font-heading font-bold text-[19px] text-[var(--text)]"
            : "font-heading font-bold text-[19px] text-[var(--text)]";
    const mutedCls = detail
        ? "text-xl text-[var(--text-muted)] font-arabic"
        : "text-xs text-[var(--text-muted)] font-arabic";
    const subCls = detail
        ? "text-sm text-[var(--text-muted)] font-arabic-body"
        : "text-[11px] text-[var(--text-muted)] font-arabic-body";

    if (r.kind === "free") {
        return (
            <span data-testid="price-display" data-price-kind="free" className={`inline-flex items-center rounded-full bg-[var(--success)] text-[var(--on-success)] font-arabic font-bold ${detail ? "px-4 py-1.5 text-lg" : "px-2.5 py-0.5 text-xs"} ${className}`}>
                {tr("مجاني")}
            </span>
        );
    }
    if (LABEL_KINDS[r.kind]) {
        return (
            <span data-testid="price-display" data-price-kind={r.kind} className={`${mutedCls} ${className}`}>
                {tr(LABEL_KINDS[r.kind])}
            </span>
        );
    }
    return (
        <span data-testid="price-display" data-price-kind={r.kind} className={`inline-flex items-baseline gap-1 flex-wrap ${className}`}>
            {r.kind === "service_from" && <span className={subCls}>{tr("يبدأ من")}</span>}
            <span className={amountCls}>
                <AnimatedNumber value={r.amount} locales={locales}
                    formatOptions={formatOptions} eager={detail} />
                {r.amountMax ? (
                    <>{" – "}<AnimatedNumber value={r.amountMax}
                        locales={locales} formatOptions={formatOptions}
                        eager={detail} /></>
                ) : ""}
            </span>
            {r.currency && <span className={subCls}>{r.currency}</span>}
            {r.period && <span className={subCls}>/ {tr(r.period)}</span>}
            {r.kind === "negotiable" && (
                <span className={`${subCls} rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] px-2 py-0.5 font-arabic font-bold`}>
                    {tr("قابل للتفاوض")}
                </span>
            )}
        </span>
    );
}
