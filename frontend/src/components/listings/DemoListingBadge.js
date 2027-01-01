import { Link } from "react-router-dom";
import { Eye, Megaphone } from "lucide-react";
import { tr } from "@/contexts/I18nContext";

// Sample/demo listings (listings.is_demo, migration 0020): the badge
// is the whole point of seeding them — a sample must never read as a
// real seller's ad. Strict 1/true only, matching the workers stamp
// (0/1) and the legacy boolean payload; a malformed "1"/"false"
// string must neither badge a real listing nor un-badge a sample
// the server marked.
export function isDemoListing(listing) {
    return Boolean(listing) && typeof listing === "object"
        && (listing.is_demo === 1 || listing.is_demo === true);
}

export function DemoListingBadge({ listing, className = "" }) {
    if (!isDemoListing(listing)) return null;
    return (
        <span
            data-testid="demo-listing-badge"
            className={`inline-flex items-center gap-1 rounded-full bg-[var(--warning)] text-[var(--on-warning)] px-2.5 py-1 text-[12px] leading-4 font-black font-arabic shadow-sm ${className}`}
        >
            <Eye aria-hidden="true" className="w-3.5 h-3.5 shrink-0" />
            {tr("عيّنة للعرض — ليست للبيع")}
        </span>
    );
}

// Explicit notice on a sample (owner amendment 2027-01-01:
// messaging the sample account is allowed; phone, price offers
// and bidding are disabled). Routes the visitor to posting
// their own real listing too.
export function DemoListingNotice({ listing, testId = "demo-listing-notice" }) {
    if (!isDemoListing(listing)) return null;
    return (
        <div
            data-testid={testId}
            role="note"
            className="rounded-2xl border border-[var(--warning)]/60 bg-[var(--warning)]/10 px-4 py-3"
        >
            <DemoListingBadge listing={listing} />
            <p className="mt-2 text-sm font-bold font-arabic text-[var(--text)] leading-relaxed">
                {tr("هذا إعلان عيّنة لعرض شكل المنصة فقط وليس للبيع. يمكنك إرسال رسالة، لكن الهاتف وعروض الأسعار والمزايدة غير متاحة عليه.")}
            </p>
            <Link
                to="/post"
                data-testid="demo-post-listing-btn"
                className="mt-3 min-h-11 inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] px-4 py-2.5 font-bold text-sm font-arabic"
            >
                <Megaphone aria-hidden="true" className="w-4 h-4" />
                {tr("انشر إعلانك مجاناً")}
            </Link>
        </div>
    );
}

export default DemoListingBadge;
