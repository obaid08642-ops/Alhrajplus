// Taxonomy-driven custom-field renderer for mobile posting (Phase 1, 1F).
//
// Single source of truth: GET /meta/categories (fields + options_detail
// stable keys + localized labels + subcategories/visible_when metadata)
// and GET /meta/catalog/{name} for catalog fields. No hardcoded option
// lists live here; stored custom_fields values are stable keys. Legacy
// Arabic stored values (edit flow) match by label_ar and display selected.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, TextInput, Platform } from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";
import { Select } from "./ui/primitives";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { colors } from "../theme";
import { ChevronUp, ChevronDown } from "lucide-react-native";
import { useThemeMode } from "../ThemeContext";
import { toLatinDigits } from "../latinDigits";
import {
  allowsOther, cascadeParent, catalogNameFor, isMissingPickerValue,
  isOtherKey, isYearField, pickerKind, shouldAdvanceOnChange,
  stepPartForField, withOtherOption, yearOptions,
} from "../pickerFields";

// --- watch-0427 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const recOrNull = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const moneyTextOf = (v) => clampOf(v, 0, 1000000000000).toLocaleString();
const pctOf = (v) => Math.round(clampOf(v, 0, 100));
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const encId = (v) => encodeURIComponent(idOf(v));
const dateTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(row[key]);
    if (k) { if (seen.has(k)) continue; seen.add(k); }
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" ? r : textOf(s, 500); } catch { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const errorTextOf = (e, fallback) => {
  try { const m = String(e); if (typeof m === "string" && m.trim()) return textOf(m, 300); } catch {}
  return fallback;
};
const safeColors = { background: colors.surface, surface: colors.surface, surfaceElevated: colors.surfaceSunken,
  border: colors.border, text: colors.brandBlack, textMuted: colors.textMuted, primary: colors.success,
  primaryFg: colors.surface, accent: colors.warning, secondary: colors.brandBlack, danger: colors.danger,
  ...(colors && typeof colors === "object" ? colors : {}) };

const safeOnChangeOf = (fn) => (patch, source) => {
  if (typeof fn !== "function") return;
  try { fn(recOf(patch), source === "picker" ? "picker" : "typing"); } catch {}
};
const optionsOf = (v) => { // option rows: null/missing-key/duplicate sanitization + caps
  const seen = new Set(); const out = [];
  for (const o of arrOf(v)) {
    if (!o || typeof o !== "object" || Array.isArray(o)) continue;
    const key = (typeof o.key === "string" || typeof o.key === "number") ? o.key : "";
    const parentValue = textOf(o.parent_value, 128);
    if (key === "" || seen.has(`${parentValue}|${key}`)) continue;
    seen.add(`${parentValue}|${key}`);
    out.push({ key, label: textOf(o.label || o.label_ar || key, 160),
      label_ar: textOf(o.label_ar, 160), label_en: textOf(o.label_en, 160),
      parent_value: parentValue });
    if (out.length >= 1000) break;
  }
  return out;
};
const fieldsOf = (v) => rowsOf(v, "key").filter((f) => idOf(f.key)).slice(0, 300);
// Duplicate keys exist per subcategory (cars model/year/condition,
// phones brand/model): scope-filter first, dedupe after, or the
// first variant wins and other subcategories lose the field.
const rawFieldsOf = (v) => arrOf(v)
  .filter((f) => f && typeof f === "object" && !Array.isArray(f) && idOf(f.key))
  .slice(0, 400);
const dedupeFields = (list) => {
  const seen = new Set(); const out = [];
  for (const f of list) {
    if (seen.has(f.key)) continue;
    seen.add(f.key); out.push(f);
  }
  return out;
};
export function visibleTaxonomyFields(category, subcategory, cf, options) {
  const safeCategory = recOf(category);
  return dedupeFields(rawFieldsOf(safeCategory.fields)
    .map(f => resolveFieldVariant(f, subcategory))
    .filter(f => idOf(f.key)
      && isFieldVisible(f, category, subcategory, cf, options)));
}
const numericTextOf = (v, cap = 24) => {
  const clean = toLatinDigits(textOf(v, cap)).replace(/[^0-9.]/g, "");
  const parts = clean.split(".");
  return parts.length > 2 ? `${parts[0]}.${parts.slice(1).join("")}` : clean;
};
const langOf = (v) => (/^[A-Za-z-]{2,16}$/.test(textOf(v, 16)) ? textOf(v, 16) : "ar");

// Legacy custom_fields keys that may hold a taxonomy field's value on
// listings posted by the old hardcoded Boxes (read fallback + cleared on
// write so the taxonomy key becomes the only stored copy).
const LEGACY_KEY_FALLBACKS = {
  brand: ["car_brand", "phone_brand", "make"],
  model: ["car_model", "phone_model"],
  trim: ["car_trim"],
  year: ["car_year"],
  storage: ["phone_storage"],
  color: ["phone_color"],
  employment_type: ["job_type"],
  education: ["education_level"],
  industry: ["field"],
  area_m2: ["area"],
  deal_type: ["listing_type", "rental_or_sale"],
  furnished: ["furnishing"],
  weight_kg: ["weight"],
  hours_used: ["usage_hours"],
  location_room: ["location"],
  subject: ["edu_subject"],
  level: ["edu_level"],
  min_increment: ["bid_increment"],
  starting_bid: ["starting_price"],
  end_date: ["end_time"],
};

const isEmpty = v => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

export function fieldValue(cf, key) {
  const safeCf = recOf(cf); const safeKey = idOf(key);
  if (!safeKey) return undefined;
  if (!isEmpty(safeCf[safeKey])) return safeCf[safeKey];
  for (const legacy of arrOf(LEGACY_KEY_FALLBACKS[safeKey])) {
    if (!isEmpty(safeCf[legacy])) return safeCf[legacy];
  }
  return safeCf[safeKey];
}

function matchOption(options, value) {
  if (isEmpty(value)) return null;
  return optionsOf(options).find(o =>
    o.key === value || String(o.key) === String(value) ||
    o.label_ar === value || o.label === value || o.label_en === value) || null;
}

function normalizedValue(field, cf, allFields) {
  const safeField = recOf(field);
  const raw = fieldValue(cf, safeField.key);
  if (isEmpty(raw)) return raw;
  const options = optionsOf(safeField.options_detail);
  const hit = matchOption(options, raw);
  return hit ? hit.key : raw;
}

