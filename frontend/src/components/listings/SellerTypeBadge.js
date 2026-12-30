import { Store, User } from "lucide-react";
import { tr } from "@/contexts/I18nContext";

/**
 * Slice C individual/trader split. The server classifies from
 * declared/observable signals only (declared dealer/agent/company/
 * licence, configured storefront, >=10 active listings) — it is a
 * classification, never a verification claim, and the tooltip says
 * so. Renders nothing when the server could not classify honestly
 * (seller_type absent).
 */
export const SELLER_TYPE_LABELS = {
    individual: "فرد", // i18n-data: tr() key, translated in auto_translations.json
    trader: "تاجر", // i18n-data: tr() key, translated in auto_translations.json
};

export default function SellerTypeBadge({ sellerType, className = "" }) {
    // Object.hasOwn: prototype keys ("toString"/"constructor") from a
    // malformed payload must not pass as a real classification.
    if (typeof sellerType !== "string"
        || !Object.hasOwn(SELLER_TYPE_LABELS, sellerType)) return null;
    const extraClass = typeof className === "string"
        ? className.slice(0, 200) : "";
    const trader = sellerType === "trader";
    const Icon = trader ? Store : User;
    return (
        <span
            data-testid={`seller-type-${sellerType}`}
            title={tr("تصنيف مبني على إشارات معلنة كالمتجر وحجم الإعلانات — ليس توثيقًا")}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-black font-arabic ${trader
                ? "bg-[var(--warning)]/15 text-[var(--warning)] border border-[var(--warning)]/40"
                : "bg-[var(--surface-elevated)] text-[var(--text-muted)] border border-[var(--border)]"} ${extraClass}`}
        >
            <Icon aria-hidden="true" className="w-2.5 h-2.5" />
            {tr(SELLER_TYPE_LABELS[sellerType])}
        </span>
    );
}
