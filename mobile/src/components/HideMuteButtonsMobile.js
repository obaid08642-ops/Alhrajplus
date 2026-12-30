import { useEffect, useState } from "react";
import { Alert, StyleSheet, Text, TouchableOpacity } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { BellOff, Eye, EyeOff } from "lucide-react-native";
import api from "../api";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { theme } from "../theme";
import { checkHidden, setHiddenCached } from "../listingFlags";
import { useThemeMode } from "../ThemeContext";


// --- malformed-input guards (pure, harness-tested) ---
export function plainIdOf(v) {
  if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? String(v) : null;
  if (typeof v !== "string") return null;
  const t = v.trim();
  return /^[A-Za-z0-9_-]{1,128}$/.test(t) ? t : null;
}
function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}
function wrapT(tRaw, cap) {
    // t throwing / returning a non-string or a huge value falls back
    // to the source Arabic label instead of handing <Text> an object
    // child or an unbounded string.
    return (key) => {
        try {
            const value = typeof tRaw === "function" ? tRaw(key) : null;
            return typeof value === "string" && value ? value.slice(0, cap) : key;
        } catch (_) {
            return key;
        }
    };
}
function safeT(useI18nFn, cap) {
    // A missing/throwing i18n context (provider not yet mounted,
    // malformed value) degrades to the source Arabic label, never a
    // crash of the host screen.
    let i18n = null;
    try { i18n = useI18nFn(); } catch (_) { i18n = null; }
    return wrapT(field(i18n, "t"), cap);
}
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function safeHook(fn) {
  try { return fn(); } catch (_) { return null; }
}
async function apiCall(method, ...args) {
  // A missing/throwing api surface rejects (callers already catch)
  // instead of throwing synchronously out of an effect or handler.
  const fn = field(api, method);
  if (typeof fn !== "function") throw new Error("api unavailable");
  return fn.apply(api, args);
}
function cacheHidden(userId, listingId, value) {
  try {
    const r = setHiddenCached(userId, listingId, value);
    const c = field(r, "catch");
    if (typeof c === "function") c.call(r, () => {});
  } catch (_) {}
}
export function isOwnerOf(user, listing) {
  const uid = isRecord(user) ? plainIdOf(field(user, "id")) : null;
  const oid = isRecord(listing) ? plainIdOf(field(listing, "user_id")) : null;
  return uid !== null && oid !== null && uid === oid;
}
export function boolFlagOf(v) { return v === true; }
export function muteViewOf(scope, targetId, label, unlabel, initialMuted) {
  const sc = typeof scope === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(scope.trim()) ? scope.trim() : null;
  const tid = plainIdOf(targetId);
  if (!sc || !tid) return null;
  if (typeof label !== "string" || !label.trim() || typeof unlabel !== "string" || !unlabel.trim()) return null;
  return { scope: sc, targetId: tid, label: label.slice(0, 200), unlabel: unlabel.slice(0, 200),
           initialMuted: typeof initialMuted === "boolean" ? initialMuted : undefined };
}
function callSafely(fn, arg) { if (typeof fn === "function") { try { fn(arg); } catch (_) {} } }
function stopEvent(e) { const fn = field(e, "stopPropagation"); if (typeof fn === "function") { try { fn.call(e); } catch (_) {} } }
function goLogin(nav) { callSafely(field(nav, "navigate"), "Login"); }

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
export function HideListingButtonMobile(props = {}) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  // Omitted/null props, throwing prop getters, and missing or
  // throwing i18n/auth/navigation contexts hide the button or
  // degrade its label, never crash the host screen.
  const listing = field(props, "listing");
  const variant = field(props, "variant") ?? "detail";
  const onHidden = field(props, "onHidden");
  const onUnhidden = field(props, "onUnhidden");
  const t = safeT(useI18n, 500);
  const user = field(safeHook(useAuth), "user");
  const nav = safeHook(useNavigation);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const listingId = plainIdOf(isRecord(listing) ? field(listing, "id") : null);
  const userId = plainIdOf(isRecord(user) ? field(user, "id") : null);
  const isCard = variant === "card";
  const isOwner = isOwnerOf(user, listing);

  useEffect(() => {
    let cancelled = false;
    if (isCard || !userId || !listingId || isOwner) {
      return undefined;
    }
    // Batched/cached via listingFlags.js (error resolves false,
    // same as the old per-button check's catch).
    Promise.resolve().then(() => checkHidden(userId, listingId)).then((value) => {
      if (!cancelled) setHidden(boolFlagOf(value));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isCard, userId, listingId, isOwner]);

  if (!listingId || isOwner) return null;
  if (isCard && !userId) return null;

  const unhide = async () => {
    await apiCall("delete", `/hidden-listings/${listingId}`);
    setHidden(false);
    if (userId) cacheHidden(userId, listingId, false);
    callSafely(onUnhidden);
  };

  const toggle = async (e) => {
    stopEvent(e);
    if (!userId) { goLogin(nav); return; }
    if (busy) return;
    setBusy(true);
    try {
      if (hidden) {
        await unhide();
      } else {
        await apiCall("post", `/hidden-listings/${listingId}`);
        setHidden(true);
        cacheHidden(userId, listingId, true);
        callSafely(onHidden);
        try {
          const alertFn = field(Alert, "alert");
          if (typeof alertFn === "function") {
            const r = alertFn.call(Alert, t("تم إخفاء الإعلان"),
              t("لن يظهر هذا الإعلان في نتائجك بعد الآن"), [
                { text: t("تراجع"), onPress: () => { unhide().catch(() => {}); } },
                { text: t("إلغاء"), style: "cancel" },
              ]);
            const c = field(r, "catch");
            if (typeof c === "function") c.call(r, () => {});
          }
        } catch (_) {}
      }
    } catch (_) {} finally { setBusy(false); }
  };

  if (isCard) {
    return (
      <TouchableOpacity onPress={toggle} disabled={busy}
        style={styles.cardBtn} hitSlop={8}
        testID={`hide-btn-${listingId}`}
        accessibilityRole="button"
        accessibilityState={{ disabled: busy }}
        accessibilityLabel={t("غير مهتم")}>
        <EyeOff size={16} color={palette.onMedia} strokeWidth={2.5} />
      </TouchableOpacity>
    );
  }
  return (
    <TouchableOpacity onPress={toggle} disabled={busy} hitSlop={8}
      style={[styles.chip, hidden && styles.chipActive]}
      accessibilityRole="button"
      accessibilityState={{ disabled: busy, selected: hidden }}
      accessibilityLabel={hidden ? t("إظهار الإعلان") : t("غير مهتم")}
      testID="mobile-hide-listing-btn">
      {hidden
        ? <Eye size={14} color={palette.primary} />
        : <EyeOff size={14} color={palette.primary} />}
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
export function MuteButtonMobile(props = {}) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const user = field(safeHook(useAuth), "user");
  const nav = safeHook(useNavigation);
  const view = muteViewOf(field(props, "scope"), field(props, "targetId"), field(props, "label"), field(props, "unlabel"), field(props, "initialMuted"));
  const userId = plainIdOf(isRecord(user) ? field(user, "id") : null);
  const [muted, setMuted] = useState(view?.initialMuted === true);
  const [busy, setBusy] = useState(false);
  const scope = view?.scope; const targetId = view?.targetId; const initialMuted = view?.initialMuted;

  useEffect(() => { if (initialMuted !== undefined) setMuted(initialMuted); }, [initialMuted]);
  useEffect(() => {
    let cancelled = false;
    if (initialMuted !== undefined || !userId || !scope || !targetId) {
      return undefined;
    }
    apiCall("get", `/notification-mutes/${scope}/${targetId}`).then((res) => {
      const data = field(res, "data");
      if (!cancelled) setMuted(boolFlagOf(isRecord(data) ? field(data, "muted") : null));
    }).catch(() => { if (!cancelled) setMuted(false); });
    return () => { cancelled = true; };
  }, [initialMuted, userId, scope, targetId]);

  if (!view) return null;
  const { label, unlabel } = view;

  const toggle = async (e) => {
    stopEvent(e);
    if (!userId) { goLogin(nav); return; }
    if (busy) return;
    setBusy(true);
    try {
      if (muted) {
        await apiCall("delete", `/notification-mutes/${scope}/${targetId}`);
        setMuted(false);
      } else {
        await apiCall("post", "/notification-mutes", { scope, target_id: targetId });
        setMuted(true);
      }
    } catch (_) {} finally { setBusy(false); }
  };

  return (
    <TouchableOpacity onPress={toggle} disabled={busy} hitSlop={8}
      style={[styles.chip, muted && styles.chipActive]}
      accessibilityRole="button"
      accessibilityState={{ disabled: busy, selected: muted }}
      accessibilityLabel={muted ? unlabel : label}
      testID={`mobile-mute-${scope}-btn`}>
      <BellOff size={14} color={palette.primary} />
      <Text style={styles.chipText}>{muted ? unlabel : label}</Text>
    </TouchableOpacity>
  );
}

const makeStyles_styles = (palette) => StyleSheet.create({
  cardBtn: {
    position: "absolute", top: 44, end: 8, width: 32, height: 32,
    borderRadius: 16, backgroundColor: palette.mediaOverlay,
    alignItems: "center", justifyContent: "center", zIndex: 2,
  },
  chip: {
    flexDirection: "row", alignItems: "center", gap: 6,
    borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8,
    backgroundColor: palette.surfaceElevated,
  },
  chipActive: { backgroundColor: palette.warningBg },
  chipText: { fontSize: 12, fontWeight: "800", color: palette.text },
});
