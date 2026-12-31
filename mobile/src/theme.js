// Shaary identity tokens — batch 1 (Phase 4 S22/S23).
// Values mirror web frontend/src/index.css (:root light; dark overrides
// in ThemeContext.js darkColors). Parity + contrast enforced by
// tools/check_design_tokens.py. Brief: docs/design/shaary-design-brief.md
// + owner decisions 2026-12-30 (active icon darker orange #C24E00,
// notify count black text, category background very light orange).
// Legacy keys (brandNavy/brandGold/brandSky/accent/primaryDeep) are
// aliases onto identity values so old screens recolor, not break.
export const colors = {
    primary: "#FF6A00",
    primaryHover: "#E65F00",
    primaryStrong: "#C24E00",
    primaryText: "#B34700",
    primaryTint: "#FFB88A",
    primaryTintBg: "#FFF1E6",
    categoryBg: "#FFF1E6",
    primaryFg: "#161616",
    onPrimary: "#161616",
    primaryDeep: "#C24E00",
    lime: "#C6F432",
    onLime: "#161616",
    notify: "#F4544A",
    onNotify: "#161616",
    accent: "#C6F432",
    accentHover: "#C6F432",
    accentFg: "#161616",
    info: "#B34700",
    focusRing: "#C24E00",
    bg: "#F5F5F7",
    surface: "#FFFFFF",
    surfaceCard: "#FFFFFF",
    surfaceElevated: "#FFFFFF",
    surfaceSunken: "#ECECF0",
    text: "#161616",
    textMuted: "#5F5F66",
    textSubtle: "#5F5F66",
    border: "#E5E5EA",
    borderSubtle: "#EFEFF2",
    borderStrong: "#C9C9D1",
    success: "#1B7F4B",
    danger: "#C62828",
    onDanger: "#FFFFFF",
    onSuccess: "#FFFFFF",
    onWarning: "#FFFFFF",
    onMedia: "#FFFFFF",
    dangerBg: "#FDECEA",
    successBg: "#EAF6EF",
    warningBg: "#FFF4D6",
    mediaOverlay: "rgba(22,22,22,0.60)",
    onMediaSoft: "rgba(255,255,255,0.16)",
    warning: "#B45309",
    navActive: "#C24E00",
    navInactive: "#5F5F66",
    navBg: "#FFFFFF",
    navFg: "#161616",
    navActiveBg: "#FFF1E6",
    secondary: "#161616",
    secondaryFg: "#FFFFFF",
    bubbleOwn: "#FFB88A",
    onBubbleOwn: "#161616",
    bubbleOther: "#FFFFFF",
    onBubbleOther: "#161616",
    skeleton: "#E9E9EE",
    skeletonHighlight: "#F5F5F7",
    brandNavy: "#161616",
    brandGold: "#C6F432",
    brandSky: "#FF6A00",
    brandOrange: "#FF6A00",
    brandBlack: "#161616",
    brandLime: "#C6F432",
};

export const darkColors = {
    primary: "#FF7A1A",
    primaryHover: "#FF8A33",
    primaryStrong: "#FF7A1A",
    primaryText: "#FF7A1A",
    primaryTint: "#7A3D12",
    primaryTintBg: "#2A1A0E",
    categoryBg: "#2A1A0E",
    primaryFg: "#161616",
    onPrimary: "#161616",
    primaryDeep: "#FF7A1A",
    lime: "#C6F432",
    onLime: "#161616",
    notify: "#F4544A",
    onNotify: "#161616",
    accent: "#C6F432",
    accentHover: "#C6F432",
    accentFg: "#161616",
    info: "#FF7A1A",
    focusRing: "#FF7A1A",
    bg: "#0F0F10",
    surface: "#1C1C1E",
    surfaceCard: "#1C1C1E",
    surfaceElevated: "#242426",
    surfaceSunken: "#161618",
    text: "#F5F5F7",
    textMuted: "#A1A1A8",
    textSubtle: "#A1A1A8",
    border: "#2C2C2E",
    borderSubtle: "#242426",
    borderStrong: "#3A3A3C",
    success: "#4CC38A",
    danger: "#FF6B6B",
    onDanger: "#161616",
    onSuccess: "#161616",
    onWarning: "#161616",
    onMedia: "#FFFFFF",
    dangerBg: "#3A1714",
    successBg: "#12301F",
    warningBg: "#33270A",
    mediaOverlay: "rgba(22,22,22,0.60)",
    onMediaSoft: "rgba(255,255,255,0.16)",
    warning: "#F5B544",
    navActive: "#FF7A1A",
    navInactive: "#A1A1A8",
    navBg: "#1C1C1E",
    navFg: "#F5F5F7",
    navActiveBg: "#2A1A0E",
    secondary: "#F5F5F7",
    secondaryFg: "#161616",
    bubbleOwn: "#7A3D12",
    onBubbleOwn: "#F5F5F7",
    bubbleOther: "#1C1C1E",
    onBubbleOther: "#F5F5F7",
    skeleton: "#242426",
    skeletonHighlight: "#2C2C2E",
    brandNavy: "#161616",
    brandGold: "#C6F432",
    brandSky: "#FF6A00",
    brandOrange: "#FF6A00",
    brandBlack: "#161616",
    brandLime: "#C6F432",
};

