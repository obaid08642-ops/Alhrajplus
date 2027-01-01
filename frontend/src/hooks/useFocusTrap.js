import { useEffect, useRef } from "react";

// Shared modal focus trap (audit gap: dialogs declared aria-modal but
// Tab escaped into the page behind them, and focus never returned to
// the opener). Attach the returned ref to the dialog container:
//  - focus moves to the first focusable element on mount,
//  - Tab / Shift+Tab cycle inside the container,
//  - Escape calls onClose (when provided),
//  - focus returns to the previously focused element on unmount.
// Nested traps form a stack: only the topmost trap handles Tab/Escape,
// so an outer dialog can never also move focus (or close) on the same
// keypress that the inner dialog already handled.
const FOCUSABLE = [
    "a[href]", "button:not([disabled])", "input:not([disabled])",
    "select:not([disabled])", "textarea:not([disabled])",
    "[contenteditable]:not([contenteditable='false'])",
    "[tabindex]:not([tabindex='-1'])",
].join(",");

const MAX_FOCUSABLE_SCAN = 512;
const trapStack = [];

function safeFocus(el) {
    try {
        if (!el || typeof el.focus !== "function") return false;
        el.focus();
        // A focus() that silently did nothing (hidden/disconnected
        // element) is not a success: the caller must try the next
        // candidate instead of leaving focus stranded outside.
        try {
            if (typeof document !== "undefined") {
                return document.activeElement === el;
            }
        } catch (_) { /* unreadable activeElement: trust the call */ }
        return true;
    } catch (_) {
        return false;
    }
}

// Tabbable in practice, not just matched by the selector: hidden inputs,
// negative tabindex, hidden/inert/aria-hidden subtrees and display:none
// elements must never become Tab stops inside the trap.
function isTabbable(el) {
    if (!el || typeof el.hasAttribute !== "function"
        || typeof el.getAttribute !== "function") return false;
    if (el.hasAttribute("disabled") || el.hasAttribute("hidden")
        || el.hasAttribute("inert")) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    const type = el.getAttribute("type");
    if (typeof type === "string" && type.toLowerCase() === "hidden") return false;
    const tabIndex = el.getAttribute("tabindex");
    if (tabIndex !== null && tabIndex !== undefined) {
        const n = Number(tabIndex);
        if (!Number.isFinite(n) || n < 0) return false;
    }
    try {
        if (typeof el.closest === "function"
            && el.closest("[hidden], [inert], [aria-hidden='true']")) return false;
    } catch (_) { /* malformed closest: fall through to style check */ }
    try {
        const style = el.style;
        if (style && (style.display === "none"
            || style.visibility === "hidden"
            || style.visibility === "collapse")) return false;
    } catch (_) { /* unreadable style: keep the element */ }
    return true;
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
    try {
        for (const el of found) {
            scanned += 1;
            if (scanned > MAX_FOCUSABLE_SCAN) break;
            try {
                if (isTabbable(el)) items.push(el);
            } catch (_) {
                // Skip a malformed element instead of killing the whole trap.
            }
        }
    } catch (_) {
        // A hostile/broken iterator mid-scan: keep what was validated.
    }
    return items;
}

// `active` arms the trap only while a conditionally-rendered dialog
// is open (the component itself stays mounted): pass the open flag.
// Mount-only dialogs keep the default.
export default function useFocusTrap(onClose, active = true) {
    const ref = useRef(null);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    useEffect(() => {
        if (!active) return undefined;
        const root = ref.current;
        if (!root) return undefined;
        const entry = {};
        trapStack.push(entry);
        let previouslyFocused = null;
        try { previouslyFocused = document.activeElement; } catch (_) {}
        // Try every candidate in order; only if none takes focus does
        // the container itself receive it (made programmatically
        // focusable first, and restored on unmount).
        let addedTabIndex = false;
        let focused = false;
        for (const el of focusableWithin(root)) {
            if (safeFocus(el)) { focused = true; break; }
        }
        if (!focused) {
            try {
                if (typeof root.hasAttribute === "function"
                    && !root.hasAttribute("tabindex")
                    && typeof root.setAttribute === "function") {
                    root.setAttribute("tabindex", "-1");
                    addedTabIndex = true;
                }
            } catch (_) {}
            safeFocus(root);
        }

        const onKey = (e) => {
            if (trapStack[trapStack.length - 1] !== entry) return;
            let key;
            try { key = e && e.key; } catch (_) { return; }
            const prevent = () => { try { e.preventDefault(); } catch (_) {} };
            if (key === "Escape") {
                const close = closeRef.current;
                if (typeof close !== "function") return;
                try {
                    if (e.repeat || e.isComposing) return;
                } catch (_) { /* unreadable flags: plain press */ }
                prevent();
                try { close(); } catch (_) {}
                return;
            }
            if (key !== "Tab") return;
            const items = focusableWithin(root);
            prevent();
            if (!items.length) { safeFocus(root); return; }
            let active = null;
            try { active = document.activeElement; } catch (_) {}
            const idx = items.indexOf(active);
            let shift = false;
            try { shift = Boolean(e.shiftKey); } catch (_) {}
            // Walk the cycle until an element actually takes focus; a
            // dead stop must not strand the user on the current one.
            for (let step = 1; step <= items.length; step += 1) {
                const next = shift
                    ? items[(((idx < 0 ? items.length : idx) - step)
                        % items.length + items.length) % items.length]
                    : items[(idx + step) % items.length];
                if (next !== active && safeFocus(next)) return;
                if (next === active && items.length === 1) return;
            }
            safeFocus(root);
        };
        try {
            document.addEventListener("keydown", onKey, true);
        } catch (_) {
            const i = trapStack.indexOf(entry);
            if (i >= 0) trapStack.splice(i, 1);
            return undefined;
        }
        return () => {
            const i = trapStack.indexOf(entry);
            if (i >= 0) trapStack.splice(i, 1);
            try { document.removeEventListener("keydown", onKey, true); } catch (_) {}
            if (addedTabIndex) {
                try { root.removeAttribute("tabindex"); } catch (_) {}
            }
            // Restore focus only when it is still inside this dialog
            // (or nowhere): never steal it back from a surface the
            // user has already moved to.
            try {
                const active = document.activeElement;
                const inside = !active || active === document.body
                    || (typeof root.contains === "function" && root.contains(active));
                if (inside && previouslyFocused
                    && typeof previouslyFocused.focus === "function"
                    && document.contains(previouslyFocused)) {
                    safeFocus(previouslyFocused);
                }
            } catch (_) { /* focus restore is best-effort */ }
        };
    }, [active]);

    return ref;
}
