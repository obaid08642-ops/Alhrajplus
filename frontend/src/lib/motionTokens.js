// Shared motion tokens (owner-approved 2026-12-31): one timing
// language for every web screen, mirrored as CSS custom properties
// in index.css (--motion-*). No heavy animation library: press,
// card stagger and bottom-sheet motion are CSS; only the rolling
// digits (NumberFlow) and image drag-sort (dnd kit) are libraries,
// both lazy-loaded outside the entry chunk.
export const MOTION = Object.freeze({
    pressMs: 120,
    pressScale: 0.97,
    staggerMs: 40,
    staggerMax: 8,
    sheetMs: 320,
    sheetEase: "cubic-bezier(0.32, 0.72, 0, 1)",
    numberMs: 450,
});

/** Stagger delay for the i-th card: 40ms steps, capped at 8 cards
 *  so long grids never wait on choreography. */
export function staggerDelayMs(index) {
    const i = Number.isFinite(index) && index > 0 ? Math.floor(index) : 0;
    return Math.min(i, MOTION.staggerMax - 1) * MOTION.staggerMs;
}

export function prefersReducedMotion() {
    return typeof window !== "undefined"
        && typeof window.matchMedia === "function"
        && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
