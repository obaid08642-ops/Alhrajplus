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

export function focusableWithin(root) {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    return [...root.querySelectorAll(FOCUSABLE)]
        .filter((el) => !el.hasAttribute("disabled")
            && el.getAttribute("aria-hidden") !== "true");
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
        if (first) first.focus();
        else if (typeof root.focus === "function") root.focus();

        const onKey = (e) => {
            if (e.key === "Escape" && closeRef.current) {
                e.preventDefault();
                closeRef.current();
                return;
            }
            if (e.key !== "Tab") return;
            const items = focusableWithin(root);
            if (!items.length) { e.preventDefault(); return; }
            const idx = items.indexOf(document.activeElement);
            const next = e.shiftKey
                ? items[(idx <= 0 ? items.length : idx) - 1]
                : items[(idx + 1) % items.length];
            e.preventDefault();
            next.focus();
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
