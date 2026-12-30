// Identity fonts (batch 1): Readex Pro 700 headings, IBM Plex Sans
// Arabic 400/700 body. Files ship in mobile/assets/fonts/ (OFL).
// Loading is non-blocking: UI renders immediately in the system
// fallback and swaps when fonts arrive; any failure (missing native
// module on an old binary, corrupt asset) keeps the fallback —
// never a blank screen, never a crash. Urdu/Hindi/Bengali glyphs
// are not covered by these fonts and fall back to system script
// fonts (see theme.font.scriptFontFamily).
import { useEffect, useState } from "react";

export const FONT_ASSETS = {
    ReadexPro_700Bold: require("../assets/fonts/ReadexPro_700Bold.ttf"),
    IBMPlexSansArabic_400Regular: require("../assets/fonts/IBMPlexSansArabic_400Regular.ttf"),
    IBMPlexSansArabic_700Bold: require("../assets/fonts/IBMPlexSansArabic_700Bold.ttf"),
};

export function useShaaryFonts() {
    const [loaded, setLoaded] = useState(false);
    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                // Lazy require: an old binary without expo-font must
                // degrade to system fonts instead of crashing import.
                const Font = require("expo-font");
                if (Font && typeof Font.loadAsync === "function") {
                    await Font.loadAsync(FONT_ASSETS);
                }
                if (alive) setLoaded(true);
            } catch (_) {
                if (alive) setLoaded(false);
            }
        })();
        return () => { alive = false; };
    }, []);
    return loaded;
}
