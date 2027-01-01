// Generated search filters for mobile (category-brand-model-year
// link, 2027-01-01).
//
// One control per classified taxonomy field of the selected
// category, from the same /meta/categories definition and the same
// /meta/catalog + cascade routes the posting form uses, decided by
// the same pickerFields logic: a brand/model/year/spec the seller
// picks from a list while posting is the same searchable scroll
// picker while searching, storing/sending the same key. Fields the
// taxonomy forgot to flag `filterable` are completed client-side
// (filterFields.isFilterField) so no category is left without
// dropdown spec filters. Values go out as cf[field]=value /
// cf[field][min|max]=n; cfParams expands each value to every
// stored spelling (boolean 1/true, manual other/Other).
import React, { useEffect, useMemo, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, TextInput } from "react-native";
import { X } from "lucide-react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { colors } from "../theme";
import { useThemeMode } from "../ThemeContext";
import { Select } from "./ui/primitives";
import { isFieldVisible, resolveFieldVariant } from "./TaxonomyFieldsMobile";
import {
  allowsOther, cascadeParent, catalogNameFor, isOtherKey, isYearField,
  pickerKind, withOtherOption, yearOptions,
} from "../pickerFields";
import {
  IDENTITY_FILTER_ORDER, activeFilterCount, cfParams,
  dependentFilterKeys, isFilterField, sortFilterFields,
} from "../filterFields";

