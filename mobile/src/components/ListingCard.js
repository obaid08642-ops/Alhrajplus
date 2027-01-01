// Reusable ListingCard for mobile — mirrors web /app/frontend/src/components/listings/ListingCard.js
import { View, Text, Image, TouchableOpacity, StyleSheet } from "react-native";
import { showFeedback } from "../feedbackStore";
import { useNavigation } from "@react-navigation/native";
import { Heart, MapPin, BadgeCheck, Flame, Camera, Store, User, Scale } from "lucide-react-native";
import { colors, radius, shadow, font } from "../theme";
import { useThemeMode } from "../ThemeContext";
import { memo, useEffect, useRef, useState } from "react";
import api from "../api";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import PriceDisplay, { priceInfo } from "./PriceDisplay";
import { LiquidHeart, PressableScale, StaggerView } from "./ui/motion";
import { ConditionBadgeRowMobile } from "./ConditionBlockMobile";
import { DecisionNumbersLineMobile } from "./DecisionNumbersMobile";
import { CardStatsLineMobile, GiveawayBadgeMobile } from "./CardStatsMobile";
import { HideListingButtonMobile } from "./HideMuteButtonsMobile";
import { ConfirmedAvailableBadgeMobile } from "./SellerOpsBitsMobile";
import { ModeBadgeMobile } from "./AdjacentBitsMobile";
import { PossessionBadgeMobile } from "./TrustSweepBitsMobile";
import HighlightedText from "../highlight";
import { checkFavorite, setFavoriteCached } from "../listingFlags";
import { subscribeCompare, toggleCompare } from "../compareStore";
import { thumbUrl } from "../imageUrl";
import { featuredState, fill } from "../earnedCoins";
import { TrustMeaningMobile } from "./TrustBitsMobile";
import { DemoListingBadgeMobile } from "./DemoListingBadgeMobile";
import { isDemoListing } from "../demoListing";

// Quiet relative publish time (slim payload carries created_at).
// Cache one formatter per language: constructing Intl.RelativeTimeFormat
// per card per render is comparatively expensive, output is identical.

// __HELPERS_START__
// Card payloads arrive from list APIs: only plain records with usable
// ids/text may render (null/string listing or images crashed .filter,
// object title/city/facts rendered [object Object] or crashed Text,
// string-false seller_trust.badge showed badges, unbounded
// image_count/facts rendered as-is, unencoded ids hit API paths).
export function cardRecordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function plainCopyOf(v) {
  // Copy own fields through field() so a throwing getter on the API
  // payload degrades that one field instead of crashing the card.
  const rec = cardRecordOf(v);
  const out = {};
  let keys = [];
  try { keys = Object.keys(rec).slice(0, 200); } catch (_) { keys = []; }
  for (const key of keys) out[key] = field(rec, key);
  return out;
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}
const colorOf = (key, fallback) => {
  const value = field(colors, key);
  return typeof value === "string" && value ? value : fallback;
};
const shadowCard = (() => {
  const card = field(shadow, "card");
  return card && typeof card === "object" && !Array.isArray(card) ? card : {};
})();
export function cardIdOf(v) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v !== "string") return null;
  const id = v.trim();
  return id && id.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(id) ? id : null;
}
export function cardTextOf(v, max = 300) {
  return typeof v === "string" ? v.slice(0, max) : "";
}
export function cardImagesOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const img of v.slice(0, 100)) {
    if (typeof img === "string" && img.trim() && img.length <= 2048) out.push(img);
    if (out.length >= 30) break;
  }
  return out;
}
export function cardImageCountOf(v, imagesLength) {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : 0;
  return Math.min(999, Math.max(0, n, imagesLength || 0));
}
export function cardFactsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const f of v.slice(0, 50)) {
    if (typeof f === "string" && f.trim()) out.push(f.slice(0, 80));
    if (out.length >= 6) break;
  }
  return out;
}
export function cardTrustTierOf(trust) {
  const rec = cardRecordOf(trust);
  if (rec.badge !== true) return null;
  return ["trusted", "established", "contact_verified"].includes(rec.tier) ? rec.tier : null;
}
export function cardTimeOf(iso) {
  if (typeof iso === "number" && Number.isFinite(iso)) return iso;
  if (typeof iso !== "string" || !iso || iso.length > 64) return NaN;
  return new Date(iso).getTime();
}
// __HELPERS_END__

