// ThemeContext — device-aware dark/light theme with an explicit override.
import { Appearance } from "react-native";
import { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { colors as lightColors } from "./theme";
import api from "./api";

// Dark tokens unified with web .dark in frontend/src/index.css (6A);
// parity enforced by tools/check_design_tokens.py.
const darkColors = {
  ...lightColors,
  primary: "#6CC2EE",
  primaryHover: "#89CFF0",
  primaryFg: "#0A1128",
  accent: "#E8C547",
  info: "#60A5FA",
  focusRing: "#E7EEF8",
  secondary: "#1E293B",
  bg: "#0A1128",
  surface: "#151E32",
  surfaceCard: "#151E32",
  surfaceElevated: "#1E293B",
  text: "#F8FAFC",
  textMuted: "#94A3B8",
  textSubtle: "#64748B",
  border: "#334155",
  borderSubtle: "#1E293B",
  navBg: "#6CC2EE",
};

// First-frame background per scheme, for the direction gate in
// App.js (batch-4: the gate painted white and flashed in dark mode).
export const GATE_BG = { light: lightColors.bg, dark: darkColors.bg };


// Remote theme colors come from /meta/theme; a malformed payload must
// never put a non-color into the palette (RN color props expect a
// string, and an object/array/number breaks rendering). Accept only
// hex, rgb()/rgba()/hsl()/hsla() and plain named colors; anything
// else keeps the built-in token.
const COLOR_RE = /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\)|[a-zA-Z]+)$/;
function remoteColor(value, fallback) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return COLOR_RE.test(trimmed) ? trimmed : fallback;
}

const Ctx = createContext({ isDark: false, themeMode: "system", palette: lightColors, toggle: () => {}, setThemeMode: () => {} });

export function ThemeModeProvider({ children }) {
  const [themeMode, setThemeModeState] = useState("system");
  const [systemScheme, setSystemScheme] = useState(() => Appearance.getColorScheme() || "light");
  const [remoteTheme, setRemoteTheme] = useState(null);

  useEffect(() => {
    let alive = true;
    api.get("/meta/theme").then(({ data }) => { if (alive && data) setRemoteTheme(data); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    AsyncStorage.getItem("hp_dark_mode").then(v => {
      // Existing 1/0 values are explicit user choices. New installs stay on
      // system so the first screen follows the device automatically.
      if (v === "1") setThemeModeState("dark");
      else if (v === "0") setThemeModeState("light");
      else setThemeModeState("system");
    }).catch(() => {});
    const sub = Appearance.addChangeListener(({ colorScheme }) => setSystemScheme(colorScheme || "light"));
    return () => sub?.remove?.();
  }, []);

  const isDark = themeMode === "dark" || (themeMode === "system" && systemScheme === "dark");
  const palette = useMemo(() => {
    const base = isDark ? darkColors : lightColors;
    const primary = remoteColor(remoteTheme?.primary_color, base.primary);
    const primaryHover = remoteColor(remoteTheme?.primary_hover, base.primaryHover);
    const accent = remoteColor(remoteTheme?.accent_color, base.accent);
    return {
      ...base,
      primary,
      primaryHover,
      accent,
      // The bottom bar follows the primary color by default, but can be
      // overridden independently by the admin dashboard.
      navBg: remoteColor(remoteTheme?.nav_color, primary),
      navActive: isDark ? base.text : base.navActive,
      navInactive: isDark ? "rgba(231,238,248,0.78)" : base.navInactive,
      secondary: remoteColor(remoteTheme?.secondary_color, base.secondary),
    };
  }, [isDark, remoteTheme]);
  const setThemeMode = useCallback(async (mode) => {
    if (!["system", "light", "dark"].includes(mode)) return;
    setThemeModeState(mode);
    try { await AsyncStorage.setItem("hp_dark_mode", mode === "dark" ? "1" : mode === "light" ? "0" : "system"); } catch (_) {}
  }, []);
  const toggle = useCallback(() => setThemeMode(isDark ? "light" : "dark"), [isDark, setThemeMode]);
  const value = useMemo(() => ({ isDark, themeMode, palette, remoteTheme, toggle, setThemeMode }), [isDark, themeMode, palette, remoteTheme, toggle, setThemeMode]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useThemeMode = () => useContext(Ctx);
