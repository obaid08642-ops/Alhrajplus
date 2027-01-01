// Pure motion math (mobile, 2026-12-31): shared numbers behind the
// approved motion spec so components and contract tests read the
// same values. No React Native imports — unit-testable in node.
//
// Spec (owner-approved image + ui-libs report): NumberFlow-equivalent
// rolling digits 450ms, press scale .97 in 120ms with spring return,
// card stagger 40ms capped at the first 8, bottom sheet
// cubic-bezier(.32,.72,0,1) in 320ms. Reduced motion (device
// setting) turns every duration into an instant set.
export const MOTION = Object.freeze({
    numberMs: 450,
    pressMs: 120,
    pressScale: 0.97,
    staggerMs: 40,
    staggerCap: 8,
    sheetMs: 320,
    sheetBezier: Object.freeze([0.32, 0.72, 0, 1]),
    standardMs: 220,
    pressSpring: Object.freeze({ damping: 18, stiffness: 320, mass: 0.7 }),
});

/** Delay before card `index` fades in. Only the first `staggerCap`
 *  cards stagger; deeper list items (scroll mounts) appear at once
 *  so scrolling never replays a delayed entrance. */
export function staggerDelayMs(index) {
    const i = typeof index === "number" && Number.isFinite(index)
        ? Math.floor(index) : -1;
    if (i < 0 || i >= MOTION.staggerCap) return 0;
    return i * MOTION.staggerMs;
}

export function shouldStagger(index) {
    return typeof index === "number" && Number.isFinite(index)
        && index >= 0 && index < MOTION.staggerCap;
}

const DIGIT_ZEROES = [0x30, 0x660, 0x6f0, 0xff10]; // latin, arabic-indic, persian, fullwidth

/** Numeric value of a single digit character in any supported
 *  script, or null for separators/signs/letters. */
export function digitValueOf(ch) {
    if (typeof ch !== "string" || ch.length !== 1) return null;
    const code = ch.codePointAt(0);
    for (const zero of DIGIT_ZEROES) {
        if (code >= zero && code <= zero + 9) return code - zero;
    }
    return null;
}

/** Split a formatted number into glyph columns keyed by place from
 *  the right, so a digit keeps its column (and rolls in place)
 *  when the value gains/loses a leading digit. */
export function digitColumnsOf(formatted) {
    const text = typeof formatted === "string" ? formatted.slice(0, 64) : "";
    const chars = [...text];
    return chars.map((ch, i) => {
        const digit = digitValueOf(ch);
        return Object.freeze({
            ch,
            digit,
            key: digit === null ? `s${i}-${ch}` : `d${chars.length - 1 - i}`,
        });
    });
}

/** Format an amount for the rolling number. Latin digits always
 *  (app-wide latinDigits policy); grouping/decimal separators follow
 *  the caller's locale. Returns "" for non-finite input. */
export function formatAnimatedValue(value, options) {
    const n = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(n)) return "";
    const opts = options && typeof options === "object" ? options : {};
    const locale = typeof opts.locale === "string" && opts.locale
        ? opts.locale : undefined;
    const maxFrac = Number.isInteger(opts.maximumFractionDigits)
        ? Math.min(6, Math.max(0, opts.maximumFractionDigits)) : 2;
    const minFrac = Number.isInteger(opts.minimumFractionDigits)
        ? Math.min(maxFrac, Math.max(0, opts.minimumFractionDigits)) : 0;
    try {
        return new Intl.NumberFormat(locale, {
            numberingSystem: "latn",
            minimumFractionDigits: minFrac,
            maximumFractionDigits: maxFrac,
        }).format(n);
    } catch (_) {
        return n.toLocaleString("en-US", {
            minimumFractionDigits: minFrac,
            maximumFractionDigits: maxFrac,
        });
    }
}

/** Move one item to a new index (drag reorder commit). Returns a
 *  new array; invalid indices return the original array unchanged
 *  so a bad gesture can never drop or duplicate a photo. */
