// LocationPicker — cascading picker by canonical location ID (Phase 2, 2C).
//
// Walks region/governorate → city → district (→ village in Egypt) using
// GET /api/locations/children (2A): parent_id cascade + server-side `q=`
// search (Arabic-normalized, alias-aware) inside the modal list, like the
// TaxonomyFiltersMobile picker pattern. Node names arrive localized via
// `lang=`; level labels via t().
//
// Selection shape (value / onChange):
//   { adm1: node|null, adm2: node|null, adm3: node|null, city: node|null }
// node = public node from the API ({id, country, level, kind, parent_id,
// name, name_ar, name_en, name_short_ar, ...}). Parents are kept when a
// level changes; descendants are cleared. A selection whose nodes belong
// to another country than `country` is treated as empty (country switch
// resets — parents also clear their own state on switch).
//
// Helpers exported for posting/search:
//   leafNode(sel)                 deepest selected node
//   selectionIds(sel)             {region_id, city_id, district_id,
//                                  location_id, region, city, district}
//   selectionPathLabel(sel)       region > city > district (node names)
//   selectionFromPath(path, lang) build selection from /locations/path
//                                 nodes or a listing's location_path
//   fetchSelectionById(id, country, lang)  GET /locations/path/{id}
//   resolveLegacySelection({country, lang, city, district})
//                                 name-only legacy values → selection
import { useEffect, useMemo, useRef, useState } from "react";
import { View, Text, TouchableOpacity, Modal, TextInput, FlatList, ActivityIndicator, StyleSheet } from "react-native";
import { ChevronDown, X, Search as SearchIcon, MapPin, Check, TriangleAlert } from "lucide-react-native";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import api from "../api";

// FlatList perf defaults — defined once at module scope (same values as
// MoreScreens/OtherScreens FLAT_PERF).
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};

// Country-specific level hierarchies (2A kinds in parentheses).
//   EG: adm1 governorate → adm2 city/markaz → adm3 district → city village
//   SA: adm1 region → adm2 city → adm3 district
//   AE: adm1 emirate → adm2 city → adm3 district
//   KW/BH/OM: adm1 governorate → adm2 city → adm3 district
//   QA: adm1 municipality → adm2 city → adm3 district
const LEVELS_BY_COUNTRY = {
  EG: ["adm1", "adm2", "adm3", "city"],
  SA: ["adm1", "adm2", "adm3"],
  AE: ["adm1", "adm2", "adm3"],
  KW: ["adm1", "adm2", "adm3"],
  QA: ["adm1", "adm2", "adm3"],
  BH: ["adm1", "adm2", "adm3"],
  OM: ["adm1", "adm2", "adm3"],
  default: ["adm1", "adm2", "adm3"],
};
export const LOCATION_LEVELS = ["adm1", "adm2", "adm3", "city"];

export function levelsFor(country) {
  return LEVELS_BY_COUNTRY[country] || LEVELS_BY_COUNTRY.default;
}

function labelFor(t, country, level) {
  if (country === "EG") {
    if (level === "adm1") return t("المحافظة");
    if (level === "adm2") return t("المدينة / المركز");
    if (level === "adm3") return t("الحي / القسم");
    if (level === "city") return t("القرية / المنطقة");
  }
  if (country === "AE" && level === "adm1") return t("الإمارة");
  if (country === "QA" && level === "adm1") return t("البلدية");
  if ((country === "KW" || country === "BH" || country === "OM") && level === "adm1") return t("المحافظة");
  if (level === "adm1") return t("المنطقة");
  if (level === "adm2") return t("المدينة");
  if (level === "adm3") return t("الحي");
  if (level === "city") return t("القرية / المنطقة");
  return t("الموقع");
}

export function leafNode(sel) {
  if (!sel) return null;
  return sel.city || sel.adm3 || sel.adm2 || sel.adm1 || null;
}

function shortName(node) {
  return node?.name_short_ar || node?.name_ar || node?.name || "";
}

// IDs + legacy name snapshots for posting / buy-request / saved-search
// payloads. The server re-derives snapshots from IDs; names are sent too
// so name-only consumers (drafts, discovery preview) keep working.
export function selectionIds(sel) {
  const leaf = leafNode(sel);
  return {
    region_id: sel?.adm1?.id || null,
    city_id: sel?.adm2?.id || null,
    district_id: sel?.adm3?.id || null,
    location_id: leaf?.id || null,
    region: shortName(sel?.adm1),
    city: shortName(sel?.adm2) || shortName(sel?.adm1),
    district: shortName(sel?.adm3) || shortName(sel?.city),
  };
}

export function selectionPathLabel(sel) {
  return LOCATION_LEVELS
    .map((lvl) => sel?.[lvl]?.name)
    .filter(Boolean)
    .join(" › ");
}

