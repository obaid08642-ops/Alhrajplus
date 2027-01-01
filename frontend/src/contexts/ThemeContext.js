import { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react";
import api from "@/lib/api";

const ThemeCtx = createContext(null);

// Remote theme colors come from /meta/theme; a malformed payload must
// never put a non-color into a CSS custom property (an object/array/
// number/true coerces to garbage text, a blank string wipes the token,
// and a CSS-injection string rides through var() substitution). Accept
// only hex, rgb()/rgba()/hsl()/hsla() and plain named colors; anything
// else leaves the built-in token in place. Mirrors mobile ThemeContext.
const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
// Only real CSS named colors: any alphabetic string (e.g. "notacolor")
// would otherwise be stored in the token and invalidate every var()
// that substitutes it.
const NAMED_COLORS = new Set(("aliceblue antiquewhite aqua aquamarine azure beige bisque black "
    + "blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral "
    + "cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen "
    + "darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon "
    + "darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink "
    + "deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro "
    + "ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo "
    + "ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan "
    + "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen "
    + "lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen "
    + "magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen "
    + "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream "
    + "mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid "
    + "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum "
    + "powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown "
    + "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen "
    + "steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow "
    + "yellowgreen transparent").split(" "));
const channel = (v) => (/^\d{1,3}$/.test(v) && Number(v) <= 255)
    || (/^\d{1,3}(\.\d+)?%$/.test(v) && Number(v.slice(0, -1)) <= 100);
const alpha = (v) => (/^(0|1|0?\.\d+)$/.test(v))
    || (/^\d{1,3}(\.\d+)?%$/.test(v) && Number(v.slice(0, -1)) <= 100);
const percent = (v) => /^\d{1,3}(\.\d+)?%$/.test(v) && Number(v.slice(0, -1)) <= 100;
function remoteColor(value) {
    if (typeof value !== "string" || value.length > 64) return null;
    const trimmed = value.trim();
    // Identity guard (batch 1): pre-identity palette values stored on
    // the server must never overwrite Shaary tokens.
    if (LEGACY_THEME_COLORS.has(trimmed.toLowerCase())) return null;
    if (HEX_RE.test(trimmed) || NAMED_COLORS.has(trimmed.toLowerCase())) return trimmed;
    // Functional colors: channels/alpha/hue must be in range and complete
    // (rgb(999,2), rgba(1,2,3,9), hsl(9999,200%,200%) are not colors).
    const m = /^(rgb|rgba|hsl|hsla)\(([^()]+)\)$/i.exec(trimmed);
    if (!m) return null;
    const parts = m[2].split(",").map((p) => p.trim());
    const fn = m[1].toLowerCase();
    if (fn === "rgb") return parts.length === 3 && parts.every(channel) ? trimmed : null;
    if (fn === "rgba") {
        return parts.length === 4 && parts.slice(0, 3).every(channel)
            && alpha(parts[3]) ? trimmed : null;
    }
    const hue = /^\d{1,3}(\.\d+)?(deg)?$/.test(parts[0] || "")
        && Number.parseFloat(parts[0]) <= 360;
    if (fn === "hsl") {
        return parts.length === 3 && hue && percent(parts[1])
            && percent(parts[2]) ? trimmed : null;
    }
    return parts.length === 4 && hue && percent(parts[1]) && percent(parts[2])
        && alpha(parts[3]) ? trimmed : null;
}
const LEGACY_THEME_COLORS = new Set(("#89cff0 #6daee0 #0a1128 #d4af37 #4fb6e6 #2196d9 "
    + "#0f1b3a #0f1a35 #151e32 #1e293b #6cc2ee #a8d8ea #e8c547 #b8941f #0b6fa4 #095a86 "
    + "#8a6d1f #f1f6fa #e8f2fa #0f172a #475569 #64748b #cbd5e1 #e2e8f0 #94a3b8 #334155 "
    + "#f8fafc #f1f5f9 #2563eb #60a5fa #10b981 #ef4444 #f59e0b #0f766e #01c9ff").split(" "));

// A remote fill color must bring its own foreground: --on-primary /
// --on-lime are tuned for the identity orange/lime, so an admin color
// applied alone could leave black text on a dark fill (or white on a
// light one). Parse hex/rgb/hsl (canvas-normalizes named colors in a
// real browser); unparseable colors are not applied at all. The
// black/white candidate pair guarantees >=4.58:1 for any fill.
function rgbOf(color) {
    if (typeof color !== "string") return null;
    const v = color.trim().toLowerCase();
    const hex = /^#([0-9a-f]{3,8})$/.exec(v);
    if (hex) {
        const h = hex[1];
        if (h.length === 3 || h.length === 4) {
            return [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16));
        }
        if (h.length === 6 || h.length === 8) {
            return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
        }
        return null;
    }
    const fn = /^(rgba?|hsla?)\(([^()]+)\)$/.exec(v);
    if (fn) {
        const parts = fn[2].split(",").map((s) => s.trim());
        if (fn[1].startsWith("rgb")) {
            const rgb = parts.slice(0, 3).map((s) => (s.endsWith("%")
                ? Math.round(Number(s.slice(0, -1)) * 2.55) : Number(s)));
            return rgb.every((n) => Number.isFinite(n) && n >= 0 && n <= 255)
                ? rgb : null;
        }
        const hue = Number.parseFloat(parts[0]) % 360;
        const sat = Number.parseFloat(parts[1]) / 100;
        const lig = Number.parseFloat(parts[2]) / 100;
        if (![hue, sat, lig].every(Number.isFinite)) return null;
        const c = (1 - Math.abs(2 * lig - 1)) * sat;
        const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
        const m = lig - c / 2;
        const seg = [[c, x, 0], [x, c, 0], [0, c, x],
            [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(((hue + 360) % 360) / 60)];
        return seg.map((n) => Math.round((n + m) * 255));
    }
    try {
        const ctx = document.createElement("canvas").getContext("2d");
        if (!ctx) return null;
        ctx.fillStyle = "#000000";
        ctx.fillStyle = v;
        return ctx.fillStyle === "#000000" && v !== "black" && v !== "#000"
            && v !== "#000000" ? null : rgbOf(ctx.fillStyle);
    } catch (_) { return null; }
}
function pairedForeground(color) {
    const rgb = rgbOf(color);
    if (!rgb) return null;
    const lum = rgb.map((n) => {
        const s = n / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }).reduce((acc, s, i) => acc + s * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (other) => (Math.max(lum, other) + 0.05)
        / (Math.min(lum, other) + 0.05);
    // Identity near-black first; pure black/white only when the fill
    // sits in the narrow band where near-black would dip under 4.5:1.
    if (contrast(0.0085) >= 4.5) return "#161616";
    return contrast(0) >= contrast(1) ? "#000000" : "#FFFFFF";
}

const COLOR_KEYS = ["primary_color", "primary_hover", "secondary_color", "accent_color", "nav_color"];
// The raw payload must never reach consumers: a non-object, a throwing
// getter, or an invalid color field would crash or poison rendering.
// Bounded getter-safe copy; color fields keep only validated values.
function sanitizeTheme(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const out = {};
    let n = 0;
    try {
        for (const k of Object.keys(data)) {
            if (n >= 50) break;
            if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
            let v;
            try { v = data[k]; } catch (_) { continue; }
            if (COLOR_KEYS.includes(k)) {
                const c = remoteColor(v);
                if (!c) continue;
                out[k] = c;
            } else if (v === null || ["string", "number", "boolean"].includes(typeof v)) {
                out[k] = typeof v === "string" ? v.slice(0, 512) : v;
            } else continue;
            n += 1;
        }
    } catch (_) { return null; }
    return out;
}
const THEME_MODES = ["system", "light", "dark"];
const safeMode = (v) => (THEME_MODES.includes(v) ? v : "system");

function systemPrefersDark() {
    try {
        return typeof window !== "undefined" && typeof window.matchMedia === "function"
            ? window.matchMedia("(prefers-color-scheme: dark)").matches === true
            : false;
    } catch (_) { return false; }
}

export function ThemeProvider({ children }) {
    // `system` is the first-visit default. A later explicit light/dark choice
    // is persisted and takes precedence until the user changes it again.
    const [themeMode, setThemeModeState] = useState(() => {
        if (typeof window === "undefined") return "system";
        // Blocked/full storage throws on access; theme must fall back
        // to system instead of crashing the whole app at boot.
        // A poisoned stored value must not stick forever as an invalid
        // mode (dataset garbage, isDark stuck false, re-persisted).
        try { return safeMode(localStorage.getItem("hp_theme")); }
        catch (_) { return "system"; }
    });
    const [systemDark, setSystemDark] = useState(systemPrefersDark);
    const [theme, setTheme] = useState(null);
    const isDark = themeMode === "dark" || (themeMode === "system" && systemDark);

    useEffect(() => {
        let media = null;
        try {
            if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
            media = window.matchMedia("(prefers-color-scheme: dark)");
        } catch (_) { return undefined; }
        if (!media || typeof media !== "object") return undefined;
        const onChange = (event) => {
            try { setSystemDark(event?.matches === true); } catch (_) {}
        };
        // Modern OR legacy listener, never both (double delivery), and a
        // throwing registration/cleanup must not break the provider.
        let modern = false;
        try {
            if (typeof media.addEventListener === "function") {
                media.addEventListener("change", onChange);
                modern = true;
            } else if (typeof media.addListener === "function") {
                media.addListener(onChange);
            }
        } catch (_) { /* theme still works without live OS updates */ }
        return () => {
            try {
                if (modern && typeof media.removeEventListener === "function") {
                    media.removeEventListener("change", onChange);
                } else if (typeof media.removeListener === "function") {
                    media.removeListener(onChange);
                }
            } catch (_) {}
        };
    }, []);

    useEffect(() => {
        try {
            const html = document.documentElement;
            if (isDark) html.classList.add("dark"); else html.classList.remove("dark");
            html.dataset.themeMode = themeMode;
        } catch (_) { /* a hostile/broken document must not crash render */ }
        // Preserve the explicit `system` value instead of freezing the first
        // device result, so OS theme changes continue to be reflected.
        try { localStorage.setItem("hp_theme", themeMode); } catch (_) {}
    }, [isDark, themeMode]);

    useEffect(() => {
        let cancelled = false;
        // Promise.resolve().then also catches a synchronous api.get throw;
        // a late response after unmount must not set state or repaint CSS
        // variables for a provider that no longer exists.
        Promise.resolve().then(() => api.get("/meta/theme")).then((res) => {
            if (cancelled) return;
            const data = sanitizeTheme(res?.data);
            setTheme(data);
            if (!data) return;
            const setVar = (name, val) => {
                if (!val) return;
                try { document.documentElement.style.setProperty(name, val); } catch (_) {}
            };
            // Fill + paired foreground together, or neither.
            const primaryFg = pairedForeground(data.primary_color);
            if (primaryFg) {
                setVar("--primary", data.primary_color);
                setVar("--on-primary", primaryFg);
                setVar("--primary-fg", primaryFg);
                setVar("--primary-hover", data.primary_hover);
            }
            const accentFg = pairedForeground(data.accent_color);
            if (accentFg) {
                setVar("--accent", data.accent_color);
                setVar("--accent-fg", accentFg);
                setVar("--on-lime", accentFg);
            }
            // Never override --secondary or --nav-active-bg from the
            // remote theme: both are theme-aware identity tokens
            // (secondary flips black/white with the mode; the active
            // pill is a light tint under orange text/icon). The
            // server default secondary (#161616) applied inline made
            // dark-mode secondary surfaces black-on-black, and
            // nav-active-bg = primary made the active bottom-nav tab
            // orange-on-orange. --nav-bg is kept for parity with
            // mobile and only from an explicit nav_color.
            setVar("--nav-bg", data.nav_color);
        }).catch(() => {});
        return () => { cancelled = true; };
    }, []);

    const setThemeMode = useCallback((mode) => {
        if (!THEME_MODES.includes(mode)) return;
        setThemeModeState(mode);
    }, []);
    const toggle = useCallback(() => setThemeModeState(isDark ? "light" : "dark"), [isDark]);
    // Exposed setter is sanitized too: consumers cannot inject a raw
    // poisoned theme object into every other consumer.
    const setThemeSafe = useCallback((next) => {
        setTheme((cur) => sanitizeTheme(
            typeof next === "function" ? (() => { try { return next(cur); } catch (_) { return null; } })() : next,
        ));
    }, []);
    const value = useMemo(() => ({ isDark, themeMode, setThemeMode, toggle, theme, setTheme: setThemeSafe }), [isDark, themeMode, setThemeMode, toggle, theme, setThemeSafe]);
    return <ThemeCtx.Provider value={value}>{children}</ThemeCtx.Provider>;
}

const THEME_FALLBACK = Object.freeze({
    isDark: false, themeMode: "system", setThemeMode: () => {}, toggle: () => {},
    theme: null, setTheme: () => {},
});
// Outside a provider (or with a poisoned/hand-rolled context value)
// consumers destructuring the result must not crash, and a truthy
// non-boolean isDark must never flip the UI. Clean provider values keep
// identity to avoid render churn.
export const useTheme = () => {
    const ctx = useContext(ThemeCtx);
    try {
        if (!ctx || typeof ctx !== "object" || Array.isArray(ctx)) return THEME_FALLBACK;
        const clean = typeof ctx.isDark === "boolean" && THEME_MODES.includes(ctx.themeMode)
            && typeof ctx.setThemeMode === "function" && typeof ctx.toggle === "function"
            && typeof ctx.setTheme === "function"
            && (ctx.theme === null || (typeof ctx.theme === "object" && !Array.isArray(ctx.theme)));
        if (clean) return ctx;
        const themeMode = safeMode(ctx.themeMode);
        return {
            isDark: ctx.isDark === true, themeMode,
            setThemeMode: typeof ctx.setThemeMode === "function" ? ctx.setThemeMode : () => {},
            toggle: typeof ctx.toggle === "function" ? ctx.toggle : () => {},
            theme: sanitizeTheme(ctx.theme),
            setTheme: typeof ctx.setTheme === "function" ? ctx.setTheme : () => {},
        };
    } catch (_) { return THEME_FALLBACK; }
};
