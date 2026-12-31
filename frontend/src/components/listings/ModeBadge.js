import { ArrowLeftRight, CalendarClock, Film, Lock, Radio } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import { MODE_LABELS, isReserved, modeOf } from "@/lib/adjacent";

// Split out of AdjacentBits.js (34,737 bytes: detail blocks, reserve/
// rental/bundle/deal actions, live auction room) so the home/listing
// card first-paint bundle no longer pulls that whole module in for this
// one small badge. AdjacentBits re-exports ModeBadge for compatibility;
// card code imports it from here directly. No behaviour change.

export function ModeBadge({ listing }) {
    const mode = modeOf(listing);
    // Strict true only: a malformed "false"/1 from the payload must
    // not badge a listing as having a short video.
    const hasShortVideo = listing?.short_video?.enabled === true;
    const isLive = listing?.live_room?.status === "live";
    if (mode === "standard" && !isReserved(listing)
        && !hasShortVideo && !isLive) return null;
    return (
        <span className="flex flex-wrap gap-1">
            {mode !== "standard" && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--primary)]/10 text-[var(--primary-text)] px-2 py-0.5 text-[12px] font-bold font-arabic">
                    {mode === "barter"
                        ? <ArrowLeftRight aria-hidden="true" className="w-3.5 h-3.5" />
                        : <CalendarClock aria-hidden="true" className="w-3.5 h-3.5" />}
                    {tr(MODE_LABELS[mode])}
                </span>
            )}
            {isReserved(listing) && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--warning)]/15 text-[var(--warning)] px-2 py-0.5 text-[12px] font-bold font-arabic">
                    <Lock aria-hidden="true" className="w-3.5 h-3.5" /> {tr("محجوز")}
                </span>
            )}
            {hasShortVideo && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] px-2 py-0.5 text-[12px] font-bold font-arabic">
                    <Film aria-hidden="true" className="w-3.5 h-3.5" /> {tr("فيديو قصير")}
                </span>
            )}
            {isLive && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--danger)] text-[var(--on-danger)] px-2 py-0.5 text-[12px] font-bold font-arabic">
                    <Radio aria-hidden="true" className="w-3.5 h-3.5" /> {tr("غرفة مزاد مباشرة")}
                </span>
            )}
        </span>
    );
}
