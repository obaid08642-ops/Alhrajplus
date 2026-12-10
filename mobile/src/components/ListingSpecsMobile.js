// Listing spec table for mobile (Phase 1 slice 1H).
//
// Renders custom_fields as labeled rows from the taxonomy definition
// served by /meta/categories (localized + dialect-scoped to the
// listing's country). Stable keys and legacy Arabic stored values both
// resolve; unknown legacy keys are shown humanely, never dropped;
// system keys are not specs. Mirrors web ListingSpecs and the backend
// listing_spec_rows used for SEO bot HTML / JSON-LD.
import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { colors } from "../theme";
import { fieldValue } from "./TaxonomyFieldsMobile";

const SKIP_KEYS = new Set([
  "model_3d_url", "end_time", "auction_end_at", "bid_increment",
  "current_bid", "is_auction", "is_story", "buy_now_price",
  "reserve_price",
]);

const isEmpty = v => v === undefined || v === null || v === "" || v === false
  || (Array.isArray(v) && !v.length);

export function buildSpecRows(category, subcategory, customFields, lang) {
  const cf = customFields || {};
  const rows = [];
  const seen = new Set();
  const emit = (key, label, raw, field) => {
    if (isEmpty(raw)) return;
    const detail = field?.options_detail || [];
    const nameOf = v => {
      const hit = detail.find(d => String(d.key) === String(v)
        || d.label_ar === v || d.label === v);
      return hit ? (hit.label || hit.label_ar || String(v)) : String(v);
    };
    let parts = (Array.isArray(raw) ? raw : [raw]).map(nameOf).filter(Boolean);
    const other = cf[`${key}_other`];
    if (other && String(other).trim()) {
      parts = parts.filter(p => p !== "آخر" && p !== "Other"); // i18n-data: stored option label match
      if (!parts.includes(String(other).trim())) parts.push(String(other).trim());
    }
    if (parts.length) {
      rows.push({ key, label, value: parts.join(lang === "ar" ? "، " : ", ") }); // i18n-data: list separator
    }
  };

  const rank = f => (!f.subcategories?.length
    || (subcategory && f.subcategories.includes(subcategory)) ? 0 : 1);
  const fields = [...(category?.fields || [])].sort((a, b) => rank(a) - rank(b));
  for (const field of fields) {
    if (seen.has(field.key)) continue;
    seen.add(field.key);
    emit(field.key, field.label || field.label_ar || field.key,
      fieldValue(cf, field.key), field);
  }
  Object.keys(cf).sort().forEach(key => {
    if (seen.has(key) || SKIP_KEYS.has(key) || key.endsWith("_other")) return;
    seen.add(key);
    emit(key, key.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()), cf[key]);
  });
  return rows;
}

export default function ListingSpecsMobile({ category, subcategory, customFields, lang, title }) {
  const rows = buildSpecRows(category, subcategory, customFields, lang);
  if (!rows.length) return null;
  return (
    <View testID="listing-specs">
      <Text style={s.title}>{title}</Text>
      <View style={s.grid}>
        {rows.map(row => (
          <View key={row.key} style={s.cell}>
            <Text style={s.label}>{row.label}</Text>
            <Text style={s.value}>{row.value}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  title: { fontSize: 16, fontWeight: "900", color: colors.text, marginTop: 18, marginBottom: 8 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  cell: {
    width: "48.5%", backgroundColor: colors.surfaceCard, borderRadius: 14,
    paddingHorizontal: 12, paddingVertical: 10,
  },
  label: { fontSize: 11, color: colors.textMuted, marginBottom: 2 },
  value: { fontSize: 13, fontWeight: "800", color: colors.text },
});
