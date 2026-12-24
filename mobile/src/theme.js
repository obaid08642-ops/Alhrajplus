// Design tokens — Phase 6 slice 6A: values unified with web
// frontend/src/index.css (:root light / .dark). Parity is enforced by
// tools/check_design_tokens.py; change both sides together.
// Primary = web-parity medium sky-blue (#4FB6E6 → #2196D9 hover) applied
// across BOTH top header AND bottom tab bar. FAB stays brand gold so
// the central "create listing" CTA pops against the primary blue surface.
export const colors = {
    // PRIMARY — medium sky blue (matches web's --primary).
    primary: "#4FB6E6",
    primaryHover: "#2196D9",   // deeper hover state — used by gradient & pressed.
    primaryDeep: "#0F1B3A",    // navy text/icon on light surfaces (AAA contrast).
    primaryFg: "#FFFFFF",      // text/icons sitting ON the primary surface.

    // ACCENT — brand gold. RESERVED for the central "create listing" FAB
    // in the tab bar and tiny attention dots. Do NOT use anywhere else.
    accent: "#D4AF37",
    // Fixed brand identity (same in both themes; web --brand-*).
    brandNavy: "#0A1128",
    brandGold: "#D4AF37",
    brandSky: "#4FB6E6",
    accentHover: "#B8941F",
    accentFg: "#FFFFFF",
    info: "#2563EB",
    focusRing: "#0F1B3A",

    // Surfaces — pure white background + soft off-white card surface.
    bg: "#F1F6FA",
    surface: "#FFFFFF",
    surfaceCard: "#FFFFFF",    // cards sit on the tinted bg
    surfaceElevated: "#E8F2FA",

    // Text — deep navy on white passes AAA.
    text: "#0F172A",
    textMuted: "#475569",
    textSubtle: "#64748B",

    // Border — kept very light so soft shadows do the work.
    border: "#CBD5E1",
    borderSubtle: "#E2E8F0",

    // Semantics
    success: "#10B981",
    danger:  "#EF4444",
    warning: "#F59E0B",

    // Bottom nav — when tab bar background is primary blue, active=white
    // (high-contrast pill highlight) and inactive=white at 70% opacity.
    navActive: "#FFFFFF",
    navInactive: "rgba(255,255,255,0.72)",
    navBg: "#4FB6E6",

    // Legacy alias kept so older screens compile until migration finishes.
    secondary: "#0A1128",
};

// Unified radius scale — Phase 4 mandate: every card / button / image in 16-24.
// `sm` is reserved for chips/badges; full=pill.
export const radius = { sm: 12, md: 16, lg: 20, xl: 24, "2xl": 28, "3xl": 32, full: 999 };

// Spacing scale: fail closed to 0 for non-number/non-finite input (a
// throwing valueOf must not crash layout) and clamp to a sane layout range
// instead of emitting NaN/Infinity/huge dimensions.
export const space = (n) => {
    if (typeof n !== "number" || !Number.isFinite(n)) return 0;
    const clamped = Math.min(64, Math.max(-16, n)) * 4;
    return clamped === 0 ? 0 : clamped;
};

export const font = {
    family: "System",
    arabic:      { fontWeight: "700" },
    arabicBlack: { fontWeight: "900" },
    body:        { fontWeight: "400" },
    caption:     { fontSize: 13, fontWeight: "600" },
    label:       { fontSize: 12, fontWeight: "700" },
    title:       { fontSize: 22, fontWeight: "800" },
};

// Soft, blurred shadows — replace hard borders. All shadows tinted with the
// primary baby blue so cards feel cohesive.
export const shadow = {
    card: {
        // Owner-mandated card shadow — soft, diffused, primary-blue tinted.
        shadowColor: "#01c9ff",
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.08,
        shadowRadius: 12,
        elevation: 3,
    },
    cardLarge: {
        shadowColor: "#0F1B3A",
        shadowOffset: { width: 0, height: 12 },
        shadowOpacity: 0.10,
        shadowRadius: 28,
        elevation: 8,
    },
    fab: {
        // Gold-tinted glow for the central create-listing FAB.
        shadowColor: "#D4AF37",
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.40,
        shadowRadius: 24,
        elevation: 14,
    },
    nav: {
        shadowColor: "#0F1B3A",
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.10,
        shadowRadius: 30,
        elevation: 10,
    },
    soft: {
        shadowColor: "#0F1B3A",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 8,
        elevation: 2,
    },
};

// Backwards-compat: many screens import `theme.colors`, `theme.radius`, etc.
export const theme = {
    colors: {
        ...colors,
        primaryDark: colors.primaryDeep,
        bgDark: "#0A1128",
        surfaceDark: "#151E32",
        surfaceElevatedDark: "#1E293B",
        textDark: "#F8FAFC",
        textMutedDark: "#94A3B8",
        borderDark: "#334155",
        info: colors.info,
        focusRing: colors.focusRing,
    },
    radius,
    font,
    space,
    spacing: space,
    shadow,
};

// Design tokens are shared by every screen: freeze them (deep) so one
// screen accidentally mutating a token cannot pollute the whole app.
function deepFreeze(value) {
    if (value && (typeof value === "object" || typeof value === "function")
        && !Object.isFrozen(value)) {
        for (const key of Object.keys(value)) deepFreeze(value[key]);
        Object.freeze(value);
    }
    return value;
}
deepFreeze(colors);
deepFreeze(radius);
deepFreeze(space);
deepFreeze(font);
deepFreeze(shadow);
deepFreeze(theme);
