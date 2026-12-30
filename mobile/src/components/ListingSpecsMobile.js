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
import { useThemeMode } from "../ThemeContext";

const SKIP_KEYS = new Set([
  "model_3d_url", "end_time", "auction_end_at", "bid_increment",
  "current_bid", "is_auction", "is_story", "buy_now_price",
  "reserve_price", "price_mode",
]);


// Category/custom_fields arrive from the API and stored listing JSON:
// only plain records, bounded arrays and scalar text may reach rows
// (a null field, string fields/options_detail, object label/value,
// "constructor" field key via the legacy map prototype, Infinity
// numbers, false inside an array shown as Yes, and unbounded
// rows/parts previously crashed the screen or rendered invented
// "[object Object]"/"Infinity" spec facts).
const SPEC_MAX_ROWS = 100;
const SPEC_MAX_PARTS = 50;
const SPEC_MAX_TEXT = 500;
export function specRecordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
export function specListOf(v, cap) {
  try { return Array.isArray(v) ? v.slice(0, cap) : []; } catch { return []; }
}
// Throwing getters / contexts must never crash the spec table.
const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
export function specTextOf(v) {
  if (typeof v === "string") return v.trim().slice(0, SPEC_MAX_TEXT);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return "";
}
export function specKeyOf(v) {
  if (typeof v !== "string") return "";
  const key = v.trim();
  if (!key || key.length > 80 || /[\s\u0000-\u001f\u007f]/.test(key)) return "";
  if (key === "__proto__" || key === "constructor" || key === "prototype") return "";
  return key;
}
function specStringListOf(v) {
  return specListOf(v, 100).map(specKeyOf).filter(Boolean);
}
function legacyKeysOf(key) {
  return Object.prototype.hasOwnProperty.call(LEGACY_KEYS, key)
    ? LEGACY_KEYS[key] : [];
}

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
  try {
    const base = specRecordOf(field);
    if (!specKeyOf(safeGet(base, "key"))) return null;
    const variants = specListOf(safeGet(base, "variants"), 50)
      .map(specRecordOf).filter(v => specKeyOf(safeGet(v, "key")) || safeGet(v, "label") || safeGet(v, "label_ar"));
    if (!variants.length) return base;
    const sub = specKeyOf(subcategory);
    if (sub) {
      const match = variants.find(v => {
        const subs = specStringListOf(safeGet(v, "subcategories"));
        return !subs.length || subs.includes(sub);
      });
      if (match) return { ...base, ...match, key: safeGet(base, "key") };
    }
    return base;
  } catch { return null; }
}

export function buildSpecRows(category, subcategory, customFields, lang) {
  const cat = specRecordOf(category);
  const sub = specKeyOf(subcategory);
  const langCode = typeof lang === "string" ? lang : "en";
  const cf = specRecordOf(customFields);
  const rows = [];
  const seen = new Set();
  const emit = (rawKey, rawLabel, raw, field) => {
    const key = specKeyOf(rawKey);
    if (!key || rows.length >= SPEC_MAX_ROWS || isEmpty(raw)) return;
    const label = specTextOf(rawLabel) || key;
    const detail = specListOf(safeGet(specRecordOf(field), "options_detail"), 200)
      .map(specRecordOf).filter(d => specTextOf(safeGet(d, "key")) || specTextOf(safeGet(d, "label")) || specTextOf(safeGet(d, "label_ar")));
    const nameOf = v => {
      if (v === true) return langCode === "ar" ? "نعم" : "Yes"; // i18n-data: boolean spec value
      const text = specTextOf(v);
      if (!text) return "";
      const hit = detail.find(d => specTextOf(safeGet(d, "key")) === text
        || specTextOf(safeGet(d, "label_ar")) === text || specTextOf(safeGet(d, "label")) === text);
      if (hit) return specTextOf(safeGet(hit, "label")) || specTextOf(safeGet(hit, "label_ar")) || text;
      return text;
    };
    let parts = [...new Set(specListOf(Array.isArray(raw) ? raw : [raw], SPEC_MAX_PARTS)
      .map(nameOf).filter(Boolean))];
    const other = specTextOf(safeGet(cf, `${key}_other`));
    if (other) {
      parts = parts.filter(p => p !== "آخر" && p !== "Other"); // i18n-data: stored option label match
      if (!parts.includes(other) && parts.length < SPEC_MAX_PARTS) parts.push(other);
    }
    if (parts.length) {
      // group/prominence/order from the taxonomy field ride along so
      // detail templates can section rows (primary first); unknown
      // legacy keys land in "other", last.
      rows.push({
        key, label,
        value: parts.join(langCode === "ar" ? "، " : ", ").slice(0, 2000), // i18n-data: list separator
        group: specKeyOf(safeGet(specRecordOf(field), "group")) || "other",
        prominence: specKeyOf(safeGet(specRecordOf(field), "prominence")) || "secondary",
        order: Number.isFinite(safeGet(specRecordOf(field), "order"))
          ? Math.max(-10000, Math.min(10000, safeGet(specRecordOf(field), "order"))) : 999,
      });
    }
  };

  // Stale cross-variant values are not facts about this listing
  // (web/backend parity; unknown subcategory keeps the union, a
  // missing controlling value never hides a field).
  const knownSubs = new Set(specListOf(safeGet(cat, "subcategories"), 200)
    .map(x => specKeyOf(safeGet(specRecordOf(x), "key"))).filter(Boolean));
  const applicable = f => {
    try {
      const subs = specStringListOf(safeGet(f, "subcategories"));
      if (subs.length && knownSubs.has(sub) && !subs.includes(sub)) return false;
      const vw = specRecordOf(safeGet(f, "visible_when"));
      const subIn = specStringListOf(safeGet(vw, "subcategory_in"));
      if (subIn.length && knownSubs.has(sub) && !subIn.includes(sub)) return false;
      const subNotIn = specStringListOf(safeGet(vw, "subcategory_not_in"));
      if (subNotIn.length && knownSubs.has(sub) && subNotIn.includes(sub)) return false;
      const vwField = specKeyOf(safeGet(vw, "field"));
      const vwIn = specListOf(safeGet(vw, "in"), 100).map(specTextOf).filter(Boolean);
      if (vwField && vwIn.length) {
        const controlling = specTextOf(safeGet(cf, vwField));
        if (controlling && !vwIn.includes(controlling)) return false;
      }
      return true;
    } catch { return false; }
  };
  const fields = specListOf(safeGet(cat, "fields"), 200)
    .map(f => resolveVariant(f, sub)).filter(Boolean)
    .sort((a, b) => (applicable(a) ? 0 : 1) - (applicable(b) ? 0 : 1));
  const applicableKeys = new Set(fields.filter(applicable).map(f => safeGet(f, "key")));
  for (const field of fields) {
    try {
      const fkey = safeGet(field, "key");
      if (seen.has(fkey)) continue;
      if (!applicable(field)) {
        if (!applicableKeys.has(fkey)) {
          seen.add(fkey);
          legacyKeysOf(fkey).forEach(k => seen.add(k));
        }
        continue;
      }
      seen.add(fkey);
      legacyKeysOf(fkey).forEach(k => seen.add(k));
      let rawValue;
      try { rawValue = fieldValue(cf, fkey); } catch { rawValue = undefined; }
      emit(fkey, specTextOf(safeGet(field, "label")) || specTextOf(safeGet(field, "label_ar")) || fkey,
        rawValue, field);
    } catch { /* skip malformed field */ }
  }
  let cfKeys = [];
  try { cfKeys = Object.keys(cf).slice(0, 1000).sort(); } catch { cfKeys = []; }
  cfKeys.forEach(key => {
    try {
      if (seen.has(key) || SKIP_KEYS.has(key) || key.endsWith("_other")) return;
      seen.add(key);
      emit(key, key.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()), safeGet(cf, key));
    } catch { /* skip malformed key */ }
  });
  return rows;
}

