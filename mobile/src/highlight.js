import React from "react";
import { Text } from "react-native";
import { colors } from "./theme";

/**
 * Safe matched-term highlighting (mobile mirror of web lib/highlight).
 * Plain text parts rendered as nested <Text> — no HTML anywhere.
 * Normalization mirrors backend search_engine.normalize_arabic.
 */
const LETTER_MAP = {
  "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", // i18n-data: Arabic normalization table, not UI copy
  "ى": "ي", "ئ": "ي", "ؤ": "و", "ة": "ه", // i18n-data: Arabic normalization table, not UI copy
};
const INVISIBLE_CONTROLS = /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
function stripInvisibleControls(text) {
  return text.replace(INVISIBLE_CONTROLS, "");
}
const DIGITS = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹"; // i18n-data: Arabic normalization table, not UI copy

export function normalizeForHighlight(text) {
  let out = "";
  for (const ch of (typeof text === "string" ? text : "")) {
    const code = ch.codePointAt(0);
    if ((code >= 0x064b && code <= 0x0652) || code === 0x0670 || code === 0x0640) continue;
    // Combining dot above: "İ".toLowerCase() is "i" + U+0307, so a
    // plain "istanbul" query never matched "İstanbul" (and vice
    // versa). Drop the mark on both sides; the folded form below
    // strips it from the expansion too.
    if (code === 0x0307) continue;
    if (code === 0x00ad || code === 0x061c || code === 0x180e || code === 0x200b
      || code === 0x200e || code === 0x200f || (code >= 0x202a && code <= 0x202e)
      || (code >= 0x2060 && code <= 0x2064) || (code >= 0x2066 && code <= 0x2069)
      || code === 0xfeff) continue;
    const digit = DIGITS.indexOf(ch);
    out += digit >= 0 ? String(digit % 10) : (LETTER_MAP[ch] || ch.toLowerCase()).replace(/\u0307/g, "");
  }
  return out;
}

export function highlightParts(text, query) {
  const original = typeof text === "string" ? stripInvisibleControls(text) : "";
  // Bounded work on hostile input: a huge title/description renders
  // unhighlighted instead of building a per-character map and thousands
  // of nested <Text> parts; the query is capped, de-duplicated (a
  // repeated token used to rescan the whole text per copy) and limited
  // to a realistic number of search terms. Healthy titles/queries are
  // far below every cap and behave exactly as before.
  if (original.length > 10000) return [{ text: original, match: false }];
  let boundedQuery = typeof query === "string" ? query.slice(0, 512) : query;
  if (typeof boundedQuery === "string" && boundedQuery.length > 0) {
    const lastCode = boundedQuery.charCodeAt(boundedQuery.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) boundedQuery = boundedQuery.slice(0, -1);
  }
  const tokens = [...new Set(normalizeForHighlight(boundedQuery)
    .split(/\s+/).filter((t) => t.length >= 2))].slice(0, 16);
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
    // Cap collected spans: a repeated term in a long text used to
    // produce unbounded spans/parts; text after the cap still renders
    // (unhighlighted) via the tail part below.
    while (spans.length < 256) {
      const at = norm.indexOf(token, from);
      if (at < 0) break;
      spans.push([map[at], map[at + token.length]]);
      from = at + 1;
    }
    if (spans.length >= 256) break;
  }
  if (spans.length === 0) return [{ text: original, match: false }];
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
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

export default function HighlightedText(props) {
  const safe = props && typeof props === "object" ? props : {};
  const read = (key) => { try { return safe[key]; } catch (_) { return undefined; } };
  const text = read("text");
  const query = read("query");
  const style = read("style");
  const highlightStyle = read("highlightStyle");
  const parts = highlightParts(text, query);
  return (
    <Text style={style}>
      {parts.map((part, i) => (
        <Text key={i} testID={part.match ? "search-highlight" : undefined}
          style={part.match ? [{ backgroundColor: colors.warningBg, fontWeight: "900" }, highlightStyle] : undefined}>
          {part.text}
        </Text>
      ))}
    </Text>
  );
}
