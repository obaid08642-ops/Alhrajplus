import { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react";
import api from "@/lib/api";

const ThemeCtx = createContext(null);

// Remote theme colors come from /meta/theme; a malformed payload must
// never put a non-color into a CSS custom property (an object/array/
// number/true coerces to garbage text, a blank string wipes the token,
// and a CSS-injection string rides through var() substitution). Accept
// only hex, rgb()/rgba()/hsl()/hsla() and plain named colors; anything
// else leaves the built-in token in place. Mirrors mobile ThemeContext.
const COLOR_RE = /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\)|[a-zA-Z]+)$/;
function remoteColor(value) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return COLOR_RE.test(trimmed) ? trimmed : null;
}

function systemPrefersDark() {
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)").matches
        : false;
}

export function ThemeProvider({ children }) {
    // `system` is the first-visit default. A later explicit light/dark choice
    // is persisted and takes precedence until the user changes it again.
    const [themeMode, setThemeModeState] = useState(() => {
        if (typeof window === "undefined") return "system";
        // Blocked/full storage throws on access; theme must fall back
        // to system instead of crashing the whole app at boot.
        try { return localStorage.getItem("hp_theme") || "system"; }
        catch (_) { return "system"; }
    });
    const [systemDark, setSystemDark] = useState(systemPrefersDark);
    const [theme, setTheme] = useState(null);
    const isDark = themeMode === "dark" || (themeMode === "system" && systemDark);

    useEffect(() => {
        if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
        const media = window.matchMedia("(prefers-color-scheme: dark)");
        const onChange = (event) => setSystemDark(event.matches);
        media.addEventListener?.("change", onChange);
        media.addListener?.(onChange);
        return () => {
            media.removeEventListener?.("change", onChange);
            media.removeListener?.(onChange);
        };
    }, []);

    useEffect(() => {
        const html = document.documentElement;
        if (isDark) html.classList.add("dark"); else html.classList.remove("dark");
        html.dataset.themeMode = themeMode;
        // Preserve the explicit `system` value instead of freezing the first
        // device result, so OS theme changes continue to be reflected.
        try { localStorage.setItem("hp_theme", themeMode); } catch (_) {}
    }, [isDark, themeMode]);

    useEffect(() => {
        api.get("/meta/theme").then(({ data }) => {
            setTheme(data);
            const primaryColor = remoteColor(data?.primary_color);
            const primaryHover = remoteColor(data?.primary_hover);
            const secondaryColor = remoteColor(data?.secondary_color);
            const accentColor = remoteColor(data?.accent_color);
            if (primaryColor) document.documentElement.style.setProperty("--primary", primaryColor);
            if (primaryHover) document.documentElement.style.setProperty("--primary-hover", primaryHover);
            // Navigation inherits the primary brand color unless an admin has
            // explicitly selected an independent (valid) value.
            const navColor = remoteColor(data?.nav_color) || primaryColor;
            if (navColor) {
                document.documentElement.style.setProperty("--nav-bg", navColor);
                document.documentElement.style.setProperty("--nav-active-bg", navColor);
            }
            if (secondaryColor) document.documentElement.style.setProperty("--secondary", secondaryColor);
            if (accentColor) document.documentElement.style.setProperty("--accent", accentColor);
        }).catch(() => {});
    }, []);

    const setThemeMode = useCallback((mode) => {
        if (!["system", "light", "dark"].includes(mode)) return;
        setThemeModeState(mode);
    }, []);
    const toggle = useCallback(() => setThemeModeState(isDark ? "light" : "dark"), [isDark]);
    const value = useMemo(() => ({ isDark, themeMode, setThemeMode, toggle, theme, setTheme }), [isDark, themeMode, setThemeMode, toggle, theme]);
    return <ThemeCtx.Provider value={value}>{children}</ThemeCtx.Provider>;
}

export const useTheme = () => useContext(ThemeCtx);
