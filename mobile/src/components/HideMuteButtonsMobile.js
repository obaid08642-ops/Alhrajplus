import { useEffect, useState } from "react";
import { Alert, StyleSheet, Text, TouchableOpacity } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { BellOff, Eye, EyeOff } from "lucide-react-native";
import api from "../api";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { theme } from "../theme";
import { checkHidden, setHiddenCached } from "../listingFlags";

// Slice A (competitor gap): not-interested/hide listing +
// notification mutes per listing/seller/saved search — mobile
// mirror of web HideMuteButtons.js, same backend routes.

/**
 * Hide ("not interested") toggle.
 * variant="card": compact eye-off over the cover; hiding calls
 * onHidden so the card removes itself, alert offers undo.
 * variant="detail": chip in the detail "more" row that first
 * reads the current hidden state.
 */
export function HideListingButtonMobile({ listing, variant = "detail", onHidden, onUnhidden }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const nav = useNavigation();
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const isOwner = user && listing?.user_id === user.id;

  useEffect(() => {
    let cancelled = false;
    if (variant !== "detail" || !user || !listing?.id || isOwner) {
      return undefined;
    }
    // Batched/cached via listingFlags.js (error resolves false,
    // same as the old per-button check's catch).
    checkHidden(user.id, listing.id).then((value) => {
      if (!cancelled) setHidden(value);
    });
    return () => { cancelled = true; };
  }, [variant, user, listing?.id, isOwner]);

  if (!listing?.id || isOwner) return null;
  if (variant === "card" && !user) return null;

  const unhide = async () => {
    await api.delete(`/hidden-listings/${listing.id}`);
    setHidden(false);
    setHiddenCached(user?.id, listing.id, false);
    onUnhidden?.();
  };

  const toggle = async (e) => {
    e?.stopPropagation?.();
    if (!user) { nav.navigate("Login"); return; }
    if (busy) return;
    setBusy(true);
    try {
      if (hidden) {
        await unhide();
      } else {
        await api.post(`/hidden-listings/${listing.id}`);
        setHidden(true);
        setHiddenCached(user.id, listing.id, true);
        onHidden?.();
        Alert.alert(t("تم إخفاء الإعلان"),
          t("لن يظهر هذا الإعلان في نتائجك بعد الآن"), [
            { text: t("تراجع"), onPress: () => { unhide().catch(() => {}); } },
            { text: t("إلغاء"), style: "cancel" },
          ]);
      }
    } catch (_) {} finally { setBusy(false); }
  };

  if (variant === "card") {
    return (
      <TouchableOpacity onPress={toggle} disabled={busy}
        style={styles.cardBtn} hitSlop={8}
        testID={`hide-btn-${listing.id}`}
        accessibilityLabel={t("غير مهتم")}>
        <EyeOff size={16} color="#fff" strokeWidth={2.5} />
      </TouchableOpacity>
    );
  }
  return (
    <TouchableOpacity onPress={toggle} disabled={busy}
      style={[styles.chip, hidden && styles.chipActive]}
      testID="mobile-hide-listing-btn">
      {hidden
        ? <Eye size={14} color={theme.colors.primary} />
        : <EyeOff size={14} color={theme.colors.primary} />}
      <Text style={styles.chipText}>
        {hidden ? t("إظهار الإعلان") : t("غير مهتم")}
      </Text>
    </TouchableOpacity>
  );
}

/**
 * Notification mute toggle for one listing / seller / saved
 * search. Pass initialMuted when the parent already fetched
 * /notification-mutes (saved-search list).
 */
export function MuteButtonMobile({ scope, targetId, label, unlabel, initialMuted }) {
  const { user } = useAuth();
  const nav = useNavigation();
  const [muted, setMuted] = useState(!!initialMuted);
  const [busy, setBusy] = useState(false);

  useEffect(() => { setMuted(!!initialMuted); }, [initialMuted]);
  useEffect(() => {
    let cancelled = false;
    if (initialMuted !== undefined || !user || !targetId) {
      return undefined;
    }
    api.get(`/notification-mutes/${scope}/${targetId}`).then(({ data }) => {
      if (!cancelled) setMuted(!!data?.muted);
    }).catch(() => { if (!cancelled) setMuted(false); });
    return () => { cancelled = true; };
  }, [initialMuted, user, scope, targetId]);

  if (!targetId) return null;

  const toggle = async (e) => {
    e?.stopPropagation?.();
    if (!user) { nav.navigate("Login"); return; }
    if (busy) return;
    setBusy(true);
    try {
      if (muted) {
        await api.delete(`/notification-mutes/${scope}/${targetId}`);
        setMuted(false);
      } else {
        await api.post("/notification-mutes", { scope, target_id: targetId });
        setMuted(true);
      }
    } catch (_) {} finally { setBusy(false); }
  };

  return (
    <TouchableOpacity onPress={toggle} disabled={busy}
      style={[styles.chip, muted && styles.chipActive]}
      testID={`mobile-mute-${scope}-btn`}>
      <BellOff size={14} color={theme.colors.primary} />
      <Text style={styles.chipText}>{muted ? unlabel : label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  cardBtn: {
    position: "absolute", top: 44, end: 8, width: 32, height: 32,
    borderRadius: 16, backgroundColor: "rgba(0,0,0,0.45)",
    alignItems: "center", justifyContent: "center", zIndex: 2,
  },
  chip: {
    flexDirection: "row", alignItems: "center", gap: 6,
    borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8,
    backgroundColor: theme.colors.surfaceElevated,
  },
  chipActive: { backgroundColor: "#FEF3C7" },
  chipText: { fontSize: 12, fontWeight: "800", color: theme.colors.text },
});