export default function ListingSpecsMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
  const category = safeGet(props, "category");
  const subcategory = safeGet(props, "subcategory");
  const customFields = safeGet(props, "customFields");
  const lang = safeGet(props, "lang");
  const title = safeGet(props, "title");
  const countryCode = safeGet(props, "countryCode");
  let i18nCtx = {};
  try { const c = useI18n(); i18nCtx = specRecordOf(c); } catch { i18nCtx = {}; }
  const rawT = safeGet(i18nCtx, "t");
  const t = (key) => {
    try {
      const v = typeof rawT === "function" ? rawT(key) : null;
      if (typeof v === "string" && v.trim()) return v.slice(0, 500);
    } catch { /* fall through */ }
    return typeof key === "string" ? key.slice(0, 500) : "";
  };
  const rows = buildSpecRows(category, subcategory, customFields, lang);
  if (!rows.length) return null;
  const titleText = specTextOf(title);
  // Grouped per-type sections (identity -> specs -> condition ->
  // commerce -> logistics -> compliance); empty groups never render.
  // A single group needs no sub-heading beyond the section title.
  let rawSections = [];
  try { rawSections = buildSpecSections(rows); } catch { rawSections = []; }
  const sections = specListOf(rawSections, 20).map(section => {
    const rec = specRecordOf(section);
    return {
      key: specKeyOf(safeGet(rec, "key")) || "other",
      rows: specListOf(safeGet(rec, "rows"), 100).map(row => {
        const rr = specRecordOf(row);
        const rawValue = safeGet(rr, "value");
        return {
          key: specKeyOf(safeGet(rr, "key")),
          label: specTextOf(safeGet(rr, "label")),
          value: typeof rawValue === "string" ? rawValue.slice(0, 2000) : specTextOf(rawValue),
        };
      }).filter(row => row.key && row.label && row.value),
    };
  }).filter(section => section.rows.length);
  if (!sections.length) return null;
  const groupTitleOf = (sectionKey) => {
    let key = "";
    try {
      key = groupTitleKey(specKeyOf(safeGet(specRecordOf(category), "key")),
        sectionKey, specTextOf(countryCode) || undefined);
    } catch { key = ""; }
    return specTextOf(t(key));
  };
  return (
    <View testID="listing-specs">
      {!!titleText && <Text style={s.title}>{titleText}</Text>}
      {sections.map(section => (
        <View key={section.key} testID={`spec-section-${section.key}`}>
          {sections.length > 1 && (
            <Text style={s.groupTitle}>
              {groupTitleOf(section.key)}
            </Text>
          )}
          <View style={s.grid}>
            {section.rows.map(row => (
              <View key={row.key} style={s.cell} accessible accessibilityRole="text"
                accessibilityLabel={`${row.label}: ${row.value}`.slice(0, 500)}>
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

const makeStyles_s = (palette) => StyleSheet.create({
  title: { fontSize: 16, fontWeight: "900", color: palette.text, marginTop: 18, marginBottom: 8 },
  groupTitle: { fontSize: 13, fontWeight: "800", color: palette.textMuted, marginTop: 10, marginBottom: 6 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  cell: {
    width: "48.5%", backgroundColor: palette.surfaceCard, borderRadius: 14,
    paddingHorizontal: 12, paddingVertical: 10,
  },
  label: { fontSize: 11, color: palette.textMuted, marginBottom: 2 },
  value: { fontSize: 13, fontWeight: "800", color: palette.text },
});