// path: array of public nodes (root → leaf) from /locations/path, or a
// listing's stored location_path ({id, level, kind, name_ar, name_en}).
export function selectionFromPath(path, lang) {
  const sel = {};
  (Array.isArray(path) ? path : []).forEach((node) => {
    if (!node?.level) return;
    sel[node.level] = {
      ...node,
      name: node.name || (lang === "ar" ? node.name_ar : node.name_en) || node.name_ar || node.name_en || "",
    };
  });
  return sel;
}

export async function fetchSelectionById(id, country, lang) {
  if (!id) return {};
  const { data } = await api.get(`/locations/path/${encodeURIComponent(id)}`, {
    params: { country, lang: lang || "ar" },
  });
  return selectionFromPath(data, lang);
}

function exactNameMatch(node, name) {
  const n = String(name || "").trim();
  if (!n) return false;
  return [node.name_ar, node.name_short_ar, node.name_en, node.name, ...(node.aliases || [])]
    .some((v) => v && String(v).trim() === n);
}

// Legacy name-only values (pre-2A listings) → canonical selection, via
// the alias-aware children?q= search. City may resolve to an adm1
// (governorate-as-city, e.g. Cairo) when no adm2 matches.
export async function resolveLegacySelection({ country, lang, city, district }) {
  if (!city && !district) return {};
  const params = { country, lang: lang || "ar", limit: 50 };
  let cityNode = null;
  if (city) {
    const { data } = await api.get("/locations/children", {
      params: { ...params, q: city, level: "adm1,adm2" },
    });
    const rows = Array.isArray(data) ? data : [];
    cityNode = rows.find((r) => r.level === "adm2" && exactNameMatch(r, city))
      || rows.find((r) => exactNameMatch(r, city))
      || rows.find((r) => r.level === "adm2")
      || rows[0]
      || null;
  }
  if (cityNode && district) {
    const { data } = await api.get("/locations/children", {
      params: { ...params, parent_id: cityNode.id, q: district, level: "adm3,city" },
    });
    const rows = Array.isArray(data) ? data : [];
    const distNode = rows.find((r) => exactNameMatch(r, district)) || rows[0] || null;
    if (distNode) return fetchSelectionById(distNode.id, country, lang);
  }
  if (cityNode) return fetchSelectionById(cityNode.id, country, lang);
  if (district) {
    const { data } = await api.get("/locations/children", {
      params: { ...params, q: district, level: "adm3,city" },
    });
    const rows = Array.isArray(data) ? data : [];
    const distNode = rows.find((r) => exactNameMatch(r, district)) || rows[0] || null;
    if (distNode) return fetchSelectionById(distNode.id, country, lang);
  }
  return {};
}

