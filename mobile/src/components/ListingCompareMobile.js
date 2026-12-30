// S15 listing compare (mobile): 2-4 listings, photos + attribute
// table, sold/missing states, share link with ids+country.
import { useCallback, useEffect, useState } from "react";
import {
    View, Text, Image, ScrollView, TouchableOpacity, StyleSheet,
    Share, ActivityIndicator,
} from "react-native";
import api, { formatApiError } from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { colors } from "../theme";
import { SITE_URL } from "../siteConfig";
import {
    loadCompareIds, setCompareIds, clearCompare, syncCompareFromAccount,
} from "../compareStore";

export default function ListingCompareMobile({ navigation, routeIds, routeCountry }) {
    const { t } = useI18n();
    const { country } = useCountry();
    const cc = /^[A-Z]{2}$/.test(routeCountry || "") ? routeCountry : country;
    const [data, setData] = useState(null);
    const [state, setState] = useState("loading");
    const [error, setError] = useState("");

    const load = useCallback(async () => {
        setState("loading"); setError("");
        let ids = (routeIds || "").split(",").map((x) => x.trim()).filter(Boolean);
        if (ids.length >= 2) {
            await setCompareIds(ids.slice(0, 4));
        } else {
            await syncCompareFromAccount();
            ids = await loadCompareIds();
        }
        if (ids.length < 2) { setState("empty"); return; }
        try {
            const { data: payload } = await api.get("/compare/listings", {
                params: { ids: ids.slice(0, 4).join(","), country_code: cc },
            });
            setData(payload);
            setState("ready");
        } catch (e) {
            setError(formatApiError(e) || t("تعذر تحميل المقارنة حاليًا."));
            setState("error");
        }
    }, [routeIds, cc]);
    useEffect(() => { load(); }, [load]);

    if (state === "loading") return <ActivityIndicator color={colors.primary} />;
    if (state === "empty") {
        return <Text style={s.hint} testID="compare-empty">
            {t("اختر إعلانين إلى أربعة للمقارنة من زر المقارنة على البطاقة أو صفحة الإعلان")}
        </Text>;
    }
    if (state === "error") return <Text style={s.error}>{error}</Text>;
    const items = Array.isArray(data?.items) ? data.items : [];
    const missing = Array.isArray(data?.missing_ids) ? data.missing_ids : [];
    const attrKeys = Array.isArray(data?.attribute_keys) ? data.attribute_keys : [];
    const sharePath = data?.share_path
        || `/compare?ids=${items.map((i) => i.id).join(",")}${cc ? `&country_code=${cc}` : ""}`;
    const share = async () => {
        try {
            await Share.share({
                title: t("مقارنة إعلانات"),
                message: `${SITE_URL}${sharePath}`,
            });
        } catch (_) {}
    };
    const rows = [
        [t("السعر"), (i) => (i.price != null ? `${i.price} ${i.currency || ""}` : "—")],
        [t("المدينة"), (i) => i.city_name || i.city || "—"],
        [t("الفئة"), (i) => i.category_name || i.category || "—"],
        [t("الحالة"), (i) => i.status || "—"],
        ...attrKeys.map((k) => [k, (i) => {
            const v = i.attributes?.[k] ?? i.custom_fields?.[k];
            return v == null ? "—" : String(v);
        }]),
    ];
    return (
        <ScrollView horizontal={false} testID="listing-compare">
            <View style={s.headRow}>
                {items.map((i) => (
                    <TouchableOpacity key={i.id} style={s.headCell}
                        accessibilityRole="button"
                        onPress={() => navigation?.navigate?.("ListingDetail", { id: i.id })}>
                        {!!i.images?.[0] && (
                            <Image source={{ uri: i.images[0] }} style={s.img} />
                        )}
                        <Text style={s.headTitle} numberOfLines={2}>{i.title}</Text>
                        {i.status && i.status !== "active" && (
                            <Text style={s.sold}>{i.status === "sold" ? t("تم البيع") : i.status}</Text>
                        )}
                    </TouchableOpacity>
                ))}
            </View>
            {missing.length > 0 && (
                <Text style={s.missing} testID="compare-missing">
                    {t("إعلانات لم تعد متاحة")}: {missing.length}
                </Text>
            )}
            {rows.map(([label, fn]) => (
                <View key={label} style={s.row}>
                    <Text style={s.label}>{label}</Text>
                    {items.map((i) => (
                        <Text key={i.id} style={s.cell}>{fn(i)}</Text>
                    ))}
                </View>
            ))}
            <View style={s.actions}>
                <TouchableOpacity onPress={share} style={s.btn}
                    accessibilityRole="button" testID="compare-share">
                    <Text style={s.btnText}>{t("مشاركة المقارنة")}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={async () => { await clearCompare(); load(); }}
                    style={s.btnGhost} accessibilityRole="button" testID="compare-clear">
                    <Text style={s.btnGhostText}>{t("مسح المقارنة")}</Text>
                </TouchableOpacity>
            </View>
        </ScrollView>
    );
}

const s = StyleSheet.create({
    hint: { textAlign: "center", padding: 24, color: colors.textMuted, lineHeight: 20 },
    error: { color: "#DC2626", textAlign: "center", padding: 16 },
    headRow: { flexDirection: "row", gap: 8, marginBottom: 10 },
    headCell: { flex: 1 },
    img: { width: "100%", height: 90, borderRadius: 12, marginBottom: 6 },
    headTitle: { fontSize: 13, fontWeight: "800", color: colors.text },
    sold: { fontSize: 11, fontWeight: "800", color: "#DC2626" },
    missing: { fontSize: 12, color: "#DC2626", marginBottom: 8 },
    row: { flexDirection: "row", gap: 8, paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: colors.border },
    label: { width: 84, fontSize: 12, fontWeight: "800", color: colors.textMuted },
    cell: { flex: 1, fontSize: 12, color: colors.text },
    actions: { flexDirection: "row", gap: 8, marginTop: 14 },
    btn: { backgroundColor: colors.primary, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 16 },
    btnText: { color: "#fff", fontWeight: "800" },
    btnGhost: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 16 },
    btnGhostText: { color: colors.text, fontWeight: "700" },
});
