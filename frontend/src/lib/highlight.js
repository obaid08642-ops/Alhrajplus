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
const DIGITS = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹"; // i18n-data: Arabic normalization table, not UI copy

export function normalizeForHighlight(text) {
    let out = "";
    for (const ch of String(text || "")) {
        const code = ch.codePointAt(0);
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
    for (const ch of String(text || "")) {
        const folded = normalizeForHighlight(ch);
        for (const f of folded) {
            norm += f;
            map.push(i);
        }
        i += ch.length;
    }
    map.push(String(text || "").length);
    return { norm, map };
}

export function highlightParts(text, query) {
    const original = String(text || "");
    const tokens = normalizeForHighlight(query).split(/\s+/).filter((t) => t.length >= 2);
    if (!original || tokens.length === 0) return [{ text: original, match: false }];
    const { norm, map } = normalizedWithMap(original);
    const spans = [];
    for (const token of tokens) {
        let from = 0;
        for (;;) {
            const at = norm.indexOf(token, from);
            if (at < 0) break;
            spans.push([map[at], map[at + token.length]]);
            from = at + token.length;
        }
    }
    if (spans.length === 0) return [{ text: original, match: false }];
    spans.sort((a, b) => a[0] - b[0]);
    const parts = [];
    let cursor = 0;
    for (const [start, end] of spans) {
        if (start < cursor) continue; // overlapping token match
        if (start > cursor) parts.push({ text: original.slice(cursor, start), match: false });
        parts.push({ text: original.slice(start, end), match: true });
        cursor = end;
    }
    if (cursor < original.length) parts.push({ text: original.slice(cursor), match: false });
    return parts;
}

export default function HighlightedText({ text, query, className }) {
    const parts = highlightParts(text, query);
    return (
        <span className={className}>
            {parts.map((part, i) => (part.match ? (
                <mark key={i} data-testid="search-highlight" className="bg-[var(--accent)]/30 text-inherit rounded-[2px] px-px">{part.text}</mark>
            ) : (
                <React.Fragment key={i}>{part.text}</React.Fragment>
            )))}
        </span>
    );
}
