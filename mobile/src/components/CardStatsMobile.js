import { View, Text } from "react-native";
import { useI18n } from "../I18nContext";
import { colors } from "../theme";
import { fill } from "../earnedCoins";
import {
    cardStatsOf, giveawayBlockOf,
    GIVEAWAY_KIND_LABELS, RESPONSE_BUCKET_LABELS,
} from "../freeGrowth";

// S32b card decision numbers (mobile mirror of web CardStats).
export function CardStatsLineMobile({ listing }) {
    const { t } = useI18n();
    const stats = cardStatsOf(listing);
    if (!stats) return null;
    const parts = [];
    if (stats.views != null) parts.push(`${stats.views} ${t("مشاهدة")}`);
    if (stats.favorites != null) parts.push(`${stats.favorites} ${t("مفضلة")}`);
    if (stats.ageDays != null) parts.push(stats.ageDays === 0
        ? t("نُشر اليوم")
        : fill(t("عمر الإعلان {days} يوم"), { days: stats.ageDays }));
    if (stats.responseBucket) parts.push(
        `${t(RESPONSE_BUCKET_LABELS[stats.responseBucket])} (${fill(t("من {n} محادثة"), { n: stats.responseSamples })})`);
    if (!parts.length) return null;
    return (
        <Text testID="card-stats"
            style={{ fontSize: 11, color: colors.textMuted, marginBottom: 2 }}>
            {parts.join(" · ")}
        </Text>
    );
}

export function GiveawayBadgeMobile({ listing }) {
    const { t } = useI18n();
    const block = giveawayBlockOf(listing);
    if (!block) return null;
    return (
        <View testID="giveaway-badge" style={{
            alignSelf: "flex-start", backgroundColor: colors.success,
            borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2,
            marginBottom: 3, minHeight: 22, justifyContent: "center",
        }}>
            <Text style={{ color: colors.onSuccess, fontSize: 11, fontWeight: "700" }}>
                {t(GIVEAWAY_KIND_LABELS[block.kind])}
                {block.claimed ? ` · ${t("تم الاستلام")}` : ""}
                {block.pickupOnly && !block.claimed ? ` · ${t("استلام شخصي")}` : ""}
            </Text>
        </View>
    );
}
