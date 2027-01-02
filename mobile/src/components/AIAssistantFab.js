/**
 * Draggable AI Assistant FAB (mobile).
 * - Smooth dragging via PanResponder + Animated.ValueXY (no per-frame re-render).
 * - Closable via a small × button (top-end of FAB).
 * - Tap opens the AIAssistant screen.
 * - Hidden-flag + last position persisted to AsyncStorage.
 * - When hidden, a tiny restore pill stays on screen
 *   (except on routes where the FAB itself is hidden) so hiding is
 *   never one-way; tapping it restores the FAB.
 */
import { useEffect, useRef, useState } from "react";
import { Animated, I18nManager, PanResponder, StyleSheet, TouchableOpacity, View, Text, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { clampFabPosition } from "../responsive";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Sparkles, X } from "lucide-react-native";
import { theme } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

const POS_KEY = "hp_ai_fab_pos_mobile";
const HIDDEN_KEY = "hp_ai_fab_hidden_mobile";
const FAB_SIZE = 58;

/**
 * Helper — read the leaf route name from the container ref. Drills into
 * nested navigators so we get e.g. "HomeTab" when the user is on the home
 * screen inside the Main tab navigator. Returns "" if the ref isn't ready
 * yet (mount-phase race) — caller treats that as "show the FAB".
 */
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
// ChatTab too: the thread (composer/send) lives inside the tab, so
// hiding only the stack "Chat" left the FAB over the composer.
// Auth-recovery screens likewise must not be covered mid-flow.
const HIDE_ROUTES = Object.freeze(["AIAssistant", "ReelsTab", "Login", "Register", "Chat", "ChatTab", "ForgotPassword", "ResetPassword", "VerifyEmail", "ListingDetail", "Post", "Map"]);
function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}
function safeT(useI18nFn, cap) {
    // Missing/throwing i18n context, or t throwing / returning a
    // non-string or huge value, falls back to the source label
    // instead of crashing the host screen or handing <Text> an object.
    let i18n = null;
    try { i18n = useI18nFn(); } catch (_) { i18n = null; }
    const tRaw = field(i18n, "t");
    return (key) => {
        try {
            const value = typeof tRaw === "function" ? tRaw(key) : null;
            return typeof value === "string" && value ? value.slice(0, cap) : key;
        } catch (_) {
            return key;
        }
    };
}
// Real window dims are positive and far below this ceiling; a
// malformed 1e308 dim previously clamped the FAB to a huge offset.
const dimOf = (v) => (Number.isFinite(v) && v > 0 && v <= 100000 ? v : null);

export function hideOnRouteOf(routeName) {
    return typeof routeName === "string" && routeName.length <= 128
        && HIDE_ROUTES.includes(routeName);
}

export function getRouteName(navRef) {
    try {
        const state = navRef?.current?.getRootState?.();
        let node = isRecord(state) ? state : null;
        const seen = new Set();
        for (let depth = 0; node && depth < 32; depth += 1) {
            if (seen.has(node)) return "";
            seen.add(node);
            if (!Array.isArray(node.routes) || !node.routes.length) return "";
            const idx = node.index == null ? 0 : node.index;
            if (!Number.isSafeInteger(idx) || idx < 0 || idx >= node.routes.length) return "";
            const route = node.routes[idx];
            if (!isRecord(route)) return "";
            if (!isRecord(route.state)) {
                const name = route.name;
                return typeof name === "string" && name.length <= 128 ? name : "";
            }
            node = route.state;
        }
        return "";
    } catch (_) {
        return "";
    }
}

const clampTo = (v, hi) => Math.max(0, Math.min(Math.max(0, hi), v));

export function fabPositionOf(obj, W, H) {
    // Throwing x/y getters are malformed persisted data to drop,
    // never a crash; dims are sanity-capped (see dimOf).
    const x = field(obj, "x");
    const y = field(obj, "y");
    const w = dimOf(W);
    const h = dimOf(H);
    if (!isRecord(obj) || !Number.isFinite(x) || !Number.isFinite(y) || !w || !h) return null;
    // Reserve the floating tab bar zone (same 160 as release clamp):
    // a saved position must never restore over the bar/content.
    return Object.freeze({ x: clampTo(x, w - FAB_SIZE), y: clampTo(y, Math.max(80, h - FAB_SIZE - 160)) });
}

export function fabReleaseOf(g, W, H) {
    const moveX = field(g, "moveX");
    const moveY = field(g, "moveY");
    const dx = field(g, "dx");
    const dy = field(g, "dy");
    const w = dimOf(W);
    const h = dimOf(H);
    if (!isRecord(g) || !Number.isFinite(moveX) || !Number.isFinite(moveY) || !w || !h) return null;
    return Object.freeze({
        // Clamped on-screen even on a window narrower/shorter than
        // the FAB + margins (previously x/y could go negative or
        // past the bottom edge).
        x: clampTo(moveX < w / 2 ? 16 : w - FAB_SIZE - 16, w - FAB_SIZE),
        y: clampTo(Math.max(80, Math.min(Math.max(80, h - FAB_SIZE - 160), moveY - FAB_SIZE / 2)), h - FAB_SIZE),
        isTap: Number.isFinite(dx) && Number.isFinite(dy)
            && Math.abs(dx) < 6 && Math.abs(dy) < 6,
    });
}

