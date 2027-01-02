import { Link } from "react-router-dom";
import { tr, useI18n } from "@/contexts/I18nContext";
import { ShaaryMark } from "@/components/ui";

/**
 * Footer (batch-4 design proposal, implemented): on large screens
 * the floating bottom bar is hidden (BottomNav is lg:hidden) and
 * this footer carries the same primary destinations plus the
 * legal/safety/company links that previously lived only inside the
 * profile menu. Mobile keeps the app-style bottom bar AND gets this
 * footer in a compact two-column form above it — browser inspection
 * found legal/company links unreachable from mobile pages without
 * opening the profile menu. App.js withholds it on own-CTA routes
 * (map/post/chat/reels/listing) where it would push their frames.
 * The honest intermediary line mirrors the terms: the platform
 * never receives or holds deal money.
 */
const COLUMNS = [
    {
        title: "روابط سريعة", // i18n-data: tr() key
        links: [
            ["/", "الرئيسية"], // i18n-data: tr() key
            ["/reels", "قصص"], // i18n-data: tr() key
            ["/post", "أضف إعلان"], // i18n-data: tr() key
            ["/chat", "رسائلي"], // i18n-data: tr() key
            ["/profile", "حسابي"], // i18n-data: tr() key
        ],
    },
    {
        title: "حسابي", // i18n-data: tr() key
        links: [
            ["/favorites", "المفضلة"], // i18n-data: tr() key
            ["/my-listings", "إعلاناتي"], // i18n-data: tr() key
            ["/seller-dashboard", "لوحة البائع"], // i18n-data: tr() key
            ["/free", "القسم المجاني — عطاء وإعادة استخدام"], // i18n-data: tr() key
            ["/entities", "المعارض والوكالات — مجانًا"], // i18n-data: tr() key
            ["/my-reports", "بلاغاتي"], // i18n-data: tr() key
            ["/price-alerts", "تنبيهات الأسعار"], // i18n-data: tr() key
        ],
    },
    {
        title: "الشركة والدعم", // i18n-data: tr() key
        links: [
            ["/about", "عن التطبيق"], // i18n-data: tr() key
            ["/safety", "مركز السلامة"], // i18n-data: tr() key
            ["/guides", "أدلة الشراء"], // i18n-data: tr() key
            ["/contact", "تواصل معنا"], // i18n-data: tr() key
            ["/download", "حمّل التطبيق"], // i18n-data: tr() key
        ],
    },
    {
        title: "قانوني", // i18n-data: tr() key
        links: [
            ["/terms", "الشروط والأحكام"], // i18n-data: tr() key
            ["/privacy", "سياسة الخصوصية"], // i18n-data: tr() key
            ["/refunds", "سياسة المجانية وعدم الدفع"], // i18n-data: tr() key
        ],
    },
];

export default function Footer() {
    const { isRTL } = useI18n();
    return (
        <footer
            data-testid="desktop-footer"
            dir={isRTL ? "rtl" : "ltr"}
            className="block mt-12 border-t border-[var(--border)] bg-[var(--surface)] overflow-x-clip"
        >
            <div className="mx-auto max-w-7xl px-4 sm:px-6 py-8 lg:py-10 grid grid-cols-2 lg:grid-cols-5 gap-x-4 gap-y-8 lg:gap-8">
                <div className="col-span-2 lg:col-span-1 min-w-0">
                    <Link to="/" className="flex min-h-[48px] items-center gap-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]" data-testid="footer-logo">
                        <ShaaryMark size={36} />
                        <span className="font-arabic font-black text-lg text-[var(--text)]">{tr("شاري")}</span>
                    </Link>
                    <p className="mt-3 font-arabic font-bold text-sm text-[var(--text)]">{tr("بنقرب البايع بالشاري")}</p>
                    <p className="mt-0.5 text-xs font-arabic-body text-[var(--text-muted)]">{tr("عندنا البايع والشاري")}</p>
                    <p className="mt-3 text-xs leading-relaxed font-arabic-body text-[var(--text-muted)]">
                        {tr("منصة وسيطة فقط: لا نستلم ولا نحتفظ بأموال الصفقات، والبيع والشراء يتم مباشرة بين الطرفين.")}
                    </p>
                </div>
                {COLUMNS.map((col) => (
                    <nav key={col.title} aria-label={tr(col.title)} className="min-w-0">
                        <h2 className="font-arabic font-bold text-sm text-[var(--text)] mb-3">{tr(col.title)}</h2>
                        <ul>
                            {col.links.map(([to, label]) => (
                                <li key={to}>
                                    <Link
                                        to={to}
                                        className="flex min-h-[48px] items-center rounded-lg text-sm font-arabic-body text-[var(--text-muted)] hover:text-[var(--primary-text)] transition-colors break-words [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                                    >
                                        {tr(label)}
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    </nav>
                ))}
            </div>
            <div className="border-t border-[var(--border)]">
                <div className="mx-auto max-w-7xl px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs font-arabic-body text-[var(--text-muted)]">
                    <span className="min-w-0 break-words">© {new Date().getFullYear()} {tr("شاري")} — {tr("جميع الحقوق محفوظة")}</span>
                    <span className="min-w-0 break-words">{tr("النشر مجاني وغير محدود")}</span>
                    <span data-testid="data-attribution" className="min-w-0 break-words [overflow-wrap:anywhere]">
                        {tr("بيانات الخرائط والمواقع")}: ©{" "}
                        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">OpenStreetMap</a>
                        {" "}(ODbL) ·{" "}
                        <a href="https://www.geonames.org" target="_blank" rel="noreferrer" className="underline">GeoNames</a>
                        {" "}(CC BY 4.0) · OpenFreeMap
                    </span>
                </div>
            </div>
        </footer>
    );
}
