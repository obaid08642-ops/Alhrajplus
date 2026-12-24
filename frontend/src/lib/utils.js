import { clsx } from "clsx";
import { twMerge } from "tailwind-merge"

// cn() runs inside render: a malformed class input must never crash the
// component. clsx itself throws on a revoked Proxy and on an object whose
// getter throws, and recurses until the stack overflows on deeply nested
// arrays. Inputs are therefore flattened iteratively with a node budget,
// each item isolated, before clsx/twMerge see them. Bidi/zero-width/control
// characters inside a class token can only produce a class that matches no
// CSS rule (and spoofs the token visually), so they are stripped; unicode
// spaces become ASCII spaces, the only separator the DOM class list splits
// on. Valid inputs keep exact clsx/twMerge semantics.
const MAX_NODES = 262144;
const MAX_ITEMS = 1024;
const MAX_KEYS = 1024;
const MAX_STRING_CHARS = 8192;
const FORMAT_CHARS = /[\u0000-\u0008\u000B\u000E-\u001F\u007F\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
const UNICODE_SPACES = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function cleanToken(value) {
    return value
        .slice(0, MAX_STRING_CHARS)
        .replace(UNICODE_SPACES, " ")
        .replace(FORMAT_CHARS, "")
        .replace(LONE_SURROGATE, "");
}

function cleanObject(obj) {
    let keys;
    try {
        keys = Object.keys(obj);
    } catch (_) {
        return null;
    }
    const out = Object.create(null);
    let kept = 0;
    for (const key of keys) {
        if (kept >= MAX_KEYS) break;
        let value;
        try {
            value = obj[key];
        } catch (_) {
            continue;
        }
        if (!value) continue;
        const cleanKey = cleanToken(key).trim();
        if (!cleanKey || cleanKey === "__proto__") continue;
        out[cleanKey] = true;
        kept++;
    }
    return kept ? out : null;
}

export function cn(...inputs) {
    const clean = [];
    const stack = inputs.slice().reverse();
    let nodes = 0;
    while (stack.length && nodes < MAX_NODES && clean.length < MAX_ITEMS) {
        const item = stack.pop();
        nodes++;
        try {
            if (typeof item === "string") {
                const token = cleanToken(item);
                if (token.trim()) clean.push(token);
            } else if (typeof item === "number") {
                if (item) clean.push(item);
            } else if (Array.isArray(item)) {
                for (let i = item.length - 1; i >= 0; i--) {
                    let child;
                    try {
                        child = item[i];
                    } catch (_) {
                        continue;
                    }
                    stack.push(child);
                }
            } else if (item && typeof item === "object") {
                const obj = cleanObject(item);
                if (obj) clean.push(obj);
            }
            // null/undefined/boolean/symbol/bigint/function: clsx ignores
            // them too, so they are dropped here as well.
        } catch (_) {
            // Revoked proxy or throwing trap: drop this item only.
        }
    }
    try {
        return twMerge(clsx(clean));
    } catch (_) {
        return clean.filter((item) => typeof item === "string").join(" ");
    }
}