const _rtfCache = new Map();
function _rtf(lang) {
  const key = typeof lang === "string" && lang.length <= 35 ? lang : "ar";
  let f = _rtfCache.get(key);
  if (!f) { f = new Intl.RelativeTimeFormat(key, { numeric: "auto", numberingSystem: "latn" }); _rtfCache.set(key, f); }
  return f;
}
export function relativeTime(iso, lang) {
  const then = cardTimeOf(iso);
  if (!Number.isFinite(then)) return "";
  const diff = Math.max(0, Date.now() - then);
  const units = [[31536e6, "year"], [2592e6, "month"], [6048e5, "week"], [864e5, "day"], [36e5, "hour"], [6e4, "minute"]];
  try {
    const rtf = _rtf(lang);
    for (const [ms, unit] of units) if (diff >= ms) return rtf.format(-Math.floor(diff / ms), unit);
    return rtf.format(0, "minute");
  } catch (_) { return new Date(then).toLocaleDateString(); }
}
// Slice C individual/trader split badge (classification from
// declared/observable signals, never a verification claim).
export function SellerTypeBadgeMobile(props) {
  const sellerType = field(props, "sellerType");
  const tFn = field(safeHookValue(useI18n), "t");
  const t = (v) => { try { const r = typeof tFn === "function" ? tFn(v) : v; return typeof r === "string" && r ? r.slice(0, 500) : v; } catch (_) { return v; } };
  const palette = { ...colors, ...(field(safeHookValue(useThemeMode), "palette") || {}) };
  if (sellerType !== "trader" && sellerType !== "individual") return null;
  const trader = sellerType === "trader";
  const Icon = trader ? Store : User;
  return <View testID={`seller-type-${sellerType}`} style={{ flexDirection: "row", alignItems: "center", gap: 2, marginStart: 4, backgroundColor: trader ? palette.primaryTintBg : palette.surfaceElevated, borderWidth: 1, borderColor: trader ? palette.primaryTint : palette.border, borderRadius: 999, paddingHorizontal: 5, paddingVertical: 1 }}>
            <Icon size={16} color={trader ? palette.warning : palette.textMuted} />
            <Text style={{ color: trader ? palette.warning : palette.textMuted, fontSize: 12, fontWeight: "700" }}>{trader ? t("تاجر") : t("فرد")}</Text>
        </View>;
}
function ListingCard(props) {
  const listing = plainCopyOf(field(props, "listing"));
  const wide = field(props, "wide") === true || field(props, "layout") === "list";
  const staggerIndex = field(props, "index");
  const palette = { ...colors, ...(field(safeHookValue(useThemeMode), "palette") || {}) };
  const styles = makeStyles(palette);
  const highlightQuery = cardTextOf(field(props, "highlightQuery"), 100);
  const i18n = safeHookValue(useI18n);
  const tFn = field(i18n, "t");
  const lang = field(i18n, "lang");
  const t = (v) => { try { const r = typeof tFn === "function" ? tFn(v) : v; return typeof r === "string" && r ? r.slice(0, 500) : v; } catch (_) { return v; } };
  const nav = safeHookValue(useNavigation);
  const auth = plainCopyOf(safeHookValue(useAuth));
  const rawUser = field(auth, "user");
  const user = rawUser && typeof rawUser === "object" && !Array.isArray(rawUser) ? plainCopyOf(rawUser) : null;
  const [fav, setFav] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [favBusy, setFavBusy] = useState(false);
  const [compareIds, setCompareIds] = useState([]);
  useEffect(() => subscribeCompare(setCompareIds), []);
  const openRef = useRef(0);
  const favRef = useRef(false);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  const images = cardImagesOf(listing.images);
  // Static cover + count (4D-3): no auto-rotating card photos.
  const imageCount = cardImageCountOf(listing.image_count, images.length);
  const facts = cardFactsOf(listing.card_facts);
  const listingId = cardIdOf(listing.id);
  const userId = user ? cardIdOf(field(user, "id")) : null;
  const isOwner = userId !== null && userId === cardIdOf(listing.user_id);
  const status = listing.status;
  useEffect(() => {
    let mounted = true;
    if (userId && listingId) {
      // Batched: all cards mounting together share one
      // /favorites/check-batch request (see listingFlags.js).
      try {
        Promise.resolve(checkFavorite(userId, listingId)).then((value) => {
          if (mounted) setFav(value === true);
        }).catch(() => {});
      } catch (_) {}
    }
    return () => {
      mounted = false;
    };
  }, [userId, listingId]);
  const open = () => {
    if (!listingId) return;
    const now = Date.now();
    if (now - openRef.current < 600) return; // double-tap guard
    openRef.current = now;
    try { Promise.resolve(api.post(`/listings/${encodeURIComponent(listingId)}/click`)).catch(() => {}); } catch (_) {}
    try { const navigate = field(nav, "navigate"); if (typeof navigate === "function") navigate("ListingDetail", { id: listingId }); } catch (_) {}
  };
  const toggleFav = async e => {
    try { const stop = field(e, "stopPropagation"); if (typeof stop === "function") stop.call(e); } catch (_) {}
    if (favRef.current) return; // double-tap / race guard
    favRef.current = true;
    if (aliveRef.current) setFavBusy(true);
    try {
      if (!user) {
        try { const navigate = field(nav, "navigate"); if (typeof navigate === "function") navigate("Login", { returnTo: "ListingDetail", returnParams: { id: listingId } }); } catch (_) {}
        return;
      }
      if (!listingId) return;
      const previous = fav;
      if (aliveRef.current) setFav(!previous); // optimistic
      try {
        const { data } = await api.post(`/favorites/${encodeURIComponent(listingId)}/toggle`);
        const next = data?.favorited === true;
        if (aliveRef.current) setFav(next);
        setFavoriteCached(userId, listingId, next);
      } catch (_) {
        if (aliveRef.current) setFav(previous); // rollback
        try { showFeedback(t("تعذر تحديث المفضلة، حاول مرة أخرى")); } catch (_) {}
      }
    } catch (_) {} finally {
      favRef.current = false;
      if (aliveRef.current) setFavBusy(false);
    }
  };
  // Slice A: hiding removes the card immediately (undo via alert).
  if (hidden) return null;
  const img = images[0];
  const place = [cardTextOf(listing.city, 80), cardTextOf(listing.district, 80)].filter(Boolean).join(" - ");
  const published = relativeTime(listing.created_at, lang);
  const title = cardTextOf(listing.title, 300);
  const description = cardTextOf(listing.description, 500);
  const trustTier = cardTrustTierOf(listing.seller_trust);
  const isDemo = isDemoListing(listing);
  const cardLabel = isDemo ? `${title || t("إعلان")} — ${t("عيّنة للعرض — ليست للبيع")}` : (title || t("إعلان"));
  const coverLabel = listing.category === "jobs"
    ? (cardRecordOf(listing.custom_fields).post_type === "seeker" ? t("باحث عن عمل") : t("عرض وظيفة"))
    : listing.category === "services" ? t("خدمة") : title.trim().slice(0, 1);
  const textCover = <View style={[styles.imgPlaceholder, styles.textCover]} testID={`text-cover-${listing.id}`}>
                    <Text style={styles.textCoverLabel} numberOfLines={2}>{coverLabel}</Text>
                    <HighlightedText text={title} query={highlightQuery} style={styles.textCoverTitle} />
                </View>;
  if (wide) {
    return <StaggerView index={staggerIndex}><PressableScale onPress={open} style={[styles.wide, shadowCard]} testID="listing-card" accessibilityRole="button" accessibilityLabel={cardLabel} disabled={!listingId} accessibilityState={{ disabled: !listingId }}>
                <View style={styles.wideImgBox}>
                    {img ? <Image source={{
          uri: thumbUrl(img, 600)
        }} style={styles.wideImg} /> : textCover}
                    {imageCount > 1 && <View style={styles.imageCount} pointerEvents="none" testID={`image-count-${listing.id}`}><Camera size={16} color={palette.onMedia} /><Text style={styles.imageCountText}>{imageCount}</Text></View>}
                    <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: fav, disabled: favBusy, busy: favBusy }} disabled={favBusy} accessibilityLabel={fav ? t("إزالة من المفضلة") : t("إضافة إلى المفضلة")} onPress={toggleFav} style={styles.favBtn} hitSlop={12} testID={`fav-btn-${listing.id}`}>
                        <LiquidHeart active={fav}><Heart size={18} color={fav ? palette.notify : palette.onMedia} fill={fav ? palette.notify : "transparent"} strokeWidth={2.5} /></LiquidHeart>
                    </TouchableOpacity>
                    <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: compareIds.includes(String(listingId)) }} accessibilityLabel={t("أضف للمقارنة")} onPress={async (e) => { try { e?.stopPropagation?.(); } catch (_) {} const r = await toggleCompare(listingId); if (r && r.ok === false) { try { showFeedback(t("المقارنة"), t("يمكنك مقارنة 4 إعلانات كحد أقصى")); } catch (_) {} } }} style={[styles.favBtn, styles.compareBtn, compareIds.includes(String(listingId)) && styles.compareBtnOn]} hitSlop={12} testID={`compare-btn-${listing.id}`}>
                        <Scale size={18} color={compareIds.includes(String(listingId)) ? palette.onPrimary : palette.onMedia} strokeWidth={2.5} />
                    </TouchableOpacity>
                    <HideListingButtonMobile listing={listing} variant="card" onHidden={() => setHidden(true)} onUnhidden={() => setHidden(false)} />
                </View>
                <View style={styles.wideBody}>
                    <DemoListingBadgeMobile listing={listing} />
                    <PriceDisplay listing={listing} />
                    <HighlightedText text={title} query={highlightQuery} style={styles.title} />
                <ModeBadgeMobile listing={listing} />
                <PossessionBadgeMobile listing={listing} />
                    {facts.length > 0 ? <Text style={styles.facts} numberOfLines={1} testID={`card-facts-${listing.id}`}>{facts.join(" · ")}</Text> : null}
                    {featuredState(listing).featured && <View testID={`featured-badge-${listing.id}`} style={{ alignSelf: "flex-start", backgroundColor: palette.brandBlack, borderRadius: 999, paddingHorizontal: 9, minHeight: 22, justifyContent: "center", paddingVertical: 2, marginBottom: 3 }}><Text style={{ color: palette.onMedia, fontSize: 12, fontWeight: "700" }}>{featuredState(listing).until ? fill(t("مميز حتى {date}"), { date: new Date(featuredState(listing).until).toLocaleDateString() }) : t("إعلان مميز بالعملات المكتسبة")}</Text></View>}
                    <ConditionBadgeRowMobile block={listing.condition_block} countryCode={listing.country_code} />
                    <GiveawayBadgeMobile listing={listing} /><CardStatsLineMobile listing={listing} /><DecisionNumbersLineMobile numbers={listing.decision_numbers} currency={priceInfo(listing).currency} countryCode={listing.country_code} />
                    <ConfirmedAvailableBadgeMobile listing={listing} compact />
                    {description ? <Text style={styles.desc} numberOfLines={2}>{description}</Text> : null}
                    <View style={styles.wideFoot}>
                        <View style={styles.cityRow}>
                            <MapPin size={16} color={palette.textMuted} />
                            <Text style={styles.muted} numberOfLines={1}>{[place, published].filter(Boolean).join(" · ")}</Text>
                            <SellerTypeBadgeMobile sellerType={listing.seller_type} />
                        </View>
                    </View>
                </View>
            </PressableScale></StaggerView>;
  }
  return <StaggerView index={staggerIndex} style={{ flex: 1 }}><PressableScale onPress={open} style={[styles.card, shadowCard]} testID="listing-card" accessibilityRole="button" accessibilityLabel={cardLabel} disabled={!listingId} accessibilityState={{ disabled: !listingId }}>
            <View style={styles.imgBox}>
                {img ? <Image source={{
          uri: thumbUrl(img, 600)
        }} style={styles.img} /> : textCover}
                {imageCount > 1 && <View style={styles.imageCount} pointerEvents="none" testID={`image-count-${listing.id}`}><Camera size={16} color={palette.onMedia} /><Text style={styles.imageCountText}>{imageCount}</Text></View>}
                <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: fav, disabled: favBusy, busy: favBusy }} disabled={favBusy} accessibilityLabel={fav ? t("إزالة من المفضلة") : t("إضافة إلى المفضلة")} onPress={toggleFav} style={styles.favBtn} hitSlop={12} testID={`fav-btn-${listing.id}`}>
                    <LiquidHeart active={fav}><Heart size={18} color={fav ? palette.notify : palette.onMedia} fill={fav ? palette.notify : "transparent"} strokeWidth={2.5} /></LiquidHeart>
                </TouchableOpacity>
                <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: compareIds.includes(String(listingId)) }} accessibilityLabel={t("أضف للمقارنة")} onPress={async (e) => { try { e?.stopPropagation?.(); } catch (_) {} const r = await toggleCompare(listingId); if (r && r.ok === false) { try { showFeedback(t("المقارنة"), t("يمكنك مقارنة 4 إعلانات كحد أقصى")); } catch (_) {} } }} style={[styles.favBtn, styles.compareBtn, compareIds.includes(String(listingId)) && styles.compareBtnOn]} hitSlop={12} testID={`compare-btn-${listing.id}`}>
                    <Scale size={18} color={compareIds.includes(String(listingId)) ? palette.onPrimary : palette.onMedia} strokeWidth={2.5} />
                </TouchableOpacity>
                <HideListingButtonMobile listing={listing} variant="card" onHidden={() => setHidden(true)} onUnhidden={() => setHidden(false)} />
                {isOwner && status === "paused" && <View style={[styles.statusBadge, {
        backgroundColor: palette.warning
      }]} testID={`badge-paused-${listing.id}`}>
                        <Text style={[styles.statusText, { color: palette.onWarning }]}>{t("موقوف مؤقتاً")}</Text>
                    </View>}
                {status === "sold" && <View style={[styles.statusBadge, {
        backgroundColor: palette.success
      }]} testID={`badge-sold-${listing.id}`}>
                        <Text style={[styles.statusText, { color: palette.onSuccess }]}>{t("تم البيع")}</Text>
                    </View>}
                {status === "ended" && <View style={[styles.statusBadge, {
        backgroundColor: palette.secondary
      }]} testID={`badge-ended-${listing.id}`}>
                        <Text style={[styles.statusText, { color: palette.secondaryFg }]}>{t("انتهى المزاد")}</Text>
                    </View>}
                {status === "expired" && <View style={[styles.statusBadge, {
        backgroundColor: palette.secondary
      }]} testID={`badge-expired-${listing.id}`}>
                        <Text style={[styles.statusText, { color: palette.secondaryFg }]}>{t("إعلان منتهٍ")}</Text>
                    </View>}
            </View>
            <View style={styles.body}>
                <DemoListingBadgeMobile listing={listing} />
                <PriceDisplay listing={listing} />
                <HighlightedText text={title} query={highlightQuery} style={styles.title} />
                {trustTier && <TrustMeaningMobile trust={listing.seller_trust} compact />}
                {featuredState(listing).featured && <View testID={`featured-badge-${listing.id}`} style={{ alignSelf: "flex-start", backgroundColor: palette.brandBlack, borderRadius: 999, paddingHorizontal: 9, minHeight: 22, justifyContent: "center", paddingVertical: 2, marginBottom: 3 }}><Text style={{ color: palette.onMedia, fontSize: 12, fontWeight: "700" }}>{featuredState(listing).until ? fill(t("مميز حتى {date}"), { date: new Date(featuredState(listing).until).toLocaleDateString() }) : t("إعلان مميز بالعملات المكتسبة")}</Text></View>}
                    <ConditionBadgeRowMobile block={listing.condition_block} countryCode={listing.country_code} />
                <GiveawayBadgeMobile listing={listing} /><CardStatsLineMobile listing={listing} /><DecisionNumbersLineMobile numbers={listing.decision_numbers} currency={priceInfo(listing).currency} countryCode={listing.country_code} />
                <ConfirmedAvailableBadgeMobile listing={listing} compact />
                {facts.length > 0 && <Text style={styles.facts} numberOfLines={1} testID={`card-facts-${listing.id}`}>{facts.join(" · ")}</Text>}
                <View style={styles.cityRow}>
                    <MapPin size={16} color={palette.textMuted} />
                    <Text style={styles.muted} numberOfLines={1}>{[place, published].filter(Boolean).join(" · ")}</Text>
                    {trustTier && <View testID={`trust-badge-${trustTier}`} style={{ flexDirection: "row", alignItems: "center", gap: 2, marginStart: 4, backgroundColor: trustTier === "trusted" ? palette.success : palette.primary, borderRadius: 999, paddingHorizontal: 5, paddingVertical: 1 }}>
                        <BadgeCheck size={16} color={trustTier === "trusted" ? palette.onSuccess : palette.onPrimary} />
                        <Text style={{ color: trustTier === "trusted" ? palette.onSuccess : palette.onPrimary, fontSize: 12, fontWeight: "700" }}>{t({ trusted: "بائع موثوق", established: "بائع راسخ", contact_verified: "تواصل موثّق" }[trustTier])}</Text>
                    </View>}
                    <SellerTypeBadgeMobile sellerType={listing.seller_type} />
                </View>
            </View>
        </PressableScale></StaggerView>;
}
const makeStyles = (palette) => StyleSheet.create({
  card: {
    backgroundColor: palette.surface,
    borderRadius: 20,
    overflow: "hidden",
    flex: 1,
    margin: 4,
    minWidth: 0,
    ...shadowCard
  },
  imgBox: {
    aspectRatio: 4 / 3,
    backgroundColor: palette.surfaceElevated,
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
    backgroundColor: palette.surfaceElevated
  },
  imageCount: {
    position: "absolute",
    bottom: 7,
    start: 7,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    backgroundColor: palette.mediaOverlay,
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  imageCountText: {
    color: palette.onMedia,
    fontSize: 12,
    fontWeight: "800",
  },
  facts: {
    fontSize: 12,
    color: palette.textMuted,
    fontWeight: "600",
    marginTop: 2,
  },
  favBtn: {
    position: "absolute",
    top: 6,
    end: 6,
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: palette.mediaOverlay,
    alignItems: "center",
    justifyContent: "center"
  },
  compareBtn: { top: 56 },
  compareBtnOn: { backgroundColor: palette.primary },
  statusBadge: {
    position: "absolute",
    top: 8,
    end: 56,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3
  },
  statusText: {
    fontSize: 12,
    fontWeight: "900",
    color: palette.onMedia
  },
  body: {
    padding: 10
  },
  title: {
    fontSize: 16,
    fontWeight: "700",
    color: palette.text,
    marginBottom: 4,
    lineHeight: 18
  },
  desc: {
    fontSize: 12,
    color: palette.textMuted,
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
    fontSize: 20,
    fontFamily: font.headingFamily,
    fontWeight: "700",
    color: palette.text
  },
  currency: {
    fontSize: 12,
    fontWeight: "600",
    color: palette.textMuted
  },
  muted: {
    fontSize: 12,
    color: palette.textMuted,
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
    backgroundColor: palette.surface,
    borderRadius: 20,
    overflow: "hidden",
    marginBottom: 10,
    ...shadowCard
  },
  wideImgBox: {
    width: 120,
    height: 120,
    backgroundColor: palette.surfaceElevated,
    position: "relative"
  },
  textCover: {
    alignItems: "center",
    justifyContent: "center",
    padding: 10,
    gap: 4
  },
  textCoverLabel: {
    fontSize: 14,
    fontWeight: "900",
    color: palette.primaryText,
    textAlign: "center"
  },
  textCoverTitle: {
    fontSize: 12,
    fontWeight: "600",
    color: palette.textMuted,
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
