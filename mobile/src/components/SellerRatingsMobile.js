import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Star, Trash2 } from "lucide-react-native";
import api from "../api";
import { theme } from "../theme";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import {
    ratingIdOf, normRatingsPage, ratingPayload, ownRatingFor, mergeRatingItems,
} from "../sellerRatings";

// Seller ratings on the listing screen (mobile parity with web
// SellerRatings): aggregate + distribution + list from the backend,
// rate/edit your own rating for THIS listing (POST requires
// listing_id; re-rating edits your row), delete your own. Average
// stays null — "no ratings yet" — when nobody has rated.

const PAGE = 20;
const recordOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const errText = (e, fallback) => {
    const d = recordOf(recordOf(e).response).data;
    const msg = typeof recordOf(d).detail === "string"
        ? recordOf(d).detail.slice(0, 300) : "";
    return msg || fallback;
};

export default function SellerRatingsMobile(props) {
    const listing = recordOf(props && props.listing);
    const navigation = props && props.navigation;
    const { t: tFn } = useI18n();
    const t = (v) => {
        try {
            const r = typeof tFn === "function" ? tFn(v) : v;
            return typeof r === "string" ? r : v;
        } catch (_) { return v; }
    };
    const auth = recordOf(useAuth());
    const user = auth.user && typeof auth.user === "object"
        && !Array.isArray(auth.user) ? auth.user : null;

    const listingId = ratingIdOf(listing.id);
    const sellerId = ratingIdOf(listing.user_id
        || recordOf(listing.seller).id);
    const countryCode = typeof listing.country_code === "string"
        && /^[A-Za-z]{2}$/.test(listing.country_code)
        ? listing.country_code : "";
    const isSeller = Boolean(user) && ratingIdOf(user.id) !== null
        && ratingIdOf(user.id) === sellerId;

    const [items, setItems] = useState([]);
    const [aggregate, setAggregate] = useState(
        { count: 0, average: null, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [stars, setStars] = useState(5);
    const [body, setBody] = useState("");
    const [busy, setBusy] = useState(false);
    const [moreBusy, setMoreBusy] = useState(false);
    const seqRef = useRef(0);
    const busyRef = useRef(false);
    const own = ownRatingFor(items, user && user.id, listingId);

    const load = useCallback(async (offset = 0) => {
        if (!sellerId) { setLoading(false); return; }
        const seq = ++seqRef.current;
        setError("");
        try {
            const { data } = await api.get(
                `/sellers/${encodeURIComponent(sellerId)}/ratings`, {
                    params: { limit: PAGE, offset,
                        ...(countryCode ? { country_code: countryCode } : {}) },
                });
            if (seq !== seqRef.current) return;
            const page = normRatingsPage(data);
            setAggregate(page.aggregate);
            setItems((prev) => (offset
                ? mergeRatingItems(prev, page.items) : page.items));
        } catch (e) {
            if (seq === seqRef.current) {
                setError(errText(e, t("تعذر تنفيذ الإجراء")));
            }
        } finally {
            if (seq === seqRef.current) {
                setLoading(false);
                setMoreBusy(false);
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sellerId, countryCode]);

    useEffect(() => {
        setItems([]); setLoading(true); setError("");
        setStars(5); setBody("");
    }, [sellerId, listingId]);
    useEffect(() => { load(); }, [load]);

    const ownId = own ? own.id : null;
    useEffect(() => {
        if (own) { setStars(own.stars); setBody(own.body); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ownId]);

    if (!sellerId || !listingId) return null;

    const submit = async () => {
        const payload = ratingPayload({ listingId, stars, body });
        if (!payload || busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post(`/sellers/${encodeURIComponent(sellerId)}/ratings`,
                payload,
                { params: countryCode ? { country_code: countryCode } : {} });
            Alert.alert(t("شكراً لك!"));
            await load();
        } catch (e) {
            Alert.alert(t("خطأ"), errText(e, t("تعذر تنفيذ الإجراء")));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    const removeOwn = async () => {
        if (!own || busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.delete(`/seller-ratings/${encodeURIComponent(own.id)}`);
            setStars(5); setBody("");
            await load();
        } catch (e) {
            Alert.alert(t("خطأ"), errText(e, t("تعذر تنفيذ الإجراء")));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    const loadMore = () => {
        if (moreBusy) return;
        setMoreBusy(true);
        load(items.length);
    };

    return (
        <View testID="mobile-seller-ratings">
            <Text style={styles.sectionTitle}>
                {t("التقييمات")}
                {aggregate.average !== null
                    ? ` ${aggregate.average} (${aggregate.count})` : ""}
            </Text>

            {aggregate.count > 0 && (
                <View style={styles.distribution}
                    testID="mobile-seller-ratings-distribution">
                    {[5, 4, 3, 2, 1].map((star) => (
                        <View key={star} style={styles.distRow}>
                            <Text style={styles.distStar}>{star}</Text>
                            <View style={styles.distTrack}>
                                <View style={[styles.distFill, {
                                    width: `${Math.round(
                                        (aggregate.distribution[star]
                                            / aggregate.count) * 100)}%`,
                                }]} />
                            </View>
                            <Text style={styles.distCount}>
                                {aggregate.distribution[star]}
                            </Text>
                        </View>
                    ))}
                </View>
            )}

            {!isSeller && (user ? (
                <View style={styles.form}>
                    <Text style={styles.formTitle}>{t("قيّم البائع")}</Text>
                    <View style={styles.starsRow}>
                        {[1, 2, 3, 4, 5].map((n) => (
                            <TouchableOpacity key={n}
                                onPress={() => setStars(n)}
                                accessibilityRole="button"
                                accessibilityLabel={`${n}/5`}
                                accessibilityState={{ selected: n === stars }}
                                testID={`mobile-seller-rate-star-${n}`}
                                style={styles.starBtn}>
                                <Star size={28}
                                    color={n <= stars ? "#F59E0B"
                                        : theme.colors.textMuted}
                                    fill={n <= stars ? "#F59E0B" : "transparent"} />
                            </TouchableOpacity>
                        ))}
                    </View>
                    <TextInput value={body} maxLength={1000} multiline
                        onChangeText={(v) => setBody(
                            typeof v === "string" ? v.slice(0, 1000) : "")}
                        placeholder={t("اكتب تعليقك (اختياري)")}
                        accessibilityLabel={t("اكتب تعليقك (اختياري)")}
                        placeholderTextColor={theme.colors.textMuted}
                        style={styles.input} testID="mobile-seller-rating-body" />
                    <View style={styles.formActions}>
                        <TouchableOpacity onPress={submit} disabled={busy}
                            accessibilityRole="button"
                            accessibilityLabel={t("إرسال")}
                            accessibilityState={{ disabled: busy, busy }}
                            style={[styles.submit, busy && { opacity: 0.5 }]}
                            testID="mobile-seller-rating-submit">
                            <Text style={styles.submitText}>
                                {busy ? t("جاري التحميل...") : t("إرسال")}
                            </Text>
                        </TouchableOpacity>
                        {own && (
                            <TouchableOpacity onPress={removeOwn}
                                disabled={busy}
                                accessibilityRole="button"
                                accessibilityLabel={t("حذف")}
                                style={[styles.deleteBtn, busy && { opacity: 0.5 }]}
                                testID="mobile-seller-rating-delete">
                                <Trash2 size={14} color="#DC2626" />
                                <Text style={styles.deleteText}>{t("حذف")}</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                </View>
            ) : (
                <TouchableOpacity
                    onPress={() => {
                        try { navigation && navigation.navigate
                            && navigation.navigate("Login", { returnTo: "ListingDetail", returnParams: { id: listingId } }); } catch (_) {}
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t("سجل الدخول لكتابة تعليق")}
                    style={styles.login}>
                    <Text style={styles.loginText}>
                        {t("سجل الدخول لكتابة تعليق")}
                    </Text>
                </TouchableOpacity>
            ))}

            {error ? (
                <View style={styles.errorRow}>
                    <Text style={styles.errorText}>{error}</Text>
                    <TouchableOpacity onPress={() => load()}
                        accessibilityRole="button"
                        accessibilityLabel={t("إعادة المحاولة")}>
                        <Text style={styles.retry}>{t("إعادة المحاولة")}</Text>
                    </TouchableOpacity>
                </View>
            ) : loading ? null : items.length === 0 ? (
                <Text style={styles.empty}>{t("لا توجد تقييمات بعد")}</Text>
            ) : (
                <View>
                    {items.map((r) => (
                        <View key={r.id} style={styles.card}>
                            <View style={styles.meta}>
                                <Text style={styles.author}>
                                    {r.buyer.display_name || t("مستخدم")}
                                </Text>
                                <Text style={styles.starsText}
                                    accessibilityLabel={`${r.stars}/5`}>
                                    {"★".repeat(r.stars)}
                                </Text>
                            </View>
                            {r.body ? (
                                <Text style={styles.body}>{r.body}</Text>
                            ) : null}
                        </View>
                    ))}
                    {items.length < aggregate.count && (
                        <TouchableOpacity onPress={loadMore}
                            disabled={moreBusy}
                            accessibilityRole="button"
                            accessibilityLabel={t("عرض المزيد")}
                            style={[styles.more, moreBusy && { opacity: 0.5 }]}
                            testID="mobile-seller-ratings-more">
                            <Text style={styles.moreText}>
                                {moreBusy ? t("جاري التحميل...")
                                    : t("عرض المزيد")}
                            </Text>
                        </TouchableOpacity>
                    )}
                </View>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    sectionTitle: { marginTop: 18, marginBottom: 8, color: theme.colors.text, fontWeight: "900", fontSize: 16 },
    distribution: { marginBottom: 12, gap: 4 },
    distRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    distStar: { width: 14, color: theme.colors.textMuted, fontSize: 12 },
    distTrack: { flex: 1, height: 8, borderRadius: 999, backgroundColor: theme.colors.surfaceElevated, overflow: "hidden" },
    distFill: { height: "100%", backgroundColor: "#F59E0B" },
    distCount: { width: 32, color: theme.colors.textMuted, fontSize: 12 },
    form: { marginBottom: 12, gap: 8 },
    formTitle: { color: theme.colors.text, fontWeight: "800", fontSize: 14 },
    starsRow: { flexDirection: "row", gap: 4 },
    starBtn: { minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
    input: { minHeight: 44, maxHeight: 110, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: theme.colors.surfaceElevated, color: theme.colors.text, textAlign: "right" },
    formActions: { flexDirection: "row", gap: 8 },
    submit: { minHeight: 48, borderRadius: 14, paddingHorizontal: 20, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.primary },
    submitText: { color: theme.colors.primaryFg, fontWeight: "900" },
    deleteBtn: { minHeight: 48, borderRadius: 14, paddingHorizontal: 16, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surfaceElevated },
    deleteText: { color: "#DC2626", fontWeight: "800" },
    login: { minHeight: 48, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surfaceElevated, marginBottom: 12 },
    loginText: { color: theme.colors.primary, fontWeight: "800" },
    errorRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
    errorText: { flex: 1, color: "#DC2626", fontSize: 12 },
    retry: { color: theme.colors.primary, fontWeight: "800", padding: 12 },
    empty: { color: theme.colors.textMuted, fontSize: 13 },
    card: { borderRadius: 16, padding: 12, marginBottom: 8, backgroundColor: theme.colors.surfaceElevated },
    meta: { flexDirection: "row", alignItems: "center", gap: 8 },
    author: { color: theme.colors.text, fontWeight: "800", fontSize: 12 },
    starsText: { color: "#F59E0B", fontSize: 12 },
    body: { marginTop: 4, color: theme.colors.text, fontSize: 13 },
    more: { minHeight: 48, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surfaceElevated },
    moreText: { color: theme.colors.primary, fontWeight: "800" },
});
