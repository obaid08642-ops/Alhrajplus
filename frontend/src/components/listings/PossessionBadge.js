import { Icon } from "../../components/ui";
import { tr } from "@/contexts/I18nContext";
import { possessionFresh } from "@/lib/trustSweep";

// Split out of TrustSweepBits.js so ListingCard (first paint) does not
// pull the detail/action blocks (16,763 B) into the home bundle for
// this badge. TrustSweepBits re-exports it for existing importers.

export function PossessionBadge({ listing }) {
    if (!possessionFresh(listing)) return null;
    return (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success)]/15 text-[var(--success)] px-2 py-0.5 text-[12px] font-bold font-arabic">
            <Icon name="badgeCheck" className="w-3.5 h-3.5" aria-hidden="true" />
            {tr("صورة حيازة حديثة")}
        </span>
    );
}
