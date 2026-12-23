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
import { Animated, PanResponder, StyleSheet, TouchableOpacity, View, Text, useWindowDimensions } from "react-native";
import { clampFabPosition } from "../responsive";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Sparkles, X } from "lucide-react-native";
import { theme } from "../theme";
import { useI18n } from "../I18nContext";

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
const HIDE_ROUTES = ["AIAssistant", "ReelsTab", "Login", "Register", "Chat"];

export function hideOnRouteOf(routeName) {
    return typeof routeName === "string" && HIDE_ROUTES.includes(routeName);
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
                return typeof route.name === "string" ? route.name : "";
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
    if (!isRecord(obj) || !Number.isFinite(obj.x) || !Number.isFinite(obj.y)
        || !Number.isFinite(W) || !Number.isFinite(H)) return null;
    return { x: clampTo(obj.x, W - FAB_SIZE), y: clampTo(obj.y, H - FAB_SIZE) };
}

export function fabReleaseOf(g, W, H) {
    if (!isRecord(g) || !Number.isFinite(g.moveX) || !Number.isFinite(g.moveY)
        || !Number.isFinite(W) || !Number.isFinite(H)) return null;
    return {
        x: (g.moveX < W / 2) ? 16 : W - FAB_SIZE - 16,
        y: Math.max(80, Math.min(Math.max(80, H - FAB_SIZE - 160), g.moveY - FAB_SIZE / 2)),
        isTap: Number.isFinite(g.dx) && Number.isFinite(g.dy)
            && Math.abs(g.dx) < 6 && Math.abs(g.dy) < 6,
    };
}

export default function AIAssistantFab({ navRef }) {
    const { t } = useI18n();
    const { width: W, height: H } = useWindowDimensions();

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
            off = typeof navRef.addListener === "function"
                ? navRef.addListener("state", update) : undefined;
        } catch (_) { off = undefined; }
        return () => {
            clearTimeout(initial);
            if (typeof off === "function") { try { off(); } catch (_) {} }
        };
    }, [navRef]);
    const hideOnRoute = hideOnRouteOf(routeName);

    const [hidden, setHidden] = useState(false);
    const pan = useRef(new Animated.ValueXY({ x: W - FAB_SIZE - 16, y: H - 200 })).current;
    // Latest dims/nav for the once-created PanResponder and the
    // mount-only restore effect (first-render closures went stale on
    // rotation / a swapped navRef).
    const dimsRef = useRef({ W, H });
    dimsRef.current = { W, H };
    const navRefRef = useRef(navRef);
    navRefRef.current = navRef;
    const navAtRef = useRef(0);
    const openAssistant = () => {
        const now = Date.now();
        if (now - navAtRef.current < 600) return; // double-tap guard
        navAtRef.current = now;
        try {
            const nav = navRefRef.current?.current;
            if (typeof nav?.navigate === "function") nav.navigate("AIAssistant");
            else navAtRef.current = 0;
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
                if (!alive || !p) return;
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
            onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 4 || Math.abs(g.dy) > 4,
            onPanResponderGrant: () => {
                pan.extractOffset();
            },
            onPanResponderMove: Animated.event([null, { dx: pan.x, dy: pan.y }], { useNativeDriver: false }),
            onPanResponderRelease: async (_, g) => {
                pan.flattenOffset();
                const rel = fabReleaseOf(g, dimsRef.current.W, dimsRef.current.H);
                if (!rel) return;
                // Snap to nearest edge horizontally.
                Animated.spring(pan, { toValue: { x: rel.x, y: rel.y }, useNativeDriver: false, friction: 7 }).start();
                try {
                    await AsyncStorage.setItem(POS_KEY, JSON.stringify({ x: rel.x, y: rel.y }));
                } catch (_) {}
                // Detect a "tap" (negligible movement): open the assistant.
                if (rel.isTap) openAssistant();
            },
            // Gesture taken over (call/scroll): flatten the extracted
            // offset or the FAB jumps on the next drag.
            onPanResponderTerminate: () => { pan.flattenOffset(); },
        })
    ).current;

    if (hideOnRoute) return null;
    if (hidden) {
        return (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إظهار المساعد الذكي")} onPress={async () => { setHidden(false); try { await AsyncStorage.removeItem(HIDDEN_KEY); } catch (_) {} }} style={styles.restorePill} testID="ai-fab-restore">
                    <Sparkles size={14} color="#fff" />
                    <Text style={styles.restorePillText}>{t("إظهار المساعد الذكي")}</Text>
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
                <Sparkles size={22} color="#fff" strokeWidth={2.4} />
                <View style={styles.aiBadge}><Text style={styles.aiBadgeText}>AI</Text></View>
            </View>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إخفاء المساعد")}
                onPress={async () => { setHidden(true); try { await AsyncStorage.setItem(HIDDEN_KEY, "1"); } catch (_) {} }}
                style={styles.closeBtn}
                testID="ai-fab-mobile-close"
                hitSlop={8}
            >
                <X size={11} color="#EF4444" strokeWidth={3} />
            </TouchableOpacity>
        </Animated.View>
    );
}

const styles = StyleSheet.create({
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
        backgroundColor: theme.colors.primary,
        alignItems: "center",
        justifyContent: "center",
        shadowColor: "#89CFF0",
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.45,
        shadowRadius: 14,
        elevation: 12,
        borderWidth: 2,
        borderColor: "rgba(255,255,255,0.9)"
    },
    aiBadge: {
        position: "absolute",
        bottom: -4,
        right: -6,
        backgroundColor: "#EF4444",
        paddingHorizontal: 6,
        paddingVertical: 1.5,
        borderRadius: 999,
        minWidth: 22,
        alignItems: "center"
    },
    aiBadgeText: {
        color: "#fff",
        fontSize: 9,
        fontWeight: "900"
    },
    closeBtn: {
        position: "absolute",
        top: -6,
        left: -6,
        width: 22,
        height: 22,
        borderRadius: 999,
        backgroundColor: "#fff",
        borderWidth: 1,
        borderColor: theme.colors.border,
        alignItems: "center",
        justifyContent: "center",
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.15,
        shadowRadius: 4,
        elevation: 5
    },
    restorePill: {
        position: "absolute",
        bottom: 110,
        right: 16,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        backgroundColor: theme.colors.primary,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 999,
        zIndex: 1000
    },
    restorePillText: {
        color: "#fff",
        fontWeight: "900",
        fontSize: 12
    }
});
