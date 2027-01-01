// S15 buy-request market (mobile): browse open requests in the
// user's country and respond as a seller, optionally attaching one
// of my active listings. Mirrors the web market tab.
import { useCallback, useEffect, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, TextInput, TouchableOpacity, ActivityIndicator, ScrollView,
    StyleSheet, } from "react-native";
import api, { formatApiError } from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { colors } from "../theme";
import { useThemeMode } from "../ThemeContext";

export default function BuyMarketMobile({ navigation }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const { t } = useI18n();
    const { country } = useCountry();
    const [rows, setRows] = useState(null);
    const [error, setError] = useState("");
    const [openId, setOpenId] = useState(null);
    const [message, setMessage] = useState("");
    const [myListings, setMyListings] = useState([]);
    const [attachId, setAttachId] = useState(null);
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState({});
    const [hasMore, setHasMore] = useState(false);
    const [moreBusy, setMoreBusy] = useState(false);
    const [category, setCategory] = useState("");
    const [categories, setCategories] = useState([]);
    const [attachShown, setAttachShown] = useState(20);

    const load = useCallback(async () => {
        setError("");
        try {
            const { data } = await api.get("/buy-requests", {
                params: { country_code: country, limit: 50, offset: 0,
                    ...(category ? { category } : {}) },
            });
            const items = Array.isArray(data) ? data : (data?.items || []);
            setRows(items);
            setHasMore(items.length >= 50);
        } catch (e) {
            setRows([]);
            setHasMore(false);
            setError(formatApiError(e) || t("تعذر تحميل طلبات الشراء"));
        }
    }, [country, category]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => {
        let active = true;
        api.get("/meta/categories", { params: { country_code: country, view: "summary" } })
            .then(({ data }) => {
                if (!active) return;
                const items = Array.isArray(data) ? data : (data?.items || []);
                setCategories(items.filter((c) => c && (c.key || c.slug)));
            }).catch(() => {});
        return () => { active = false; };
    }, [country]);
    const loadMore = async () => {
        if (moreBusy || !hasMore || !rows) return;
        setMoreBusy(true);
        try {
            const { data } = await api.get("/buy-requests", {
                params: { country_code: country, limit: 50,
                    offset: rows.length,
                    ...(category ? { category } : {}) },
            });
            const items = Array.isArray(data) ? data : (data?.items || []);
            setRows((prev) => [...(prev || []),
                ...items.filter((r) => !(prev || [])
                    .some((x) => x.id === r.id))]);
            setHasMore(items.length >= 50);
        } catch (e) {
            setError(formatApiError(e) || t("تعذر تحميل طلبات الشراء"));
        } finally { setMoreBusy(false); }
    };

    const openRespond = async (id) => {
        setOpenId(id); setMessage(""); setAttachId(null); setAttachShown(20);
        try {
            const { data } = await api.get("/listings/me/mine", {
                params: { country_code: country, limit: 100 },
            });
            const items = Array.isArray(data) ? data : (data?.items || []);
            setMyListings(items.filter((l) => l.status === "active"));
        } catch (_) { setMyListings([]); }
    };
    const respond = async (id) => {
        if (busy || !message.trim()) return;
        setBusy(true);
        try {
            await api.post(`/buy-requests/${encodeURIComponent(id)}/respond`, {
                message: message.trim(),
                ...(attachId ? { listing_id: attachId } : {}),
            });
            setDone((d) => ({ ...d, [id]: true }));
            setOpenId(null);
            showFeedback(t("تم إرسال ردك لصاحب الطلب"));
        } catch (e) {
            showFeedback(formatApiError(e) || t("تعذر إرسال الرد"));
        } finally { setBusy(false); }
    };

    if (rows === null) return <ActivityIndicator color={palette.primary} />;
    return (
        <View testID="buy-market">
            {!!error && <Text style={s.error}>{error}</Text>}
            {categories.length > 0 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false}
                    testID="buy-market-categories"
                    contentContainerStyle={{ gap: 6, paddingBottom: 10 }}>
                    <TouchableOpacity testID="buy-market-cat-all"
                        accessibilityRole="button"
                        accessibilityLabel={t("كل الفئات")}
                        accessibilityState={{ selected: !category }}
                        onPress={() => setCategory("")}
                        style={[s.chip, !category && s.chipOn]}>
                        <Text style={s.chipText}>{t("كل الفئات")}</Text>
                    </TouchableOpacity>
                    {categories.map((c) => {
                        const key = c.key || c.slug;
                        return (
                            <TouchableOpacity key={key}
                                testID={`buy-market-cat-${key}`}
                                accessibilityRole="button"
                                accessibilityLabel={c.label || c.name_ar || key}
                                accessibilityState={{
                                    selected: category === key }}
                                onPress={() => setCategory(
                                    category === key ? "" : key)}
                                style={[s.chip, category === key && s.chipOn]}>
                                <Text style={s.chipText}>
                                    {c.label || c.name_ar || key}
                                </Text>
                            </TouchableOpacity>
                        );
                    })}
                </ScrollView>
            )}
            {rows.length === 0 && !error && (
                <Text style={s.hint}>{category
                    ? t("لا نتائج مطابقة")
                    : t("لا طلبات شراء مفتوحة في دولتك حاليًا")}</Text>
            )}
            {rows.map((r) => (
                <View key={r.id} style={s.card} testID={`buy-market-${r.id}`}>
                    <Text style={s.title}>{r.title}</Text>
                    <Text style={s.meta}>
                        {[r.category_name || r.category_slug || r.category,
                          r.city_name || r.city,
                          (r.budget_min || r.budget_max)
                              ? `${r.budget_min ?? ""} – ${r.budget_max ?? ""}` : ""]
                            .filter(Boolean).join(" · ")}
                    </Text>
                    {!!r.description && <Text style={s.body}>{r.description}</Text>}
                    {done[r.id] ? (
                        <Text style={s.done}>{t("أرسلت ردك على هذا الطلب")}</Text>
                    ) : openId === r.id ? (
                        <View>
                            <TextInput placeholderTextColor={palette.textMuted} value={message} onChangeText={setMessage}
                                placeholder={t("رسالتك للباحث عن المنتج")} accessibilityLabel={t("رسالتك للباحث عن المنتج")}
                                multiline maxLength={2000} style={s.input}
                                testID={`buy-respond-input-${r.id}`} />
                            {myListings.length > 0 && (
                                <View style={s.chips}>
                                    {myListings.slice(0, attachShown).map((l) => (
                                        <TouchableOpacity key={l.id}
                                            onPress={() => setAttachId(attachId === l.id ? null : l.id)}
                                            style={[s.chip, attachId === l.id && s.chipOn]}
                                            accessibilityRole="button"
                                            accessibilityState={{ selected: attachId === l.id }}>
                                            <Text style={s.chipText} numberOfLines={1}>{l.title}</Text>
                                        </TouchableOpacity>
                                    ))}
                                </View>
                            )}
                            {myListings.length > attachShown && (
                                <TouchableOpacity
                                    testID={`buy-attach-more-${r.id}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={t("عرض المزيد")}
                                    onPress={() => setAttachShown(
                                        (n) => n + 20)}
                                    style={s.btnGhost}>
                                    <Text style={s.btnGhostText}>
                                        {t("عرض المزيد")}
                                        {` (${attachShown} / ${myListings.length})`}
                                    </Text>
                                </TouchableOpacity>
                            )}
                            <View style={s.row}>
                                <TouchableOpacity disabled={busy || !message.trim()}
                                    onPress={() => respond(r.id)} style={s.btn}
                                    accessibilityRole="button" testID={`buy-respond-send-${r.id}`}>
                                    <Text style={s.btnText}>{busy ? t("جاري الإرسال…") : t("إرسال الرد")}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity onPress={() => setOpenId(null)}
                                    style={s.btnGhost} accessibilityRole="button">
                                    <Text style={s.btnGhostText}>{t("إلغاء")}</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    ) : (
                        <TouchableOpacity onPress={() => openRespond(r.id)}
                            style={s.btn} accessibilityRole="button"
                            testID={`buy-respond-open-${r.id}`}>
                            <Text style={s.btnText}>{t("لدي هذا المنتج — رد")}</Text>
                        </TouchableOpacity>
                    )}
                </View>
            ))}
            {hasMore && (
                <TouchableOpacity testID="buy-market-more"
                    accessibilityRole="button"
                    accessibilityLabel={t("عرض المزيد")}
                    accessibilityState={{ disabled: moreBusy, busy: moreBusy }}
                    disabled={moreBusy} onPress={loadMore} style={s.btn}>
                    <Text style={s.btnText}>
                        {moreBusy ? t("جاري التحميل...")
                            : `${t("عرض المزيد")} (${rows.length})`}
                    </Text>
                </TouchableOpacity>
            )}
        </View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    card: { borderWidth: 1, borderColor: palette.border, borderRadius: 16, padding: 14, marginBottom: 10, backgroundColor: palette.surface },
    title: { fontSize: 16, fontWeight: "800", color: palette.text },
    meta: { fontSize: 12, color: palette.textMuted, marginTop: 4 },
    body: { fontSize: 14, color: palette.textMuted, marginTop: 6, lineHeight: 19 },
    hint: { textAlign: "center", padding: 24, color: palette.textMuted },
    error: { color: palette.danger, textAlign: "center", padding: 12 },
    done: { color: palette.success, fontWeight: "800", marginTop: 8 },
    input: { borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 10, minHeight: 70, marginTop: 10, color: palette.text, textAlignVertical: "top" },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 },
    chip: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderColor: palette.border, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, maxWidth: "100%" },
    chipOn: { backgroundColor: palette.primary },
    chipText: { fontSize: 12, color: palette.text },
    row: { flexDirection: "row", gap: 8, marginTop: 10 },
    btn: { minHeight: 44, justifyContent: "center", backgroundColor: palette.primary, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, marginTop: 10, alignItems: "center" },
    btnText: { color: palette.onPrimary, fontWeight: "800" },
    btnGhost: { minHeight: 44, justifyContent: "center", borderWidth: 1, borderColor: palette.border, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, marginTop: 10 },
    btnGhostText: { color: palette.text, fontWeight: "700" },
});
