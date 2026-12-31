// Shared form UX rules (forms restructure 2026-12-31).
//
// One implementation of the behaviours every web form must share, so
// screens stop re-inventing (and breaking) them one by one:
//   * option keys arriving as boolean/number still render (a boolean
//     taxonomy field ships keys true/false; dropping them left a
//     disabled empty dropdown that looked broken),
//   * a field error is visible only after the field was touched or a
//     submit was attempted — never red before the user did anything,
//   * choosing a decisive value advances to the next section/field
//     (scroll + focus), honouring prefers-reduced-motion.

/** Stable string form of an option key, or "" when unusable. */
export function optionKeyOf(raw) {
    if (typeof raw === "boolean") return String(raw);
    if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
    if (typeof raw === "string") return raw.trim().slice(0, 128);
    return "";
}

/** Localized label of a taxonomy option/field node for `lang`.
 *  Server nodes carry labels{ar,en,ur,hi,bn,fr} plus label_ar/label_en;
 *  reading only label/label_ar showed Arabic options in every other UI
 *  language. Falls back label -> labels[lang] -> label_<lang> ->
 *  label_en -> label_ar -> key. */
export function localizedNodeLabel(node, lang) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return "";
    const clean = (v) => (typeof v === "string" ? v.trim().slice(0, 200) : "");
    const code = typeof lang === "string" && /^[a-z]{2,3}$/.test(lang)
        ? lang : "ar";
    const labels = node.labels && typeof node.labels === "object"
        && !Array.isArray(node.labels) ? node.labels : {};
    return clean(node.label)
        || clean(labels[code])
        || clean(node[`label_${code}`])
        || (code !== "ar" ? clean(labels.en) || clean(node.label_en) : "")
        || clean(labels.ar)
        || clean(node.label_ar)
        || optionKeyOf(node.key);
}

/** Error text to show for a field: only once touched or after a
 *  submit attempt. Returns "" (show nothing) otherwise. */
export function visibleFieldError(error, { touched = false,
    submitAttempted = false } = {}) {
    if (!touched && !submitAttempted) return "";
    return typeof error === "string" ? error : "";
}

/** Scroll to the element with `testid` and focus it (or its first
 *  focusable control) — the auto-advance after a decisive choice.
 *  `focus: false` scrolls only (avoids popping the mobile keyboard
 *  when the next section starts with a text field). No-ops safely
 *  when the target is absent. Returns whether a target was found. */
export function advanceToTestId(testid, { focus = true, delay = 60 } = {}) {
    if (typeof document === "undefined" || !testid) return false;
    const run = () => {
        try {
            const el = document.querySelector(
                `[data-testid="${String(testid).replace(/"/g, "")}"]`);
            if (!el) return false;
            const reduced = typeof window !== "undefined"
                && typeof window.matchMedia === "function"
                && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            el.scrollIntoView({ behavior: reduced ? "auto" : "smooth",
                block: "start" });
            if (focus) {
                const target = typeof el.focus === "function"
                    && (el.hasAttribute("tabindex")
                        || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(el.tagName))
                    ? el
                    : el.querySelector(
                        "input, select, textarea, button:not([disabled])");
                if (target && typeof target.focus === "function") {
                    target.focus({ preventScroll: true });
                }
            }
            return true;
        } catch (_) { return false; }
    };
    if (delay > 0 && typeof window !== "undefined") {
        window.setTimeout(run, delay);
        return true;
    }
    return run();
}
