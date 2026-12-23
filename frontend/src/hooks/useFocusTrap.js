import { useEffect, useRef } from "react";

// Shared modal focus trap (audit gap: dialogs declared aria-modal but
// Tab escaped into the page behind them, and focus never returned to
// the opener). Attach the returned ref to the dialog container:
//  - focus moves to the first focusable element on mount,
//  - Tab / Shift+Tab cycle inside the container,
//  - Escape calls onClose (when provided),
//  - focus returns to the previously focused element on unmount.
const FOCUSABLE = [
    "a[href]", "button:not([disabled])", "input:not([disabled])",
    "select:not([disabled])", "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])",
].join(",");

const MAX_FOCUSABLE_SCAN = 512;

function safeFocus(el) {
    try {
        if (!el || typeof el.focus !== "function") return false;
        el.focus();
        return true;
    } catch (_) {
        return false;
    }
}

export function focusableWithin(root) {
    let found;
    try {
        if (!root || typeof root.querySelectorAll !== "function") return [];
        found = root.querySelectorAll(FOCUSABLE);
    } catch (_) {
        return [];
    }
    if (!found || typeof found[Symbol.iterator] !== "function") return [];
    const items = [];
    let scanned = 0;
    for (const el of found || []) {
        scanned += 1;
        if (scanned > MAX_FOCUSABLE_SCAN) break;
        try {
            if (el && !el.hasAttribute("disabled")
                && el.getAttribute("aria-hidden") !== "true") items.push(el);
        } catch (_) {
            // Skip a malformed element instead of killing the whole trap.
        }
    }
    return items;
}

export default function useFocusTrap(onClose) {
    const ref = useRef(null);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    useEffect(() => {
        const root = ref.current;
        if (!root) return undefined;
        const previouslyFocused = document.activeElement;
        const first = focusableWithin(root)[0];
        if (!first || !safeFocus(first)) safeFocus(root);

        const onKey = (e) => {
            let key;
            try { key = e && e.key; } catch (_) { return; }
            const prevent = () => { try { e.preventDefault(); } catch (_) {} };
            if (key === "Escape" && closeRef.current) {
                prevent();
                try { closeRef.current(); } catch (_) {}
                return;
            }
            if (key !== "Tab") return;
            const items = focusableWithin(root);
            if (!items.length) { prevent(); return; }
            const idx = items.indexOf(document.activeElement);
            let shift = false;
            try { shift = Boolean(e.shiftKey); } catch (_) {}
            const next = shift
                ? items[(idx <= 0 ? items.length : idx) - 1]
                : items[(idx + 1) % items.length];
            prevent();
            safeFocus(next);
        };
        document.addEventListener("keydown", onKey, true);
        return () => {
            document.removeEventListener("keydown", onKey, true);
            if (previouslyFocused
                && typeof previouslyFocused.focus === "function"
                && document.contains(previouslyFocused)) {
                try { previouslyFocused.focus(); } catch (_) {}
            }
        };
    }, []);

    return ref;
}
