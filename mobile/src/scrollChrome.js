// Scroll-chrome bridge (menu/motion audit 2027-01-01): scrollable
// tab screens report their offset; the floating tab bar and the
// shared Header subscribe and compact/expand with hysteresis
// (chromeMotion.compactChromeOf). A tiny pub/sub instead of context
// so reporting from a FlatList onScroll never re-renders the tree —
// only subscribers whose compact state actually flips update.
import { useEffect, useState } from "react";
import { compactChromeOf } from "./chromeMotion";

let state = { compact: false, anchorY: 0, dir: 0 };
const listeners = new Set();

export function reportChromeScroll(scrollY) {
    const next = compactChromeOf(state, scrollY);
    const flipped = next.compact !== state.compact;
    state = next;
    if (!flipped) return;
    for (const fn of [...listeners]) {
        try { fn(state.compact); } catch (_) {}
    }
}

export function resetChromeScroll() {
    const flipped = state.compact;
    state = { compact: false, anchorY: 0, dir: 0 };
    if (!flipped) return;
    for (const fn of [...listeners]) {
        try { fn(false); } catch (_) {}
    }
}

export function useCompactChrome() {
    const [compact, setCompact] = useState(state.compact);
    useEffect(() => {
        listeners.add(setCompact);
        setCompact(state.compact);
        return () => { listeners.delete(setCompact); };
    }, []);
    return compact;
}
