import { useEffect } from "react";

// Close the topmost dialog/picker on Escape (keyboard parity with the
// backdrop click every overlay already offers pointer users).
export function useEscapeKey(onClose, enabled = true) {
    useEffect(() => {
        if (!enabled || typeof onClose !== "function") return undefined;
        const onKey = (e) => {
            if (e.key === "Escape") { e.preventDefault(); onClose(); }
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [onClose, enabled]);
}
