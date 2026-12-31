// Generated search filters for mobile (Phase 1 slice 1G).
//
// One control per `filterable` taxonomy field of the selected category,
// from the same /meta/categories definition the posting form uses
// (filters = fields). Values are stable keys sent as cf[field]=value /
// cf[field][min|max]=n; the backend whitelist-validates them and
// dual-reads legacy Arabic stored values. Labels arrive localized +
// dialect-scoped from the server payload.
import React, { useEffect, useMemo, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, Pressable, Modal, FlatList, TextInput, ActivityIndicator } from "react-native";
import { X, ChevronDown, Check } from "lucide-react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { colors, font } from "../theme";
import { useThemeMode } from "../ThemeContext";
import { useSafeAreaInsets } from "react-native-safe-area-context";

// FlatList perf defaults — defined once at module scope.
const FLAT_PERF = Object.freeze({
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
});
import { isFieldVisible } from "./TaxonomyFieldsMobile";

// Throwing getters / null or throwing contexts / malformed taxonomy
// payloads must never crash the filters: reads degrade, callbacks and
// catalog fetches are best-effort, every list/string is bounded.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const safeSlice = (v, cap) => {
  try { return Array.isArray(v) ? v.slice(0, cap) : []; } catch { return []; }
};
const safeKeys = (o, cap) => {
  try { return isRecord(o) ? Object.keys(o).slice(0, cap) : []; } catch { return []; }
};
const CTRL_RE = /[\u0000-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const CTRL_TEST = /[\u0000-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const textOf = (v, cap) => (typeof v === "string" ? v.slice(0, cap).replace(CTRL_RE, "") : "");
const scalarText = (v, cap) => {
  if (typeof v === "string") return v.slice(0, cap).replace(CTRL_RE, "");
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, cap);
  return "";
};
const keyOf = (v) => (typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v) ? v : "");
const safeTOf = (ctx) => {
  const raw = safeGet(ctx, "t");
  return (key) => {
    try {
      const v = typeof raw === "function" ? raw(key) : null;
      return typeof v === "string" && v.trim() && !CTRL_TEST.test(v.slice(0, 500))
        ? v.slice(0, 500) : String(key).slice(0, 500);
    } catch { return String(key).slice(0, 500); }
  };
};
const useI18nOf = () => { try { const c = useI18n(); return isRecord(c) ? c : {}; } catch { return {}; } };
const countryCodeOf = () => {
  try {
    const c = useCountry();
    return textOf(safeGet(safeGet(c, "current"), "code"), 8);
  } catch { return ""; }
};
const safeCall = (fn) => { try { fn(); } catch { /* best-effort */ } };
const normalizeOptions = (list) => {
  const seen = new Set();
  const out = [];
  for (const d of safeSlice(list, 500)) {
    if (!isRecord(d)) continue;
    const rawKey = safeGet(d, "key");
    const key = scalarText(rawKey, 128).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const labelAr = textOf(safeGet(d, "label_ar"), 200);
    const label = textOf(safeGet(d, "label"), 200) || labelAr || key;
    out.push(Object.freeze({ key, label, label_ar: labelAr }));
  }
  return Object.freeze(out);
};
const boundOf = (raw) => {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string" || raw.length > 64) return null;
  const v = raw.trim();
  if (/^-?\d+(\.\d+)?$/.test(v)) return v;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return dt.getUTCFullYear() === +m[1] && dt.getUTCMonth() === +m[2] - 1
    && dt.getUTCDate() === +m[3] ? v : null;
};

