/**
 * Public seller profile — info + rating + their listings.
 * Tapped from the seller card on any listing detail.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, ScrollView, FlatList, TouchableOpacity, StyleSheet, ActivityIndicator, Alert, TextInput, Modal, KeyboardAvoidingView, Platform, Image } from "react-native";
import api from "../api";
import { theme } from "../theme";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import ListingCard from "../components/ListingCard";
import { thumbUrl } from "../imageUrl";
import {
  SERIOUSNESS_LEVEL_LABELS, VERIFICATION_LEVEL_LABELS,
  VERIFICATION_STATUS_LABELS, labelOf,
} from "../trustSweep";
import { BadgeCheck, Star, MessageCircle } from "lucide-react-native";
export default function SellerProfileScreen({
  route,
  navigation
}) {
  const { t } = useI18n();
  const { palette } = useThemeMode();
  const {
    sellerId
  } = route.params || {};
  
  const {
    user
  } = useAuth();
  const [seller, setSeller] = useState(null);
  const [listings, setListings] = useState([]);
  const [listingTotal, setListingTotal] = useState(0);
  const [ratings, setRatings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [following, setFollowing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [showRate, setShowRate] = useState(false);
  const [stars, setStars] = useState(5);
  const [comment, setComment] = useState("");
  // D8: a 404 (seller gone) and a load failure (network/5xx) are different
  // states — only the latter gets a retry, and neither renders as the old
  // generic "no data" for the whole profile.
  const [loadState, setLoadState] = useState("loading"); // loading|ready|not_found|error
  const loadSeqRef = useRef(0);
  const userId = user?.id || null;
  const load = useCallback(async () => {
    if (!sellerId) { setLoadState("not_found"); setLoading(false); return; }
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadState("loading");
    try {
      const sRes = await api.get(`/sellers/${sellerId}`);
      if (seq !== loadSeqRef.current) return;
      setSeller(sRes.data);
      setLoadState("ready");
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setSeller(null);
      setLoadState(e?.response?.status === 404 ? "not_found" : "error");
      setLoading(false);
      return;
    }
    // Listings/ratings/follow/block are best-effort: their failure must not
    // blank a profile that loaded fine.
    const [lRes, rRes] = await Promise.allSettled([
      api.get(`/sellers/${sellerId}/listings`, { params: { limit: 20 } }),
      api.get(`/sellers/${sellerId}/ratings`, { params: { limit: 20 } }),
    ]);
    if (seq !== loadSeqRef.current) return;
    if (lRes.status === "fulfilled") {
      setListings(lRes.value.data?.items || []);
      setListingTotal(Number(lRes.value.data?.total || 0));
    }
    if (rRes.status === "fulfilled") setRatings(rRes.value.data || []);
    if (userId) {
      try {
        const fs = await api.get(`/sellers/${sellerId}/follow-status`);
        if (seq === loadSeqRef.current) setFollowing(!!fs.data?.following);
      } catch (_) {}
      try {
        const bs = await api.get(`/blocks/${sellerId}/status`);
        if (seq === loadSeqRef.current) setBlocked(!!bs.data?.blocked);
      } catch (_) {}
    }
    if (seq === loadSeqRef.current) setLoading(false);
  }, [sellerId, userId]);
  useEffect(() => { load(); }, [load]);
  const toggleFollow = async () => {
    if (!user) {
      navigation.navigate("Login");
      return;
    }
    try {
      const {
        data
      } = await api.post(`/sellers/${sellerId}/follow`);
      setFollowing(!!data?.following);
    } catch (_) {
      Alert.alert(t("خطأ"), t("حدث خطأ. حاول مرة أخرى."));
    }
  };
  const loadMoreListings = async () => {
    setLoadingMore(true);
    try {
      const { data } = await api.get(`/sellers/${sellerId}/listings`, {
        params: { limit: 20, skip: listings.length },
      });
      const next = data?.items || [];
      setListings((prev) => [...prev, ...next.filter(
        (n) => !prev.some((x) => x.id === n.id))]);
      setListingTotal(Number(data?.total || listingTotal));
    } catch (_) {} finally { setLoadingMore(false); }
  };
  const submitRating = async () => {
    try {
      await api.post(`/sellers/${sellerId}/ratings`, {
        stars,
        comment
      });
      Alert.alert(t("شكراً لك!"));
      setShowRate(false);
      const r = await api.get(`/sellers/${sellerId}/ratings`, {
        params: {
          limit: 20
        }
      });
      setRatings(r.data || []);
      const latestSeller = await api.get(`/sellers/${sellerId}`);
      setSeller(latestSeller.data);
    } catch (e) {
      Alert.alert(t("خطأ"), e.response?.data?.detail || t("حدث خطأ. حاول مرة أخرى."));
    }
  };
  if (loading && !seller) return <View style={s.center} testID="seller-profile-screen"><ActivityIndicator color={theme.colors.primary} /></View>;
  if (!seller && loadState === "not_found") return <View style={s.center} testID="seller-not-found"><Text style={{
      color: theme.colors.text
    }}>{t("البائع غير موجود")}</Text></View>;
  if (!seller) return <View style={s.center} testID="seller-load-error">
      <Text style={{ color: theme.colors.text }}>{t("تعذر تحميل ملف البائع")}</Text>
      <TouchableOpacity onPress={load} testID="seller-retry" style={[s.actionBtn, { marginTop: 14 }]}>
        <Text style={s.actionText}>{t("إعادة المحاولة")}</Text>
      </TouchableOpacity>
    </View>;
  return <ScrollView style={[s.wrap, { backgroundColor: palette.bg }]} testID="seller-profile-screen">
            <View style={[s.header, { paddingTop: 18 }]}>
                <View style={s.avatar}>{(seller.store_logo || seller.avatar_url) ? <Image source={{ uri: thumbUrl(seller.store_logo || seller.avatar_url, 300) }} style={{ width: 80, height: 80, borderRadius: 40 }} accessibilityLabel={seller.store_name || seller.name || ""} /> : <Text style={s.avatarText}>{seller.name?.[0] || "U"}</Text>}</View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Text style={s.name}>{seller.store_name || seller.name}</Text>{seller.verified ? <BadgeCheck size={18} color="#059669" accessibilityLabel={t("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")} testID="seller-verified-badge" /> : null}</View>
                {blocked && <Text style={[s.muted, { color: "#DC2626", fontWeight: "800" }]} testID="seller-blocked-status">{t("هذا المستخدم محظور")}</Text>}
                {(seller.store_description || seller.bio) ? <Text style={s.bio}>{seller.store_description || seller.bio}</Text> : null}
                {seller.store_slug ? <Text style={s.muted}>{seller.store_slug}</Text> : null}
                {(seller.city || seller.created_at) ? <Text style={s.muted}>{[seller.city, seller.created_at ? `${t("عضو منذ")} ${new Date(seller.created_at).getFullYear()}` : null].filter(Boolean).join(" · ")}</Text> : null}
                {seller.verified ? <Text style={[s.muted, { color: "#059669", fontWeight: "800" }]}>{t("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")}</Text> : null}
                <View style={s.stats}>
                    <View style={s.stat}><Text style={s.statNum}>{seller.rating_avg || "—"}</Text><View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}><Star size={11} color={theme.colors.textMuted} /><Text style={s.statLbl}>{t("التقييم")}</Text></View></View>
                    <View style={s.stat}><Text style={s.statNum}>{seller.rating_count || 0}</Text><Text style={s.statLbl}>{t("تقييمات")}</Text></View>
                    <View style={s.stat}><Text style={s.statNum}>{seller.followers || 0}</Text><Text style={s.statLbl}>{t("متابعون")}</Text></View>
                    <View style={s.stat}><Text style={s.statNum}>{listingTotal || listings.length}</Text><Text style={s.statLbl}>{t("إعلانات")}</Text></View>
                </View>
                {(!user || user.id !== sellerId) && <View style={s.actionRow}>
                        <TouchableOpacity onPress={toggleFollow} style={[s.actionBtn, following && s.actionBtnActive]} testID="mobile-follow-btn">
                            <Text style={[s.actionText, following && s.actionTextActive]}>{following ? t("متابَع") : t("متابعة")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => !user ? navigation.navigate("Login") : setShowRate(true)} style={[s.actionBtn, { flexDirection: "row", alignItems: "center", gap: 5 }]} testID="mobile-rate-btn">
                            <Star size={15} color={theme.colors.text} /><Text style={s.actionText}>{t("تقييم")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("مراسلة البائع")} onPress={() => !user ? navigation.navigate("Login") : navigation.navigate("Chat", {
          to: sellerId,
          seller_id: sellerId,
          seller_name: seller.name,
        })} style={[s.actionBtn, {
          backgroundColor: theme.colors.primary
        }]} testID="mobile-chat-seller-btn">
                            <MessageCircle size={18} color={theme.colors.primaryFg} />
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => {
          Alert.alert(t("خيارات"), "", [{
            text: t("الإبلاغ"),
            onPress: async () => {
              try {
                await api.post("/reports", {
                  target_type: "user",
                  target_id: sellerId,
                  reason: "inappropriate"
                });
                Alert.alert(t("تم استلام بلاغك"));
              } catch (_) {}
            }
          }, {
            text: blocked ? t("إلغاء حظر المستخدم") : t("حظر"),
            style: blocked ? "default" : "destructive",
            onPress: async () => {
              try {
                if (blocked) {
                  await api.delete(`/blocks/${sellerId}`);
                  setBlocked(false);
                  Alert.alert(t("تم إلغاء حظر المستخدم"));
                } else {
                  await api.post(`/blocks/${sellerId}`);
                  setBlocked(true);
                  Alert.alert(t("تم الحظر"));
                }
              } catch (_) {
                Alert.alert(t("خطأ"), blocked ? t("تعذر إلغاء الحظر") : t("تعذر الحظر"));
              }
            }
          }, {
            text: t("إلغاء"),
            style: "cancel"
          }]);
        }} style={s.actionBtn} testID="mobile-seller-more">
                            <Text style={s.actionText}>⋮</Text>
                        </TouchableOpacity>
                    </View>}
            </View>

            {(seller?.verification?.levels || []).length > 0 && (
              <View>
                <Text style={s.sectionTitle}>{t("مستويات توثيق البائع")}</Text>
                {seller.verification.levels.map(level => (
                  <Text key={level.key} style={s.muted}>
                    {t(labelOf(VERIFICATION_LEVEL_LABELS, level.key) || level.key)}
                    {": "}
                    {t(labelOf(VERIFICATION_STATUS_LABELS, level.status) || level.status)}
                    {level.key === "licence" && level.number_masked ? ` ${level.number_masked}` : ""}
                  </Text>
                ))}
                {seller.seriousness?.available && (
                  <Text style={s.muted}>
                    {t("سجل الجدية")}: {seller.seriousness.score}/100
                    {" · "}
                    {t(labelOf(SERIOUSNESS_LEVEL_LABELS, seller.seriousness.level) || "")}
                  </Text>
                )}
              </View>
            )}
            <Text style={s.sectionTitle}>{t("إعلانات البائع")}</Text>
            <FlatList data={listings} keyExtractor={item => item.id} numColumns={2} scrollEnabled={false} contentContainerStyle={{
      paddingHorizontal: 8
    }} renderItem={({
      item
    }) => <View style={{
      flex: 1,
      padding: 4
    }}>
                        <ListingCard listing={item} />
                    </View>} ListEmptyComponent={<Text style={s.muted}>{t("لا توجد بيانات")}</Text>} />
            {listings.length < listingTotal && <TouchableOpacity onPress={loadMoreListings} disabled={loadingMore} testID="seller-listings-more" style={[s.actionBtn, { alignSelf: "center", marginTop: 8 }]}><Text style={s.actionText}>{loadingMore ? t("جاري التحميل...") : t("عرض المزيد")}</Text></TouchableOpacity>}

            <Text style={s.sectionTitle}>{t("التقييمات")}</Text>
            {ratings.length === 0 ? <Text style={s.muted}>{t("لا توجد تقييمات بعد")}</Text> : ratings.map(r => <View key={r.id} style={s.ratingItem}>
                        <Text style={s.ratingAuthor}>{r.author?.name}  {"★".repeat(r.stars)}</Text>
                        {r.comment ? <Text style={s.ratingComment}>{r.comment}</Text> : null}
                    </View>)}

            <Modal visible={showRate} transparent animationType="fade" onRequestClose={() => setShowRate(false)}>
                <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={s.modalBg}>
                    <View style={s.modalCard}>
                        <Text style={s.modalTitle}>{t("قيّم البائع")}</Text>
                        <View style={s.starsRow}>
                            {[1, 2, 3, 4, 5].map(n => <TouchableOpacity key={n} onPress={() => setStars(n)}>
                                    <Text style={[s.star, n <= stars && s.starActive]}>★</Text>
                                </TouchableOpacity>)}
                        </View>
                        <TextInput value={comment} onChangeText={setComment} placeholder={t("اكتب تعليقك (اختياري)")} placeholderTextColor={theme.colors.textMuted} multiline style={s.input} testID="mobile-rating-comment" />
                        <View style={{
            flexDirection: "row",
            gap: 8
          }}>
                            <TouchableOpacity onPress={() => setShowRate(false)} style={[s.modalBtn, {
              backgroundColor: theme.colors.surfaceElevated
            }]}>
                                <Text style={{
                color: theme.colors.text,
                fontWeight: "800"
              }}>{t("إلغاء")}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity onPress={submitRating} style={[s.modalBtn, {
              backgroundColor: theme.colors.primary
            }]} testID="mobile-rating-submit">
                                <Text style={{
                color: theme.colors.primaryFg,
                fontWeight: "900"
              }}>{t("إرسال")}</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </KeyboardAvoidingView>
            </Modal>
        </ScrollView>;
}
const s = StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: theme.colors.bg
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center"
  },
  muted: {
    color: theme.colors.textMuted,
    textAlign: "center",
    padding: 16
  },
  header: {
    padding: 18,
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border
  },
  avatar: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: theme.colors.primary,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 8
  },
  avatarText: {
    color: theme.colors.primaryFg,
    fontSize: 32,
    fontWeight: "900"
  },
  name: {
    color: theme.colors.text,
    fontSize: 18,
    fontWeight: "900",
    marginTop: 4
  },
  bio: {
    color: theme.colors.textMuted,
    fontSize: 13,
    marginTop: 6,
    textAlign: "center",
    paddingHorizontal: 12
  },
  stats: {
    flexDirection: "row",
    marginTop: 12,
    gap: 16
  },
  stat: {
    alignItems: "center"
  },
  statNum: {
    color: theme.colors.text,
    fontSize: 16,
    fontWeight: "900"
  },
  statLbl: {
    color: theme.colors.textMuted,
    fontSize: 11
  },
  actionRow: {
    flexDirection: "row",
    marginTop: 14,
    gap: 8
  },
  actionBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceElevated
  },
  actionBtnActive: {
    backgroundColor: theme.colors.success,
    borderColor: theme.colors.success
  },
  actionText: {
    color: theme.colors.text,
    fontWeight: "800"
  },
  actionTextActive: {
    color: "#fff"
  },
  sectionTitle: {
    color: theme.colors.text,
    fontSize: 16,
    fontWeight: "900",
    margin: 12,
    marginTop: 18
  },
  ratingItem: {
    backgroundColor: theme.colors.surface,
    marginHorizontal: 12,
    marginBottom: 8,
    padding: 12,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.colors.border
  },
  ratingAuthor: {
    color: theme.colors.text,
    fontWeight: "800",
    marginBottom: 4
  },
  ratingComment: {
    color: theme.colors.textMuted,
    fontSize: 13
  },
  modalBg: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    padding: 24
  },
  modalCard: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radius.lg,
    padding: 18
  },
  modalTitle: {
    color: theme.colors.text,
    fontSize: 17,
    fontWeight: "900",
    textAlign: "center",
    marginBottom: 14
  },
  starsRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 6,
    marginBottom: 14
  },
  star: {
    fontSize: 36,
    color: theme.colors.textMuted
  },
  starActive: {
    color: "#fbbf24"
  },
  input: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    padding: 10,
    marginBottom: 14,
    minHeight: 60,
    color: theme.colors.text,
    textAlign: "right",
    textAlignVertical: "top"
  },
  modalBtn: {
    flex: 1,
    padding: 12,
    borderRadius: theme.radius.md,
    alignItems: "center"
  }
});