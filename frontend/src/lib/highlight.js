import React from "react";

/**
 * Safe matched-term highlighting for search suggestions/results.
 *
 * Returns plain text parts ({text, match}) — never HTML — so callers
 * render them as React text nodes and listing titles cannot inject
 * markup (no dangerouslySetInnerHTML anywhere in this path).
 *
 * Matching mirrors backend search_engine.normalize_arabic: diacritics
 * and tatweel ignored, ة/ه, ي/ى, hamza/alef forms unified, Arabic-Indic // i18n-data: Arabic normalization table, not UI copy
 * digits folded, Latin lowercased. A query token highlights the prefix
 * of a word it opens (autocomplete-as-you-type) or a substring inside
 * a word.
 */
const LETTER_MAP = {
    "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", // i18n-data: Arabic normalization table, not UI copy
    "ى": "ي", "ئ": "ي", "ؤ": "و", "ة": "ه", // i18n-data: Arabic normalization table, not UI copy
};
const MAX_NORMALIZE_CHARS = 4000;
const MAX_HIGHLIGHT_CHARS = 4000;
const MAX_QUERY_CHARS = 512;
const MAX_TOKENS = 16;
const MAX_SPANS = 256;
const DIGITS = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹"; // i18n-data: Arabic normalization table, not UI copy
function isUnsafeDisplayCode(code) {
    return (code < 0x20 && code !== 0x09 && code !== 0x0a)
        || code === 0x7f || code === 0x00ad || code === 0x061c
        || code === 0x180e || code === 0x200b || code === 0x200e
        || code === 0x200f || (code >= 0x202a && code <= 0x202e)
        || (code >= 0x2060 && code <= 0x2069) || code === 0xfeff
        || (code >= 0xd800 && code <= 0xdfff);
}
const UNSAFE_DISPLAY_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
function sanitizeDisplay(text) {
    // Native regex pass, safe on oversized text; the bounded path
    // additionally drops lone surrogates (paired ones are astral
    // code points and never match the surrogate range).
    return text.replace(UNSAFE_DISPLAY_CHARS, "");
}
function stripLoneSurrogates(text) {
    let out = "";
    for (const ch of text) {
        const code = ch.codePointAt(0);
        if (code >= 0xd800 && code <= 0xdfff) continue;
        out += ch;
    }
    return out;
}

export function normalizeForHighlight(text) {
    let out = "";
    const bounded = typeof text === "string" ? text.slice(0, MAX_NORMALIZE_CHARS) : "";
    for (const ch of bounded) {
        const code = ch.codePointAt(0);
        if (isUnsafeDisplayCode(code)) continue;
        if ((code >= 0x064b && code <= 0x0652) || code === 0x0670 || code === 0x0640) continue;
        const digit = DIGITS.indexOf(ch);
        out += digit >= 0 ? String(digit % 10) : (LETTER_MAP[ch] || ch.toLowerCase());
    }
    return out;
}

/** Normalized string + map from normalized index -> original index. */
function normalizedWithMap(text) {
    let norm = "";
    const map = [];
    let i = 0;
    for (const ch of (typeof text === "string" ? text : "")) {
        const folded = normalizeForHighlight(ch);
        for (const f of folded) {
            norm += f;
            // One map entry per UTF-16 code unit of the folded output,
            // so surrogate pairs (emoji) and expanding lowercase forms
            // keep norm indexes aligned with the original string.
            for (let k = 0; k < f.length; k += 1) map.push(i);
        }
        i += ch.length;
    }
    map.push((typeof text === "string" ? text : "").length);
    return { norm, map };
}

export function highlightParts(text, query) {
    const sanitized = sanitizeDisplay(typeof text === "string" ? text : "");
    // Oversized text is returned unhighlighted instead of scanning it
    // token-by-token and building an unbounded parts list for React.
    if (sanitized.length > MAX_HIGHLIGHT_CHARS) return [{ text: sanitized, match: false }];
    const original = stripLoneSurrogates(sanitized);
    const queryText = typeof query === "string" ? query.slice(0, MAX_QUERY_CHARS) : "";
    const tokens = [...new Set(normalizeForHighlight(queryText)
        .split(/\s+/).filter((t) => t.length >= 2))].slice(0, MAX_TOKENS);
    if (!original || tokens.length === 0) return [{ text: original, match: false }];
    const { norm, map } = normalizedWithMap(original);
    const spans = [];
    for (const token of tokens) {
        if (spans.length >= MAX_SPANS) break;
        let from = 0;
        for (;;) {
            const at = norm.indexOf(token, from);
            if (at < 0 || spans.length >= MAX_SPANS) break;
            spans.push([map[at], map[at + token.length]]);
            from = at + token.length;
        }
    }
    if (spans.length === 0) return [{ text: original, match: false }];
    spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = [];
    for (const span of spans) {
        const last = merged[merged.length - 1];
        if (last && span[0] < last[1]) last[1] = Math.max(last[1], span[1]);
        else merged.push([...span]);
    }
    const parts = [];
    let cursor = 0;
    for (const [start, end] of merged) {
        if (start > cursor) parts.push({ text: original.slice(cursor, start), match: false });
        parts.push({ text: original.slice(start, end), match: true });
        cursor = end;
    }
    if (cursor < original.length) parts.push({ text: original.slice(cursor), match: false });
    return parts;
}

export default function HighlightedText({ text, query, className } = {}) {
    const parts = highlightParts(text, query);
    return (
        <span className={typeof className === "string" ? className : undefined}>
            {parts.map((part, i) => (part.match ? (
                <mark key={i} data-testid="search-highlight" className="bg-[var(--accent)]/30 text-inherit rounded-[12px] px-px">{part.text}</mark>
            ) : (
                <React.Fragment key={i}>{part.text}</React.Fragment>
            )))}
        </span>
    );
}
