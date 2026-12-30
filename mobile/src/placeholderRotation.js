// Pure rotation logic for the animated search placeholder
// (competitor touch, 2026-12-31). Kept dependency-free so the
// contract test can exercise it without React Native.
export const PLACEHOLDER_INTERVAL_MS = 2600;

export function nextPlaceholderIndex(current, count) {
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 1) return 0;
  const c = Math.floor(Number(current));
  if (!Number.isFinite(c) || c < 0) return 0;
  return (c + 1) % n;
}

export function placeholderAt(phrases, index) {
  if (!Array.isArray(phrases) || phrases.length === 0) return "";
  const i = Math.floor(Number(index));
  const safe = Number.isFinite(i) && i >= 0 ? i % phrases.length : 0;
  const value = phrases[safe];
  return typeof value === "string" ? value : "";
}

// Rotation only runs while the field is empty and unfocused (the
// caller folds that into `active`), the user has not asked for
// reduced motion, and there is more than one phrase to show.
export function shouldRotatePlaceholder({ active, reducedMotion, count } = {}) {
  return active === true && reducedMotion !== true
    && Math.floor(Number(count)) > 1;
}
