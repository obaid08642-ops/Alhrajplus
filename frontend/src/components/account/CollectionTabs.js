import { Link } from "react-router-dom";
import { tr } from "@/contexts/I18nContext";

// Journey merge (2026-12-31): the eight account collections used to be
// eight isolated screens — switching from favorites to the watchlist
// meant going back to /profile and picking another menu row (2 taps +
// a full menu scan). They are one surface now: every collection page
// renders this tab bar, so switching is a single tap and the old URLs
// stay canonical deep links (notifications, footer, profile menu).
export const COLLECTION_TABS = [
    ["/my-listings", "إعلاناتي"], // i18n-data: tr() key
    ["/favorites", "المفضلة"], // i18n-data: tr() key
    ["/watchlist", "قائمة المتابعة"], // i18n-data: tr() key
    ["/following", "متابعاتي"], // i18n-data: tr() key
    ["/saved-searches", "الأبحاث المحفوظة"], // i18n-data: tr() key
    ["/price-alerts", "تنبيهات الأسعار"], // i18n-data: tr() key
    ["/offers", "العروض والمفاوضات"], // i18n-data: tr() key
    ["/hidden-listings", "الإعلانات المخفية"], // i18n-data: tr() key
];

export default function CollectionTabs({ active }) {
    return (
        <nav data-testid="collection-tabs" aria-label={tr("حسابي")}
            className="flex gap-2 mb-5 overflow-x-auto pb-1 -mx-1 px-1">
            {COLLECTION_TABS.map(([to, label]) => (
                <Link key={to} to={to} data-testid={`collection-tab-${to.slice(1)}`}
                    aria-current={active === to ? "page" : undefined}
                    className={`shrink-0 inline-flex items-center min-h-11 px-4 rounded-full text-xs font-arabic font-bold border transition-colors ${active === to
                        ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]"
                        : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)] hover:border-[var(--primary)]"}`}>
                    {tr(label)}
                </Link>
            ))}
        </nav>
    );
}
