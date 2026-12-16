import { useCallback, useEffect, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import api from "../api";
import { colors, shadow } from "../theme";
import { useI18n } from "../I18nContext";
import MyListingPickerMobile from "./MyListingPickerMobile";

// Phase1 feature audit (mobile mirror of web SellerFeaturePanels):
// price-drop schedule list, per-listing offers, discovery profile and
// my location shares — backend features that had no UI.
export default function SellerFeaturePanelsMobile({ country, userId, navigation }) {
    const { t } = useI18n();
    const [drops, setDrops] = useState(null);
    const [shares, setShares] = useState(null);
    const [listingId, setListingId] = useState("");
    const [offers, setOffers] = useState(null);
    const [profile, setProfile] = useState(null);

    const loadShares = useCallback(() => {
        if (!userId) { setShares([]); return; }
        api.get("/chat/location-share")
            .then(({ data }) => setShares(Array.isArray(data) ? data : []))
            .catch(() => setShares([]));
    }, [userId]);

    useEffect(() => {
        if (!userId) { setDrops([]); setShares([]); return undefined; }
        let alive = true;
        api.get("/users/me/price-drop-schedules",
            { params: { country_code: country } })
            .then(({ data }) => { if (alive) setDrops(data.items || []); })
            .catch(() => { if (alive) setDrops([]); });
        loadShares();
        return () => { alive = false; };
    }, [country, loadShares, userId]);

    useEffect(() => {
        if (!listingId) { setOffers(null); setProfile(null); return; }
        let alive = true;
        api.get(`/listings/${listingId}/offers`,
            { params: { country_code: country } })
            .then(({ data }) => { if (alive) setOffers(Array.isArray(data) ? data : []); })
            .catch(() => { if (alive) setOffers([]); });
        api.get(`/listings/${listingId}/discovery-profile`)
            .then(({ data }) => { if (alive) setProfile(data); })
            .catch(() => { if (alive) setProfile(null); });
        return () => { alive = false; };
    }, [listingId, country]);

    const stopShare = async (id) => {
        try {
            await api.post(`/chat/location-share/${id}/stop`);
            loadShares();
        } catch (_) {}
    };

    return (
        <View style={{ gap: 16 }}>
            <View testID="dashboard-price-drops" style={[s.section, shadow.card]}>
                <Text style={s.title}>{t("جدولة تخفيض السعر تلقائيًا")}</Text>
                {drops === null ? <Text style={s.muted}>{t("جاري التحميل...")}</Text>
                    : drops.length === 0 ? <Text style={s.muted}>{t("لا جدولة تخفيض نشطة أو متوقفة")}</Text>
                    : drops.map((d) => (
                        <TouchableOpacity key={d.id} accessibilityRole="button"
                            accessibilityLabel={t("إعلان")}
                            onPress={() => navigation.navigate("ListingDetail", { id: d.listing_id })}>
                            <Text style={s.line}>
                                {d.pct}% · {d.interval_days} {t("يوم")} · {t("الحالة")}: {d.status}
                                {d.next_drop_at ? ` · ${t("التخفيض القادم")}: ${String(d.next_drop_at).slice(0, 10)}` : ""}
                            </Text>
                        </TouchableOpacity>
                    ))}
            </View>

            <View testID="dashboard-listing-offers" style={[s.section, shadow.card]}>
                <Text style={s.title}>{t("عروض إعلان محدد")}</Text>
                <MyListingPickerMobile value={listingId} onChange={setListingId} />
                {!!listingId && offers?.length === 0 && (
                    <Text style={s.muted}>{t("لا عروض على هذا الإعلان بعد")}</Text>
                )}
                {(offers || []).map((o) => (
                    <Text key={o.id} style={s.line}>
                        {Number(o.amount || 0).toLocaleString()} · {t("الحالة")}: {o.status}
                        {o.message ? ` · ${o.message}` : ""}
                    </Text>
                ))}
                {!!profile && (
                    <View testID="dashboard-discovery-profile">
                        <Text style={s.line}>
                            {t("جاهزية الظهور والاكتشاف")} · {t("درجة الجاهزية")}: {profile.quality_score}/100
                        </Text>
                        {(profile.missing || []).length > 0 && (
                            <Text style={s.muted}>
                                {t("نقاط تحتاج تحسينًا")}: {profile.missing.join(", ")}
                            </Text>
                        )}
                    </View>
                )}
            </View>

            <View testID="dashboard-location-shares" style={[s.section, shadow.card]}>
                <Text style={s.title}>{t("مشاركة الموقع (بعد إتمام الصفقة)")}</Text>
                {shares === null ? <Text style={s.muted}>{t("جاري التحميل...")}</Text>
                    : shares.length === 0 ? <Text style={s.muted}>{t("لا مشاركات موقع")}</Text>
                    : shares.map((sh) => (
                        <View key={sh.id} style={s.row}>
                            <Text style={s.line}>
                                {sh.active ? t("مشاركة نشطة") : t("انتهت المشاركة")}
                                {sh.expires_at ? ` · ${String(sh.expires_at).slice(0, 16).replace("T", " ")}` : ""}
                            </Text>
                            {!!sh.active && sh.sender_id === userId && (
                                <TouchableOpacity accessibilityRole="button"
                                    accessibilityLabel={t("إيقاف المشاركة")}
                                    testID={`stop-share-${sh.id}`}
                                    onPress={() => stopShare(sh.id)} style={s.stopBtn}>
                                    <Text style={s.stopText}>{t("إيقاف المشاركة")}</Text>
                                </TouchableOpacity>
                            )}
                        </View>
                    ))}
            </View>
        </View>
    );
}

const s = StyleSheet.create({
    section: {
        backgroundColor: colors.surface, borderWidth: 1,
        borderColor: colors.border, borderRadius: 20, padding: 16, gap: 8,
    },
    title: { color: colors.text, fontSize: 15, fontWeight: "900" },
    line: { color: colors.text, fontSize: 13 },
    muted: { color: colors.textMuted, fontSize: 13 },
    row: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
    stopBtn: {
        borderWidth: 1, borderColor: "#FCA5A5", borderRadius: 12,
        paddingHorizontal: 12, minHeight: 44, justifyContent: "center",
    },
    stopText: { color: "#DC2626", fontWeight: "800", fontSize: 12 },
});
