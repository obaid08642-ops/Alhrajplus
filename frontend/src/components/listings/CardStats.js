import { Eye, Heart, Clock, MessageCircleReply } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import { cardStatsOf, giveawayBlockOf, GIVEAWAY_KIND_LABELS, RESPONSE_BUCKET_LABELS } from "@/lib/freeGrowth";
import { fill } from "@/lib/earnedCoins";

/** S32b card decision numbers: views / favorites / age / measured
 * seller response (with sample size). Absent data renders nothing. */
export function CardStatsLine({ listing }) {
    const stats = cardStatsOf(listing);
    if (!stats) return null;
    const parts = [];
    if (stats.views != null) parts.push(
        <span key="v" className="inline-flex items-center gap-0.5">
            <Eye className="w-3.5 h-3.5" />{stats.views} {tr("مشاهدة")}
        </span>);
    if (stats.favorites != null) parts.push(
        <span key="f" className="inline-flex items-center gap-0.5">
            <Heart className="w-3.5 h-3.5" />{stats.favorites} {tr("مفضلة")}
        </span>);
    if (stats.ageDays != null) parts.push(
        <span key="a" className="inline-flex items-center gap-0.5">
            <Clock className="w-3.5 h-3.5" />
            {stats.ageDays === 0 ? tr("نُشر اليوم")
                : fill(tr("عمر الإعلان {days} يوم"), { days: stats.ageDays })}
        </span>);
    if (stats.responseBucket) parts.push(
        <span key="r" className="inline-flex items-center gap-0.5">
            <MessageCircleReply className="w-3.5 h-3.5" />
            {tr(RESPONSE_BUCKET_LABELS[stats.responseBucket])}
            {` (${fill(tr("من {n} محادثة"), { n: stats.responseSamples })})`}
        </span>);
    if (!parts.length) return null;
    return (
        <div data-testid="card-stats"
            className="flex flex-wrap gap-x-2 gap-y-0.5 text-[12px] text-[var(--text-muted)] font-arabic-body mb-0.5">
            {parts}
        </div>
    );
}

/** Intentional-zero label: giveaway/reuse/donation, never legacy. */
export function GiveawayBadge({ listing }) {
    const block = giveawayBlockOf(listing);
    if (!block) return null;
    return (
        <span data-testid="giveaway-badge"
            className="inline-flex items-center gap-1 rounded-full bg-[var(--success)] text-[var(--on-success)] px-2 py-0.5 text-[12px] font-arabic font-bold mb-0.5">
            {tr(GIVEAWAY_KIND_LABELS[block.kind])}
            {block.claimed ? ` · ${tr("تم الاستلام")}` : ""}
            {block.pickupOnly && !block.claimed ? ` · ${tr("استلام شخصي")}` : ""}
        </span>
    );
}