// Parity with web TaxonomyFields.resolveFieldVariant: the server merges
// same-key fields defined per subcategory (cars model/year/condition,
// phones brand/model) into one field with `variants`; the merged union
// ORs `required` and keeps the first variant's type/catalog, so rendering
// or validating the merged field asks e.g. phone_accessories for a
// required catalog brand/model and motorcycles for a catalog model.
// Always resolve the exact subcategory variant first.
export function resolveFieldVariant(field, subcategory) {
  const safeField = recOf(field);
  const variants = fieldsOf(safeField.variants);
  if (!variants.length) return safeField;
  const sub = idOf(subcategory);
  if (sub) {
    const match = variants.find(
      v => !arrOf(v.subcategories).length || arrOf(v.subcategories).includes(sub));
    if (match) return match;
  }
  return safeField;
}

export function isFieldVisible(rawField, category, subcategory, cf, options) {
  const field = resolveFieldVariant(rawField, subcategory);
  const safeCategory = recOf(category);
  const subs = arrOf(field.subcategories).map((x) => idOf(x)).filter(Boolean);
  const knownSubs = rowsOf(safeCategory.subcategories, "key").map(s => idOf(s.key)).filter(Boolean);
  // Posting (default): only fields belonging to the selected
  // subcategory. Empty/unknown subcategory shows unscoped fields
  // only — the old union asked a car for boat_type/truck_type/
  // rental_period/service_kind. Search filters pass
  // unionWhenNoSubcategory so brand/model/year appear for a
  // category-wide search before a subcategory is narrowed.
  const union = !!(options && options.unionWhenNoSubcategory)
    && (!subcategory || !knownSubs.includes(subcategory));
  if (subs.length && !union
      && (!subcategory || !knownSubs.includes(subcategory)
        || !subs.includes(subcategory))) {
    return false;
  }
  const vw = recOrNull(field.visible_when);
  if (!vw) return true;
  if (Array.isArray(vw.subcategory_in) && !union) {
    if (!subcategory || !knownSubs.includes(subcategory)) return false;
    if (!vw.subcategory_in.includes(subcategory)) return false;
  }
  if (Array.isArray(vw.subcategory_not_in) && subcategory
      && knownSubs.includes(subcategory)
      && vw.subcategory_not_in.includes(subcategory)) {
    return false;
  }
  if (idOf(vw.field)) {
    const controlling = fieldsOf(safeCategory.fields).find(f => f.key === vw.field) || { key: idOf(vw.field) };
    const value = normalizedValue(controlling, cf, safeCategory.fields);
    const wanted = arrOf(vw.in).slice(0, 100);
    return wanted.some(w => w === value || String(w) === String(value));
  }
  return true;
}

// Phase 3 slice 3B prominence contract (design §8) — same logic as web
// TaxonomyFields.groupFieldsByProminence: primary in basics,
// secondary/advanced collapsed under "more details", required always in
// basics, pure derived fields (experience_level) never asked.
const HIDDEN_DERIVE_SOURCES = ["experience", "subcategory"];

export function isDerivedHidden(field) {
  return HIDDEN_DERIVE_SOURCES.includes(textOf(recOf(field).derive_from, 64));
}

export function groupFieldsByProminence(fields) {
  const primary = [];
  const more = [];
  for (const f of fieldsOf(fields)) {
    if (isDerivedHidden(f)) continue;
    // Required + suggest_from (seller_type) prefilled, correctable in
    // more-details (design §8.3); errors force-open more-details.
    if (f.prominence === "primary" || !f.prominence
      || (f.required && !f.suggest_from)) primary.push(f);
    else more.push(f);
  }
  const byOrder = (a, b) => clampOf(a.order, -100000, 100000) - clampOf(b.order, -100000, 100000);
  primary.sort(byOrder);
  more.sort(byOrder);
  return { primary, more };
}

// First required+visible field with no value (legacy keys count), or null.
export function missingRequiredField(category, subcategory, cf, excludeKeys = []) {
  const safeCategory = recOrNull(category);
  if (!safeCategory) return null;
  const excluded = arrOf(excludeKeys).map((x) => idOf(x));
  for (const rawField of rawFieldsOf(safeCategory.fields)) {
    const field = resolveFieldVariant(rawField, subcategory);
    if (!field.required || !idOf(field.key) || excluded.includes(field.key)) continue;
    if (isDerivedHidden(field)) continue;
    if (!isFieldVisible(field, category, subcategory, cf)) continue;
    if (!isMissingPickerValue(field,
      { ...recOf(cf), [field.key]: fieldValue(cf, field.key) })) continue;
    if (field.key === "experience" && !isEmpty(recOf(cf).experience_level)) continue;
    return field;
  }
  return null;
}

export const SERVICE_AREA_SUBCATEGORIES = [
  "cleaning", "pest_control", "domestic_workers", "moving",
  "car_transport", "delivery", "maintenance", "plumbing", "electrical",
];
export const COMPOSITE_CHILDREN = ["salary_max", "salary_period", "rate"];

export function missingRequiredFields(category, subcategory, cf, excludeKeys = []) {
  const safeCategory = recOrNull(category);
  if (!safeCategory) return [];
  const excluded = arrOf(excludeKeys).map((x) => idOf(x));
  return dedupeFields(rawFieldsOf(safeCategory.fields)
    .map(field => resolveFieldVariant(field, subcategory))
    .filter(field =>
    field.required && idOf(field.key) && !excluded.includes(field.key) && !isDerivedHidden(field)
    && isFieldVisible(field, category, subcategory, cf)
    && isMissingPickerValue(field,
      { ...recOf(cf), [field.key]: fieldValue(cf, field.key) })
    && !(field.key === "experience" && !isEmpty(recOf(cf).experience_level))));
}

