// Generated search filters for mobile (Phase 1 slice 1G).
//
// One control per `filterable` taxonomy field of the selected category,
// from the same /meta/categories definition the posting form uses
// (filters = fields). Values are stable keys sent as cf[field]=value /
// cf[field][min|max]=n; the backend whitelist-validates them and
// dual-reads legacy Arabic stored values. Labels arrive localized +
// dialect-scoped from the server payload.
import React, { useEffect, useMemo, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, Modal, FlatList, TextInput } from "react-native";
import { X } from "lucide-react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { colors } from "../theme";

// FlatList perf defaults — defined once at module scope.
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};
import { isFieldVisible } from "./TaxonomyFieldsMobile";

export function cfParams(value) {
  const params = {};
  Object.entries(value || {}).forEach(([key, v]) => {
    if (v === undefined || v === null || v === "") return;
    if (Array.isArray(v)) {
      if (v.length) params[`cf[${key}]`] = v.join(",");
    } else if (typeof v === "object") {
      if (v.min) params[`cf[${key}][min]`] = v.min;
      if (v.max) params[`cf[${key}][max]`] = v.max;
    } else {
      params[`cf[${key}]`] = v;
    }
  });
  return params;
}

export function activeFilterCount(value) {
  return Object.values(value || {}).filter(v =>
    Array.isArray(v) ? v.length
      : v && typeof v === "object" ? (v.min || v.max)
      : v !== undefined && v !== null && v !== "").length;
}

const catalogCache = new Map();
function fetchCatalog(name, lang, countryCode) {
  const cacheKey = `${name}:${lang}:${countryCode || ""}`;
  if (!catalogCache.has(cacheKey)) {
    catalogCache.set(cacheKey, api.get(`/meta/catalog/${name}`, { params: { lang } })
      .then(({ data }) => data)
      .catch(() => null));
  }
  return catalogCache.get(cacheKey);
}