export default function LocationPicker({ country = "SA", value, onChange, cityFirst = false }) {
  const { t, lang } = useI18n();
  const { palette } = useThemeMode();
  const levels = levelsFor(country);
  const [openLevel, setOpenLevel] = useState(null);
  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [fetchError, setFetchError] = useState("");
  const [cityQ, setCityQ] = useState("");
  const [cityOptions, setCityOptions] = useState([]);
  const [cityLoading, setCityLoading] = useState(false);
  const [cascadeOpen, setCascadeOpen] = useState(false);
  const cityDebounceRef = useRef(null);
  const debounceRef = useRef(null);
  const requestRef = useRef(0);

  // Unmount: cancel pending debounced searches and invalidate any
  // in-flight children request so nothing fetches or setStates after
  // the picker is gone.
  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (cityDebounceRef.current) clearTimeout(cityDebounceRef.current);
    requestRef.current += 1;
  }, []);

  // Country switch resets: nodes from another country never display.
  const sel = useMemo(() => {
    const out = {};
    LOCATION_LEVELS.forEach((lvl) => {
      const node = value?.[lvl];
      if (node?.id && (!node.country || node.country === country)) out[lvl] = node;
    });
    return out;
  }, [value, country]);

  const fetchChildren = (lvl, q) => {
    const idx = levels.indexOf(lvl);
    const parent = idx > 0 ? sel[levels[idx - 1]] : null;
    const params = { lang: lang || "ar", country, limit: 800, level: lvl };
    if (parent?.id) params.parent_id = parent.id;
    if (q?.trim()) params.q = q.trim();
    const req = ++requestRef.current;
    setLoading(true);
    setFetchError("");
    api.get("/locations/children", { params })
      .then(async (r) => {
        let data = Array.isArray(r.data) ? r.data : [];
        // Smart widening — a parent may skip a layer (governorate whose
        // children are districts directly, city whose children are
        // villages). Only when browsing unfiltered.
        const widerByLevel = { adm2: "adm2,adm3", adm3: "adm3,city" };
        if (data.length === 0 && parent?.id && !q?.trim() && widerByLevel[lvl]) {
          const r2 = await api.get("/locations/children", {
            params: { ...params, level: widerByLevel[lvl] },
          });
          data = Array.isArray(r2.data) ? r2.data : [];
        }
        if (requestRef.current === req) setOptions(data);
      })
      .catch((e) => {
        if (requestRef.current !== req) return;
        const detail = `${e?.response?.status || ""} ${e?.message || ""}`.trim();
        setOptions([]);
        setFetchError(detail || "network error");
      })
      .finally(() => {
        if (requestRef.current === req) setLoading(false);
      });
  };

  useEffect(() => {
    if (!openLevel) return;
    setOptions([]);
    setQuery("");
    fetchChildren(openLevel, "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openLevel, country, lang]);

  // Search-in-list: server-side q= (alias-aware), debounced.
  const onQueryChange = (text) => {
    setQuery(text);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      if (openLevel) fetchChildren(openLevel, text);
    }, 300);
  };

  const handleCityPick = async (item) => {
    setCityQ("");
    setCityOptions([]);
    try {
      const sel2 = await fetchSelectionById(item.id, country, lang);
      if (Object.keys(sel2).length) { onChange?.(sel2); return; }
    } catch (_) { /* fall through to local pick */ }
    handlePick(item.level || "adm2", item);
  };

  const onCityQueryChange = (text) => {
    setCityQ(text);
    if (cityDebounceRef.current) clearTimeout(cityDebounceRef.current);
    if (text.trim().length < 2) { setCityOptions([]); return; }
    cityDebounceRef.current = setTimeout(async () => {
      setCityLoading(true);
      try {
        const { data } = await api.get("/locations/children", {
          params: {
            lang: lang || "ar", country, limit: 30,
            level: country === "EG" ? "adm2,adm3,city" : "adm2,adm3",
            q: text.trim(),
          },
        });
        setCityOptions(Array.isArray(data) ? data : []);
      } catch (_) {
        setCityOptions([]);
      } finally {
        setCityLoading(false);
      }
    }, 300);
  };

  const handlePick = (lvl, item) => {
    // Keep ancestors, set this level, clear descendants. A widened row
    // may carry a deeper level than the row it was picked from — store
    // it under its own level and fill ancestors from its path_ids only
    // when we already have them selected.
    const next = { ...sel };
    const i = levels.indexOf(lvl);
    for (let j = i; j < levels.length; j++) delete next[levels[j]];
    next[item.level || lvl] = item;
    onChange?.(next);
    setOpenLevel(null);
  };

  const handleClear = (lvl) => {
    const next = { ...sel };
    const i = levels.indexOf(lvl);
    for (let j = i; j < levels.length; j++) delete next[levels[j]];
    onChange?.(next);
  };

  const styles = makeStyles(palette);
  const showCascade = !cityFirst || cascadeOpen || !sel.adm2;
  return (
    <View>
      {cityFirst && (
        <View style={styles.row}>
          <Text style={styles.label}>{t("ابحث عن المدينة أو الحي")}</Text>
          <View style={styles.search}>
            <SearchIcon size={16} color={palette.textMuted} />
            <TextInput value={cityQ} onChangeText={onCityQueryChange}
              placeholder={t("اكتب اسم المدينة أو الحي…")}
              placeholderTextColor={palette.textSubtle}
              style={styles.searchInput} testID="location-city-search" />
            {cityLoading ? <ActivityIndicator size="small" color={palette.primary} /> : null}
          </View>
          {cityQ.trim().length >= 2 && (
            <View testID="location-city-results">
              {cityOptions.length === 0 && !cityLoading ? (
                <Text style={styles.empty}>{t("لا توجد نتائج")}</Text>
              ) : cityOptions.map((item) => (
                <TouchableOpacity key={item.id} onPress={() => handleCityPick(item)}
                  style={styles.option} testID={`location-city-opt-${item.id}`}>
                  <Text style={styles.optionText}>{item.name}</Text>
                  <Text style={{ fontSize: 11, color: palette.textMuted }}>
                    {labelFor(t, country, item.level || "adm2")}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
          <TouchableOpacity onPress={() => setCascadeOpen(v => !v)}
            testID="location-cascade-toggle"
            accessibilityState={{ expanded: showCascade }}>
            <Text style={{ fontSize: 12, fontWeight: "800", color: palette.primary, paddingVertical: 6 }}>
              {t("تصحيح يدوي حسب المنطقة والمدينة والحي")}
            </Text>
          </TouchableOpacity>
        </View>
      )}
      {showCascade && levels.map((lvl, i) => {
        const prevSelected = i === 0 || sel[levels[i - 1]];
        const node = sel[lvl];
        return (
          <View key={lvl} style={styles.row}>
            <Text style={styles.label}>{labelFor(t, country, lvl)}</Text>
            <View style={styles.chipRow}>
              <TouchableOpacity
                onPress={() => prevSelected && setOpenLevel(lvl)}
                disabled={!prevSelected}
                style={[styles.chip, !prevSelected && styles.chipDisabled]}
                testID={`location-picker-${lvl}`}
              >
                <MapPin size={14} color={palette.primary} />
                <Text style={[styles.chipText, !node && { color: palette.textSubtle }]} numberOfLines={1}>
                  {node?.name || t("اختر")}
                </Text>
                <ChevronDown size={16} color={palette.textMuted} />
              </TouchableOpacity>
              {node ? (
                <TouchableOpacity
                  onPress={() => handleClear(lvl)}
                  style={styles.clearBtn}
                  testID={`location-clear-${lvl}`}
                  accessibilityLabel={t("مسح الموقع")}
                >
                  <X size={15} color={palette.textMuted} />
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        );
      })}

      <Modal visible={!!openLevel} animationType="slide" transparent onRequestClose={() => setOpenLevel(null)}>
        <View style={styles.modalBg}>
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>{labelFor(t, country, openLevel || "adm2")}</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={() => setOpenLevel(null)} testID="location-picker-close">
                <X size={22} color={palette.text} />
              </TouchableOpacity>
            </View>
            <View style={styles.search}>
              <SearchIcon size={16} color={palette.textMuted} />
              <TextInput
                value={query}
                onChangeText={onQueryChange}
                placeholder={t("ابحث...")}
                placeholderTextColor={palette.textSubtle}
                style={styles.searchInput}
                testID="location-picker-search"
              />
              {loading ? <ActivityIndicator size="small" color={palette.primary} /> : null}
            </View>
            <FlatList
              data={options}
              keyExtractor={(it) => String(it.id)}
              {...FLAT_PERF}
              renderItem={({ item }) => {
                const isCur = sel[item.level || openLevel]?.id === item.id;
                return (
                  <TouchableOpacity
                    onPress={() => handlePick(openLevel, item)}
                    style={styles.option}
                    testID={`location-opt-${item.id}`}
                  >
                    <Text style={[styles.optionText, isCur && { color: palette.primary, fontWeight: "800" }]}>
                      {item.name}
                    </Text>
                    {isCur ? <Check size={16} color={palette.primary} /> : null}
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                loading ? (
                  <ActivityIndicator color={palette.primary} style={{ marginTop: 24 }} />
                ) : fetchError ? (
                  <View style={{ padding: 16 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 }}>
                      <TriangleAlert size={14} color="#dc2626" />
                      <Text style={{ fontSize: 12, color: "#dc2626", textAlign: "center" }}>{t("خطأ في الاتصال")}: {fetchError}</Text>
                    </View>
                  </View>
                ) : (
                  <Text style={styles.empty}>{t("لا توجد نتائج")}</Text>
                )
              }
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = (palette) => StyleSheet.create({
  row: { marginBottom: 10 },
  label: { fontSize: 12, color: palette.textMuted, marginBottom: 4, textAlign: "right" },
  chipRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  chip: {
    flex: 1, flexDirection: "row", alignItems: "center", gap: 8,
    backgroundColor: palette.surfaceCard, borderRadius: 14,
    paddingHorizontal: 12, paddingVertical: 12,
    borderWidth: 1, borderColor: palette.border,
  },
  chipDisabled: { opacity: 0.45 },
  chipText: { flex: 1, fontSize: 14, color: palette.text, textAlign: "right" },
  clearBtn: {
    width: 38, height: 44, alignItems: "center", justifyContent: "center",
    backgroundColor: palette.surfaceCard, borderRadius: 14,
    borderWidth: 1, borderColor: palette.border,
  },
  modalBg: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "flex-end" },
  sheet: {
    height: "78%", backgroundColor: palette.bg,
    borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 16,
  },
  sheetHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  sheetTitle: { fontSize: 18, fontWeight: "900", color: palette.text },
  search: {
    flexDirection: "row", alignItems: "center", gap: 8,
    backgroundColor: palette.surfaceCard, borderRadius: 14,
    paddingHorizontal: 12, paddingVertical: 10, marginBottom: 10,
    borderWidth: 1, borderColor: palette.border,
  },
  searchInput: { flex: 1, fontSize: 14, color: palette.text, paddingVertical: 0, textAlign: "right" },
  option: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    paddingVertical: 14, paddingHorizontal: 6,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border,
  },
  optionText: { fontSize: 15, color: palette.text, flex: 1, textAlign: "right" },
  empty: { textAlign: "center", color: palette.textMuted, paddingTop: 32 },
});