const catalogCache = new Map();
function fetchCatalog(name, lang, countryCode) {
  const safeName = idOf(name);
  if (!safeName) return Promise.resolve(null); // missing-id: no fetch
  const safeLang = langOf(lang);
  const safeCountry = /^[A-Z]{2}$/.test(textOf(countryCode, 2)) ? textOf(countryCode, 2) : "";
  // Dialect labels are country-scoped: cache keys on country too.
  const cacheKey = `${safeName}:${safeLang}:${safeCountry}`;
  if (!catalogCache.has(cacheKey)) {
    if (catalogCache.size >= 64) catalogCache.delete(catalogCache.keys().next().value);
    const request = api.get(`/meta/catalog/${encodeURIComponent(safeName)}`, { params: { lang: safeLang } })
      .then((res) => recOrNull(recOf(res).data))
      .catch(() => null);
    catalogCache.set(cacheKey, request);
    // A failed catalog must never be cached for the session: that
    // left every picker fed by it permanently dead. Evict on null
    // so the next open/retry refetches.
    request.then((data) => {
      if (!data && catalogCache.get(cacheKey) === request) {
        catalogCache.delete(cacheKey);
      }
    });
  }
  return catalogCache.get(cacheKey);
}

export default function TaxonomyFieldsMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
  const safeProps = recOf(props);
  const category = recOrNull(safeProps.category);
  const subcategory = idOf(safeProps.subcategory);
  const onChange = safeOnChangeOf(safeProps.onChange);
  const title = textOf(safeProps.title, 160);
  const testID = idOf(safeProps.testID);
  const excludeKeys = arrOf(safeProps.excludeKeys).map((x) => idOf(x)).filter(Boolean);
  const forceMoreOpen = safeProps.forceMoreOpen === true;
  const children = safeProps.children;
  const errors = recOf(safeProps.errors);
  const context = recOf(safeProps.context);
  const onMoreToggle = typeof safeProps.onMoreToggle === "function" ? safeProps.onMoreToggle : null;
  const currency = textOf(safeProps.currency, 8);
  const stepPart = ["identity", "specs", "price"].includes(safeProps.stepPart)
    ? safeProps.stepPart : null;
  const i18n = recOf(useI18n());
  const t = tOf(i18n.t);
  const lang = langOf(i18n.lang);
  const country = recOrNull(recOf(useCountry()).current);
  const cf = recOf(safeProps.value);
  const [catalogs, setCatalogs] = useState({});
  const [carModels, setCarModels] = useState([]);
  const [compatModels, setCompatModels] = useState([]);
  const [carTrims, setCarTrims] = useState([]);
  const [phoneModels, setPhoneModels] = useState([]);
  const [phonePalette, setPhonePalette] = useState([]);
  const [moreOpen, setMoreOpen] = useState(false);
  // Picker load states: a select whose options are still loading or
  // failed to load says so (with retry) instead of looking dead.
  const [catalogState, setCatalogState] = useState({});
  const [cascadeState, setCascadeState] = useState({});
  const [retryNonce, setRetryNonce] = useState(0);
  // Cascade advance: picking brand/model auto-opens the dependent
  // picker (model/trim) once its options arrive.
  const [autoOpenKey, setAutoOpenKey] = useState("");

  const fields = useMemo(() => visibleTaxonomyFields(
    category, subcategory, cf)
    .filter(f => !excludeKeys.includes(f.key)),
  // cf intentionally excluded: visibility re-evaluates on every render via
  // the filter above only when category/subcategory change; visible_when
  // fields are few and their controlling values live in cf.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [category, subcategory, (() => { try { return JSON.stringify(cf); } catch { return ""; } })()]);

  const renderFields = stepPart === "details"
    ? fields.filter(f => stepPartForField(f) !== "price")
    : stepPart
      ? fields.filter(f => stepPartForField(f) === stepPart) : fields;
  const categoryKey = idOf(category && category.key);
  const catalogNames = useMemo(() => [...new Set(fields
    .map(f => idOf(catalogNameFor(f, categoryKey)))
    .filter(Boolean))].slice(0, 50),
  [fields, categoryKey]);

  useEffect(() => {
    let alive = true;
    catalogNames.forEach(name => {
      setCatalogState(prev => (prev[name] === "ready" ? prev : { ...prev, [name]: "loading" }));
      fetchCatalog(name, lang, country && country.code).then(data => {
        if (!alive) return;
        if (data) {
          setCatalogs(prev => (prev[name] === data ? prev : { ...prev, [name]: data }));
          setCatalogState(prev => ({ ...prev, [name]: "ready" }));
        } else {
          setCatalogState(prev => ({ ...prev, [name]: "error" }));
        }
      });
    });
    return () => { alive = false; };
  }, [catalogNames.join(","), lang, country && country.code, retryNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const brandValue = fieldValue(cf, "brand");
  const modelValue = fieldValue(cf, "model");
  const compatBrandValue = fieldValue(cf, "compatible_brand");
  const isCars = !!(category && category.key === "cars");
  const isCarCatalog = !!(category
    && ["cars", "auctions"].includes(category.key));
  const isPhones = !!(category && category.key === "phones");

  useEffect(() => { // alive/sequence race guard
    let alive = true;
    if (!isCarCatalog || !textOf(brandValue, 128) || isOtherKey(brandValue)) { setCarModels([]); return () => { alive = false; }; }
    setCarModels([]);
    setCascadeState(prev => ({ ...prev, model: "loading" }));
    api.get("/meta/car-models", { params: { brand: textOf(brandValue, 128) } })
      .then((res) => { if (alive) { setCarModels(arrOf(recOf(recOf(res).data).models).map((x) => textOf(x, 128)).filter(Boolean).slice(0, 1000)); setCascadeState(prev => ({ ...prev, model: "ready" })); } })
      .catch(() => { if (alive) { setCarModels([]); setCascadeState(prev => ({ ...prev, model: "error" })); } });
    return () => { alive = false; };
  }, [isCarCatalog, brandValue, retryNonce]);
  useEffect(() => { // compatible_brand -> compatible models
    let alive = true;
    if (!textOf(compatBrandValue, 128) || isOtherKey(compatBrandValue)) { setCompatModels([]); return () => { alive = false; }; }
    setCompatModels([]);
    setCascadeState(prev => ({ ...prev, compatible_model: "loading" }));
    api.get("/meta/car-models", { params: { brand: textOf(compatBrandValue, 128) } })
      .then((res) => { if (alive) { setCompatModels(arrOf(recOf(recOf(res).data).models).map((x) => textOf(x, 128)).filter(Boolean).slice(0, 1000)); setCascadeState(prev => ({ ...prev, compatible_model: "ready" })); } })
      .catch(() => { if (alive) { setCompatModels([]); setCascadeState(prev => ({ ...prev, compatible_model: "error" })); } });
    return () => { alive = false; };
  }, [compatBrandValue, retryNonce]);
  useEffect(() => { // alive/sequence race guard
    let alive = true;
    if (!isCars || !textOf(brandValue, 128) || !textOf(modelValue, 128)
      || isOtherKey(brandValue) || isOtherKey(modelValue)) { setCarTrims([]); return () => { alive = false; }; }
    setCarTrims([]);
    setCascadeState(prev => ({ ...prev, trim: "loading" }));
    api.get("/meta/car-trims", { params: { brand: textOf(brandValue, 128), model: textOf(modelValue, 128) } })
      .then((res) => { if (alive) { setCarTrims(arrOf(recOf(recOf(res).data).trims).map((x) => textOf(x, 128)).filter(Boolean).slice(0, 1000)); setCascadeState(prev => ({ ...prev, trim: "ready" })); } })
      .catch(() => { if (alive) { setCarTrims([]); setCascadeState(prev => ({ ...prev, trim: "error" })); } });
    return () => { alive = false; };
  }, [isCars, brandValue, modelValue, retryNonce]);
  useEffect(() => { // alive/sequence race guard
    let alive = true;
    if (!isPhones || !textOf(brandValue, 128) || isOtherKey(brandValue)) { setPhoneModels([]); return () => { alive = false; }; }
    setPhoneModels([]);
    setCascadeState(prev => ({ ...prev, model: "loading" }));
    api.get("/meta/phone-models", { params: { brand: textOf(brandValue, 128) } })
      .then((res) => { if (alive) { setPhoneModels(arrOf(recOf(recOf(res).data).models).map((x) => textOf(x, 128)).filter(Boolean).slice(0, 1000)); setCascadeState(prev => ({ ...prev, model: "ready" })); } })
      .catch(() => { if (alive) { setPhoneModels([]); setCascadeState(prev => ({ ...prev, model: "error" })); } });
    return () => { alive = false; };
  }, [isPhones, brandValue, retryNonce]);
  useEffect(() => { // alive/sequence race guard
    let alive = true;
    if (!isPhones || !textOf(brandValue, 128) || !textOf(modelValue, 128)
      || isOtherKey(brandValue) || isOtherKey(modelValue)) { setPhonePalette([]); return () => { alive = false; }; }
    setPhonePalette([]);
    setCascadeState(prev => ({ ...prev, color: "loading" }));
    api.get("/meta/phone-variants", { params: { brand: textOf(brandValue, 128), model: textOf(modelValue, 128) } })
      .then((res) => { if (alive) { setPhonePalette(arrOf(recOf(recOf(res).data).color).map((x) => textOf(x, 128)).filter(Boolean).slice(0, 1000)); setCascadeState(prev => ({ ...prev, color: "ready" })); } })
      .catch(() => { if (alive) { setPhonePalette([]); setCascadeState(prev => ({ ...prev, color: "error" })); } });
    return () => { alive = false; };
  }, [isPhones, brandValue, modelValue, retryNonce]);

  // suggest_from honoured generally (closure item 6): prefill + sync
  // while untouched, never overwrite a user edit. service_area defaults
  // to the listing city the same way.
  const suggestStateRef = useRef({});
  useEffect(() => {
    const patch = {};
    const sourceFor = field => {
      switch (field.suggest_from) {
        case "listing_title": return textOf(context.title, 200);
        case "profile:account_type": return textOf(context.sellerType, 64);
        case "intent": return textOf(cf.post_type, 64);
        case "starting_bid": {
          const start = finiteOf(context.startingBid);
          return start > 0 ? String(Math.max(1, Math.round(clampOf(start, 0, 1000000000000) * 0.01))) : "";
        }
        case "subcategory": {
          if (field.key === "appliance_type") {
            if (subcategory === "ac_cooling") return "split_ac";
            const opts = optionsFor(field);
            const title = textOf(context.title, 200);
            const hit = opts.find(o => [o.label, o.label_ar]
              .some(l => l && title.includes(l)));
            return hit ? String(hit.key) : "";
          }
          return subcategory || "";
        }
        default: return "";
      }
    };
    for (const field of fields) {
      if (!field.suggest_from) continue;
      const source = sourceFor(field);
      if (!source) continue;
      const prev = suggestStateRef.current[field.key] || {};
      const current = fieldValue(cf, field.key);
      const untouched = isEmpty(current)
        || String(current) === String(prev.applied ?? "")
        || String(current) === String(prev.source ?? "");
      suggestStateRef.current[field.key] = { source, applied: untouched ? source : prev.applied };
      if (untouched && String(current ?? "") !== String(source)) patch[field.key] = source;
    }
    if (fields.some(f => f.key === "service_area") && textOf(context.city, 128)) {
      const prev = suggestStateRef.current.service_area || {};
      const current = cf.service_area;
      const untouched = isEmpty(current) || String(current) === String(prev.applied ?? "");
      suggestStateRef.current.service_area = {
        source: textOf(context.city, 128), applied: untouched ? textOf(context.city, 128) : prev.applied,
      };
      if (untouched && String(current ?? "") !== String(context.city)) {
        patch.service_area = textOf(context.city, 128);
      }
    }
    if (Object.keys(patch).length) onChange(patch, "typing");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fields.map(f => f.key).join(","), subcategory, context.title,
    context.city, context.sellerType, context.startingBid, cf.post_type]);

  if (!category || (!renderFields.length && !children)) return null;

  // `source` is "picker" only for a completed list selection.
  // Typing (text/number/manual-other/search) never advances: the
  // first keystroke in a brand/model used to open the next picker.
  const setField = (field, next, source = "typing") => {
    const safeField = recOf(field);
    if (!idOf(safeField.key)) return; // missing-id: no action
    const safeNext = Array.isArray(next)
      ? [...new Set(next.filter((x) => typeof x === "string" || typeof x === "number"))].slice(0, 50)
      : (typeof next === "string" ? textOf(next, 2000) : next);
    const patch = { [safeField.key]: safeNext };
    if (!isOtherKey(safeNext)
      && !(Array.isArray(safeNext) && safeNext.some(v => isOtherKey(v)))) {
      patch[`${safeField.key}_other`] = "";
    }
    for (const legacy of arrOf(LEGACY_KEY_FALLBACKS[safeField.key])) patch[legacy] = "";
    // Cascade resets (brand -> model/trim/storage/color, model -> trim/...)
    if (safeField.key === "brand") {
      Object.assign(patch, { model: "", model_other: "", car_model: "", phone_model: "", trim: "", trim_other: "", car_trim: "", storage: "", phone_storage: "" });
      if (isPhones) Object.assign(patch, { color: "", color_other: "", phone_color: "" });
    }
    if (safeField.key === "model") {
      Object.assign(patch, { trim: "", trim_other: "", car_trim: "", storage: "", phone_storage: "" });
      if (isPhones) Object.assign(patch, { color: "", color_other: "", phone_color: "" });
    }
    if (safeField.key === "compatible_brand") {
      Object.assign(patch, { compatible_model: "", compatible_model_other: "" });
    }
    onChange(patch, source);
    if (!shouldAdvanceOnChange(source) || !safeNext
      || isOtherKey(safeNext)) {
      if (safeField.key === autoOpenKey) setAutoOpenKey("");
      return;
    }
    // Advance: brand -> model, model -> trim (cars), compatible
    // brand -> compatible model. The dependent picker opens itself
    // when its options land; picking nothing there just closes it.
    const hasField = (k) => fields.some(f => f.key === k);
    const openNext = (k) => {
      setCascadeState(prev => ({ ...prev, [k]: "loading" }));
      setAutoOpenKey(k);
    };
    if (safeField.key === "brand" && hasField("model")) {
      openNext("model");
    } else if (safeField.key === "model" && isCars && hasField("trim")) {
      openNext("trim");
    } else if (safeField.key === "model" && hasField("year")) {
      setAutoOpenKey("year");
    } else if (safeField.key === "model" && isPhones && hasField("color")) {
      openNext("color");
    } else if (safeField.key === "trim" && hasField("year")) {
      setAutoOpenKey("year");
    } else if (safeField.key === "compatible_brand"
      && hasField("compatible_model")) {
      openNext("compatible_model");
    } else if (safeField.key === "compatible_model"
      && hasField("compatible_year_from")) {
      setAutoOpenKey("compatible_year_from");
    } else if (safeField.key === autoOpenKey) {
      setAutoOpenKey("");
    }
  };

  const optionsFor = (rawField) => {
    const field = recOf(rawField);
    if (isYearField(field)) {
      const dbYears = optionsOf(field.options_detail);
      return dbYears.length ? dbYears : yearOptions(field);
    }
    // Cascading catalogs (cars/phones) served by their dedicated routes.
    if (field.key === "compatible_model" && compatModels.length) {
      return optionsOf(arrOf(compatModels).map(m => ({ key: textOf(m, 128), label: textOf(m, 128) })));
    }
    if (isCarCatalog && field.key === "model" && carModels.length) {
      return optionsOf(arrOf(carModels).map(m => ({ key: textOf(m, 128), label: textOf(m, 128) })));
    }
    if (isCars && field.key === "trim" && carTrims.length) {
      return optionsOf(arrOf(carTrims).map(m => ({ key: textOf(m, 128), label: textOf(m, 128) })));
    }
    if (isPhones && field.key === "model" && phoneModels.length) {
      return optionsOf(arrOf(phoneModels).map(m => ({ key: textOf(m, 128), label: textOf(m, 128) })));
    }
    if (isPhones && field.key === "color" && phonePalette.length) {
      return optionsOf(arrOf(phonePalette).map(m => ({ key: textOf(m, 128), label: textOf(m, 128) })));
    }
    const parent = cascadeParent(field, categoryKey);
    if (parent) {
      const embedded = optionsOf(field.options_detail);
      const pv = textOf(fieldValue(cf, parent.parentKey), 128);
      if (parent.level === "manual") {
        const scoped = embedded.filter(
          o => !o.parent_value || o.parent_value === pv);
        return scoped.length ? scoped : embedded;
      }
      // DB options carry parent_value (brand/model): only this
      // parent's rows may be offered, never every brand's models.
      if (embedded.some(o => o.parent_value)) {
        return embedded.filter(o => o.parent_value === pv);
      }
      return [];
    }
    const catalogName = idOf(catalogNameFor(field, categoryKey));
    const catalog = catalogName ? recOrNull(recOf(catalogs)[catalogName]) : null;
    if (catalog && recOrNull(catalog.groups)) {
      const groups = recOf(catalog.groups);
      const group = arrOf(groups[subcategory]);
      const entries = group.length ? group : Object.values(groups).flatMap((g) => arrOf(g));
      return optionsOf(entries.map(e => ({ key: recOf(e).key, label: recOf(e).label,
        label_ar: recOf(recOf(e).labels).ar })));
    }
    if (catalog && arrOf(catalog.entries).length) {
      return optionsOf(arrOf(catalog.entries).map(e => ({ key: recOf(e).key, label: recOf(e).label,
        label_ar: recOf(recOf(e).labels).ar })));
    }
    return optionsOf(field.options_detail);
  };

  // Load state for one picker: catalog-backed and cascade-backed
  // selects report loading/error so the sheet can say so + retry,
  // instead of rendering as a dead field or free text. The explicit
  // manual row alone does not count as loaded options.
  const pickerStateFor = (field, options) => {
    const parent = cascadeParent(field, categoryKey);
    if (parent && parent.level !== "manual") {
      const st = cascadeState[field.key];
      if (st === "error") return { loadError: t("تعذر تحميل الخيارات") };
      if (st === "loading") return { loading: true };
      if (options.length > 1) return {};
      return {};
    }
    if (options.length > 1) return {};
    const catalogName = idOf(catalogNameFor(field, categoryKey));
    if (catalogName && !parent) {
      const st = catalogState[catalogName];
      if (st === "error") return { loadError: t("تعذر تحميل الخيارات") };
      if (st === "loading" || !st) return { loading: true };
      return { loadError: t("لا توجد خيارات متاحة الآن") };
    }
    return {};
  };
  const pickerLabels = {
    close: t("إغلاق"), search: t("ابحث..."), empty: t("لا توجد نتائج"),
    loading: t("جاري التحميل..."), retry: t("إعادة المحاولة"), done: t("تم"),
  };
  const retryPickers = () => {
    setCatalogState({}); setCascadeState({});
    setRetryNonce(n => n + 1);
  };

  const renderField = (rawField) => {
    const field = recOf(rawField);
    if (!idOf(field.key)) return null;
    const raw = fieldValue(cf, field.key);
    const fieldError = textOf(errors[field.key], 300);
    if (field.key === "salary_min") {
      const period = fields.find(f => f.key === "salary_period");
      const periodOpts = period ? optionsFor(period) : [];
      const periodHit = matchOption(periodOpts, cf.salary_period);
      return (
        <View key="salary-composite" style={s.fullCell} testID="post-salary-composite">
          <Text style={s.label}>{`${t("الراتب")}${currency ? ` (${currency})` : ""}`}</Text>
          <View style={s.row}>
            <TextInput accessibilityLabel={t("الراتب")} value={isEmpty(cf.salary_min) ? "" : String(cf.salary_min)}
              onChangeText={v => onChange({ salary_min: numericTextOf(v) }, "typing")} maxLength={24}
              keyboardType="numeric" placeholder={t("من")} placeholderTextColor={palette.textMuted}
              style={[s.input, { flex: 1 }]} testID="post-field-salary_min" />
            <TextInput accessibilityLabel={t("الراتب")} value={isEmpty(cf.salary_max) ? "" : String(cf.salary_max)}
              onChangeText={v => onChange({ salary_max: numericTextOf(v) }, "typing")} maxLength={24}
              keyboardType="numeric" placeholder={t("إلى")} placeholderTextColor={palette.textMuted}
              style={[s.input, { flex: 1 }]} testID="post-field-salary_max" />
            <View style={{ flex: 1 }}>
              <Select hideLabel label={t("فترة الراتب")} valueLabel={periodHit ? periodHit.label : ""}
                placeholder={t("اختر")} selectedKey={periodHit?.key} options={periodOpts}
                labels={pickerLabels} {...pickerStateFor(period || {}, periodOpts)}
                onRetry={retryPickers} testID="post-field-salary_period"
                onChange={o => { if (recOf(o).key !== undefined) onChange({ salary_period: recOf(o).key }, "picker"); }} />
            </View>
          </View>
          {!!(errors.salary_min || errors.salary_max) &&
            <Text style={s.errorText}>{textOf(errors.salary_min, 300) || textOf(errors.salary_max, 300)}</Text>}
        </View>
      );
    }
    if (field.key === "pricing_type") {
      const opts = optionsFor(field).filter(o => o.key !== "negotiable");
      const hit = matchOption(opts, cf.pricing_type);
      const negotiable = cf.price_mode === "negotiable" || cf.pricing_type === "negotiable";
      return (
        <View key="pricing-composite" style={s.fullCell} testID="post-pricing-composite">
          <Text style={s.label}>{`${textOf(field.label || field.label_ar || field.key, 160)}${field.required ? " *" : ""}${currency ? ` (${currency})` : ""}`}</Text>
          <View style={s.row}>
            <View style={{ flex: 1 }}>
              <Select hideLabel label={textOf(field.label || field.label_ar || field.key, 160)}
                valueLabel={hit ? hit.label : ""} placeholder={t("اختر")}
                selectedKey={hit?.key} options={opts} labels={pickerLabels}
                {...pickerStateFor(field, opts)} onRetry={retryPickers}
                testID="post-field-pricing_type"
                onChange={o => { if (recOf(o).key !== undefined) onChange({ pricing_type: recOf(o).key }, "picker"); }} />
            </View>
            <TextInput accessibilityLabel={t("الأجر")} value={isEmpty(cf.rate) ? "" : String(cf.rate)}
              onChangeText={v => onChange({ rate: numericTextOf(v) }, "typing")} maxLength={24}
              keyboardType="numeric" placeholder={t("الأجر")} placeholderTextColor={palette.textMuted}
              style={[s.input, { flex: 1 }]} testID="post-field-rate" />
          </View>
          <TouchableOpacity accessibilityRole="button"
            onPress={() => onChange({
              price_mode: negotiable ? "fixed" : "negotiable",
              ...(cf.pricing_type === "negotiable" ? { pricing_type: "" } : {}),
            }, "picker")}
            style={[s.chip, negotiable && s.chipActive, { alignSelf: "flex-start" }]}
            testID="post-pricing-negotiable-toggle">
            <Text style={[s.chipText, negotiable && s.chipTextActive]}>{t("قابل للتفاوض")}</Text>
          </TouchableOpacity>
          {!!(errors.pricing_type || errors.rate) &&
            <Text style={s.errorText}>{textOf(errors.pricing_type, 300) || textOf(errors.rate, 300)}</Text>}
        </View>
      );
    }
    const label = `${textOf(field.label || field.label_ar || field.key, 160)}${field.required ? " *" : ""}`;
    const type = field.field_type || field.type;

    if (type === "multi") {
      const baseOptions = optionsFor(field);
      const options = withOtherOption(baseOptions, t("أخرى"),
        allowsOther(field, categoryKey, baseOptions));
      const selected = [...new Set((Array.isArray(raw) ? raw : isEmpty(raw) ? [] : [raw])
        .slice(0, 50)
        .map(v => { const hit = matchOption(options, v); return hit ? hit.key : v; })
        .filter((v) => typeof v === "string" || typeof v === "number"))];
      const showOther = selected.some(v => isOtherKey(v));
      if (options.length > 12) {
        const names = selected.map(v => {
          const hit = options.find(o => String(o.key) === String(v));
          return hit ? hit.label : String(v);
        });
        return (
          <View key={field.key} style={s.fullCell}>
            <Select label={label} multi selectedKeys={selected}
              valueLabel={names.join("، ")} placeholder={t("اختر")}
              options={options} labels={pickerLabels}
              {...pickerStateFor(field, options)} onRetry={retryPickers}
              error={fieldError || undefined} errorVisible={!!fieldError}
              testID={`post-field-${idOf(field.key)}`}
              onChange={o => {
                const k = recOf(o).key;
                if (k === undefined) return;
                const active = selected.some(v => String(v) === String(k));
                setField(field, active
                  ? selected.filter(v => String(v) !== String(k))
                  : [...selected, k], "picker");
              }} />
            {showOther && (
              <TextInput accessibilityLabel={t("حدد...")}
                value={textOf(cf[`${field.key}_other`], 200)}
                onChangeText={v => onChange(
                  { [`${field.key}_other`]: textOf(v, 200) }, "typing")}
                maxLength={200} placeholder={t("حدد...")}
                placeholderTextColor={palette.textMuted}
                style={[s.input, { marginTop: 8 }]}
                testID={`post-field-${idOf(field.key)}-other`} />
            )}
          </View>
        );
      }
      return (
        <View key={field.key} style={s.fullCell}>
          <Text style={s.label}>{label}</Text>
          <View style={s.chips}>
            {options.map(o => {
              const active = selected.some(v => String(v) === String(o.key)
                || (isOtherKey(o.key) && isOtherKey(v)));
              return (
                <TouchableOpacity accessibilityRole="button"
                  key={String(o.key)}
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={textOf(o.label, 160)}
                  style={[s.chip, active && s.chipActive]}
                  onPress={() => setField(field, active
                    ? selected.filter(k => String(k) !== String(o.key)
                      && !(isOtherKey(o.key) && isOtherKey(k)))
                    : [...selected, o.key], "picker")}
                >
                  <Text style={[s.chipText, active && s.chipTextActive]}>{o.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          {showOther && (
            <TextInput accessibilityLabel={t("حدد...")}
              value={textOf(cf[`${field.key}_other`], 200)}
              onChangeText={v => onChange(
                { [`${field.key}_other`]: textOf(v, 200) }, "typing")}
              maxLength={200} placeholder={t("حدد...")}
              placeholderTextColor={palette.textMuted}
              style={[s.input, { marginTop: 8 }]}
              testID={`post-field-${idOf(field.key)}-other`} />
          )}
          {!!fieldError && <Text style={s.errorText}>{fieldError}</Text>}
        </View>
      );
    }

    const baseOptions = optionsFor(field);
    const isPicker = pickerKind(field, categoryKey) === "picker";
    if (isPicker) {
      // A picker stays a picker even while its options load or fail,
      // and a field with no option data yet lists only the explicit
      // manual row: free text is never the default surface.
      const options = withOtherOption(baseOptions, t("أخرى"),
        allowsOther(field, categoryKey, baseOptions));
      const hit = matchOption(options, raw);
      const parent = cascadeParent(field, categoryKey);
      const parentValue = parent ? fieldValue(cf, parent.parentKey) : "";
      const disabled = !!parent && isEmpty(parentValue);
      const otherText = textOf(cf[`${field.key}_other`], 160);
      const valueLabel = isOtherKey(raw)
        ? (otherText || t("أخرى"))
        : hit ? textOf(hit.label, 160)
        : (isEmpty(raw) ? "" : textOf(raw, 160));
      return (
        <View key={field.key} style={s.cell}>
          <Select label={label}
            valueLabel={valueLabel}
            placeholder={t("اختر")}
            selectedKey={isOtherKey(raw) ? "other" : hit?.key}
            options={options}
            disabled={disabled}
            disabledReason={disabled
              ? (parent.parentKey === "model"
                ? t("اختر الموديل أولًا") : t("اختر الماركة أولًا"))
              : undefined}
            labels={pickerLabels} {...pickerStateFor(field, options)}
            onRetry={retryPickers}
            autoOpen={autoOpenKey === field.key && !disabled}
            error={fieldError || undefined} errorVisible={!!fieldError}
            clearLabel={!field.required && !isEmpty(raw) ? t("مسح") : undefined}
            onClear={() => setField(field, "", "picker")}
            testID={`post-field-${idOf(field.key)}`}
            onChange={o => { if (recOf(o).key !== undefined) setField(field, recOf(o).key, "picker"); }}
          />
          {isOtherKey(raw) && (
            <TextInput accessibilityLabel={t("حدد...")}
              value={otherText}
              onChangeText={v => onChange(
                { [`${field.key}_other`]: textOf(v, 200) }, "typing")}
              maxLength={200} placeholder={t("حدد...")}
              placeholderTextColor={palette.textMuted}
              style={[s.input, { marginTop: 8 }]}
              testID={`post-field-${idOf(field.key)}-other`} />
          )}
        </View>
      );
    }

    if (type === "date" || type === "datetime") {
      return (
        <View key={field.key} style={s.cell}>
          <DateFieldCell label={label} value={isEmpty(raw) ? "" : textOf(raw, 40)}
            withTime={type === "datetime"} t={t}
            error={fieldError || undefined}
            testID={`post-field-${idOf(field.key)}`}
            onChange={v => setField(field, v, "picker")} />
        </View>
      );
    }

    const multiline = field.key === "skills";
    const cell = (
      <Cell key={field.key} label={label} full={multiline}>
        <TextInput
          value={isEmpty(raw) ? "" : textOf(raw, 2000)}
          maxLength={multiline ? 1000 : type === "url" ? 2048 : 500}
          accessibilityLabel={label}
          onChangeText={v => setField(field, type === "number" ? numericTextOf(v) : textOf(v, multiline ? 1000 : type === "url" ? 2048 : 500), "typing")}
          keyboardType={type === "number" ? "numeric" : type === "url" ? "url" : "default"}
          placeholder={textOf(field.placeholder, 160)}
          placeholderTextColor={palette.textMuted}
          style={[s.input, multiline && { height: 80, textAlignVertical: "top" }]}
          multiline={multiline}
          testID={`post-field-${idOf(field.key)}`}
        />
        {!!fieldError && <Text style={s.errorText}>{fieldError}</Text>}
      </Cell>
    );
    return cell;
  };

  // Pair fields into strict 2-column rows (full-width fields break the row).
  const toRows = list => {
    const rows = [];
    let pending = null;
    const flush = () => { if (pending) { rows.push({ cells: [pending], full: false }); pending = null; } };
    for (const field of fieldsOf(list)) {
      const el = renderField(field);
      const full = (field.field_type || field.type) === "multi" || field.key === "skills"
        || field.key === "salary_min" || field.key === "pricing_type";
      if (full) { flush(); rows.push({ cells: [el], full: true }); }
      else if (pending) { rows.push({ cells: [pending, el], full: false }); pending = null; }
      else pending = el;
    }
    flush();
    return rows;
  };
  const renderRows = rows => arrOf(rows).map((row, i) => (
    <View key={i} style={s.row}>
      {row.cells}
      {row.cells.length === 1 && !row.full && <View style={s.cell} />}
    </View>
  ));

  const grouped = groupFieldsByProminence(
    renderFields.filter(f => !COMPOSITE_CHILDREN.includes(f.key)));
  let primary = grouped.primary;
  let more = grouped.more;
  if (stepPart === "identity") {
    // The identity step IS the brand/model/year decision: folding
    // compatible_model/year into "more details" broke the sequence.
    const IDENTITY_ORDER = ["brand", "model", "trim", "year",
      "compatible_brand", "compatible_model",
      "compatible_year_from", "compatible_year_to"];
    const rank = (f) => {
      const i = IDENTITY_ORDER.indexOf(f.key);
      return i === -1 ? IDENTITY_ORDER.length : i;
    };
    primary = [...primary, ...more]
      .sort((a, b) => rank(a) - rank(b)
        || clampOf(a.order, -100000, 100000)
          - clampOf(b.order, -100000, 100000));
    more = [];
  }
  const areaField = [...primary, ...more].find(f => f.key === "service_area");
  if (areaField) {
    const needsArea = SERVICE_AREA_SUBCATEGORIES.includes(subcategory);
    primary = primary.filter(f => f.key !== "service_area");
    more = more.filter(f => f.key !== "service_area");
    if (needsArea) primary = [...primary, areaField];
    else more = [areaField, ...more];
  }
  // Editing with stored secondary values: start expanded (web parity);
  // a city-default service_area does not force expansion.
  const showMore = forceMoreOpen || moreOpen
    || more.some(f => textOf(errors[f.key], 300))
    || more.some(f => !isEmpty(fieldValue(cf, f.key))
      && !(f.key === "service_area" && String(fieldValue(cf, f.key)) === String(context.city || "")));

  return (
    <View style={s.box} testID={testID || "taxonomy-fields-box"}>
      {!!title && <Text style={s.title}>{title}</Text>}
      {renderRows(toRows(primary))}
      {more.length > 0 && (
        <>
          <TouchableOpacity accessibilityRole="button"
            style={s.moreBtn}
            testID="taxonomy-more-details"
            accessibilityState={{ expanded: !!showMore }}
            accessibilityLabel={t("مزيد من التفاصيل")}
            onPress={() => { if (!showMore && onMoreToggle) { try { onMoreToggle(); } catch {} } setMoreOpen(v => !v); }}
          >
            <Text style={s.moreTxt}>{`${t("مزيد من التفاصيل")} (${more.length})`}</Text>
            {showMore ? <ChevronUp size={20} color={palette.text} /> : <ChevronDown size={20} color={palette.text} />}
          </TouchableOpacity>
          {showMore && renderRows(toRows(more))}
        </>
      )}
      {children}
    </View>
  );
}

function Cell(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
  const safeProps = recOf(props);
  return (
    <View style={safeProps.full ? s.fullCell : s.cell}>
      <Text style={s.label}>{textOf(safeProps.label, 160)}</Text>
      {safeProps.children}
    </View>
  );
}

/** Date/datetime fields get the native picker, never a
 *  "YYYY-MM-DD" typing test. Stored shape is unchanged. */
function DateFieldCell({ label, value, withTime, onChange, t, error, testID }) {
  const { palette } = useThemeMode();
  const s = makeStyles_s(palette);
  const [open, setOpen] = useState(false);
  const parsed = value ? new Date(String(value).replace(" ", "T")) : null;
  const valid = parsed && !Number.isNaN(parsed.getTime());
  const shown = valid
    ? parsed.toLocaleDateString() + (withTime
        ? ` ${parsed.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "")
    : "";
  const format = (d) => {
    const pad = (n) => String(n).padStart(2, "0");
    const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return withTime ? `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
  };
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <TouchableOpacity accessibilityRole="button" testID={testID}
        accessibilityLabel={`${label}: ${shown || t("اختر التاريخ")}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)} style={s.input}>
        <Text style={shown ? s.txt : s.ph}>{shown || t("اختر التاريخ")}</Text>
      </TouchableOpacity>
      {!!error && <Text style={s.errorText}>{error}</Text>}
      {open ? (
        <DateTimePicker value={valid ? parsed : new Date()}
          mode={withTime ? "datetime" : "date"}
          display={Platform.OS === "ios" ? "spinner" : "default"}
          onChange={(event, date) => {
            if (Platform.OS !== "ios") setOpen(false);
            if (event?.type === "dismissed") { setOpen(false); return; }
            if (date) onChange(format(date));
            if (Platform.OS === "ios" && !withTime) setOpen(false);
          }} />
      ) : null}
      {open && Platform.OS === "ios" ? (
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تم")}
          onPress={() => setOpen(false)} style={[s.moreBtn, { marginTop: 8 }]}>
          <Text style={s.moreTxt}>{t("تم")}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const makeStyles_s = (palette) => StyleSheet.create({
  box: {
    backgroundColor: palette.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: palette.border,
    marginBottom: 14,
  },
  title: { fontSize: 20, fontWeight: "800", color: palette.text, marginBottom: 12 },
  moreBtn: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    backgroundColor: palette.surfaceElevated, borderWidth: 1,
    borderColor: palette.border, borderRadius: 16,
    paddingHorizontal: 14, minHeight: 52, marginBottom: 8,
  },
  moreTxt: { color: palette.text, fontSize: 16, fontWeight: "700" },
  row: { flexDirection: "row", gap: 8, marginBottom: 8 },
  cell: { flex: 1 },
  fullCell: { flex: 1 },
  label: { fontSize: 16, color: palette.text, marginBottom: 6, fontWeight: "700" },
  input: {
    backgroundColor: palette.surfaceElevated,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 52,
    justifyContent: "center",
    color: palette.text,
    fontSize: 16,
  },
  txt: { color: palette.text, fontSize: 16 },
  ph: { color: palette.textMuted, fontSize: 16 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 999,
    paddingHorizontal: 14,
    minHeight: 48,
    justifyContent: "center",
    backgroundColor: palette.surfaceElevated,
  },
  chipActive: { backgroundColor: palette.primary, borderColor: palette.primary },
  chipText: { color: palette.text, fontSize: 16, fontWeight: "700" },
  chipTextActive: { color: palette.onPrimary },
  errorText: { color: palette.danger, fontSize: 16, marginTop: 6 },
});
