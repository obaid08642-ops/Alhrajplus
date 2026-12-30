// System fonts only (owner decision 2026-12-31): identity ttf
// binaries are absent from the repo, and requiring them broke
// bundling. No font loading at all — the platform system font
// (SF Arabic on iOS) renders immediately. Kept as a no-op hook
// so App.js wiring stays unchanged.
export const FONT_ASSETS = {};

export function useShaaryFonts() {
    return true;
}
