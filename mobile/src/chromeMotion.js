// Chrome motion math (menu/motion audit 2027-01-01): pure decisions
// behind shrink-on-scroll, swipe-between-sections, edge swipe-back
// and the desktop-only magnetic post button. Kept side-effect free
// so the contract tests execute the real logic, and mirrored in
// frontend/src/lib/chromeMotion.js for platform parity.

export const CHROME = Object.freeze({
    compactEnterY: 240, // px scrolled before the bar may compact
    compactDelta: 48, // px of sustained scroll in one direction
    swipeMinDx: 56, // horizontal travel to change section
    swipeMaxDyRatio: 0.6, // vertical drift allowed vs horizontal
    edgeWidth: 28, // px from the start edge that arms swipe-back
    edgeMinDx: 72,
    magneticMax: 4, // px; desktop pointer-fine only, never touch
    longPressMs: 450,
});

const finite = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Shrink-on-scroll with hysteresis: compact only after a sustained
 * downward scroll past the enter threshold; expand on any sustained
 * upward scroll or near the top. Returns {compact, anchorY} — the
 * anchor resets whenever the state flips or direction reverses, so
 * jitter around a point never toggles the bar.
 */
export function compactChromeOf(state, scrollY) {
    const y = finite(scrollY);
    const prev = state && typeof state === "object" ? state : {};
    const compact = prev.compact === true;
    const anchorY = finite(prev.anchorY);
    if (y === null) return { compact, anchorY: anchorY ?? 0 };
    const clampedY = Math.max(0, y);
    if (clampedY < 80) return { compact: false, anchorY: clampedY };
    if (anchorY === null) return { compact, anchorY: clampedY };
    const dy = clampedY - anchorY;
    if (!compact && dy > CHROME.compactDelta && clampedY > CHROME.compactEnterY) {
        return { compact: true, anchorY: clampedY };
    }
    if (compact && dy < -CHROME.compactDelta) {
        return { compact: false, anchorY: clampedY };
    }
    // Direction reversal re-anchors so the next sustained run is
    // measured from the turning point, not a stale position.
    if ((dy > 0 && prev.dir === -1) || (dy < 0 && prev.dir === 1)) {
        return { compact, anchorY: clampedY, dir: dy > 0 ? 1 : -1 };
    }
    return { compact, anchorY, dir: dy > 4 ? 1 : dy < -4 ? -1 : prev.dir || 0 };
}

/**
 * Swipe on the bottom bar changes section. Direction follows the
 * visual order: in RTL the next section sits to the left, so a
 * leftward swipe advances; in LTR a rightward swipe advances.
 * Returns the target index or null when the gesture is not a
 * deliberate horizontal swipe (too short / too vertical / at edge).
 */
export function swipeSectionIndexOf(current, dx, dy, isRTL, count) {
    const x = finite(dx); const y = finite(dy);
    if (x === null || y === null) return null;
    if (!Number.isInteger(current) || !Number.isInteger(count) || count < 2) return null;
    if (Math.abs(x) < CHROME.swipeMinDx) return null;
    if (Math.abs(y) > Math.abs(x) * CHROME.swipeMaxDyRatio) return null;
    const advance = isRTL ? x < 0 : x > 0;
    const next = current + (advance ? 1 : -1);
    return next >= 0 && next < count ? next : null;
}

/**
 * Edge swipe-back (web): armed only from the start edge so
 * horizontal carousels, maps and sliders keep their gestures —
 * "swipe back anywhere" would steal those. RTL start edge is the
 * right edge and the swipe travels leftward.
 */
export function edgeSwipeBackOf(startX, dx, dy, viewportWidth, isRTL) {
    const sx = finite(startX); const x = finite(dx); const y = finite(dy);
    const w = finite(viewportWidth);
    if (sx === null || x === null || y === null || w === null || w <= 0) return false;
    if (Math.abs(y) > Math.abs(x) * CHROME.swipeMaxDyRatio) return false;
    if (isRTL) return sx >= w - CHROME.edgeWidth && x <= -CHROME.edgeMinDx;
    return sx <= CHROME.edgeWidth && x >= CHROME.edgeMinDx;
}

/**
 * Magnetic offset for a desktop pointer: the button leans at most
 * magneticMax px toward the cursor. Touch never calls this (the
 * caller gates on pointer:fine), so no target moves under a finger.
 */
export function magneticOffsetOf(dx, dy) {
    const x = finite(dx); const y = finite(dy);
    if (x === null || y === null) return { x: 0, y: 0 };
    const clamp = (v) => Math.max(-CHROME.magneticMax,
        Math.min(CHROME.magneticMax, v * 0.18));
    return { x: clamp(x), y: clamp(y) };
}