// Brief radii: cards 20, category squares 22, buttons/fields pill.
export const radius = { sm: 12, md: 16, lg: 20, card: 20, category: 22, xl: 24, "2xl": 28, "3xl": 32, full: 999 };

export const space = (n) => {
    if (typeof n !== "number" || !Number.isFinite(n)) return 0;
    const clamped = Math.min(64, Math.max(-16, n)) * 4;
    return clamped === 0 ? 0 : clamped;
};

export const PAGE_MARGIN = 14;
export const TOUCH_MIN = 44;

// Type/icon/state scales (proactive design audit 2026-12-31).
// Screens hand-roll fontSize (12 x202, 14 x115, 16 x49 off the
// 11/13/15/19/24 brief scale) and icon sizes (23 distinct values);
// these named steps are the migration target and the guard in
// tools/check_design_consistency.py ratchets the off-scale counts
// so they can only shrink. Values mirror web index.css tokens.
export const typeScale = { label: 11, small: 13, body: 15, h2: 19, h1: 24 };
export const iconSize = { sm: 16, md: 20, lg: 24, xl: 28 };
export const ICON_STROKE = 1.8;
export const state = {
    disabledOpacity: 0.55,
    pressedOpacity: 0.88,
    pressedScale: 0.97,
};
export const borderWidth = { hairline: 1, strong: 2 };

// System fonts (owner decision 2026-12-31): identity ttf binaries
// never reached the repo, so no fontFamily is named at all —
// undefined means the platform system font (SF Arabic on iOS,
// Roboto/Noto on Android), clear Arabic with zero binary
// dependency. Weight carries heading/bold distinction.
export const font = {
    family: undefined,
    headingFamily: undefined,
    bodyFamily: undefined,
    bodyBoldFamily: undefined,
    scriptFontFamily: { ur: undefined, hi: undefined, bn: undefined },
    arabic: { fontWeight: "700" },
    arabicBlack: { fontWeight: "700" },
    body: { fontWeight: "400", fontSize: 15 },
    bodyBold: { fontWeight: "700", fontSize: 15 },
    h1: { fontWeight: "700", fontSize: 24 },
    h2: { fontWeight: "700", fontSize: 19 },
    caption: { fontWeight: "400", fontSize: 13 },
    label: { fontWeight: "700", fontSize: 11 },
    title: { fontWeight: "700", fontSize: 19 },
};

// Motion tokens (owner-approved 2026-12-31; numeric source of
// truth mirrored in src/motionMath.js MOTION for node tests):
// rolling number 450ms, press .97/120ms + spring return, card
// stagger 40ms capped at 8, bottom sheet bezier(.32,.72,0,1) 320ms.
export const motion = {
    standard: 220,
    number: 450,
    press: 120,
    pressScale: 0.97,
    stagger: 40,
    staggerCap: 8,
    sheet: 320,
    sheetBezier: [0.32, 0.72, 0, 1],
    spring: { damping: 18, stiffness: 220, mass: 0.9 },
    pressSpring: { damping: 18, stiffness: 320, mass: 0.7 },
};

// Neutral soft shadows (identity black), no colored glow.
export const shadow = {
    card: {
        shadowColor: "#161616",
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.06,
        shadowRadius: 12,
        elevation: 3,
    },
    cardLarge: {
        shadowColor: "#161616",
        shadowOffset: { width: 0, height: 12 },
        shadowOpacity: 0.10,
        shadowRadius: 28,
        elevation: 8,
    },
    fab: {
        shadowColor: "#161616",
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.22,
        shadowRadius: 24,
        elevation: 14,
    },
    nav: {
        shadowColor: "#161616",
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.10,
        shadowRadius: 30,
        elevation: 10,
    },
    soft: {
        shadowColor: "#161616",
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 8,
        elevation: 2,
    },
};

export const theme = {
    colors: {
        ...colors,
        primaryDark: colors.primaryStrong,
        bgDark: darkColors.bg,
        surfaceDark: darkColors.surface,
        surfaceElevatedDark: darkColors.surfaceElevated,
        textDark: darkColors.text,
        textMutedDark: darkColors.textMuted,
        borderDark: darkColors.border,
    },
    radius,
    typeScale,
    iconSize,
    state,
    borderWidth,
    font,
    space,
    spacing: space,
    shadow,
    motion,
};

function deepFreeze(value) {
    if (value && (typeof value === "object" || typeof value === "function")
        && !Object.isFrozen(value)) {
        for (const key of Object.keys(value)) deepFreeze(value[key]);
        Object.freeze(value);
    }
    return value;
}
deepFreeze(colors);
deepFreeze(darkColors);
deepFreeze(radius);
deepFreeze(typeScale);
deepFreeze(iconSize);
deepFreeze(state);
deepFreeze(borderWidth);
deepFreeze(space);
deepFreeze(font);
deepFreeze(shadow);
deepFreeze(motion);
deepFreeze(theme);
