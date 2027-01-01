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
import { useThemeMode } from "../ThemeContext";
import { showFeedback } from "../feedbackStore";

export default function ListingCompareMobile({ navigation, routeIds, routeCountry }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const { t } = useI18n();
    const { country } = useCountry();
    const cc = /^[A-Z]{2}$/.test(routeCountry || "") ? routeCountry : country;
    const [data, setData] = useState(null);
    const [state, setState] = useState("loading");
    const [error, setError] = useState("");

    // Discover audit: viewing a shared compare link must never
    // overwrite the viewer's own set (web parity). Route ids are
    // only displayed; the store is written by explicit remove/clear.
    const [viewIds, setViewIds] = useState(null);
    const load = useCallback(async (overrideIds) => {
        setState("loading"); setError("");
        let ids = Array.isArray(overrideIds) ? overrideIds
            : [...new Set((routeIds || "").split(",").map((x) => x.trim()).filter(Boolean))].slice(0, 4);
        if (ids.length < 2 && !Array.isArray(overrideIds)) {
            await syncCompareFromAccount();
            ids = await loadCompareIds();
        }
        setViewIds(ids);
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

    if (state === "loading") return <ActivityIndicator color={palette.primary} />;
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
        } catch (_) {
            showFeedback(t("خطأ"), t("تعذر المشاركة؛ انسخ الرابط يدوياً."));
        }
    };
    const rows = [
        [t("السعر"), (i) => (i.price != null ? `${i.price} ${i.currency || ""}` : "—")],
        [t("المدينة"), (i) => i.city_name || i.city || "—"],
        [t("الفئة"), (i) => i.category_name || i.category || "—"],
        // Condition, not lifecycle status (status already badges
        // sold/paused in the header; "active" is not a condition).
        [t("الحالة"), (i) => i.condition || "—"],
        ...attrKeys.map((k) => [k, (i) => {
            const v = i.attributes?.[k] ?? i.custom_fields?.[k];
            return v == null ? "—" : String(v);
        }]),
    ];
    return (
        <ScrollView horizontal={false} testID="listing-compare">
            <View style={s.headRow}>
                {items.map((i) => (
                    <View key={i.id} style={s.headCell}>
                        <TouchableOpacity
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
                        <TouchableOpacity testID={`compare-remove-${i.id}`}
                            accessibilityRole="button"
                            accessibilityLabel={t("في المقارنة — إزالة")}
                            onPress={async () => {
                                const own = await loadCompareIds();
                                if (own.includes(String(i.id))) {
                                    await setCompareIds(own.filter((x) => x !== String(i.id)));
                                }
                                load((viewIds || []).filter((x) => String(x) !== String(i.id)));
                            }}
                            style={s.removeBtn}>
                            <Text style={s.removeText}>{t("في المقارنة — إزالة")}</Text>
                        </TouchableOpacity>
                    </View>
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
                <TouchableOpacity onPress={async () => { await clearCompare(); setData(null); load([]); }}
                    style={s.btnGhost} accessibilityRole="button" testID="compare-clear">
                    <Text style={s.btnGhostText}>{t("مسح المقارنة")}</Text>
                </TouchableOpacity>
            </View>
        </ScrollView>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    hint: { textAlign: "center", padding: 24, color: palette.textMuted, lineHeight: 20 },
    error: { color: palette.danger, textAlign: "center", padding: 16 },
    headRow: { flexDirection: "row", gap: 8, marginBottom: 10 },
    headCell: { flex: 1 },
    img: { width: "100%", height: 90, borderRadius: 12, marginBottom: 6 },
    headTitle: { fontSize: 14, fontWeight: "700", color: palette.text },
    sold: { fontSize: 12, fontWeight: "700", color: palette.danger },
    missing: { fontSize: 12, color: palette.danger, marginBottom: 8 },
    row: { flexDirection: "row", gap: 8, paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: palette.border },
    label: { width: 84, fontSize: 12, fontWeight: "700", color: palette.textMuted },
    cell: { flex: 1, fontSize: 12, color: palette.text },
    actions: { flexDirection: "row", gap: 8, marginTop: 14 },
    btn: { minHeight: 44, justifyContent: "center", backgroundColor: palette.primary, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 16 },
    btnText: { color: palette.onPrimary, fontWeight: "800" },
    btnGhost: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderColor: palette.border, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 16 },
    btnGhostText: { color: palette.text, fontWeight: "700" },
    removeBtn: { minHeight: 44, justifyContent: "center", marginTop: 6 },
    removeText: { color: palette.danger, fontWeight: "700", fontSize: 12 },
});
