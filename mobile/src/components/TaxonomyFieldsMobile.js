// Taxonomy-driven custom-field renderer for mobile posting (Phase 1, 1F).
//
// Single source of truth: GET /meta/categories (fields + options_detail
// stable keys + localized labels + subcategories/visible_when metadata)
// and GET /meta/catalog/{name} for catalog fields. No hardcoded option
// lists live here; stored custom_fields values are stable keys. Legacy
// Arabic stored values (edit flow) match by label_ar and display selected.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, Modal, FlatList, TextInput } from "react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { colors } from "../theme";
import { ChevronUp, ChevronDown } from "lucide-react-native";
// FlatList perf defaults — defined once at module scope.
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};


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
  if (!isEmpty(cf?.[key])) return cf[key];
  for (const legacy of LEGACY_KEY_FALLBACKS[key] || []) {
    if (!isEmpty(cf?.[legacy])) return cf[legacy];
  }
  return cf?.[key];
}

function matchOption(options, value) {
  if (isEmpty(value)) return null;
  return (options || []).find(o =>
    o.key === value || String(o.key) === String(value) ||
    o.label_ar === value || o.label === value || o.label_en === value) || null;
}

function normalizedValue(field, cf, allFields) {
  const raw = fieldValue(cf, field.key);
  if (isEmpty(raw)) return raw;
  const options = (field.options_detail || []).map(o => ({
    key: o.key, label: o.label, label_ar: o.label_ar, label_en: o.label_en,
  }));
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
  if (!field?.variants?.length) return field;
  if (subcategory) {
    const match = field.variants.find(
      v => !v.subcategories?.length || v.subcategories.includes(subcategory));
    if (match) return match;
  }
  return field;
}

export function isFieldVisible(rawField, category, subcategory, cf) {
  const field = resolveFieldVariant(rawField, subcategory);
  const subs = field.subcategories || [];
  const knownSubs = (category?.subcategories || []).map(s => s.key);
  // Legacy/empty subcategory (edit of pre-taxonomy listing): show the
  // union so stored values stay visible and editable.
  if (subs.length && subcategory && knownSubs.includes(subcategory) && !subs.includes(subcategory)) {
    return false;
  }
  const vw = field.visible_when;
  if (!vw) return true;
  if (vw.subcategory_in && subcategory && knownSubs.includes(subcategory)) {
    return vw.subcategory_in.includes(subcategory);
  }
  if (vw.subcategory_not_in && subcategory && knownSubs.includes(subcategory)) {
    return !vw.subcategory_not_in.includes(subcategory);
  }
  if (vw.field) {
    const controlling = (category?.fields || []).find(f => f.key === vw.field) || { key: vw.field };
    const value = normalizedValue(controlling, cf, category?.fields);
    const wanted = vw.in || [];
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
  return HIDDEN_DERIVE_SOURCES.includes(field.derive_from);
}

export function groupFieldsByProminence(fields) {
  const primary = [];
  const more = [];
  for (const f of fields) {
    if (isDerivedHidden(f)) continue;
    // Required + suggest_from (seller_type) prefilled, correctable in
    // more-details (design §8.3); errors force-open more-details.
    if (f.prominence === "primary" || !f.prominence
      || (f.required && !f.suggest_from)) primary.push(f);
    else more.push(f);
  }
  const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);
  primary.sort(byOrder);
  more.sort(byOrder);
  return { primary, more };
}

