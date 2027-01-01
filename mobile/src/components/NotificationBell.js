// NotificationBell — bell icon + red unread-count badge.
// Count rides the shared badge-summary poller (one request shared
// with the tab bar every 30s, paused in background); focus and
// push arrivals trigger a coalesced refresh of that same poller
// instead of a separate unread-count request.
import { useState, useCallback, useEffect, useRef } from "react";
import { TouchableOpacity, View, Text, StyleSheet } from "react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { Bell } from "lucide-react-native";
import { subscribeBadgeSummary, refreshBadgeSummary } from "../badgeSummaryClient";
import { useAuth } from "../AuthContext";
import { onNotificationReceived } from "../notifications";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";


// Unread count is a badge number, never a coerced guess: only a real
// non-negative integer (or plain digit string) may mint a badge.
// true / ["5"] / "0x10" / 2.5 / Infinity from a malformed payload
// previously rendered as 1 / 5 / 16 / 2.5 / "99+".
export function unreadCountOf(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return 0;
    const raw = data.count;
    const n = typeof raw === "number" ? raw
        : (typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN);
    if (!Number.isSafeInteger(n) || n <= 0) return 0;
    return Math.min(n, 1000000);
}

export default function NotificationBell({ tintLight = false }) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const nav = useNavigation();
    const { t } = useI18n();
    const navAtRef = useRef(0);
    const { user } = useAuth();
    const [count, setCount] = useState(0);
    const seqRef = useRef(0);
    const light = tintLight === true;

    const refresh = useCallback(() => {
        if (!user) { setCount(0); return; }
        refreshBadgeSummary();
    }, [user]);

    useEffect(() => {
        const userKey = user
            ? String(user.id || user.user_id || user.email || "") : "";
        if (!userKey) { setCount(0); return undefined; }
        return subscribeBadgeSummary(userKey, (summary) => {
            setCount(summary ? summary.notificationsUnread : 0);
        });
    }, [user]);

    // Logout clears the badge immediately, not at next focus.
    useEffect(() => { if (!user) { seqRef.current += 1; setCount(0); } }, [user]);

    // Extracted to top-level — never nest a hook inside another hook's argument.
    const onFocusCallback = useCallback(() => { refresh(); }, [refresh]);
    useFocusEffect(onFocusCallback);

    // Live refresh whenever a push notification arrives — no reload needed.
    useEffect(() => {
        let unsub = null;
        try { unsub = onNotificationReceived(() => refresh()); } catch { unsub = null; }
        return () => { if (typeof unsub === "function") { try { unsub(); } catch {} } };
    }, [refresh]);

    return (
        <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={count > 0 ? `${t("الإشعارات")} (${count > 99 ? "99+" : count})` : t("الإشعارات")}
            onPress={() => {
                const now = Date.now();
                if (now - navAtRef.current < 600) return;
                navAtRef.current = now;
                try { nav.navigate(user ? "Notifications" : "Login"); } catch { navAtRef.current = 0; }
            }}
            style={[styles.btn, light && styles.btnLight]}
            testID="notification-bell-btn"
            hitSlop={6}
            activeOpacity={0.8}
        >
            <Bell size={22} color={light ? palette.surface : palette.text} />
            {count > 0 && (
                <View style={styles.badge} testID="notification-bell-badge">
                    <Text style={styles.badgeText}>{count > 99 ? "99+" : count}</Text>
                </View>
            )}
        </TouchableOpacity>
    );
}

const makeStyles_styles = (palette) => StyleSheet.create({
    btn: {
        width: 48, height: 48, borderRadius: 999,
        backgroundColor: palette.surface,
        borderWidth: 1, borderColor: palette.border,
        alignItems: "center", justifyContent: "center",
        position: "relative",
    },
    btnLight: { backgroundColor: palette.onMediaSoft, borderColor: palette.onMediaSoft },
    badge: {
        position: "absolute", top: -3, right: -3,
        minWidth: 18, height: 18, borderRadius: 999,
        backgroundColor: palette.notify,
        paddingHorizontal: 5,
        alignItems: "center", justifyContent: "center",
        borderWidth: 2, borderColor: palette.bg,
    },
    badgeText: { color: palette.onNotify, fontSize: 12, fontWeight: "700" },
});
