import React from "react";
import { Text } from "react-native";

/**
 * Safe matched-term highlighting (mobile mirror of web lib/highlight).
 * Plain text parts rendered as nested <Text> — no HTML anywhere.
 * Normalization mirrors backend search_engine.normalize_arabic.
 */
const LETTER_MAP = {
  "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", // i18n-data: Arabic normalization table, not UI copy
  "ى": "ي", "ئ": "ي", "ؤ": "و", "ة": "ه", // i18n-data: Arabic normalization table, not UI copy
};
const DIGITS = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹"; // i18n-data: Arabic normalization table, not UI copy

export function normalizeForHighlight(text) {
  let out = "";
  for (const ch of (typeof text === "string" ? text : "")) {
    const code = ch.codePointAt(0);
    if ((code >= 0x064b && code <= 0x0652) || code === 0x0670 || code === 0x0640) continue;
    const digit = DIGITS.indexOf(ch);
    out += digit >= 0 ? String(digit % 10) : (LETTER_MAP[ch] || ch.toLowerCase());
  }
  return out;
}

export function highlightParts(text, query) {
  const original = typeof text === "string" ? text : "";
  const tokens = normalizeForHighlight(query).split(/\s+/).filter((t) => t.length >= 2);
  if (!original || tokens.length === 0) return [{ text: original, match: false }];
  let norm = "";
  const map = [];
  let i = 0;
  for (const ch of original) {
    for (const f of normalizeForHighlight(ch)) {
      norm += f;
      // One map entry per UTF-16 code unit of the folded output, so
      // surrogate pairs (emoji) and expanding lowercase forms keep
      // norm indexes aligned with the original string.
      for (let k = 0; k < f.length; k += 1) map.push(i);
    }
    i += ch.length;
  }
  map.push(original.length);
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

export default function HighlightedText({ text, query, style, highlightStyle }) {
  const parts = highlightParts(text, query);
  return (
    <Text style={style}>
      {parts.map((part, i) => (
        <Text key={i} testID={part.match ? "search-highlight" : undefined}
          style={part.match ? [{ backgroundColor: "rgba(245,158,11,0.35)", fontWeight: "900" }, highlightStyle] : undefined}>
          {part.text}
        </Text>
      ))}
    </Text>
  );
}
