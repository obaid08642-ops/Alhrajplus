import { useEffect, useState } from "react";
import { View, Text, StyleSheet, Pressable, Linking } from "react-native";
import { Megaphone, X } from "lucide-react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useThemeMode } from "../ThemeContext";
import { state as stateTokens } from "../theme";
import { normalizeSiteBanner } from "../siteBanner";
import { SITE_URL } from "../siteConfig";
import { useSafeAreaInsets } from "react-native-safe-area-context";

// Mobile twin of web SiteBanner: admin announcement / maintenance
// notice from GET /site/banner ({} = disabled, renders nothing).
// Before this, an admin maintenance banner reached web users only;
// Android/iOS users saw unexplained failures. Dismissal is
// per-session (component state), like web: the notice returns on
// the next cold start until the admin turns it off.
export default function SiteBannerMobile() {
    const { palette } = useThemeMode();
    const { lang, t } = useI18n();
    const { country } = useCountry();
    const insets = useSafeAreaInsets();
    const [banner, setBanner] = useState(null);
    const [dismissed, setDismissed] = useState(false);

    // Refetch per browsing country (web parity): the banner is
    // country-scoped server-side and this shell component survives
    // a country switch. Dismissal resets with the country.
    useEffect(() => {
        let cancelled = false;
        setBanner(null);
        setDismissed(false);
        try {
            api.get("/site/banner")
                .then((res) => {
                    const data = res && typeof res === "object" ? res.data : null;
                    if (!cancelled) setBanner(data);
                })
                .catch(() => {});
        } catch (_) { /* a sync api failure must not break the app */ }
        return () => { cancelled = true; };
    }, [country]);

    const view = dismissed ? null : normalizeSiteBanner(banner, lang);
    if (!view) return null;
    const levelColors = {
        info: [palette.primary, palette.primaryFg],
        warning: [palette.warning, palette.onWarning],
        success: [palette.success, palette.onSuccess],
        danger: [palette.danger, palette.onDanger],
        error: [palette.danger, palette.onDanger],
    };
    const [bg, fg] = levelColors[view.level] || levelColors.info;
    const open = () => {
        if (!view.url) return;
        const target = view.url.startsWith("/") ? `${SITE_URL}${view.url}` : view.url;
        try {
            const opened = Linking.openURL(target);
            if (opened && typeof opened.catch === "function") opened.catch(() => {});
        } catch (_) {}
    };
    return (
        <View testID="site-banner" accessibilityRole={view.warning ? "alert" : "text"}
            accessibilityLiveRegion="polite" accessibilityLabel={view.text}
            style={[styles.bar, { backgroundColor: bg, paddingTop: 6 + (insets?.top || 0) }]}>
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <Megaphone size={16} color={fg} />
            </View>
            {view.url ? (
                <Pressable onPress={open} accessibilityRole="link"
                    accessibilityLabel={view.text} testID="site-banner-link"
                    style={({ pressed }) => [styles.link,
                        pressed && { opacity: stateTokens.pressedOpacity }]}>
                    <Text style={[styles.text, { color: fg, textDecorationLine: "underline" }]}>
                        {view.text}
                    </Text>
                </Pressable>
            ) : (
                <Text style={[styles.text, { color: fg }]}>{view.text}</Text>
            )}
            <Pressable onPress={() => setDismissed(true)} accessibilityRole="button"
                accessibilityLabel={t("إغلاق")} testID="site-banner-dismiss"
                hitSlop={8}
                style={({ pressed }) => [styles.close,
                    pressed && { opacity: stateTokens.pressedOpacity }]}>
                <X size={16} color={fg} />
            </Pressable>
        </View>
    );
}

const styles = StyleSheet.create({
    bar: {
        flexDirection: "row", alignItems: "center", justifyContent: "center",
        gap: 8, paddingHorizontal: 12, paddingBottom: 6,
    },
    text: { flexShrink: 1, fontSize: 14, fontWeight: "700", textAlign: "center" },
    link: { flexShrink: 1, minHeight: 48, justifyContent: "center" },
    close: {
        minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center",
    },
});