export default function AIAssistantFab(props = {}) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const insets = useSafeAreaInsets();
    const isRTL = !!I18nManager.isRTL;
    // Null props / throwing prop, i18n or dims getters degrade to
    // defaults instead of crashing the host screen.
    const navRef = field(props, "navRef");
    const t = safeT(useI18n, 500);
    let win = null;
    try { win = useWindowDimensions(); } catch (_) { win = null; }
    const W = dimOf(field(win, "width")) ?? 360;
    const H = dimOf(field(win, "height")) ?? 640;

    // We can't subscribe to the navigation ref via hooks, so we poll it
    // using a "listener" pattern: subscribe to navRef.addListener('state').
    const [routeName, setRouteName] = useState("");
    useEffect(() => {
        if (!navRef) return undefined;
        const update = () => setRouteName(getRouteName(navRef));
        // Initial read after first paint when the ref is hooked up.
        const initial = setTimeout(update, 50);
        // navigation container refs expose addListener for state changes.
        let off;
        try {
            const addListener = field(navRef, "addListener");
            off = typeof addListener === "function"
                ? addListener.call(navRef, "state", update) : undefined;
        } catch (_) { off = undefined; }
        return () => {
            clearTimeout(initial);
            if (typeof off === "function") { try { off(); } catch (_) {} }
        };
    }, [navRef]);
    const hideOnRoute = hideOnRouteOf(routeName);

    const [hidden, setHidden] = useState(false);
    const pan = useRef(new Animated.ValueXY({ x: isRTL ? 16 : W - FAB_SIZE - 16, y: H - 200 })).current;
    // Latest dims/nav for the once-created PanResponder and the
    // mount-only restore effect (first-render closures went stale on
    // rotation / a swapped navRef).
    const dimsRef = useRef({ W, H });
    dimsRef.current = { W, H };
    const navRefRef = useRef(navRef);
    navRefRef.current = navRef;
    const navAtRef = useRef(0);
    // Serializes hide/restore persistence: a slow hide write landing
    // after a fast restore remove would re-hide the FAB on restart.
    const persistRef = useRef(Promise.resolve());
    const persist = (op) => {
        persistRef.current = persistRef.current.then(op, op).catch(() => {});
    };
    const openAssistant = () => {
        const now = Date.now();
        if (now - navAtRef.current < 600) return; // double-tap guard
        navAtRef.current = now;
        try {
            const nav = field(navRefRef.current, "current");
            const navigate = field(nav, "navigate");
            if (typeof navigate === "function") {
                const r = navigate.call(nav, "AIAssistant");
                if (r && typeof r.catch === "function") {
                    r.catch(() => { navAtRef.current = 0; });
                }
            } else navAtRef.current = 0;
        } catch (_) { navAtRef.current = 0; }
    };
    useEffect(() => { pan.stopAnimation((v) => pan.setValue(clampFabPosition(v, { width: W, height: H, size: FAB_SIZE }))); }, [W, H, pan]);

    // Restore persisted state on mount only. Deps must not include W/H:
    // re-running on rotation re-hid a just-restored FAB (removeItem not
    // yet landed) and snapped a dragged position back to the persisted
    // one; the clamp effect above already handles resize.
    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const h = await AsyncStorage.getItem(HIDDEN_KEY);
                if (!alive) return;
                if (h === "1") setHidden(true);
                const p = await AsyncStorage.getItem(POS_KEY);
                // A real position payload is a few dozen chars; never
                // JSON.parse an unbounded persisted string.
                if (!alive || typeof p !== "string" || !p || p.length > 256) return;
                const { W: w, H: hgt } = dimsRef.current;
                const pos = fabPositionOf(JSON.parse(p), w, hgt);
                if (pos) pan.setValue(clampFabPosition(pos, { width: w, height: hgt, size: FAB_SIZE }));
            } catch (_) {}
        })();
        return () => { alive = false; };
    }, [pan]);

    // PanResponder for smooth dragging.
    const panResponder = useRef(
        PanResponder.create({
            // Claim the responder on touch START: with move-only
            // claiming, a plain tap (no movement) never granted the
            // responder, release never fired, and the inner View is
            // not pressable — tapping the FAB did nothing. Bubble
            // phase (not capture) keeps the close button's own
            // Touchable first in line for its corner.
            onStartShouldSetPanResponder: () => true,
            onMoveShouldSetPanResponder: (_, g) => {
                try { return Math.abs(g?.dx) > 4 || Math.abs(g?.dy) > 4; }
                catch (_) { return false; }
            },
            onPanResponderGrant: () => {
                pan.extractOffset();
            },
            onPanResponderMove: Animated.event([null, { dx: pan.x, dy: pan.y }], { useNativeDriver: false }),
            onPanResponderRelease: async (_, g) => {
                pan.flattenOffset();
                const rel = fabReleaseOf(g, dimsRef.current.W, dimsRef.current.H);
                if (!rel) return;
                // Plain tap: open in place — no edge snap, no
                // position rewrite for a touch that never dragged.
                if (rel.isTap) { openAssistant(); return; }
                // Snap to nearest edge horizontally.
                Animated.spring(pan, { toValue: { x: rel.x, y: rel.y }, useNativeDriver: false, friction: 7 }).start();
                try {
                    await AsyncStorage.setItem(POS_KEY, JSON.stringify({ x: rel.x, y: rel.y }));
                } catch (_) {}
            },
            // Gesture taken over (call/scroll): flatten the extracted
            // offset or the FAB jumps on the next drag.
            onPanResponderTerminate: () => { pan.flattenOffset(); },
        })
    ).current;

    if (hideOnRoute) return null;
    if (hidden) {
        return (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إظهار المساعد الذكي")} onPress={() => { setHidden(false); persist(() => AsyncStorage.removeItem(HIDDEN_KEY)); }} style={[styles.restorePill, {
                        bottom: 124 + (insets?.bottom || 0),
                        maxWidth: Math.max(0, W - 32),
                        ...(isRTL
                            ? { left: 16 + (insets?.left || 0) }
                            : { right: 16 + (insets?.right || 0) }),
                    }]} testID="ai-fab-restore">
                    <Sparkles size={16} color={palette.onPrimary} />
                    <Text numberOfLines={1} style={styles.restorePillText}>{t("إظهار المساعد الذكي")}</Text>
            </TouchableOpacity>
        );
    }

    return (
        <Animated.View
            style={[styles.fabWrap, { transform: pan.getTranslateTransform() }]}
            {...panResponder.panHandlers}
            testID="ai-fab-mobile-wrap"
        >
            <View style={styles.fab} accessible accessibilityRole="button" accessibilityLabel={t("فتح المساعد الذكي")} onAccessibilityTap={openAssistant}>
                <Sparkles size={24} color={palette.onPrimary} strokeWidth={2.4} />
                <View style={[styles.aiBadge, isRTL ? { left: -6 } : { right: -6 }]}><Text style={styles.aiBadgeText}>AI</Text></View>
            </View>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إخفاء المساعد")}
                onPress={() => { setHidden(true); persist(() => AsyncStorage.setItem(HIDDEN_KEY, "1")); }}
                style={[styles.closeBtn, isRTL ? { right: -6 } : { left: -6 }]}
                testID="ai-fab-mobile-close"
                hitSlop={12}
            >
                <X size={16} color={palette.notify} strokeWidth={3} />
            </TouchableOpacity>
        </Animated.View>
    );
}