export function reorderMove(list, from, to) {
    if (!Array.isArray(list)) return list;
    const valid = (v) => Number.isInteger(v) && v >= 0 && v < list.length;
    if (!valid(from) || !valid(to) || from === to) return list;
    const next = list.slice();
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    return next;
}

/** Target slot while dragging horizontally. `translationX` is the
 *  raw gesture translation; in RTL the strip is laid out right to
 *  left, so the sign flips. Clamped to the list bounds. */
export function dragTargetIndex(from, translationX, itemWidth, count, isRTL) {
    if (!Number.isInteger(from) || from < 0) return 0;
    if (!Number.isFinite(translationX) || !Number.isFinite(itemWidth)
        || itemWidth <= 0 || !Number.isInteger(count) || count <= 0) {
        return from;
    }
    const steps = Math.round((isRTL ? -translationX : translationX) / itemWidth);
    return Math.min(count - 1, Math.max(0, from + steps));
}

/** Horizontal offset (in slots) a non-dragged item shifts by while
 *  the dragged item passes over it. */
export function dragShiftSlots(index, from, target) {
    if (![index, from, target].every(Number.isInteger)) return 0;
    if (index === from || from === target) return 0;
    if (from < target && index > from && index <= target) return -1;
    if (from > target && index < from && index >= target) return 1;
    return 0;
}

/** Liquid motion (owner request 2027-01-01): applied where it helps
 *  a fast classifieds marketplace — glass bottom bar, tab pill
 *  glide, toggle squash, search expand, skeleton handoff,
 *  origin-aware menus, button-to-progress, hold-to-confirm (danger
 *  only), liquid heart. Magnetic buttons and velocity tilt are
 *  rejected: they move touch targets, burn pointer-tracking work
 *  on listing grids, and fight vestibular comfort. */
export const LIQUID_MOTION = Object.freeze({
    // With real backdrop blur (expo-blur, 2027-01-01) the surface
    // can go more transparent than the old alpha-only 0.82/0.86:
    // blur destroys the detail behind labels. 0.74 is the floor
    // that keeps the inactive label readable over dark photos.
    glassAlphaLight: 0.74,
    glassAlphaDark: 0.78,
    glassBlurIntensity: 62,
    pillSpring: Object.freeze({ damping: 20, stiffness: 260, mass: 0.8 }),
    squashScaleX: 0.94,
    squashScaleY: 1.06,
    holdMs: 900,
    heartMs: 420,
    searchExpandMs: 280,
    menuMs: 220,
});

/** "#RRGGBB" + alpha -> "#RRGGBBAA"; anything else returns the
 *  input unchanged (solid fallback, never a broken colour). */
export function hexWithAlpha(color, alpha) {
    if (typeof color !== "string") return color;
    const m = color.trim().match(/^#([0-9a-fA-F]{6})$/);
    const a = typeof alpha === "number" && Number.isFinite(alpha)
        ? Math.min(1, Math.max(0, alpha)) : 1;
    if (!m) return color;
    const aa = Math.round(a * 255).toString(16).padStart(2, "0");
    return `#${m[1]}${aa}`;
}

/** Bottom clearance scroll content / toasts need so the floating
 *  glass bar never covers the last row: bar 72 + margin 12 + the
 *  add capsule protruding 24 above it + 16 breathing room, plus the
 *  device bottom safe-area inset (34 on notched iPhones — the old
 *  fixed 124/130 paddings hid the last row there). */
export function tabBarClearanceOf(bottomInset) {
    const inset = typeof bottomInset === "number" && Number.isFinite(bottomInset)
        ? Math.max(0, Math.min(bottomInset, 200)) : 0;
    return 124 + inset;
}

/** Hold-to-confirm progress 0..1 from elapsed ms. */
export function holdProgressOf(elapsedMs, holdMs = LIQUID_MOTION.holdMs) {
    const total = Number.isFinite(holdMs) && holdMs > 0 ? holdMs : LIQUID_MOTION.holdMs;
    const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
    return Math.min(1, elapsed / total);
}

/** Liquid heart pops only on favouriting, never on mount/unfav. */
export function liquidHeartShouldPop(previous, next) {
    return previous === false && next === true;
}