export function cfParams(value) {
  const params = {};
  for (const key of safeKeys(value, 100)) {
    try {
      if (!keyOf(key)) continue;
      const v = safeGet(value, key);
      if (v === undefined || v === null || v === "") continue;
      if (Array.isArray(v)) {
        const seen = new Set();
        const items = [];
        for (const x of safeSlice(v, 100)) {
          if (typeof x !== "string" && !(typeof x === "number" && Number.isFinite(x))
            && typeof x !== "boolean") continue;
          const item = String(x).slice(0, 128).replace(CTRL_RE, "").trim();
          if (!item || item.includes(",") || item.includes("[") || item.includes("]")
            || seen.has(item)) continue;
          seen.add(item);
          items.push(item);
        }
        if (items.length) params[`cf[${key}]`] = items.join(",");
      } else if (isRecord(v)) {
        let lo = boundOf(safeGet(v, "min"));
        let hi = boundOf(safeGet(v, "max"));
        if (lo !== null && hi !== null) {
          const loN = Number(lo); const hiN = Number(hi);
          if ((Number.isFinite(loN) && Number.isFinite(hiN) && loN > hiN)
            || (typeof lo === "string" && typeof hi === "string"
              && lo.includes("-") && hi.includes("-") && lo > hi)) {
            const tmp = lo; lo = hi; hi = tmp;
          }
        }
        if (lo !== null) params[`cf[${key}][min]`] = lo;
        if (hi !== null) params[`cf[${key}][max]`] = hi;
      } else if (typeof v === "string") {
        const clean = v.slice(0, 500).replace(CTRL_RE, "");
        if (clean) params[`cf[${key}]`] = clean;
      } else if ((typeof v === "number" && Number.isFinite(v))
        || typeof v === "boolean") {
        params[`cf[${key}]`] = v;
      }
    } catch { /* skip malformed entry */ }
  }
  return params;
}

export function activeFilterCount(value) {
  let count = 0;
  for (const key of safeKeys(value, 1000)) {
    try {
      const v = safeGet(value, key);
      const scalarActive = (x) => (typeof x === "string" && !!x.replace(CTRL_RE, "").trim())
        || (typeof x === "number" && Number.isFinite(x)) || x === true;
      const active = Array.isArray(v) ? safeSlice(v, 100).some(scalarActive)
        : isRecord(v) ? scalarActive(safeGet(v, "min")) || scalarActive(safeGet(v, "max"))
        : scalarActive(v);
      if (active) count += 1;
    } catch { /* skip malformed entry */ }
  }
  return count;
}

const catalogCache = new Map();
function fetchCatalog(rawName, rawLang, rawCountry) {
  const name = keyOf(rawName);
  if (!name) return Promise.resolve(null);
  const lang = typeof rawLang === "string" && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(rawLang)
    ? rawLang : "ar";
  const countryCode = typeof rawCountry === "string"
    && /^[A-Za-z]{2}$/.test(rawCountry.trim()) ? rawCountry.trim().toUpperCase() : "";
  const cacheKey = `${name}:${lang}:${countryCode}`;
  if (!catalogCache.has(cacheKey)) {
    let pending;
    try {
      pending = Promise.resolve(api.get(`/meta/catalog/${name}`, { params: { lang } }))
        .then((res) => safeGet(res, "data"))
        .catch(() => null);
    } catch { return Promise.resolve(null); }
    if (catalogCache.size >= 50) {
      catalogCache.delete(catalogCache.keys().next().value);
    }
    catalogCache.set(cacheKey, pending);
    // Never cache a failed catalog for the session (dead picker).
    pending.then((data) => {
      if (!data && catalogCache.get(cacheKey) === pending) {
        catalogCache.delete(cacheKey);
      }
    });
  }
  return catalogCache.get(cacheKey);
}