const makeStyles_styles = (palette) => StyleSheet.create({
    fabWrap: {
        position: "absolute",
        top: 0,
        left: 0,
        width: FAB_SIZE,
        height: FAB_SIZE,
        zIndex: 1000,
        elevation: 12
    },
    fab: {
        width: FAB_SIZE,
        height: FAB_SIZE,
        borderRadius: 999,
        backgroundColor: palette.primary,
        alignItems: "center",
        justifyContent: "center",
        shadowColor: palette.primaryTint,
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.45,
        shadowRadius: 14,
        elevation: 12,
        borderWidth: 2,
        borderColor: palette.onMediaSoft
    },
    aiBadge: {
        position: "absolute",
        bottom: -4,
        backgroundColor: palette.notify,
        paddingHorizontal: 6,
        paddingVertical: 1.5,
        borderRadius: 999,
        minWidth: 22,
        alignItems: "center"
    },
    aiBadgeText: {
        color: palette.onNotify,
        fontSize: 12,
        fontWeight: "900"
    },
    closeBtn: {
        position: "absolute",
        top: -6,
        width: 22,
        height: 22,
        borderRadius: 999,
        backgroundColor: palette.surface,
        borderWidth: 1,
        borderColor: palette.border,
        alignItems: "center",
        justifyContent: "center",
        shadowColor: palette.brandBlack,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.15,
        shadowRadius: 4,
        elevation: 5
    },
    restorePill: { minHeight: 48, justifyContent: "center",
        position: "absolute",
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        backgroundColor: palette.primary,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 999,
        zIndex: 1000
    },
    restorePillText: {
        color: palette.onPrimary,
        fontWeight: "900",
        fontSize: 12,
        // Long translations must shrink inside the pill's maxWidth
        // instead of overflowing past the screen edge.
        flexShrink: 1,
        minWidth: 0
    }
});
