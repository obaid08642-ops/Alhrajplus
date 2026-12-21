import { useEffect, useState } from "react";
import { Alert, StyleSheet, Text, TouchableOpacity } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { BellOff, Eye, EyeOff } from "lucide-react-native";
import api from "../api";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { theme } from "../theme";
import { checkHidden, setHiddenCached } from "../listingFlags";


// --- malformed-input guards (pure, harness-tested) ---
export function plainIdOf(v) {
  if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? String(v) : null;
  if (typeof v !== "string") return null;
  const t = v.trim();
  return /^[A-Za-z0-9_-]{1,128}$/.test(t) ? t : null;
}
export function isOwnerOf(user, listing) {
  const uid = user && typeof user === "object" && !Array.isArray(user) ? plainIdOf(user.id) : null;
  const oid = listing && typeof listing === "object" && !Array.isArray(listing) ? plainIdOf(listing.user_id) : null;
  return uid !== null && oid !== null && uid === oid;
}
export function boolFlagOf(v) { return v === true; }
export function muteViewOf(scope, targetId, label, unlabel, initialMuted) {
  const sc = typeof scope === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(scope.trim()) ? scope.trim() : null;
  const tid = plainIdOf(targetId);
  if (!sc || !tid) return null;
  if (typeof label !== "string" || !label || typeof unlabel !== "string" || !unlabel) return null;
  return { scope: sc, targetId: tid, label, unlabel,
           initialMuted: typeof initialMuted === "boolean" ? initialMuted : undefined };
}
function callSafely(fn) { if (typeof fn === "function") { try { fn(); } catch (_) {} } }
function stopEvent(e) { if (e && typeof e.stopPropagation === "function") { try { e.stopPropagation(); } catch (_) {} } }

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
  const listingId = plainIdOf(listing && typeof listing === "object" && !Array.isArray(listing) ? listing.id : null);
  const userId = plainIdOf(user && typeof user === "object" && !Array.isArray(user) ? user.id : null);
  const isCard = variant === "card";
  const isOwner = isOwnerOf(user, listing);

  useEffect(() => {
    let cancelled = false;
    if (isCard || !userId || !listingId || isOwner) {
      return undefined;
    }
    // Batched/cached via listingFlags.js (error resolves false,
    // same as the old per-button check's catch).
    checkHidden(userId, listingId).then((value) => {
      if (!cancelled) setHidden(boolFlagOf(value));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isCard, userId, listingId, isOwner]);

  if (!listingId || isOwner) return null;
  if (isCard && !userId) return null;

  const unhide = async () => {
    await api.delete(`/hidden-listings/${listingId}`);
    setHidden(false);
    if (userId) setHiddenCached(userId, listingId, false);
    callSafely(onUnhidden);
  };

  const toggle = async (e) => {
    stopEvent(e);
    if (!userId) { try { nav.navigate("Login"); } catch (_) {} return; }
    if (busy) return;
    setBusy(true);
    try {
      if (hidden) {
        await unhide();
      } else {
        await api.post(`/hidden-listings/${listingId}`);
        setHidden(true);
        setHiddenCached(userId, listingId, true);
        callSafely(onHidden);
        Alert.alert(t("تم إخفاء الإعلان"),
          t("لن يظهر هذا الإعلان في نتائجك بعد الآن"), [
            { text: t("تراجع"), onPress: () => { unhide().catch(() => {}); } },
            { text: t("إلغاء"), style: "cancel" },
          ]);
      }
    } catch (_) {} finally { setBusy(false); }
  };

  if (isCard) {
    return (
      <TouchableOpacity onPress={toggle} disabled={busy}
        style={styles.cardBtn} hitSlop={8}
        testID={`hide-btn-${listingId}`}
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
export function MuteButtonMobile(props) {
  const { user } = useAuth();
  const nav = useNavigation();
  const view = muteViewOf(props?.scope, props?.targetId, props?.label, props?.unlabel, props?.initialMuted);
  const userId = plainIdOf(user && typeof user === "object" && !Array.isArray(user) ? user.id : null);
  const [muted, setMuted] = useState(view?.initialMuted === true);
  const [busy, setBusy] = useState(false);
  const scope = view?.scope; const targetId = view?.targetId; const initialMuted = view?.initialMuted;

  useEffect(() => { if (initialMuted !== undefined) setMuted(initialMuted); }, [initialMuted]);
  useEffect(() => {
    let cancelled = false;
    if (initialMuted !== undefined || !userId || !scope || !targetId) {
      return undefined;
    }
    api.get(`/notification-mutes/${scope}/${targetId}`).then(({ data }) => {
      if (!cancelled) setMuted(boolFlagOf(data && typeof data === "object" ? data.muted : null));
    }).catch(() => { if (!cancelled) setMuted(false); });
    return () => { cancelled = true; };
  }, [initialMuted, userId, scope, targetId]);

  if (!view) return null;
  const { label, unlabel } = view;

  const toggle = async (e) => {
    stopEvent(e);
    if (!userId) { try { nav.navigate("Login"); } catch (_) {} return; }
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
