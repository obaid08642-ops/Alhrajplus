// Pure keyboard-shortcut resolution for the web app. Shortcuts are
// disabled while typing (input/textarea/select/contentEditable),
// while a modal dialog is open, and with Alt held; Ctrl/Cmd only
// powers the search shortcut so browser/OS combos stay untouched.
// No imports: unit-testable in plain Node.

export const SHORTCUTS = [
    { keys: "/", action: "search", labelAr: "البحث" }, // i18n-data
    { keys: "Ctrl+K", action: "search", labelAr: "البحث" }, // i18n-data
    { keys: "n", action: "post", labelAr: "نشر إعلان جديد" }, // i18n-data
    { keys: "h", action: "home", labelAr: "الرئيسية" }, // i18n-data
    { keys: "f", action: "favorites", labelAr: "المفضلة" }, // i18n-data
    { keys: "m", action: "chat", labelAr: "الرسائل" }, // i18n-data
    { keys: "?", action: "help", labelAr: "اختصارات لوحة المفاتيح" }, // i18n-data
];

export const SHORTCUT_ROUTES = {
    post: "/post",
    home: "/",
    favorites: "/favorites",
    chat: "/chat",
};

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);

export function isTypingTarget(target) {
    if (!isRecord(target)) return false;
    if (target.isContentEditable === true) return true;
    const tag = typeof target.tagName === "string"
        ? target.tagName.toUpperCase() : "";
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** Resolve one keydown to an action name or null.
 *  event: {key, ctrlKey, metaKey, altKey, shiftKey, target, repeat}
 *  context: {dialogOpen} */
export function resolveShortcut(event, context = {}) {
    if (!isRecord(event) || typeof event.key !== "string") return null;
    if (event.repeat === true || event.altKey === true) return null;
    const key = event.key;
    const mod = event.ctrlKey === true || event.metaKey === true;
    if (mod) {
        // The one modifier shortcut; typing-safe like command palettes.
        return key.toLowerCase() === "k" ? "search" : null;
    }
    if (isTypingTarget(event.target)) return null;
    if (isRecord(context) && context.dialogOpen === true) return null;
    if (key === "/") return "search";
    if (key === "?") return "help";
    if (event.shiftKey === true) return null;
    switch (key.toLowerCase()) {
        case "n": return "post";
        case "h": return "home";
        case "f": return "favorites";
        case "m": return "chat";
        default: return null;
    }
}
