// ThemeContext — device-aware dark/light theme with an explicit override.
import { Appearance } from "react-native";
import { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { colors as lightColors, darkColors } from "./theme";
import api from "./api";

// Dark tokens unified with web .dark in frontend/src/index.css (6A);
// parity enforced by tools/check_design_tokens.py.

// --- watch-0542 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const fieldOf = (v, key) => { try { return recOf(v)[key]; } catch (_) { return undefined; } };
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fb);
const clampOf = (v, lo, hi, fb = lo) => Math.min(hi, Math.max(lo, finiteOf(v, fb)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(fieldOf(row, key));
    if (!k || seen.has(k)) continue; seen.add(k);
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" && r ? r.slice(0, 500) : textOf(s, 500); } catch (_) { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const urlOf = (v) => { // scheme whitelist: unknown never opened raw
  const u = textOf(v, 2048).trim();
  return /^(https?:\/\/|tel:|mailto:)/i.test(u) ? u : "";
};
// double-tap guard: same action key inside the window is dropped
const lastTapAt = new Map();
const tapGuard = (key, ms = 600) => {
  const now = Date.now();
  if (now - (lastTapAt.get(key) || 0) < ms) return false;
  lastTapAt.set(key, now); return true;
};


// First-frame background per scheme, for the direction gate in
// App.js (batch-4: the gate painted white and flashed in dark mode).
export const GATE_BG = Object.freeze({ light: lightColors.bg, dark: darkColors.bg });


// Remote theme colors come from /meta/theme; a malformed payload must
// never put a non-color into the palette (RN color props expect a
// string, and an object/array/number breaks rendering). Accept only
// hex, rgb()/rgba()/hsl()/hsla() and plain named colors; anything
// else keeps the built-in token.
const LEGACY_THEME_COLORS = new Set(("#89cff0 #6daee0 #0a1128 #d4af37 #4fb6e6 #2196d9 "
    + "#0f1b3a #0f1a35 #151e32 #1e293b #6cc2ee #a8d8ea #e8c547 #b8941f #0b6fa4 #095a86 "
    + "#8a6d1f #f1f6fa #e8f2fa #0f172a #475569 #64748b #cbd5e1 #e2e8f0 #94a3b8 #334155 "
    + "#f8fafc #f1f5f9 #2563eb #60a5fa #10b981 #ef4444 #f59e0b #0f766e #01c9ff").split(" "));
const COLOR_RE = /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\)|[a-zA-Z]+)$/;
function remoteColor(value, fallback) {
  if (typeof value !== "string" || value.length > 64) return fallback;
  const trimmed = value.trim();
  // Identity guard (batch 1): legacy palette never overwrites tokens.
  if (LEGACY_THEME_COLORS.has(trimmed.toLowerCase())) return fallback;
  return COLOR_RE.test(trimmed) ? trimmed : fallback;
}

// Whitelists: unknown mode/scheme values are never stored or rendered raw.
const THEME_MODES = ["system", "light", "dark"];
const modeOf = (v) => (THEME_MODES.includes(v) ? v : "system");
const schemeOf = (v) => (v === "dark" ? "dark" : "light");
const storedModeOf = (v) => (v === "1" ? "dark" : v === "0" ? "light" : "system");

const Ctx = createContext({ isDark: false, themeMode: "system", palette: lightColors, toggle: () => {}, setThemeMode: () => {} });

