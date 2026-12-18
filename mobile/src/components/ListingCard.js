// Reusable ListingCard for mobile — mirrors web /app/frontend/src/components/listings/ListingCard.js
import { View, Text, Image, TouchableOpacity, StyleSheet } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { Heart, MapPin, BadgeCheck, Flame, Camera, Store, User } from "lucide-react-native";
import { colors, radius, shadow } from "../theme";
import { memo, useEffect, useState } from "react";
import api from "../api";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import PriceDisplay, { priceInfo } from "./PriceDisplay";
import { ConditionBadgeRowMobile } from "./ConditionBlockMobile";
import { DecisionNumbersLineMobile } from "./DecisionNumbersMobile";
import { HideListingButtonMobile } from "./HideMuteButtonsMobile";
import { ConfirmedAvailableBadgeMobile } from "./SellerOpsBitsMobile";
import { ModeBadgeMobile } from "./AdjacentBitsMobile";
import { PossessionBadgeMobile } from "./TrustSweepBitsMobile";
import HighlightedText from "../highlight";
import { checkFavorite, setFavoriteCached } from "../listingFlags";
import { thumbUrl } from "../imageUrl";

// Quiet relative publish time (slim payload carries created_at).
// Cache one formatter per language: constructing Intl.RelativeTimeFormat
// per card per render is comparatively expensive, output is identical.
const _rtfCache = new Map();
function _rtf(lang) {
  const key = lang || "ar";
  let f = _rtfCache.get(key);
  if (!f) { f = new Intl.RelativeTimeFormat(key, { numeric: "auto" }); _rtfCache.set(key, f); }
  return f;
}
export function relativeTime(iso, lang) {
  const then = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(then)) return "";
  const diff = Math.max(0, Date.now() - then);
  const units = [[31536e6, "year"], [2592e6, "month"], [6048e5, "week"], [864e5, "day"], [36e5, "hour"], [6e4, "minute"]];
  try {
    const rtf = _rtf(lang);
    for (const [ms, unit] of units) if (diff >= ms) return rtf.format(-Math.floor(diff / ms), unit);
    return rtf.format(0, "minute");
  } catch (_) { return new Date(iso).toLocaleDateString(); }
}
// Slice C individual/trader split badge (classification from
// declared/observable signals, never a verification claim).
export function SellerTypeBadgeMobile({ sellerType }) {
  const { t } = useI18n();
  if (sellerType !== "trader" && sellerType !== "individual") return null;
  const trader = sellerType === "trader";
  const Icon = trader ? Store : User;
  return <View testID={`seller-type-${sellerType}`} style={{ flexDirection: "row", alignItems: "center", gap: 2, marginStart: 4, backgroundColor: trader ? "rgba(245,158,11,0.16)" : colors.surfaceElevated, borderWidth: 1, borderColor: trader ? "rgba(245,158,11,0.5)" : colors.border, borderRadius: 999, paddingHorizontal: 5, paddingVertical: 1 }}>
            <Icon size={10} color={trader ? "#B45309" : colors.textMuted} />
            <Text style={{ color: trader ? "#B45309" : colors.textMuted, fontSize: 8, fontWeight: "900" }}>{t(trader ? "تاجر" : "فرد")}</Text>
        </View>;
}
function ListingCard({
  listing,
  wide = false,
  highlightQuery = ""
}) {
  const { t, lang } = useI18n();
  
  const nav = useNavigation();
  const {
    user
  } = useAuth();
  const [fav, setFav] = useState(false);
  const [hidden, setHidden] = useState(false);
  const images = (listing.images || []).filter(Boolean);
  // Static cover + count (4D-3): no auto-rotating card photos.
  const imageCount = Math.max(Number(listing.image_count) || 0, images.length);
  const facts = Array.isArray(listing.card_facts) ? listing.card_facts : [];
  const isOwner = user && user.id === listing.user_id;
  const status = listing.status;
  const boosted = !!listing.is_boosted;
  useEffect(() => {
    let mounted = true;
    if (user && listing?.id) {
      // Batched: all cards mounting together share one
      // /favorites/check-batch request (see listingFlags.js).
      checkFavorite(user.id, listing.id).then((value) => {
        if (mounted) setFav(value);
      });
    }
    return () => {
      mounted = false;
    };
  }, [user, listing?.id]);
  const open = () => {
    api.post(`/listings/${listing.id}/click`).catch(() => {});
    nav.navigate("ListingDetail", { id: listing.id });
  };
  const toggleFav = async e => {
    e?.stopPropagation?.();
    if (!user) {
      nav.navigate("Login");
      return;
    }
    try {
      if (fav) {
        await api.delete(`/favorites/${listing.id}`);
        setFav(false);
        setFavoriteCached(user.id, listing.id, false);
      } else {
        await api.post(`/favorites/${listing.id}`);
        setFav(true);
        setFavoriteCached(user.id, listing.id, true);
      }
    } catch (_) {}
  };
  // Slice A: hiding removes the card immediately (undo via alert).
  if (hidden) return null;
  const img = images[0];
  const place = [listing.city, listing.district].filter(Boolean).join(" - ");
  const published = relativeTime(listing.created_at, lang);
  const coverLabel = listing.category === "jobs"
    ? (listing.custom_fields?.post_type === "seeker" ? t("باحث عن عمل") : t("عرض وظيفة"))
    : listing.category === "services" ? t("خدمة") : (listing.title || "").trim().slice(0, 1);
  const textCover = <View style={[styles.imgPlaceholder, styles.textCover]} testID={`text-cover-${listing.id}`}>
                    <Text style={styles.textCoverLabel} numberOfLines={2}>{coverLabel}</Text>
                    <HighlightedText text={listing.title} query={highlightQuery} style={styles.textCoverTitle} />
                </View>;
  if (wide) {
    return <TouchableOpacity activeOpacity={0.9} onPress={open} style={[styles.wide, shadow.card]} testID="listing-card">
                <View style={styles.wideImgBox}>
                    {img ? <Image source={{
          uri: thumbUrl(img, 600)
        }} style={styles.wideImg} /> : textCover}
                    {imageCount > 1 && <View style={styles.imageCount} pointerEvents="none" testID={`image-count-${listing.id}`}><Camera size={10} color="#fff" /><Text style={styles.imageCountText}>{imageCount}</Text></View>}
                    <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: fav }} accessibilityLabel={fav ? t("إزالة من المفضلة") : t("إضافة إلى المفضلة")} onPress={toggleFav} style={styles.favBtn} hitSlop={8} testID={`fav-btn-${listing.id}`}>
                        <Heart size={16} color={fav ? "#EF4444" : "#fff"} fill={fav ? "#EF4444" : "transparent"} strokeWidth={2.5} />
                    </TouchableOpacity>
                    <HideListingButtonMobile listing={listing} variant="card" onHidden={() => setHidden(true)} onUnhidden={() => setHidden(false)} />
                </View>
                <View style={styles.wideBody}>
                    <HighlightedText text={listing.title} query={highlightQuery} style={styles.title} />
                <ModeBadgeMobile listing={listing} />
                <PossessionBadgeMobile listing={listing} />
                    {facts.length > 0 ? <Text style={styles.facts} numberOfLines={1} testID={`card-facts-${listing.id}`}>{facts.join(" · ")}</Text> : null}
                    <ConditionBadgeRowMobile block={listing.condition_block} countryCode={listing.country_code} />
                    <DecisionNumbersLineMobile numbers={listing.decision_numbers} currency={priceInfo(listing).currency} countryCode={listing.country_code} />
                    <ConfirmedAvailableBadgeMobile listing={listing} compact />
                    {listing.description ? <Text style={styles.desc} numberOfLines={2}>{listing.description}</Text> : null}
                    <View style={styles.wideFoot}>
                        <PriceDisplay listing={listing} />
                        <View style={styles.cityRow}>
                            <MapPin size={11} color={colors.textMuted} />
                            <Text style={styles.muted} numberOfLines={1}>{[place, published].filter(Boolean).join(" · ")}</Text>
                            <SellerTypeBadgeMobile sellerType={listing.seller_type} />
                        </View>
                    </View>
                </View>
            </TouchableOpacity>;
  }
  return <TouchableOpacity activeOpacity={0.85} onPress={open} style={[styles.card, shadow.card]} testID="listing-card">
            <View style={styles.imgBox}>
                {img ? <Image source={{
          uri: thumbUrl(img, 600)
        }} style={styles.img} /> : textCover}
                {imageCount > 1 && <View style={styles.imageCount} pointerEvents="none" testID={`image-count-${listing.id}`}><Camera size={10} color="#fff" /><Text style={styles.imageCountText}>{imageCount}</Text></View>}
                <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: fav }} accessibilityLabel={fav ? t("إزالة من المفضلة") : t("إضافة إلى المفضلة")} onPress={toggleFav} style={styles.favBtn} hitSlop={8} testID={`fav-btn-${listing.id}`}>
                    <Heart size={16} color={fav ? "#EF4444" : "#fff"} fill={fav ? "#EF4444" : "transparent"} strokeWidth={2.5} />
                </TouchableOpacity>
                <HideListingButtonMobile listing={listing} variant="card" onHidden={() => setHidden(true)} onUnhidden={() => setHidden(false)} />
                {boosted && status !== "sold" && status !== "paused" && status !== "ended" && <View style={styles.boostBadge}>
                        <Flame size={10} color="#fff" />
                        <Text style={styles.boostText}>{t("مميز")}</Text>
                    </View>}
                {isOwner && status === "paused" && <View style={[styles.statusBadge, {
        backgroundColor: "#F59E0B"
      }]} testID={`badge-paused-${listing.id}`}>
                        <Text style={styles.statusText}>{t("⏸ موقوف")}</Text>
                    </View>}
                {status === "sold" && <View style={[styles.statusBadge, {
        backgroundColor: "#10B981"
      }]} testID={`badge-sold-${listing.id}`}>
                        <Text style={styles.statusText}>{t("✓ تم البيع")}</Text>
                    </View>}
                {status === "ended" && <View style={[styles.statusBadge, {
        backgroundColor: "#334155"
      }]} testID={`badge-ended-${listing.id}`}>
                        <Text style={styles.statusText}>{t("انتهى المزاد")}</Text>
                    </View>}
                {status === "expired" && <View style={[styles.statusBadge, {
        backgroundColor: "#334155"
      }]} testID={`badge-expired-${listing.id}`}>
                        <Text style={styles.statusText}>{t("إعلان منتهٍ")}</Text>
                    </View>}
            </View>
            <View style={styles.body}>
                <HighlightedText text={listing.title} query={highlightQuery} style={styles.title} />
                <View style={styles.footer}>
                    <PriceDisplay listing={listing} />
                </View>
                <ConditionBadgeRowMobile block={listing.condition_block} countryCode={listing.country_code} />
                <DecisionNumbersLineMobile numbers={listing.decision_numbers} currency={priceInfo(listing).currency} countryCode={listing.country_code} />
                <ConfirmedAvailableBadgeMobile listing={listing} compact />
                {facts.length > 0 && <Text style={styles.facts} numberOfLines={1} testID={`card-facts-${listing.id}`}>{facts.join(" · ")}</Text>}
                <View style={styles.cityRow}>
                    <MapPin size={10} color={colors.textMuted} />
                    <Text style={styles.muted} numberOfLines={1}>{[place, published].filter(Boolean).join(" · ")}</Text>
                    {listing.seller_trust?.badge && <View testID={`trust-badge-${listing.seller_trust.tier}`} style={{ flexDirection: "row", alignItems: "center", gap: 2, marginStart: 4, backgroundColor: listing.seller_trust.tier === "trusted" ? "#059669" : colors.primary, borderRadius: 999, paddingHorizontal: 5, paddingVertical: 1 }}>
                        <BadgeCheck size={10} color="#fff" />
                        <Text style={{ color: "#fff", fontSize: 8, fontWeight: "900" }}>{t({ trusted: "بائع موثوق", established: "بائع راسخ", contact_verified: "تواصل موثّق" }[listing.seller_trust.tier] || "")}</Text>
                    </View>}
                    <SellerTypeBadgeMobile sellerType={listing.seller_type} />
                </View>
            </View>
        </TouchableOpacity>;
}
const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surfaceCard,
    borderRadius: 20,
    overflow: "hidden",
    flex: 1,
    margin: 4,
    minWidth: 0,
    ...shadow.card
  },
  imgBox: {
    aspectRatio: 4 / 3,
    backgroundColor: colors.surfaceElevated,
    position: "relative",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    overflow: "hidden"
  },
  img: {
    width: "100%",
    height: "100%"
  },
  imgPlaceholder: {
    width: "100%",
    height: "100%",
    backgroundColor: colors.surfaceElevated
  },
  imageCount: {
    position: "absolute",
    bottom: 7,
    start: 7,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    backgroundColor: "rgba(0,0,0,0.6)",
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  imageCountText: {
    color: "#fff",
    fontSize: 9,
    fontWeight: "800",
  },
  facts: {
    fontSize: 10,
    color: colors.textMuted,
    fontWeight: "600",
    marginTop: 2,
  },
  favBtn: {
    position: "absolute",
    top: 8,
    end: 8,
    width: 30,
    height: 30,
    borderRadius: 999,
    backgroundColor: "rgba(0,0,0,0.35)",
    alignItems: "center",
    justifyContent: "center"
  },
  boostBadge: {
    position: "absolute",
    top: 8,
    start: 8,
    backgroundColor: colors.accent,
    borderRadius: 999,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 3
  },
  boostText: {
    fontSize: 9,
    fontWeight: "800",
    color: colors.secondary
  },
  statusBadge: {
    position: "absolute",
    top: 8,
    end: 44,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3
  },
  statusText: {
    fontSize: 9,
    fontWeight: "900",
    color: "#fff"
  },
  body: {
    padding: 10
  },
  title: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.text,
    marginBottom: 4,
    lineHeight: 18
  },
  desc: {
    fontSize: 11,
    color: colors.textMuted,
    lineHeight: 16,
    marginTop: 2
  },
  footer: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    marginTop: 2
  },
  price: {
    fontSize: 15,
    fontWeight: "900",
    color: colors.primary
  },
  currency: {
    fontSize: 10,
    fontWeight: "600",
    color: colors.primary
  },
  muted: {
    fontSize: 10,
    color: colors.textMuted,
    fontWeight: "500"
  },
  cityRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    marginTop: 4
  },
  wide: {
    flexDirection: "row",
    backgroundColor: colors.surfaceCard,
    borderRadius: 20,
    overflow: "hidden",
    marginBottom: 10,
    ...shadow.card
  },
  wideImgBox: {
    width: 120,
    height: 120,
    backgroundColor: colors.surfaceElevated,
    position: "relative"
  },
  textCover: {
    alignItems: "center",
    justifyContent: "center",
    padding: 10,
    gap: 4
  },
  textCoverLabel: {
    fontSize: 13,
    fontWeight: "900",
    color: colors.primary,
    textAlign: "center"
  },
  textCoverTitle: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.textMuted,
    textAlign: "center"
  },
  wideImg: {
    width: "100%",
    height: "100%"
  },
  wideBody: {
    flex: 1,
    padding: 12,
    justifyContent: "space-between"
  },
  wideFoot: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    marginTop: 6
  }
});

// Memoized: most call sites pass only listing={item} (stable identity
// while list data is unchanged); context updates (i18n/auth) still
// re-render. Search highlightQuery changes re-render as intended.
export default memo(ListingCard);