export { activeFilterCount, cfParams };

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
  if (typeof v === "boolean") return String(v);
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
  for (const d of safeSlice(list, 1000)) {
    if (!isRecord(d)) continue;
    const key = scalarText(safeGet(d, "key"), 128).trim();
    const parentValue = scalarText(safeGet(d, "parent_value"), 128).trim();
    if (!key || seen.has(`${parentValue}|${key}`)) continue;
    seen.add(`${parentValue}|${key}`);
    const labels = safeGet(d, "labels");
    const labelAr = textOf(safeGet(d, "label_ar"), 200)
      || textOf(safeGet(labels, "ar"), 200);
    const label = textOf(safeGet(d, "label"), 200) || labelAr || key;
    out.push(Object.freeze({
      key, label, label_ar: labelAr, parent_value: parentValue,
      testID: `filter-picker-option-${key}`,
    }));
  }
  return Object.freeze(out);
};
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
  const categoryKey = keyOf(safeGet(category, "key"));
  const [catalogs, setCatalogs] = useState({});
  const [catalogState, setCatalogState] = useState({});
  const [cascadeOptions, setCascadeOptions] = useState({});
  const [cascadeState, setCascadeState] = useState({});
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
    const kept = safeSlice(safeGet(category, "fields"), 1000)
      .map((f) => (isRecord(f) ? resolveFieldVariant(f, subcategory) : f))
      .filter((f) => {
        try {
          const fk = isRecord(f) ? keyOf(safeGet(f, "key")) : "";
          if (!fk || seenFieldKeys.has(fk)) return false;
          const keep = !excludeKeys.includes(fk)
            && isFilterField(f, categoryKey)
            && !!isFieldVisible(f, category, subcategory, values,
              { unionWhenNoSubcategory: true });
          if (keep) seenFieldKeys.add(fk);
          return keep;
        } catch { return false; }
      });
    return sortFilterFields(kept).slice(0, 100);
  },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [category, subcategory, categoryKey, valuesKey]);

  const catalogNames = useMemo(() => [...new Set(fields
    .map((f) => keyOf(catalogNameFor(f, categoryKey)))
    .filter(Boolean))].slice(0, 20),
  [fields, categoryKey]);

  useEffect(() => {
    let alive = true;
    catalogNames.forEach((name) => {
      safeCall(() => setCatalogState((prev) => (
        prev[name] === "ready" ? prev : { ...prev, [name]: "loading" })));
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

  // Cascades exactly as posting: brand -> model (cars/phones/
  // auctions), compatible_brand -> compatible_model, model -> trim
  // (cars) / color (phones), from the same dedicated routes, so the
  // filter value is byte-identical to the posted value.
  const brandValue = textOf(safeGet(values, "brand"), 128);
  const modelValue = textOf(safeGet(values, "model"), 128);
  const compatBrandValue = textOf(safeGet(values, "compatible_brand"), 128);
  const cascadeJobs = useMemo(() => {
    const jobs = [];
    const has = (k) => fields.some((f) => keyOf(safeGet(f, "key")) === k);
    const usable = (v) => v && !isOtherKey(v);
    if (has("model") && usable(brandValue)) {
      const parent = cascadeParent({ key: "model" }, categoryKey);
      if (parent && parent.catalog === "cars") {
        jobs.push({ key: "model", url: "/meta/car-models",
          params: { brand: brandValue }, listKey: "models" });
      } else if (parent && parent.catalog === "phones") {
        jobs.push({ key: "model", url: "/meta/phone-models",
          params: { brand: brandValue }, listKey: "models" });
      }
    }
    if (has("compatible_model") && usable(compatBrandValue)) {
      jobs.push({ key: "compatible_model", url: "/meta/car-models",
        params: { brand: compatBrandValue }, listKey: "models" });
    }
    // Union with taxonomy-search-unify: auctions trim cascades
    // from the same cars catalog as cars trim.
    if (has("trim") && ["cars", "auctions"].includes(categoryKey)
      && usable(brandValue) && usable(modelValue)) {
      jobs.push({ key: "trim", url: "/meta/car-trims",
        params: { brand: brandValue, model: modelValue }, listKey: "trims" });
    }
    if (has("color") && categoryKey === "phones"
      && usable(brandValue) && usable(modelValue)) {
      jobs.push({ key: "color", url: "/meta/phone-variants",
        params: { brand: brandValue, model: modelValue }, listKey: "color" });
    }
    return jobs;
  }, [fields, categoryKey, brandValue, modelValue, compatBrandValue]);
  const cascadeJobsKey = JSON.stringify(cascadeJobs);

  useEffect(() => {
    let alive = true;
    const jobs = JSON.parse(cascadeJobsKey);
    jobs.forEach((job) => {
      // Drop the previous parent's options before fetching: a model
      // from the old brand must never be pickable under the new one.
      safeCall(() => setCascadeOptions((prev) => ({ ...prev, [job.key]: [] })));
      safeCall(() => setCascadeState((prev) => ({ ...prev, [job.key]: "loading" })));
      let pending;
      try {
        pending = Promise.resolve(api.get(job.url, { params: job.params }));
      } catch {
        safeCall(() => setCascadeState((prev) => ({ ...prev, [job.key]: "error" })));
        return;
      }
      pending.then((res) => {
        if (!alive) return;
        const list = safeSlice(safeGet(safeGet(res, "data"), job.listKey), 1000)
          .map((x) => scalarText(x, 128)).filter(Boolean);
        safeCall(() => setCascadeOptions((prev) => ({ ...prev, [job.key]: list })));
        safeCall(() => setCascadeState((prev) => ({ ...prev, [job.key]: "ready" })));
      }).catch(() => {
        if (alive) safeCall(() => setCascadeState(
          (prev) => ({ ...prev, [job.key]: "error" })));
      });
    });
    return () => { alive = false; };
  }, [cascadeJobsKey, retryNonce]);

  if (!isRecord(category) || !categoryKey) return null;
  if (!fields.length) {
    return (
      <View testID={`taxonomy-filters-${categoryKey}`} style={s.emptyBox}>
        <Text style={s.emptyText}>{t("لا توجد فلاتر لهذه الفئة")}</Text>
      </View>
    );
  }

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
      for (const dep of dependentFilterKeys(fieldKey, fields, categoryKey)) {
        delete patch[dep];
      }
      emitChange(patch);
    } catch { /* best-effort */ }
  };

  const optionsFor = (field) => {
    try {
      const fieldKey = keyOf(safeGet(field, "key"));
      if (isYearField(field)) {
        const dbYears = normalizeOptions(safeGet(field, "options_detail"));
        return dbYears.length ? dbYears : normalizeOptions(yearOptions(field));
      }
      const parent = cascadeParent(field, categoryKey);
      if (parent && parent.level !== "manual") {
        const fetched = safeSlice(safeGet(cascadeOptions, fieldKey), 1000);
        if (fetched.length) {
          return normalizeOptions(fetched.map((m) => ({ key: m, label: m })));
        }
        // Embedded DB options only when scoped to this parent value:
        // an unscoped model list would offer other brands' models.
        const parentValue = textOf(safeGet(values, parent.parentKey), 128);
        const embedded = normalizeOptions(safeGet(field, "options_detail"));
        if (embedded.some((o) => o.parent_value)) {
          return embedded.filter((o) => o.parent_value === parentValue);
        }
        return [];
      }
      const catalogName = keyOf(catalogNameFor(field, categoryKey));
      const catalog = catalogName && isRecord(catalogs)
        ? safeGet(catalogs, catalogName) : null;
      const groups = safeGet(catalog, "groups");
      if (isRecord(groups)) {
        const subList = typeof subcategory === "string"
          ? safeGet(groups, subcategory) : undefined;
        if (Array.isArray(subList) && subList.length) {
          return normalizeOptions(subList);
        }
        const flat = [];
        for (const groupKey of safeKeys(groups, 100)) {
          flat.push(...safeSlice(safeGet(groups, groupKey), 200));
          if (flat.length >= 1000) break;
        }
        return normalizeOptions(flat);
      }
      const entries = safeGet(catalog, "entries");
      if (Array.isArray(entries) && entries.length) return normalizeOptions(entries);
      const detail = normalizeOptions(safeGet(field, "options_detail"));
      if (detail.length) return detail;
      const ftype = textOf(safeGet(field, "field_type"), 32)
        || textOf(safeGet(field, "type"), 32);
      if (ftype === "boolean") {
        return normalizeOptions([
          { key: "true", label: t("نعم") },
          { key: "false", label: t("لا") },
        ]);
      }
      return detail;
    } catch { return []; }
  };

  const pickerStateFor = (field, options) => {
    const fieldKey = keyOf(safeGet(field, "key"));
    const parent = cascadeParent(field, categoryKey);
    if (parent && parent.level !== "manual") {
      const st = cascadeState[fieldKey];
      if (st === "error") return { loadError: t("تعذر تحميل الخيارات") };
      if (st === "loading") return { loading: true };
      return {};
    }
    if (options.length > 1) return {};
    const catalogName = keyOf(catalogNameFor(field, categoryKey));
    if (catalogName && !parent) {
      const st = catalogState[catalogName];
      if (st === "error") return { loadError: t("تعذر تحميل الخيارات") };
      if (st === "loading" || !st) return { loading: true };
    }
    return {};
  };
  const retryPickers = () => {
    safeCall(() => setCatalogState({}));
    safeCall(() => setCascadeState({}));
    safeCall(() => setRetryNonce((n) => n + 1));
  };
  const pickerLabels = {
    close: t("إغلاق"), search: t("ابحث..."), empty: t("لا توجد نتائج"),
    loading: t("جاري التحميل..."), retry: t("إعادة المحاولة"), done: t("تم"),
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
        if (isOtherKey(wanted)) return t("أخرى");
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

  const renderPicker = (field, { multi = false } = {}) => {
    const fieldKey = keyOf(safeGet(field, "key"));
    const label = labelOf(field);
    const v = safeGet(values, fieldKey);
    const baseOptions = optionsFor(field);
    const options = withOtherOption(baseOptions, t("أخرى"),
      allowsOther(field, categoryKey, baseOptions))
      .map((o) => ({ ...o, testID: `filter-picker-option-${o.key}` }));
    const parent = cascadeParent(field, categoryKey);
    const parentValue = parent ? textOf(safeGet(values, parent.parentKey), 128) : "";
    const disabled = !!parent && !parentValue;
    const identity = IDENTITY_FILTER_ORDER.includes(fieldKey);
    if (multi) {
      const selected = (Array.isArray(v) ? safeSlice(v, 100) : [v])
        .map((x) => scalarText(x, 128)).filter(Boolean);
      const names = selected.map((key) => {
        const hit = options.find((o) => o.key === key);
        return hit ? hit.label : key;
      });
      return (
        <View key={fieldKey} style={s.cellFull} testID={`filter-${fieldKey}`}>
          <Select label={label} multi selectedKeys={selected}
            valueLabel={names.join(lang === "ar" ? "، " : ", ")} // i18n-data: list separator
            placeholder={t("الكل")} options={options}
            labels={pickerLabels} {...pickerStateFor(field, options)}
            onRetry={retryPickers}
            clearLabel={selected.length ? t("مسح الكل") : undefined}
            onClear={() => setField(field, undefined)}
            testID={`filter-${fieldKey}-picker`}
            onChange={(o) => {
              const k = scalarText(safeGet(o, "key"), 128);
              if (!k) return;
              setField(field, selected.includes(k)
                ? selected.filter((x) => x !== k) : [...selected, k]);
            }} />
        </View>
      );
    }
    const current = Array.isArray(v)
      ? scalarText(safeSlice(v, 1)[0], 128) : scalarText(v, 128);
    const selected = options.find((d) => d.key === current)
      || (isOtherKey(current) ? { label: t("أخرى") } : null);
    return (
      <View key={fieldKey} style={identity ? s.cellFull : s.cell}
        testID={`filter-${fieldKey}`}>
        <Select label={label}
          valueLabel={selected ? selected.label : ""}
          placeholder={t("الكل")}
          selectedKey={current || undefined}
          options={options}
          disabled={disabled}
          disabledReason={disabled
            ? (parent.parentKey === "model"
              ? t("اختر الموديل أولًا") : t("اختر الماركة أولًا"))
            : undefined}
          labels={pickerLabels} {...pickerStateFor(field, options)}
          onRetry={retryPickers}
          clearLabel={current ? t("الكل") : undefined}
          onClear={() => setField(field, undefined)}
          testID={`filter-${fieldKey}-picker`}
          onChange={(o) => {
            const k = scalarText(safeGet(o, "key"), 128);
            if (k) setField(field, k);
          }} />
      </View>
    );
  };

  const renderYearRange = (field) => {
    const fieldKey = keyOf(safeGet(field, "key"));
    const label = labelOf(field);
    const v = safeGet(values, fieldKey);
    const range = isRecord(v) ? v : {};
    const years = optionsFor(field)
      .map((o) => ({ ...o, testID: `filter-picker-option-${o.key}` }));
    const boundPicker = (bound, boundLabel) => {
      const current = scalarText(safeGet(range, bound), 32);
      return (
        <View style={{ flex: 1 }}>
          <Select label={`${label} — ${boundLabel}`} hideLabel={false}
            valueLabel={current} placeholder={t("الكل")}
            selectedKey={current || undefined} options={years}
            labels={pickerLabels} onRetry={retryPickers}
            clearLabel={current ? t("الكل") : undefined}
            onClear={() => setField(field, { ...range, [bound]: "" })}
            testID={`filter-${fieldKey}-${bound}-picker`}
            onChange={(o) => {
              const k = scalarText(safeGet(o, "key"), 32);
              if (k) setField(field, { ...range, [bound]: k });
            }} />
        </View>
      );
    };
    return (
      <View key={fieldKey} style={s.cellFull} testID={`filter-${fieldKey}`}>
        <View style={s.rangeRow}>
          {boundPicker("min", t("من"))}
          {boundPicker("max", t("إلى"))}
        </View>
      </View>
    );
  };

  const renderField = (field) => {
    const fieldKey = keyOf(safeGet(field, "key"));
    const ftype = textOf(safeGet(field, "field_type"), 32)
      || textOf(safeGet(field, "type"), 32);
    const label = labelOf(field);
    const v = safeGet(values, fieldKey);
    // Year is a picker list, never typed digits: the main year is a
    // from/to pair of year pickers, other year fields one picker.
    if (fieldKey === "year" && isYearField(field)) return renderYearRange(field);
    if (ftype === "multi") {
      const detail = optionsFor(field);
      if (detail.length > 12) return renderPicker(field, { multi: true });
      const selected = Array.isArray(v)
        ? safeSlice(v, 100).map((x) => scalarText(x, 128)).filter(Boolean)
        : (scalarText(v, 128) ? [scalarText(v, 128)] : []);
      const options = withOtherOption(detail, t("أخرى"),
        allowsOther(field, categoryKey, detail));
      return (
        <View key={fieldKey} style={s.cellFull} testID={`filter-${fieldKey}`}>
          <Text style={s.label}>{label}</Text>
          <View style={s.tagsRow}>
            {options.map((d) => {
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
    if (pickerKind(field, categoryKey) === "picker") return renderPicker(field);
    // Union with taxonomy-search-unify: a field that ships known
    // options is a picker over those options, never free text
    // (classified types already returned above; this covers any
    // remaining field carrying options_detail).
    if (!["number", "date"].includes(ftype)
      && optionsFor(field).length) return renderPicker(field);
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
  };

  const clearLabel = t("مسح الكل");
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
                style={[s.tag, s.tagActive, { flexDirection: "row", alignItems: "center", gap: 6 }]} testID={`filter-chip-${fKey}`}>
                <Text style={[s.tagText, s.tagTextActive]}>{chipText}</Text>
                <X size={18} color={palette.onPrimary} />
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
    </View>
  );
}

const makeStyles = (palette) => StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  cell: { width: "48.5%", marginBottom: 4 },
  cellFull: { width: "100%", marginBottom: 4 },
  label: { fontSize: 16, fontWeight: "700", color: palette.text, marginBottom: 6 },
  input: {
    flex: 1, backgroundColor: palette.surface, borderWidth: 2, borderColor: palette.borderStrong, borderRadius: 999,
    paddingHorizontal: 16, minHeight: 52, fontSize: 16, color: palette.text,
  },
  rangeRow: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  dash: { color: palette.textMuted, fontSize: 16, paddingBottom: 14 },
  tagsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 },
  tag: {
    backgroundColor: palette.surface, borderWidth: 1.5, borderColor: palette.borderStrong, paddingHorizontal: 16,
    minHeight: 48, justifyContent: "center", borderRadius: 999,
  },
  tagActive: { backgroundColor: palette.primary, borderColor: palette.primary },
  tagText: { fontSize: 16, fontWeight: "700", color: palette.text },
  tagTextActive: { color: palette.onPrimary },
  emptyBox: {
    paddingVertical: 24, paddingHorizontal: 16, alignItems: "center",
    borderRadius: 16, borderWidth: 1, borderColor: palette.border,
    backgroundColor: palette.surface,
  },
  emptyText: { fontSize: 16, color: palette.textMuted, textAlign: "center" },
});