export function ThemeModeProvider(props) {
  const children = fieldOf(props, "children");
  const [themeMode, setThemeModeState] = useState("system");
  // Appearance may be missing/throwing on web or a stale native binary:
  // degrade to light instead of crashing the root provider.
  const [systemScheme, setSystemScheme] = useState(() => {
    try { return schemeOf(Appearance.getColorScheme()); } catch (_) { return "light"; }
  });
  const [remoteTheme, setRemoteTheme] = useState(null);

  useEffect(() => {
    let alive = true;
    // api.get throwing synchronously / returning a non-promise / a payload
    // with a throwing data getter must degrade to built-in tokens; only a
    // plain record payload is stored (never a raw unknown value).
    Promise.resolve()
      .then(() => api.get("/meta/theme"))
      .then((res) => {
        const data = fieldOf(res, "data");
        if (alive && data && typeof data === "object" && !Array.isArray(data)) {
          setRemoteTheme(data);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    // Same guard for storage: a synchronous throw or a late resolution
    // after unmount must not crash or set state on a dead provider.
    Promise.resolve()
      .then(() => AsyncStorage.getItem("hp_dark_mode"))
      .then((v) => {
        // Existing 1/0 values are explicit user choices. New installs stay
        // on system so the first screen follows the device automatically.
        if (alive) setThemeModeState(storedModeOf(v));
      })
      .catch(() => {});
    let sub = null;
    try {
      sub = Appearance.addChangeListener((event) => {
        setSystemScheme(schemeOf(fieldOf(event, "colorScheme")));
      });
    } catch (_) { sub = null; }
    return () => {
      alive = false;
      try { fnOf(fieldOf(sub, "remove"))(); } catch (_) {}
    };
  }, []);

  const isDark = themeMode === "dark" || (themeMode === "system" && systemScheme === "dark");
  const palette = useMemo(() => {
    const base = isDark ? darkColors : lightColors;
    // Guarded field reads: a remote payload with throwing getters used
    // to crash render inside useMemo; each token falls back on its own.
    const primary = remoteColor(fieldOf(remoteTheme, "primary_color"), base.primary);
    const primaryHover = remoteColor(fieldOf(remoteTheme, "primary_hover"), base.primaryHover);
    const accent = remoteColor(fieldOf(remoteTheme, "accent_color"), base.accent);
    return Object.freeze({
      ...base,
      primary,
      primaryHover,
      accent,
      // The bottom bar follows the primary color by default, but can be
      // overridden independently by the admin dashboard.
      navBg: remoteColor(fieldOf(remoteTheme, "nav_color"), base.navBg),
      navActive: base.navActive,
      navInactive: base.navInactive,
      secondary: remoteColor(fieldOf(remoteTheme, "secondary_color"), base.secondary),
    });
  }, [isDark, remoteTheme]);
  const setThemeMode = useCallback(async (mode) => {
    if (!THEME_MODES.includes(mode)) return; // unknown mode: never stored raw
    if (!tapGuard("theme-mode-" + mode, 300)) return; // double-tap dedupe
    setThemeModeState(mode);
    try { await AsyncStorage.setItem("hp_dark_mode", mode === "dark" ? "1" : mode === "light" ? "0" : "system"); } catch (_) {}
  }, []);
  const toggle = useCallback(() => setThemeMode(isDark ? "light" : "dark"), [isDark, setThemeMode]);
  const value = useMemo(
    () => Object.freeze({ isDark, themeMode: modeOf(themeMode), palette, remoteTheme, toggle, setThemeMode }),
    [isDark, themeMode, palette, remoteTheme, toggle, setThemeMode]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useThemeMode() {
  // Guarded hook + sanitized context: a malformed provider value (or a
  // throwing context read) degrades to the light/system defaults with
  // callable no-op actions instead of crashing every consumer.
  let ctx = null;
  try { ctx = useContext(Ctx); } catch (_) { ctx = null; }
  const palette = fieldOf(ctx, "palette");
  return Object.freeze({
    isDark: fieldOf(ctx, "isDark") === true,
    themeMode: modeOf(fieldOf(ctx, "themeMode")),
    palette: palette && typeof palette === "object" && !Array.isArray(palette)
      ? palette : lightColors,
    remoteTheme: recOf(fieldOf(ctx, "remoteTheme")),
    toggle: fnOf(fieldOf(ctx, "toggle")),
    setThemeMode: fnOf(fieldOf(ctx, "setThemeMode")),
  });
}
