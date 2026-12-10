// Taxonomy-driven custom-field renderer for mobile posting (Phase 1, 1F).
//
// Single source of truth: GET /meta/categories (fields + options_detail
// stable keys + localized labels + subcategories/visible_when metadata)
// and GET /meta/catalog/{name} for catalog fields. No hardcoded option
// lists live here; stored custom_fields values are stable keys. Legacy
// Arabic stored values (edit flow) match by label_ar and display selected.
import React, { useEffect, useMemo, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, Modal, FlatList, TextInput } from "react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { colors } from "../theme";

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

export function isFieldVisible(field, category, subcategory, cf) {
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

// First required+visible field with no value (legacy keys count), or null.
export function missingRequiredField(category, subcategory, cf, excludeKeys = []) {
  if (!category) return null;
  for (const field of category.fields || []) {
    if (!field.required || excludeKeys.includes(field.key)) continue;
    if (!isFieldVisible(field, category, subcategory, cf)) continue;
    if (!isEmpty(fieldValue(cf, field.key))) continue;
    if (field.key === "experience" && !isEmpty(cf?.experience_level)) continue;
    return field;
  }
  return null;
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
  children,
}) {
  const { t, lang } = useI18n();
  const { current: country } = useCountry();
  const cf = value || {};
  const [catalogs, setCatalogs] = useState({});
  const [carModels, setCarModels] = useState([]);
  const [carTrims, setCarTrims] = useState([]);
  const [phoneModels, setPhoneModels] = useState([]);
  const [phonePalette, setPhonePalette] = useState([]);

  const fields = useMemo(() => (category?.fields || [])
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
        />
      </Cell>
    );
    return cell;
  };

  // Pair fields into strict 2-column rows (full-width fields break the row).
  const rows = [];
  let pending = null;
  const flush = () => { if (pending) { rows.push({ cells: [pending], full: false }); pending = null; } };
  for (const field of fields) {
    const el = renderField(field);
    const full = (field.field_type || field.type) === "multi" || field.key === "skills";
    if (full) { flush(); rows.push({ cells: [el], full: true }); }
    else if (pending) { rows.push({ cells: [pending, el], full: false }); pending = null; }
    else pending = el;
  }
  flush();

  return (
    <View style={s.box} testID={testID || "taxonomy-fields-box"}>
      {!!title && <Text style={s.title}>{title}</Text>}
      {rows.map((row, i) => (
        <View key={i} style={s.row}>
          {row.cells}
          {row.cells.length === 1 && !row.full && <View style={s.cell} />}
        </View>
      ))}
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
    minHeight: 40,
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
});
