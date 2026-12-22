import { ArrowLeftRight, CalendarClock, Film, Lock, Radio } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import { MODE_LABELS, isReserved, modeOf } from "@/lib/adjacent";

// Split out of AdjacentBits.js (34,663 bytes: detail blocks, reserve/
// rental/bundle/deal actions, live auction room) so the home/listing
// card first-paint bundle no longer pulls that whole module in for this
// one small badge. AdjacentBits re-exports ModeBadge for compatibility;
// card code imports it from here directly. No behaviour change.

export function ModeBadge({ listing }) {
    const mode = modeOf(listing);
    if (mode === "standard" && !isReserved(listing)
        && !listing?.short_video?.enabled) return null;
    return (
        <span className="flex flex-wrap gap-1">
            {mode !== "standard" && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] px-2 py-0.5 text-[10px] font-black font-arabic">
                    {mode === "barter"
                        ? <ArrowLeftRight className="w-3 h-3" />
                        : <CalendarClock className="w-3 h-3" />}
                    {tr(MODE_LABELS[mode])}
                </span>
            )}
            {isReserved(listing) && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-0.5 text-[10px] font-black font-arabic">
                    <Lock className="w-3 h-3" /> {tr("محجوز")}
                </span>
            )}
            {listing?.short_video?.enabled && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] px-2 py-0.5 text-[10px] font-black font-arabic">
                    <Film className="w-3 h-3" /> {tr("فيديو قصير")}
                </span>
            )}
            {listing?.live_room?.status === "live" && (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-600 text-white px-2 py-0.5 text-[10px] font-black font-arabic">
                    <Radio className="w-3 h-3" /> {tr("غرفة مزاد مباشرة")}
                </span>
            )}
        </span>
    );
}