export default function TaxonomyFiltersMobile({ category, subcategory, value, onChange, excludeKeys = [] }) {
  const { t, lang } = useI18n();
  const { current: country } = useCountry();
  const values = value || {};
  const [catalogs, setCatalogs] = useState({});
  const [models, setModels] = useState([]);
  const [picker, setPicker] = useState(null); // {field, options}
  const [pickerQuery, setPickerQuery] = useState("");

  const fields = useMemo(() => (category?.fields || [])
    .filter(f => f.filterable && !excludeKeys.includes(f.key))
    .filter(f => isFieldVisible(f, category, subcategory, values)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [category, subcategory, JSON.stringify(values)]);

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

  const cascadeCatalog = category?.key === "cars" ? "cars"
    : category?.key === "phones" ? "phones" : null;
  const brandValue = values.brand || "";
  useEffect(() => {
    if (!cascadeCatalog || !brandValue) { setModels([]); return; }
    api.get(`/meta/catalog/${cascadeCatalog}`, { params: { lang, brand: brandValue } })
      .then(({ data }) => setModels(data?.entries || []))
      .catch(() => setModels([]));
  }, [cascadeCatalog, brandValue, lang]);

  if (!category || !fields.length) return null;

  const setField = (field, next) => {
    const patch = { ...values };
    if (next === undefined || next === "" || (Array.isArray(next) && !next.length)
      || (next && typeof next === "object" && !Array.isArray(next) && !next.min && !next.max)) {
      delete patch[field.key];
    } else {
      patch[field.key] = next;
    }
    if (field.key === "brand" && cascadeCatalog) delete patch.model;
    onChange(patch);
  };

  const optionsFor = field => {
    if (field.key === "model" && cascadeCatalog) return models;
    const catalog = field.catalog ? catalogs[field.catalog] : null;
    if (catalog?.groups) {
      return catalog.groups[subcategory]
        || Object.values(catalog.groups).flat()
          .filter((e, i, arr) => arr.findIndex(x => x.key === e.key) === i);
    }
    if (catalog?.entries?.length) return catalog.entries;
    return field.options_detail || [];
  };

  const chipLabel = field => {
    const v = values[field.key];
    const label = field.label || field.label_ar || field.key;
    const detail = optionsFor(field);
    const nameOf = key => detail.find(d => String(d.key) === String(key))?.label || key;
    if (Array.isArray(v)) return `${label}: ${v.map(nameOf).join(lang === "ar" ? "، " : ", ")}`; // i18n-data: list separator
    if (v && typeof v === "object") return `${label}: ${v.min || "…"} - ${v.max || "…"}`;
    return `${label}: ${nameOf(v)}`;
  };
  const active = fields.filter(f => activeFilterCount({ [f.key]: values[f.key] }));

  const renderField = field => {
    const ftype = field.field_type || field.type;
    const label = field.label || field.label_ar || field.key;
    const v = values[field.key];
    if (ftype === "multi") {
      const selected = Array.isArray(v) ? v : (v ? [v] : []);
      return (
        <View key={field.key} style={s.cellFull} testID={`filter-${field.key}`}>
          <Text style={s.label}>{label}</Text>
          <View style={s.tagsRow}>
            {(field.options_detail || []).map(d => {
              const isActive = selected.some(x => String(x) === String(d.key));
              return (
                <TouchableOpacity
                  key={String(d.key)}
                  testID={`filter-${field.key}-option-${d.key}`}
                  onPress={() => setField(field, isActive
                    ? selected.filter(x => String(x) !== String(d.key))
                    : [...selected, d.key])}
                  style={[s.tag, isActive && s.tagActive]}
                >
                  <Text style={[s.tagText, isActive && s.tagTextActive]}>{d.label || d.label_ar || d.key}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      );
    }
    if (ftype === "number" || ftype === "date") {
      const range = v && typeof v === "object" && !Array.isArray(v) ? v : {};
      return (
        <View key={field.key} style={s.cell} testID={`filter-${field.key}`}>
          <Text style={s.label}>{label}</Text>
          <View style={s.rangeRow}>
            <TextInput
              value={range.min || ""}
              onChangeText={text => setField(field, { ...range, min: text })}
              placeholder={ftype === "date" ? "YYYY-MM-DD" : t("من")}
              placeholderTextColor={colors.textMuted}
              keyboardType={ftype === "number" ? "numeric" : "default"}
              style={s.input}
              testID={`filter-${field.key}-min`}
            />
            <Text style={s.dash}>—</Text>
            <TextInput
              value={range.max || ""}
              onChangeText={text => setField(field, { ...range, max: text })}
              placeholder={ftype === "date" ? "YYYY-MM-DD" : t("إلى")}
              placeholderTextColor={colors.textMuted}
              keyboardType={ftype === "number" ? "numeric" : "default"}
              style={s.input}
              testID={`filter-${field.key}-max`}
            />
          </View>
        </View>
      );
    }
    if (ftype === "text") {
      return (
        <View key={field.key} style={s.cell} testID={`filter-${field.key}`}>
          <Text style={s.label}>{label}</Text>
          <TextInput
            value={v || ""}
            onChangeText={text => setField(field, text)}
            placeholderTextColor={colors.textMuted}
            style={s.input}
            testID={`filter-${field.key}-input`}
          />
        </View>
      );
    }
    const detail = optionsFor(field);
    const current = Array.isArray(v) ? (v[0] || "") : (v ?? "");
    const selectedLabel = detail.find(d => String(d.key) === String(current))?.label;
    const disabled = field.key === "model" && cascadeCatalog && !brandValue;
    return (
      <View key={field.key} style={[s.cell, disabled && { opacity: 0.6 }]} testID={`filter-${field.key}`}>
        <Text style={s.label}>{label}</Text>
        <TouchableOpacity
          testID={`filter-${field.key}-picker`}
          disabled={disabled || !detail.length}
          onPress={() => { setPickerQuery(""); setPicker({ field, options: detail }); }}
          style={s.pickerBtn}
        >
          <Text style={s.pickerText} numberOfLines={1}>{selectedLabel || t("الكل")}</Text>
        </TouchableOpacity>
      </View>
    );
  };

  const pickerOptions = picker
    ? picker.options.filter(o => !pickerQuery
        || String(o.label || o.key).toLowerCase().includes(pickerQuery.toLowerCase()))
    : [];

  return (
    <View testID={`taxonomy-filters-${category.key}`}>
      {active.length > 0 && (
        <View style={s.tagsRow}>
          {active.map(f => (
            <TouchableOpacity key={f.key} onPress={() => setField(f, undefined)}
              style={[s.tag, s.tagActive, { flexDirection: "row", alignItems: "center", gap: 4 }]} testID={`filter-chip-${f.key}`}>
              <Text style={[s.tagText, s.tagTextActive]}>{chipLabel(f)}</Text><X size={12} color="#fff" />
            </TouchableOpacity>
          ))}
          <TouchableOpacity onPress={() => onChange({})} style={s.tag} testID="filter-clear-all">
            <Text style={[s.tagText, { color: colors.danger || "#EF4444" }]}>{t("مسح الكل")}</Text>
          </TouchableOpacity>
        </View>
      )}
      <View style={s.grid}>{fields.map(renderField)}</View>

      <Modal visible={!!picker} animationType="slide" transparent
        onRequestClose={() => setPicker(null)}>
        <View style={s.modalBg}>
          <View style={s.modalSheet}>
            <View style={s.modalHead}>
              <Text style={s.modalTitle}>
                {picker?.field.label || picker?.field.label_ar || picker?.field.key}
              </Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={() => setPicker(null)} style={s.modalCloseX} testID="filter-picker-close">
                <X size={18} color={colors.text} />
              </TouchableOpacity>
            </View>
            {(picker?.options.length || 0) > 12 && (
              <TextInput
                value={pickerQuery}
                onChangeText={setPickerQuery}
                placeholder={t("ابحث...")}
                placeholderTextColor={colors.textMuted}
                style={[s.input, { margin: 14, marginBottom: 4 }]}
                testID="filter-picker-search"
              />
            )}
            <FlatList
              data={[{ key: "", label: t("الكل") }, ...pickerOptions]}
              keyExtractor={(item, i) => `${item.key}-${i}`}
              renderItem={({ item }) => (
                <TouchableOpacity
                  testID={`filter-picker-option-${item.key || "all"}`}
                  style={s.pickerRow}
                  onPress={() => { setField(picker.field, item.key); setPicker(null); }}
                >
                  <Text style={s.pickerRowText}>{item.label || item.label_ar || item.key}</Text>
                </TouchableOpacity>
              )}
              {...FLAT_PERF}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  cell: { width: "48.5%" },
  cellFull: { width: "100%" },
  label: { fontSize: 11, fontWeight: "800", color: colors.textMuted, marginBottom: 4 },
  input: {
    flex: 1, backgroundColor: colors.surfaceCard, borderRadius: 14,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, color: colors.text,
  },
  rangeRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  dash: { color: colors.textMuted, fontSize: 14 },
  pickerBtn: {
    backgroundColor: colors.surfaceCard, borderRadius: 14,
    paddingHorizontal: 12, paddingVertical: 11,
  },
  pickerText: { fontSize: 13, fontWeight: "700", color: colors.text },
  tagsRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 },
  tag: {
    backgroundColor: colors.surfaceCard, paddingHorizontal: 12,
    paddingVertical: 7, borderRadius: 999,
  },
  tagActive: { backgroundColor: colors.primary },
  tagText: { fontSize: 12, fontWeight: "700", color: colors.text },
  tagTextActive: { color: "#fff" },
  modalBg: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "flex-end" },
  modalSheet: {
    backgroundColor: colors.surface, borderTopLeftRadius: 28,
    borderTopRightRadius: 28, maxHeight: "80%", paddingBottom: 20,
  },
  modalHead: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    padding: 16, borderBottomWidth: 1, borderColor: colors.border,
  },
  modalTitle: { fontSize: 16, fontWeight: "900", color: colors.text },
  modalCloseX: {
    width: 44, height: 44, borderRadius: 999,
    backgroundColor: colors.surfaceElevated, alignItems: "center", justifyContent: "center",
  },
  pickerRow: {
    paddingHorizontal: 18, paddingVertical: 13,
    borderBottomWidth: 1, borderColor: colors.border,
  },
  pickerRowText: { fontSize: 14, fontWeight: "600", color: colors.text },
});
