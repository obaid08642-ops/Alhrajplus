import { useEffect, useRef } from "react";

// Close the topmost dialog/picker on Escape (keyboard parity with the
// backdrop click every overlay already offers pointer users).
// Mounted instances form a stack: one Escape closes only the most
// recently enabled instance, never every open overlay at once. A fresh
// inline onClose identity must not re-order the stack, so the callback
// lives in a ref and registration happens once per enable.
const escapeStack = [];

export function useEscapeKey(onClose, enabled = true) {
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    useEffect(() => {
        if (!enabled) return undefined;
        const entry = {};
        escapeStack.push(entry);
        const onKey = (e) => {
            // Only the topmost enabled overlay reacts.
            if (escapeStack[escapeStack.length - 1] !== entry) return;
            let key;
            try { key = e && e.key; } catch (_) { return; }
            if (key !== "Escape") return;
            // Holding the key down, or cancelling an IME composition,
            // is not a fresh close request.
            try {
                if (e.repeat || e.isComposing) return;
            } catch (_) { /* unreadable flags: treat as a plain press */ }
            const close = closeRef.current;
            if (typeof close !== "function") return;
            try { e.preventDefault(); } catch (_) { /* still close */ }
            try { close(); } catch (_) { /* a throwing closer must not break key handling */ }
        };
        try {
            document.addEventListener("keydown", onKey);
        } catch (_) {
            const i = escapeStack.indexOf(entry);
            if (i >= 0) escapeStack.splice(i, 1);
            return undefined;
        }
        return () => {
            const i = escapeStack.indexOf(entry);
            if (i >= 0) escapeStack.splice(i, 1);
            try { document.removeEventListener("keydown", onKey); } catch (_) {}
        };
    }, [enabled]);
}
