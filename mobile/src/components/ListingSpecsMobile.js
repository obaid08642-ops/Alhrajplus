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
import { useI18n } from "../I18nContext";
import { buildSpecSections, groupTitleKey } from "../listingDetailFacts";

const SKIP_KEYS = new Set([
  "model_3d_url", "end_time", "auction_end_at", "bid_increment",
  "current_bid", "is_auction", "is_story", "buy_now_price",
  "reserve_price", "price_mode",
]);

const isEmpty = v => v === undefined || v === null || v === "" || v === false
  || (Array.isArray(v) && !v.length);

// Legacy keys consumed by their canonical field (mirrors web
// listingDetailFacts LEGACY_KEY_FALLBACKS + fieldValue's extra map):
// never re-emitted as duplicate humanized rows.
const LEGACY_KEYS = {
  brand: ["car_brand", "phone_brand", "make"],
  model: ["car_model", "phone_model"],
  trim: ["car_trim"], year: ["car_year"],
  storage: ["phone_storage"], color: ["phone_color"],
  employment_type: ["job_type"], education: ["education_level"],
  industry: ["field"], area_m2: ["area"],
  deal_type: ["listing_type", "rental_or_sale"],
  furnished: ["furnishing"], weight_kg: ["weight"],
  hours_used: ["usage_hours"], location_room: ["location"],
  subject: ["edu_subject"], level: ["edu_level"],
  min_increment: ["bid_increment"], starting_bid: ["starting_price"],
  end_date: ["end_time"],
};

// Per-subcategory field variant (web resolveFieldVariant parity):
// without it mobile showed the merged union label/options/group.
function resolveVariant(field, subcategory) {
  if (!field?.variants?.length) return field;
  if (subcategory) {
    const match = field.variants.find(
      v => !v.subcategories?.length || v.subcategories.includes(subcategory));
    if (match) return match;
  }
  return field;
}

export function buildSpecRows(category, subcategory, customFields, lang) {
  const cf = customFields || {};
  const rows = [];
  const seen = new Set();
  const emit = (key, label, raw, field) => {
    if (isEmpty(raw)) return;
    const detail = field?.options_detail || [];
    const nameOf = v => {
      if (v === null || typeof v === "object") return "";
      const hit = detail.find(d => String(d.key) === String(v)
        || d.label_ar === v || d.label === v);
      if (hit) return hit.label || hit.label_ar || String(v);
      if (typeof v === "boolean") return lang === "ar" ? "نعم" : "Yes"; // i18n-data: boolean spec value
      return String(v);
    };
    let parts = (Array.isArray(raw) ? raw : [raw]).map(nameOf).filter(Boolean);
    const otherRaw = cf[`${key}_other`];
    const other = (typeof otherRaw === "string"
      || typeof otherRaw === "number") ? otherRaw : null;
    if (other && String(other).trim()) {
      parts = parts.filter(p => p !== "آخر" && p !== "Other"); // i18n-data: stored option label match
      if (!parts.includes(String(other).trim())) parts.push(String(other).trim());
    }
    if (parts.length) {
      // group/prominence/order from the taxonomy field ride along so
      // detail templates can section rows (primary first); unknown
      // legacy keys land in "other", last.
      rows.push({
        key, label,
        value: parts.join(lang === "ar" ? "، " : ", "), // i18n-data: list separator
        group: field?.group || "other",
        prominence: field?.prominence || "secondary",
        order: field?.order ?? 999,
      });
    }
  };

  // Stale cross-variant values are not facts about this listing
  // (web/backend parity; unknown subcategory keeps the union, a
  // missing controlling value never hides a field).
  const knownSubs = new Set((category?.subcategories || []).map(x => x.key));
  const applicable = f => {
    if (f.subcategories?.length && knownSubs.has(subcategory)
      && !f.subcategories.includes(subcategory)) return false;
    const vw = f.visible_when || {};
    if (vw.subcategory_in && knownSubs.has(subcategory)
      && !vw.subcategory_in.includes(subcategory)) return false;
    if (vw.subcategory_not_in && knownSubs.has(subcategory)
      && vw.subcategory_not_in.includes(subcategory)) return false;
    if (vw.field && vw.in) {
      const controlling = cf[vw.field];
      if (!isEmpty(controlling)
        && !vw.in.map(String).includes(String(controlling))) return false;
    }
    return true;
  };
  const fields = (category?.fields || [])
    .map(f => resolveVariant(f, subcategory))
    .sort((a, b) => (applicable(a) ? 0 : 1) - (applicable(b) ? 0 : 1));
  const applicableKeys = new Set(fields.filter(applicable).map(f => f.key));
  for (const field of fields) {
    if (seen.has(field.key)) continue;
    if (!applicable(field)) {
      if (!applicableKeys.has(field.key)) {
        seen.add(field.key);
        (LEGACY_KEYS[field.key] || []).forEach(k => seen.add(k));
      }
      continue;
    }
    seen.add(field.key);
    (LEGACY_KEYS[field.key] || []).forEach(k => seen.add(k));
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

export default function ListingSpecsMobile({ category, subcategory, customFields, lang, title, countryCode }) {
  const { t } = useI18n();
  const rows = buildSpecRows(category, subcategory, customFields, lang);
  if (!rows.length) return null;
  // Grouped per-type sections (identity -> specs -> condition ->
  // commerce -> logistics -> compliance); empty groups never render.
  // A single group needs no sub-heading beyond the section title.
  const sections = buildSpecSections(rows);
  return (
    <View testID="listing-specs">
      <Text style={s.title}>{title}</Text>
      {sections.map(section => (
        <View key={section.key} testID={`spec-section-${section.key}`}>
          {sections.length > 1 && (
            <Text style={s.groupTitle}>
              {t(groupTitleKey(category?.key, section.key, countryCode))}
            </Text>
          )}
          <View style={s.grid}>
            {section.rows.map(row => (
              <View key={row.key} style={s.cell}>
                <Text style={s.label}>{row.label}</Text>
                <Text style={s.value}>{row.value}</Text>
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  title: { fontSize: 16, fontWeight: "900", color: colors.text, marginTop: 18, marginBottom: 8 },
  groupTitle: { fontSize: 13, fontWeight: "800", color: colors.textMuted, marginTop: 10, marginBottom: 6 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  cell: {
    width: "48.5%", backgroundColor: colors.surfaceCard, borderRadius: 14,
    paddingHorizontal: 12, paddingVertical: 10,
  },
  label: { fontSize: 11, color: colors.textMuted, marginBottom: 2 },
  value: { fontSize: 13, fontWeight: "800", color: colors.text },
});
