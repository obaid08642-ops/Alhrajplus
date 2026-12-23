import { BadgeCheck } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import { possessionFresh } from "@/lib/trustSweep";

// Split out of TrustSweepBits.js so ListingCard (first paint) does not
// pull the detail/action blocks (16,763 B) into the home bundle for
// this badge. TrustSweepBits re-exports it for existing importers.

export function PossessionBadge({ listing }) {
    if (!possessionFresh(listing)) return null;
    return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 text-[10px] font-black font-arabic">
            <BadgeCheck className="w-3 h-3" aria-hidden="true" />
            {tr("صورة حيازة حديثة")}
        </span>
    );
}