// First required+visible field with no value (legacy keys count), or null.
export function missingRequiredField(category, subcategory, cf, excludeKeys = []) {
  if (!category) return null;
  for (const rawField of category.fields || []) {
    const field = resolveFieldVariant(rawField, subcategory);
    if (!field.required || excludeKeys.includes(field.key)) continue;
    if (isDerivedHidden(field)) continue;
    if (!isFieldVisible(field, category, subcategory, cf)) continue;
    if (!isEmpty(fieldValue(cf, field.key))) continue;
    if (field.key === "experience" && !isEmpty(cf?.experience_level)) continue;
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
  if (!category) return [];
  return (category.fields || [])
    .map(field => resolveFieldVariant(field, subcategory))
    .filter(field =>
    field.required && !excludeKeys.includes(field.key) && !isDerivedHidden(field)
    && isFieldVisible(field, category, subcategory, cf)
    && isEmpty(fieldValue(cf, field.key))
    && !(field.key === "experience" && !isEmpty(cf?.experience_level)));
}

const catalogCache = new Map();
function fetchCatalog(name, lang, countryCode) {
  // Dialect labels are country-scoped: cache keys on country too.
  const cacheKey = `${name}:${lang}:${countryCode || ""}`;
  if (!catalogCache.has(cacheKey)) {
    catalogCache.set(cacheKey, api.get(`/meta/catalog/${name}`, { params: { lang } })
      .then(({ data }) => data)
      .catch(() => null));
  }
  return catalogCache.get(cacheKey);
}

export default function TaxonomyFieldsMobile({
  category,
  subcategory,
  value,
  onChange,
  title,
  testID,
  excludeKeys = [],
  forceMoreOpen = false,
  children,
  errors = {},
  context = {},
  onMoreToggle = null,
  currency = "",
}) {
  const { t, lang } = useI18n();
  const { current: country } = useCountry();
  const cf = value || {};
  const [catalogs, setCatalogs] = useState({});
  const [carModels, setCarModels] = useState([]);
  const [carTrims, setCarTrims] = useState([]);
  const [phoneModels, setPhoneModels] = useState([]);
  const [phonePalette, setPhonePalette] = useState([]);
  const [moreOpen, setMoreOpen] = useState(false);

  const fields = useMemo(() => (category?.fields || [])
    .map(f => resolveFieldVariant(f, subcategory))
    .filter(f => !excludeKeys.includes(f.key))
    .filter(f => isFieldVisible(f, category, subcategory, cf)),
  // cf intentionally excluded: visibility re-evaluates on every render via
  // the filter above only when category/subcategory change; visible_when
  // fields are few and their controlling values live in cf.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [category, subcategory, JSON.stringify(cf)]);

  const catalogNames = useMemo(() => [...new Set(fields
    .map(f => f.catalog)
    .filter(name => name && name !== "cars" && name !== "phones"))],
  [fields]);

  useEffect(() => {
    let alive = true;
    catalogNames.forEach(name => {
      fetchCatalog(name, lang, country?.code).then(data => {
        if (alive && data) setCatalogs(prev => (prev[name] === data ? prev : { ...prev, [name]: data }));
      });
    });
    return () => { alive = false; };
  }, [catalogNames.join(","), lang, country?.code]); // eslint-disable-line react-hooks/exhaustive-deps

  const brandValue = fieldValue(cf, "brand");
  const modelValue = fieldValue(cf, "model");
  const isCars = category?.key === "cars";
  const isPhones = category?.key === "phones";

  useEffect(() => {
    if (!isCars || !brandValue) { setCarModels([]); return; }
    api.get("/meta/car-models", { params: { brand: brandValue } })
      .then(({ data }) => setCarModels(data.models || []))
      .catch(() => setCarModels([]));
  }, [isCars, brandValue]);
  useEffect(() => {
    if (!isCars || !brandValue || !modelValue) { setCarTrims([]); return; }
    api.get("/meta/car-trims", { params: { brand: brandValue, model: modelValue } })
      .then(({ data }) => setCarTrims(data.trims || []))
      .catch(() => setCarTrims([]));
  }, [isCars, brandValue, modelValue]);
  useEffect(() => {
    if (!isPhones || !brandValue) { setPhoneModels([]); return; }
    api.get("/meta/phone-models", { params: { brand: brandValue } })
      .then(({ data }) => setPhoneModels(data.models || []))
      .catch(() => setPhoneModels([]));
  }, [isPhones, brandValue]);
  useEffect(() => {
    if (!isPhones || !brandValue || !modelValue) { setPhonePalette([]); return; }
    api.get("/meta/phone-variants", { params: { brand: brandValue, model: modelValue } })
      .then(({ data }) => setPhonePalette(data.color || []))
      .catch(() => setPhonePalette([]));
  }, [isPhones, brandValue, modelValue]);

  // suggest_from honoured generally (closure item 6): prefill + sync
  // while untouched, never overwrite a user edit. service_area defaults
  // to the listing city the same way.
  const suggestStateRef = useRef({});
  useEffect(() => {
    const patch = {};
    const sourceFor = field => {
      switch (field.suggest_from) {
        case "listing_title": return context.title || "";
        case "profile:account_type": return context.sellerType || "";
        case "intent": return cf.post_type || "";
        case "starting_bid": {
          const start = parseFloat(context.startingBid);
          return start > 0 ? String(Math.max(1, Math.round(start * 0.01))) : "";
        }
        case "subcategory": {
          if (field.key === "appliance_type") {
            if (subcategory === "ac_cooling") return "split_ac";
            const opts = optionsFor(field);
            const title = String(context.title || "");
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
    if (fields.some(f => f.key === "service_area") && context.city) {
      const prev = suggestStateRef.current.service_area || {};
      const current = cf.service_area;
      const untouched = isEmpty(current) || String(current) === String(prev.applied ?? "");
      suggestStateRef.current.service_area = {
        source: context.city, applied: untouched ? context.city : prev.applied,
      };
      if (untouched && String(current ?? "") !== String(context.city)) {
        patch.service_area = context.city;
      }
    }
    if (Object.keys(patch).length) onChange(patch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fields.map(f => f.key).join(","), subcategory, context.title,
    context.city, context.sellerType, context.startingBid, cf.post_type]);

  if (!category || (!fields.length && !children)) return null;

  const setField = (field, next) => {
    const patch = { [field.key]: next };
    for (const legacy of LEGACY_KEY_FALLBACKS[field.key] || []) patch[legacy] = "";
    // Cascade resets (brand -> model/trim/storage/color, model -> trim/...)
    if (field.key === "brand" && (isCars || isPhones)) {
      Object.assign(patch, { model: "", car_model: "", phone_model: "", trim: "", car_trim: "", storage: "", phone_storage: "", color: "", phone_color: "" });
    }
    if (field.key === "model" && (isCars || isPhones)) {
      Object.assign(patch, { trim: "", car_trim: "", storage: "", phone_storage: "", color: "", phone_color: "" });
    }
    onChange(patch);
  };

  const optionsFor = field => {
    // Cascading catalogs (cars/phones) served by their dedicated routes.
    if (isCars && field.key === "model" && carModels.length) {
      return carModels.map(m => ({ key: m, label: m }));
    }
    if (isCars && field.key === "trim" && carTrims.length) {
      return carTrims.map(m => ({ key: m, label: m }));
    }
    if (isPhones && field.key === "model" && phoneModels.length) {
      return phoneModels.map(m => ({ key: m, label: m }));
    }
    if (isPhones && field.key === "color" && phonePalette.length) {
      return phonePalette.map(m => ({ key: m, label: m }));
    }
    if (field.key === "year" && (isCars || category.key === "equipment")) {
      const now = new Date().getFullYear();
      return Array.from({ length: 41 }, (_, i) => ({ key: now - i, label: String(now - i) }));
    }
    const catalog = field.catalog ? catalogs[field.catalog] : null;
    if (catalog?.groups) {
      const group = catalog.groups[subcategory];
      const entries = group || Object.values(catalog.groups).flat()
        .filter((e, i, arr) => arr.findIndex(x => x.key === e.key) === i);
      return entries.map(e => ({ key: e.key, label: e.label, label_ar: e.labels?.ar }));
    }
    if (catalog?.entries?.length) {
      return catalog.entries.map(e => ({ key: e.key, label: e.label, label_ar: e.labels?.ar }));
    }
    return (field.options_detail || []).map(o => ({
      key: o.key, label: o.label || o.label_ar, label_ar: o.label_ar, label_en: o.label_en,
    }));
  };

  const renderField = field => {
    const raw = fieldValue(cf, field.key);
    const fieldError = errors[field.key];
    if (field.key === "salary_min") {
      const period = fields.find(f => f.key === "salary_period");
      const periodOpts = period ? optionsFor(period) : [];
      const periodHit = matchOption(periodOpts, cf.salary_period);
      return (
        <View key="salary-composite" style={s.fullCell} testID="post-salary-composite">
          <Text style={s.label}>{`${t("الراتب")}${currency ? ` (${currency})` : ""}`}</Text>
          <View style={s.row}>
            <TextInput value={isEmpty(cf.salary_min) ? "" : String(cf.salary_min)}
              onChangeText={v => onChange({ salary_min: v.replace(/[^0-9.]/g, "") })}
              keyboardType="numeric" placeholder={t("من")} placeholderTextColor={colors.textMuted}
              style={[s.input, { flex: 1 }]} testID="post-field-salary_min" />
            <TextInput value={isEmpty(cf.salary_max) ? "" : String(cf.salary_max)}
              onChangeText={v => onChange({ salary_max: v.replace(/[^0-9.]/g, "") })}
              keyboardType="numeric" placeholder={t("إلى")} placeholderTextColor={colors.textMuted}
              style={[s.input, { flex: 1 }]} testID="post-field-salary_max" />
            <View style={{ flex: 1 }}>
              <PickerCell value={periodHit ? periodHit.label : ""}
                selectedKey={periodHit?.key} options={periodOpts}
                onChange={o => onChange({ salary_period: o.key })} />
            </View>
          </View>
          {!!(errors.salary_min || errors.salary_max) &&
            <Text style={s.errorText}>{errors.salary_min || errors.salary_max}</Text>}
        </View>
      );
    }
    if (field.key === "pricing_type") {
      const opts = optionsFor(field).filter(o => o.key !== "negotiable");
      const hit = matchOption(opts, cf.pricing_type);
      const negotiable = cf.price_mode === "negotiable" || cf.pricing_type === "negotiable";
      return (
        <View key="pricing-composite" style={s.fullCell} testID="post-pricing-composite">
          <Text style={s.label}>{`${field.label || field.label_ar || field.key}${field.required ? " *" : ""}${currency ? ` (${currency})` : ""}`}</Text>
          <View style={s.row}>
            <View style={{ flex: 1 }}>
              <PickerCell value={hit ? hit.label : ""} selectedKey={hit?.key}
                options={opts} onChange={o => onChange({ pricing_type: o.key })} />
            </View>
            <TextInput value={isEmpty(cf.rate) ? "" : String(cf.rate)}
              onChangeText={v => onChange({ rate: v.replace(/[^0-9.]/g, "") })}
              keyboardType="numeric" placeholder={t("الأجر")} placeholderTextColor={colors.textMuted}
              style={[s.input, { flex: 1 }]} testID="post-field-rate" />
          </View>
          <TouchableOpacity
            onPress={() => onChange({
              price_mode: negotiable ? "fixed" : "negotiable",
              ...(cf.pricing_type === "negotiable" ? { pricing_type: "" } : {}),
            })}
            style={[s.chip, negotiable && s.chipActive, { alignSelf: "flex-start" }]}
            testID="post-pricing-negotiable-toggle">
            <Text style={[s.chipText, negotiable && s.chipTextActive]}>{t("قابل للتفاوض")}</Text>
          </TouchableOpacity>
          {!!(errors.pricing_type || errors.rate) &&
            <Text style={s.errorText}>{errors.pricing_type || errors.rate}</Text>}
        </View>
      );
    }
    const label = `${field.label || field.label_ar || field.key}${field.required ? " *" : ""}`;
    const type = field.field_type || field.type;

    if (type === "multi") {
      const options = optionsFor(field);
      const selected = (Array.isArray(raw) ? raw : isEmpty(raw) ? [] : [raw])
        .map(v => matchOption(options, v)?.key ?? v);
      return (
        <View key={field.key} style={s.fullCell}>
          <Text style={s.label}>{label}</Text>
          <View style={s.chips}>
            {options.map(o => {
              const active = selected.includes(o.key);
              return (
                <TouchableOpacity
                  key={String(o.key)}
                  style={[s.chip, active && s.chipActive]}
                  onPress={() => setField(field, active
                    ? selected.filter(k => k !== o.key)
                    : [...selected, o.key])}
                >
                  <Text style={[s.chipText, active && s.chipTextActive]}>{o.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          {!!fieldError && <Text style={s.errorText}>{fieldError}</Text>}
        </View>
      );
    }

    const options = optionsFor(field);
    const isPicker = type === "select" || type === "boolean" || type === "catalog" ||
      (options.length > 0 && (field.key === "year" || field.key === "color" || field.key === "model" || field.key === "trim"));
    if (isPicker && options.length) {
      const hit = matchOption(options, raw);
      const disabled = (field.key === "model" && (isCars || isPhones) && !brandValue) ||
        (field.key === "trim" && isCars && !modelValue) ||
        (field.key === "color" && isPhones && !modelValue);
      return (
        <Cell key={field.key} label={label}>
          <PickerCell
            value={hit ? hit.label : (isEmpty(raw) ? "" : String(raw))}
            selectedKey={hit?.key}
            options={options}
            disabled={disabled}
            onChange={o => setField(field, o.key)}
          />
          {!!fieldError && <Text style={s.errorText}>{fieldError}</Text>}
        </Cell>
      );
    }

    const multiline = field.key === "skills";
    const cell = (
      <Cell key={field.key} label={label} full={multiline}>
        <TextInput
          value={isEmpty(raw) ? "" : String(raw)}
          onChangeText={v => setField(field, type === "number" ? v.replace(/[^0-9.]/g, "") : v)}
          keyboardType={type === "number" ? "numeric" : type === "url" ? "url" : "default"}
          placeholder={type === "date" ? "YYYY-MM-DD" : type === "datetime" ? "YYYY-MM-DD HH:mm" : (field.placeholder || "")}
          placeholderTextColor={colors.textMuted}
          style={[s.input, multiline && { height: 80, textAlignVertical: "top" }]}
          multiline={multiline}
          testID={`post-field-${field.key}`}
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
    for (const field of list) {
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
  const renderRows = rows => rows.map((row, i) => (
    <View key={i} style={s.row}>
      {row.cells}
      {row.cells.length === 1 && !row.full && <View style={s.cell} />}
    </View>
  ));

  const grouped = groupFieldsByProminence(
    fields.filter(f => !COMPOSITE_CHILDREN.includes(f.key)));
  let primary = grouped.primary;
  let more = grouped.more;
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
    || more.some(f => errors[f.key])
    || more.some(f => !isEmpty(fieldValue(cf, f.key))
      && !(f.key === "service_area" && String(fieldValue(cf, f.key)) === String(context.city || "")));

  return (
    <View style={s.box} testID={testID || "taxonomy-fields-box"}>
      {!!title && <Text style={s.title}>{title}</Text>}
      {renderRows(toRows(primary))}
      {more.length > 0 && (
        <>
          <TouchableOpacity
            style={s.moreBtn}
            testID="taxonomy-more-details"
            onPress={() => { if (!showMore && onMoreToggle) onMoreToggle(); setMoreOpen(v => !v); }}
          >
            <Text style={s.moreTxt}>{`${t("مزيد من التفاصيل")} (${more.length})`}</Text>
            {showMore ? <ChevronUp size={16} color={colors.text} /> : <ChevronDown size={16} color={colors.text} />}
          </TouchableOpacity>
          {showMore && renderRows(toRows(more))}
        </>
      )}
      {children}
    </View>
  );
}

function Cell({ label, full, children }) {
  return (
    <View style={full ? s.fullCell : s.cell}>
      <Text style={s.label}>{label}</Text>
      {children}
    </View>
  );
}

function PickerCell({ value, selectedKey, options, onChange, disabled }) {
  const [open, setOpen] = useState(false);
  const valid = !disabled && (options || []).length > 0;
  return (
    <>
      <TouchableOpacity disabled={!valid} onPress={() => setOpen(true)} style={[s.input, !valid && { opacity: 0.5 }]}>
        <Text style={value ? s.txt : s.ph}>{value || "—"}</Text>
      </TouchableOpacity>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <TouchableOpacity activeOpacity={1} onPress={() => setOpen(false)} style={s.backdrop}>
          <View style={s.sheet}>
            <FlatList
              data={options || []}
              keyExtractor={(o, i) => `${o.key}-${i}`}
              renderItem={({ item }) => (
                <TouchableOpacity
                  onPress={() => { onChange(item); setOpen(false); }}
                  style={s.item}
                >
                  <Text style={[s.itemTxt, item.key === selectedKey && { color: colors.primary, fontWeight: "800" }]}>
                    {item.label}
                  </Text>
                </TouchableOpacity>
              )}
              {...FLAT_PERF}
            />
          </View>
        </TouchableOpacity>
      </Modal>
    </>
  );
}

const s = StyleSheet.create({
  box: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 14,
  },
  title: { fontSize: 12.5, fontWeight: "900", color: colors.text, marginBottom: 10 },
  moreBtn: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    backgroundColor: colors.surfaceElevated, borderWidth: 1,
    borderColor: colors.border, borderRadius: 16,
    paddingHorizontal: 12, paddingVertical: 10, marginBottom: 8,
  },
  moreTxt: { color: colors.text, fontSize: 12, fontWeight: "800" },
  row: { flexDirection: "row", gap: 8, marginBottom: 8 },
  cell: { flex: 1 },
  fullCell: { flex: 1 },
  label: { fontSize: 10, color: colors.textMuted, marginBottom: 4, fontWeight: "700" },
  input: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 10,
    minHeight: 44,
    justifyContent: "center",
    color: colors.text,
    fontSize: 13,
  },
  txt: { color: colors.text, fontSize: 13 },
  ph: { color: colors.textMuted, fontSize: 13 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: colors.surfaceElevated,
  },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.text, fontSize: 11.5, fontWeight: "700" },
  chipTextActive: { color: "#fff" },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "center",
    alignItems: "stretch",
    paddingHorizontal: 20,
  },
  sheet: {
    backgroundColor: colors.surface,
    borderRadius: 18,
    maxHeight: "70%",
    paddingVertical: 8,
  },
  item: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  itemTxt: { color: colors.text, fontSize: 14 },
  errorText: { color: colors.danger || "#DC2626", fontSize: 11, marginTop: 4 },
});