export default function TaxonomyFiltersMobile(props) {
  let palette = colors;
  try { palette = { ...colors, ...(useThemeMode()?.palette || {}) }; } catch (_) {}
  const s = makeStyles(palette);
  let bottomInset = 20;
  try { bottomInset = Math.max(20, useSafeAreaInsets()?.bottom || 0); } catch (_) {}
  const category = safeGet(props, "category");
  const subcategory = safeGet(props, "subcategory");
  const value = safeGet(props, "value");
  const onChange = safeGet(props, "onChange");
  const excludeRaw = safeGet(props, "excludeKeys");
  const ctx = useI18nOf();
  const t = safeTOf(ctx);
  const lang = textOf(safeGet(ctx, "lang"), 16);
  const countryCode = countryCodeOf();
  const values = isRecord(value) ? value : {};
  const excludeKeys = safeSlice(excludeRaw, 100)
    .map((k) => keyOf(k)).filter(Boolean);
  const [catalogs, setCatalogs] = useState({});
  const [models, setModels] = useState([]);
  const [picker, setPicker] = useState(null); // {field, options}
  const [pickerQuery, setPickerQuery] = useState("");
  const [catalogState, setCatalogState] = useState({});
  const [retryNonce, setRetryNonce] = useState(0);
  const emitChange = (patch) => {
    try {
      const r = typeof onChange === "function" ? onChange(patch) : null;
      const onRejected = safeGet(r, "catch");
      if (typeof onRejected === "function") onRejected.call(r, () => {});
    } catch { /* best-effort */ }
  };
  let valuesKey = "";
  try {
    valuesKey = Object.keys(values).length <= 100
      ? JSON.stringify(values).slice(0, 4000) : "many";
  } catch { valuesKey = "unserializable"; }

  const fields = useMemo(() => {
    const seenFieldKeys = new Set();
    return safeSlice(safeGet(category, "fields"), 1000)
    .filter((f) => {
      try {
        const fk = isRecord(f) ? keyOf(safeGet(f, "key")) : "";
        if (!fk || seenFieldKeys.has(fk)) return false;
        const keep = !!safeGet(f, "filterable")
          && !excludeKeys.includes(fk)
          && !!isFieldVisible(f, category, subcategory, values);
        if (keep) seenFieldKeys.add(fk);
        return keep;
      } catch { return false; }
    }).slice(0, 100);
  },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [category, subcategory, valuesKey]);

  const catalogNames = useMemo(() => [...new Set(fields
    .map((f) => keyOf(safeGet(f, "catalog")))
    .filter((name) => name && name !== "cars" && name !== "phones"))].slice(0, 20),
  [fields]);

  useEffect(() => {
    let alive = true;
    catalogNames.forEach((name) => {
      safeCall(() => setCatalogState((prev) => ({ ...prev, [name]: "loading" })));
      fetchCatalog(name, lang, countryCode).then((data) => {
        if (!alive) return;
        safeCall(() => setCatalogState((prev) => ({
          ...prev, [name]: data ? "ready" : "error",
        })));
        if (!data) return;
        safeCall(() => setCatalogs((prev) => {
          try {
            const base = isRecord(prev) ? prev : {};
            return safeGet(base, name) === data ? base : { ...base, [name]: data };
          } catch { return prev; }
        }));
      }).catch(() => {});
    });
    return () => { alive = false; };
  }, [catalogNames.join(","), lang, countryCode, retryNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const categoryKey = keyOf(safeGet(category, "key"));
  const cascadeCatalog = categoryKey === "cars" ? "cars"
    : categoryKey === "phones" ? "phones" : null;
  const brandValue = textOf(safeGet(values, "brand"), 128);
  useEffect(() => {
    if (!cascadeCatalog || !brandValue) {
      safeCall(() => setModels([]));
      return undefined;
    }
    let alive = true;
    let pending;
    try {
      pending = Promise.resolve(api.get(`/meta/catalog/${cascadeCatalog}`,
        { params: { lang, brand: brandValue } }));
    } catch {
      safeCall(() => setModels([]));
      return undefined;
    }
    pending.then((res) => {
      if (alive) safeCall(() => setModels(
        normalizeOptions(safeGet(safeGet(res, "data"), "entries"))));
    }).catch(() => { if (alive) safeCall(() => setModels([])); });
    return () => { alive = false; };
  }, [cascadeCatalog, brandValue, lang]);

  if (!isRecord(category) || !fields.length) return null;

  const setField = (field, next) => {
    try {
      const fieldKey = keyOf(safeGet(field, "key"));
      if (!fieldKey) return;
      const patch = {};
      for (const k of safeKeys(values, 100)) {
        if (!keyOf(k)) continue;
        const v = safeGet(values, k);
        if (v !== undefined) patch[k] = v;
      }
      const nextMin = isRecord(next) ? safeGet(next, "min") : undefined;
      const nextMax = isRecord(next) ? safeGet(next, "max") : undefined;
      if (next === undefined || next === ""
        || (Array.isArray(next) && !next.length)
        || (isRecord(next) && !nextMin && !nextMax)) {
        delete patch[fieldKey];
      } else {
        patch[fieldKey] = next;
      }
      if (fieldKey === "brand" && cascadeCatalog) delete patch.model;
      emitChange(patch);
    } catch { /* best-effort */ }
  };

  const optionsFor = (field) => {
    try {
      const fieldKey = keyOf(safeGet(field, "key"));
      if (fieldKey === "model" && cascadeCatalog) return normalizeOptions(models);
      const catalogName = keyOf(safeGet(field, "catalog"));
      const catalog = catalogName && isRecord(catalogs)
        ? safeGet(catalogs, catalogName) : null;
      const groups = safeGet(catalog, "groups");
      if (isRecord(groups)) {
        const subList = typeof subcategory === "string"
          ? safeGet(groups, subcategory) : undefined;
        if (Array.isArray(subList)) return normalizeOptions(subList);
        const flat = [];
        for (const groupKey of safeKeys(groups, 100)) {
          flat.push(...safeSlice(safeGet(groups, groupKey), 100));
          if (flat.length >= 500) break;
        }
        const seen = new Set();
        return normalizeOptions(flat).filter((e) => {
          if (seen.has(e.key)) return false;
          seen.add(e.key);
          return true;
        });
      }
      const entries = safeGet(catalog, "entries");
      if (Array.isArray(entries) && entries.length) return normalizeOptions(entries);
      return normalizeOptions(safeGet(field, "options_detail"));
    } catch { return []; }
  };

  const labelOf = (field) => textOf(safeGet(field, "label"), 200)
    || textOf(safeGet(field, "label_ar"), 200)
    || keyOf(safeGet(field, "key"));

  const chipLabel = (field) => {
    try {
      const fieldKey = keyOf(safeGet(field, "key"));
      const v = safeGet(values, fieldKey);
      const label = labelOf(field);
      const detail = optionsFor(field);
      const nameOf = (key) => {
        const wanted = scalarText(key, 128);
        const hit = detail.find((d) => d.key === wanted);
        return hit ? hit.label : wanted;
      };
      if (Array.isArray(v)) {
        return `${label}: ${safeSlice(v, 20).map(nameOf)
          .join(lang === "ar" ? "، " : ", ")}`.slice(0, 500); // i18n-data: list separator
      }
      if (isRecord(v)) {
        return `${label}: ${scalarText(safeGet(v, "min"), 32) || "…"} - ${scalarText(safeGet(v, "max"), 32) || "…"}`.slice(0, 500);
      }
      return `${label}: ${nameOf(v)}`.slice(0, 500);
    } catch { return labelOf(field); }
  };
  const active = fields.filter((f) => {
    try {
      return activeFilterCount({ [safeGet(f, "key")]: safeGet(values, safeGet(f, "key")) }) > 0;
    } catch { return false; }
  });

  const renderField = (field) => {
    const fieldKey = keyOf(safeGet(field, "key"));
    const ftype = textOf(safeGet(field, "field_type"), 32)
      || textOf(safeGet(field, "type"), 32);
    const label = labelOf(field);
    const v = safeGet(values, fieldKey);
    if (ftype === "multi") {
      const selected = Array.isArray(v)
        ? safeSlice(v, 100).map((x) => scalarText(x, 128)).filter(Boolean)
        : (scalarText(v, 128) ? [scalarText(v, 128)] : []);
      const detail = normalizeOptions(safeGet(field, "options_detail"));
      return (
        <View key={fieldKey} style={s.cellFull} testID={`filter-${fieldKey}`}>
          <Text style={s.label}>{label}</Text>
          <View style={s.tagsRow}>
            {detail.map((d) => {
              const isActive = selected.includes(d.key);
              return (
                <TouchableOpacity
                  key={d.key}
                  testID={`filter-${fieldKey}-option-${d.key}`}
                  accessibilityRole="button" accessibilityLabel={d.label}
                  accessibilityState={{ selected: isActive }}
                  onPress={() => setField(field, isActive
                    ? selected.filter((x) => x !== d.key)
                    : [...selected, d.key])}
                  style={[s.tag, isActive && s.tagActive]}
                >
                  <Text style={[s.tagText, isActive && s.tagTextActive]}>{d.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      );
    }
    if (ftype === "number" || ftype === "date") {
      const rangeRaw = isRecord(v) ? v : {};
      const range = {
        min: scalarText(safeGet(rangeRaw, "min"), 32),
        max: scalarText(safeGet(rangeRaw, "max"), 32),
      };
      const minLabel = t("من");
      const maxLabel = t("إلى");
      return (
        <View key={fieldKey} style={s.cell} testID={`filter-${fieldKey}`}>
          <Text style={s.label}>{label}</Text>
          <View style={s.rangeRow}>
            <TextInput
              value={range.min}
              onChangeText={(text) => setField(field,
                { ...range, min: textOf(text, 32) })}
              placeholder={ftype === "date" ? "YYYY-MM-DD" : minLabel}
              placeholderTextColor={palette.textMuted}
              keyboardType={ftype === "number" ? "numeric" : "default"}
              style={s.input} maxLength={32}
              accessibilityLabel={`${label}: ${minLabel}`}
              testID={`filter-${fieldKey}-min`}
            />
            <Text style={s.dash}>—</Text>
            <TextInput
              value={range.max}
              onChangeText={(text) => setField(field,
                { ...range, max: textOf(text, 32) })}
              placeholder={ftype === "date" ? "YYYY-MM-DD" : maxLabel}
              placeholderTextColor={palette.textMuted}
              keyboardType={ftype === "number" ? "numeric" : "default"}
              style={s.input} maxLength={32}
              accessibilityLabel={`${label}: ${maxLabel}`}
              testID={`filter-${fieldKey}-max`}
            />
          </View>
        </View>
      );
    }
    if (ftype === "text") {
      const textValue = scalarText(v, 500);
      return (
        <View key={fieldKey} style={s.cell} testID={`filter-${fieldKey}`}>
          <Text style={s.label}>{label}</Text>
          <TextInput
            value={textValue}
            onChangeText={(text) => setField(field, textOf(text, 500))}
            placeholderTextColor={palette.textMuted}
            style={s.input} maxLength={500}
            accessibilityLabel={label}
            testID={`filter-${fieldKey}-input`}
          />
        </View>
      );
    }
    const detail = optionsFor(field);
    const current = Array.isArray(v)
      ? scalarText(safeSlice(v, 1)[0], 128) : scalarText(v, 128);
    const selected = detail.find((d) => d.key === current);
    const selectedLabel = selected ? selected.label : "";
    const disabled = fieldKey === "model" && !!cascadeCatalog && !brandValue;
    const allLabel = t("الكل");
    const catalogName = keyOf(safeGet(field, "catalog"));
    const loadState = !detail.length && catalogName
      ? catalogState[catalogName] : null;
    return (
      <View key={fieldKey} style={[s.cell, disabled && { opacity: 0.6 }]} testID={`filter-${fieldKey}`}>
        <Text style={s.label}>{label}</Text>
        <TouchableOpacity
          testID={`filter-${fieldKey}-picker`}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${selectedLabel || allLabel}`.slice(0, 500)}
          accessibilityState={{ disabled }}
          onPress={() => {
            safeCall(() => setPickerQuery(""));
            safeCall(() => setPicker({ field, options: detail, loadState }));
          }}
          style={s.pickerBtn}
        >
          <Text style={[s.pickerText, { flex: 1 }]} numberOfLines={1}>{selectedLabel || allLabel}</Text>
          {loadState === "loading"
            ? <ActivityIndicator size="small" color={palette.primary} />
            : <ChevronDown size={18} color={palette.textMuted} />}
        </TouchableOpacity>
        {disabled ? (
          <Text style={s.hintText}>{t("اختر الماركة أولًا")}</Text>
        ) : loadState === "error" ? (
          <Text style={[s.hintText, { color: palette.danger }]}>{t("تعذر تحميل الخيارات")}</Text>
        ) : null}
      </View>
    );
  };

  const pickerField = isRecord(picker) ? safeGet(picker, "field") : null;
  const query = textOf(pickerQuery, 200).toLowerCase();
  const allPickerOptions = normalizeOptions(safeGet(picker, "options"));
  const pickerOptions = allPickerOptions
    .filter((o) => !query || o.label.toLowerCase().includes(query)
      || o.key.toLowerCase().includes(query))
    .slice(0, 500);
  const clearLabel = t("مسح الكل");
  const closeLabel = t("إغلاق");
  const searchLabel = t("ابحث...");

  return (
    <View testID={`taxonomy-filters-${categoryKey}`}>
      {active.length > 0 && (
        <View style={s.tagsRow}>
          {active.map((f) => {
            const chipText = chipLabel(f);
            const fKey = keyOf(safeGet(f, "key"));
            return (
              <TouchableOpacity key={fKey} onPress={() => setField(f, undefined)}
                accessibilityRole="button" accessibilityLabel={chipText}
                style={[s.tag, s.tagActive, { flexDirection: "row", alignItems: "center", gap: 4 }]} testID={`filter-chip-${fKey}`}>
                <Text style={[s.tagText, s.tagTextActive]}>{chipText}</Text><X size={12} color={palette.onPrimary} />
              </TouchableOpacity>
            );
          })}
          <TouchableOpacity onPress={() => emitChange({})} style={s.tag}
            accessibilityRole="button" accessibilityLabel={clearLabel}
            testID="filter-clear-all">
            <Text style={[s.tagText, { color: palette.danger }]}>{clearLabel}</Text>
          </TouchableOpacity>
        </View>
      )}
      <View style={s.grid}>{fields.map(renderField)}</View>

      <Modal visible={!!picker} animationType="slide" transparent
        onRequestClose={() => safeCall(() => setPicker(null))}>
        <View style={s.modalBg}>
          <Pressable accessibilityRole="button" accessibilityLabel={closeLabel}
            onPress={() => safeCall(() => setPicker(null))}
            style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
          <View style={[s.modalSheet, { paddingBottom: bottomInset }]}>
            <View style={{ alignSelf: "center", width: 44, height: 5, borderRadius: 999, backgroundColor: palette.borderStrong, marginTop: 10 }} />
            <View style={s.modalHead}>
              <Text style={s.modalTitle}>{pickerField ? labelOf(pickerField) : ""}</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={closeLabel}
                onPress={() => safeCall(() => setPicker(null))}
                style={s.modalCloseX} testID="filter-picker-close">
                <X size={18} color={palette.text} />
              </TouchableOpacity>
            </View>
            {allPickerOptions.length > 12 && (
              <TextInput
                value={textOf(pickerQuery, 200)}
                onChangeText={(text) => safeCall(() => setPickerQuery(textOf(text, 200)))}
                placeholder={searchLabel}
                placeholderTextColor={palette.textMuted}
                style={[s.input, { margin: 14, marginBottom: 4 }]}
                maxLength={200} accessibilityLabel={searchLabel}
                testID="filter-picker-search"
              />
            )}
            <FlatList
              data={[{ key: "", label: t("الكل") }, ...pickerOptions]}
              keyExtractor={(item, i) => `${scalarText(safeGet(item, "key"), 128)}-${i}`}
              ListEmptyComponent={(
                <View style={{ paddingVertical: 28, alignItems: "center", gap: 10 }}>
                  {safeGet(picker, "loadState") === "loading" ? (
                    <><ActivityIndicator color={palette.primary} />
                    <Text style={s.hintText}>{t("جاري التحميل...")}</Text></>
                  ) : safeGet(picker, "loadState") === "error" ? (
                    <><Text style={[s.hintText, { color: palette.danger }]}>{t("تعذر تحميل الخيارات")}</Text>
                    <TouchableOpacity accessibilityRole="button" testID="filter-picker-retry"
                      accessibilityLabel={t("إعادة المحاولة")}
                      onPress={() => {
                        safeCall(() => setCatalogState({}));
                        safeCall(() => setRetryNonce((n) => n + 1));
                        safeCall(() => setPicker(null));
                      }}
                      style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 16 }}>
                      <Text style={{ color: palette.primary, fontWeight: "800" }}>{t("إعادة المحاولة")}</Text>
                    </TouchableOpacity></>
                  ) : (
                    <Text style={s.hintText}>{t("لا توجد نتائج")}</Text>
                  )}
                </View>
              )}
              renderItem={({ item }) => {
                const itemKey = scalarText(safeGet(item, "key"), 128);
                const itemLabel = textOf(safeGet(item, "label"), 200) || itemKey;
                const pickerKey = keyOf(safeGet(pickerField, "key"));
                const currentRaw = pickerKey ? safeGet(values, pickerKey) : "";
                const isSelected = scalarText(
                  Array.isArray(currentRaw) ? safeSlice(currentRaw, 1)[0] : currentRaw, 128) === itemKey;
                return (
                  <TouchableOpacity
                    testID={`filter-picker-option-${itemKey || "all"}`}
                    style={[s.pickerRow, isSelected && { backgroundColor: palette.primaryTintBg }]}
                    accessibilityRole="button" accessibilityLabel={itemLabel}
                    accessibilityState={{ selected: isSelected }}
                    onPress={() => {
                      if (pickerField) setField(pickerField, itemKey);
                      safeCall(() => setPicker(null));
                    }}
                  >
                    <Text style={[s.pickerRowText, { flex: 1 },
                      isSelected && { color: palette.primaryText, fontWeight: "800" }]}>{itemLabel}</Text>
                    {isSelected ? <Check size={18} color={palette.primaryText} /> : null}
                  </TouchableOpacity>
                );
              }}
              {...FLAT_PERF}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = (palette) => StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  cell: { width: "48.5%" },
  cellFull: { width: "100%" },
  label: { fontSize: 13, fontWeight: "700", color: palette.textMuted, marginBottom: 4 },
  input: {
    flex: 1, backgroundColor: palette.surface, borderWidth: 2, borderColor: palette.borderStrong, borderRadius: 999,
    paddingHorizontal: 16, minHeight: 52, fontSize: 15, color: palette.text,
  },
  rangeRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  dash: { color: palette.textMuted, fontSize: 14 },
  pickerBtn: {
    backgroundColor: palette.surface, borderWidth: 2, borderColor: palette.borderStrong, borderRadius: 999,
    paddingHorizontal: 16, minHeight: 52, flexDirection: "row",
    alignItems: "center", gap: 6,
  },
  hintText: { fontSize: 12, color: palette.textMuted, marginTop: 4 },
  pickerText: { fontSize: 13, fontWeight: "700", color: palette.text },
  tagsRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 },
  tag: {
    backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, paddingHorizontal: 14,
    minHeight: 44, justifyContent: "center", borderRadius: 999,
  },
  tagActive: { backgroundColor: palette.primary },
  tagText: { fontSize: 12, fontWeight: "700", color: palette.text },
  tagTextActive: { color: palette.onPrimary },
  modalBg: { flex: 1, backgroundColor: palette.mediaOverlay, justifyContent: "flex-end" },
  modalSheet: {
    backgroundColor: palette.surface, borderTopLeftRadius: 28,
    borderTopRightRadius: 28, maxHeight: "80%", paddingBottom: 20,
  },
  modalHead: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    padding: 16, borderBottomWidth: 1, borderColor: palette.border,
  },
  modalTitle: { fontSize: 19, fontFamily: font.headingFamily, fontWeight: "700", color: palette.text },
  modalCloseX: {
    width: 44, height: 44, borderRadius: 999,
    backgroundColor: palette.surfaceElevated, alignItems: "center", justifyContent: "center",
  },
  pickerRow: {
    paddingHorizontal: 18, minHeight: 52, flexDirection: "row",
    alignItems: "center", gap: 8,
    borderBottomWidth: 1, borderColor: palette.border,
  },
  pickerRowText: { fontSize: 14, fontWeight: "600", color: palette.text },
});
