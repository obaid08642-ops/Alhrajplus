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
//   fetchLocationDetail(id, country, lang) GET /locations/get/{id}
//   resolveLegacySelection({country, lang, city, district})
//                                 name-only legacy values → selection
import { useEffect, useMemo, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { View, Text, TouchableOpacity, Pressable, Modal, TextInput, FlatList, ActivityIndicator, StyleSheet } from "react-native";
import { ChevronDown, X, Search as SearchIcon, MapPin, Check, TriangleAlert } from "lucide-react-native";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import api from "../api";

// FlatList perf defaults — defined once at module scope (same values as
// MoreScreens/OtherScreens FLAT_PERF).

// Malformed props/contexts/rows (throwing getters, null, huge or
// wrong-typed values) must degrade per-field, never crash a screen;
// callbacks/api/navigation/alerts are best-effort, lists bounded.
const safeGet = (o, k) => { try { return o == null ? undefined : o[k]; } catch { return undefined; } };
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const strOf = (v, max = 500) => (typeof v === "string" ? v.slice(0, max)
    : (typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : ""));
const idOf = (v) => strOf(v, 128) || "0";
const numOf = (v) => {
    const n = typeof v === "number" ? v
        : (typeof v === "string" && v.trim() ? Number(v) : NaN);
    return Number.isFinite(n) ? n : null;
};
const clampOf = (v, lo, hi, fallback = null) => {
    const n = numOf(v);
    return n == null ? fallback : Math.min(hi, Math.max(lo, n));
};
const listOf = (v, scan = 200, show = 50) => {
    if (!Array.isArray(v)) return [];
    let len = 0;
    try { len = Math.min(v.length, scan); } catch { return []; }
    const out = [];
    for (let i = 0; i < len && out.length < show; i++) {
        let x; try { x = v[i]; } catch { continue; }
        out.push(x);
    }
    return out;
};
const callOf = (fn, ...args) => {
    try { return typeof fn === "function" ? fn(...args) : undefined; }
    catch { return undefined; }
};
const callbackOf = (fn, owner, ...args) => {
    try {
        if (typeof fn !== "function") return false;
        const r = fn.call(owner, ...args);
        if (r && typeof r.catch === "function") r.catch(() => {});
        return true;
    } catch { return false; }
};
const hookI18n = () => {
    try { return recOf(useI18n()); } catch { return {}; }
};
const makeTr = (i18n) => (key, max = 500) => {
    const k = strOf(key, max);
    try {
        const fn = safeGet(i18n, "t");
        const r = typeof fn === "function" ? fn.call(i18n, k) : k;
        return typeof r === "string" && r ? r.slice(0, max) : k;
    } catch { return k; }
};
const alertOf = (msg, msg2) => (msg2 === undefined
    ? showFeedback(strOf(msg, 1000))
    : showFeedback(strOf(msg, 200), strOf(msg2, 1000)));
const reqOf = (method, ...args) => {
    try {
        const fn = safeGet(api, method);
        if (typeof fn !== "function") return Promise.reject(new Error(method));
        return Promise.resolve(fn.call(api, ...args));
    } catch (e) { return Promise.reject(e); }
};
const detailOf = (e) => strOf(safeGet(safeGet(safeGet(e, "response"), "data"), "detail"), 500);
const dateOf = (v, dateOnly = false) => {
    try {
        if (typeof v !== "string" && typeof v !== "number") return "";
        const d = new Date(typeof v === "string" ? v.slice(0, 128) : v);
        if (!Number.isFinite(d.getTime())) return "";
        const r = dateOnly ? d.toLocaleDateString() : d.toLocaleString();
        return typeof r === "string" ? r.slice(0, 64) : "";
    } catch { return ""; }
};
const spreadOf = (v) => {
    const src = recOf(v); const out = {};
    let keys = [];
    try { keys = Object.keys(src).slice(0, 200); } catch { return out; }
    for (const k of keys) out[k] = safeGet(src, k);
    return out;
};
const boundedSetter = (setter, max) => (v) => {
    try { setter(strOf(v, max)); } catch { /* best-effort */ }
};
const safeSet = (setter, v) => { try { setter(v); } catch { /* best-effort */ } };
const navOf = (navigation, method, ...args) =>
    callbackOf(safeGet(navigation, method), navigation, ...args);
const moneyOf = (v) => {
    const n = clampOf(v, -1000000000000, 1000000000000);
    return n == null ? "" : n.toLocaleString();
};


const busyGuard = (ref) => {
    try {
        if (ref.current) return false;
        ref.current = true;
        return true;
    } catch { return true; }
};
const busyDone = (ref) => { try { ref.current = false; } catch { /* noop */ } };
const rowsOf = (v, scan, show, clean) =>
    listOf(v, scan, show).map(clean).filter(Boolean);
const hookTheme = () => {
    try { return recOf(useThemeMode()); } catch { return {}; }
};
const cleanNode = (node) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return null;
    const id = safeGet(node, "id");
    if (id == null || strOf(id, 128) === "") return null;
    const level = strOf(safeGet(node, "level"), 16);
    return {
        id: typeof id === "number" && Number.isFinite(id) ? id : strOf(id, 128),
        country: strOf(safeGet(node, "country"), 8),
        level: LOCATION_LEVELS.includes(level) ? level : "",
        kind: strOf(safeGet(node, "kind"), 64),
        parent_id: safeGet(node, "parent_id") == null ? null
            : strOf(safeGet(node, "parent_id"), 128),
        name: strOf(safeGet(node, "name"), 300),
        name_ar: strOf(safeGet(node, "name_ar"), 300),
        name_en: strOf(safeGet(node, "name_en"), 300),
        name_short_ar: strOf(safeGet(node, "name_short_ar"), 300),
    };
};
const cleanRows = (v, show = 100) =>
    rowsOf(v, 1000, show, cleanNode);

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
    const key = strOf(country, 8);
    const levels = safeGet(LEVELS_BY_COUNTRY, key);
    return Array.isArray(levels) ? levels.slice(0, 4)
        : LEVELS_BY_COUNTRY.default.slice(0, 4);
}

function labelFor(t, country, level) {
    const tr = typeof t === "function"
        ? (key) => {
            try {
                const r = t(key);
                return typeof r === "string" && r ? r.slice(0, 300) : key;
            } catch { return key; }
        }
        : (key) => key;
    const c = strOf(country, 8);
    const lvl = strOf(level, 16);
    if (c === "EG") {
        if (lvl === "adm1") return tr("المحافظة");
        if (lvl === "adm2") return tr("المدينة / المركز");
        if (lvl === "adm3") return tr("الحي / القسم");
        if (lvl === "city") return tr("القرية / المنطقة");
    }
    if (c === "AE" && lvl === "adm1") return tr("الإمارة");
    if (c === "QA" && lvl === "adm1") return tr("البلدية");
    if ((c === "KW" || c === "BH" || c === "OM") && lvl === "adm1") return tr("المحافظة");
    if (lvl === "adm1") return tr("المنطقة");
    if (lvl === "adm2") return tr("المدينة");
    if (lvl === "adm3") return tr("الحي");
    if (lvl === "city") return tr("القرية / المنطقة");
    return tr("الموقع");
}

export function leafNode(sel) {
    const rec = recOf(sel);
    return cleanNode(safeGet(rec, "city"))
        || cleanNode(safeGet(rec, "adm3"))
        || cleanNode(safeGet(rec, "adm2"))
        || cleanNode(safeGet(rec, "adm1"))
        || null;
}

function shortName(node) {
    const clean = cleanNode(node);
    if (!clean) return "";
    return clean.name_short_ar || clean.name_ar || clean.name || "";
}

// IDs + legacy name snapshots for posting / buy-request / saved-search
// payloads. The server re-derives snapshots from IDs; names are sent too
// so name-only consumers (drafts, discovery preview) keep working.
export function selectionIds(sel) {
    const rec = recOf(sel);
    const adm1 = cleanNode(safeGet(rec, "adm1"));
    const adm2 = cleanNode(safeGet(rec, "adm2"));
    const adm3 = cleanNode(safeGet(rec, "adm3"));
    const leaf = leafNode(rec);
    return {
        region_id: adm1 ? adm1.id : null,
        city_id: adm2 ? adm2.id : null,
        district_id: adm3 ? adm3.id : null,
        location_id: leaf ? leaf.id : null,
        region: shortName(adm1),
        city: shortName(adm2) || shortName(adm1),
        district: shortName(adm3) || shortName(safeGet(rec, "city")),
    };
}

export function selectionPathLabel(sel) {
    const rec = recOf(sel);
    return LOCATION_LEVELS
        .map((lvl) => {
            const node = cleanNode(safeGet(rec, lvl));
            return node ? node.name : "";
        })
        .filter(Boolean)
        .join(" › ")
        .slice(0, 1000);
}

// path: array of public nodes (root → leaf) from /locations/path, or a
// listing's stored location_path ({id, level, kind, name_ar, name_en}).
export function selectionFromPath(path, lang) {
    const sel = {};
    const cleanLang = strOf(lang, 16);
    for (const raw of listOf(path, 50, 20)) {
        const node = cleanNode(raw);
        if (!node || !node.level) continue;
        sel[node.level] = {
            ...node,
            name: node.name || (cleanLang === "ar" ? node.name_ar : node.name_en)
                || node.name_ar || node.name_en || "",
        };
    }
    return sel;
}

export async function fetchSelectionById(id, country, lang) {
    const cleanId = strOf(id, 128).trim();
    if (!cleanId) return {};
    try {
        const res = await reqOf("get",
            `/locations/path/${encodeURIComponent(cleanId)}`, {
                params: { country: strOf(country, 8),
                    lang: strOf(lang, 16) || "ar" },
            });
        return selectionFromPath(safeGet(res, "data"), lang);
    } catch { return {}; }
}

// Canonical node detail (web LocationsPanel showDetail parity, here
// user-facing): confirms the selected leaf still exists/active in
// this country and carries its level + ancestor path ids.
export async function fetchLocationDetail(id, country, lang) {
    const cleanId = strOf(id, 128).trim();
    if (!cleanId) return null;
    try {
        const res = await reqOf("get",
            `/locations/get/${encodeURIComponent(cleanId)}`, {
                params: { country_code: strOf(country, 8),
                    lang: strOf(lang, 16) || "ar" },
            });
        const d = recOf(safeGet(res, "data"));
        const node = cleanNode(d);
        if (!node) return null;
        return {
            ...node,
            name: node.name || (strOf(lang, 16) === "ar"
                ? node.name_ar : node.name_en) || node.name_ar || node.name_en,
            path_ids: listOf(safeGet(d, "path_ids"), 20, 10)
                .map((x) => strOf(x, 128)).filter(Boolean),
        };
    } catch { return null; }
}

function exactNameMatch(node, name) {
    const n = strOf(name, 300).trim();
    if (!n || !node || typeof node !== "object") return false;
    const aliases = listOf(safeGet(node, "aliases"), 50, 20);
    const values = [safeGet(node, "name_ar"), safeGet(node, "name_short_ar"),
        safeGet(node, "name_en"), safeGet(node, "name"), ...aliases];
    return values.some((v) => strOf(v, 300).trim() === n && n !== "");
}

// Legacy name-only values (pre-2A listings) → canonical selection, via
// the alias-aware children?q= search. City may resolve to an adm1
// (governorate-as-city, e.g. Cairo) when no adm2 matches.
export async function resolveLegacySelection(props) {
    const pr = recOf(props);
    const country = strOf(safeGet(pr, "country"), 8);
    const lang = strOf(safeGet(pr, "lang"), 16) || "ar";
    const city = strOf(safeGet(pr, "city"), 300).trim();
    const district = strOf(safeGet(pr, "district"), 300).trim();
    if (!city && !district) return {};
    const params = { country, lang, limit: 50 };
    const fetchRows = async (extra) => {
        try {
            const res = await reqOf("get", "/locations/children",
                { params: { ...params, ...extra } });
            return cleanRows(safeGet(res, "data"), 50);
        } catch { return []; }
    };
    let cityNode = null;
    if (city) {
        const rows = await fetchRows({ q: city, level: "adm1,adm2" });
        cityNode = rows.find((r) => r.level === "adm2" && exactNameMatch(r, city))
            || rows.find((r) => exactNameMatch(r, city))
            || rows.find((r) => r.level === "adm2")
            || rows[0]
            || null;
    }
    if (cityNode && district) {
        const rows = await fetchRows({ parent_id: cityNode.id,
            q: district, level: "adm3,city" });
        const distNode = rows.find((r) => exactNameMatch(r, district))
            || rows[0] || null;
        if (distNode) return fetchSelectionById(distNode.id, country, lang);
    }
    if (cityNode) return fetchSelectionById(cityNode.id, country, lang);
    if (district) {
        const rows = await fetchRows({ q: district, level: "adm3,city" });
        const distNode = rows.find((r) => exactNameMatch(r, district))
            || rows[0] || null;
        if (distNode) return fetchSelectionById(distNode.id, country, lang);
    }
    return {};
}

export default function LocationPicker(props) {
  const pr = recOf(props);
  const country = strOf(safeGet(pr, "country"), 8) || "SA";
  const value = safeGet(pr, "value");
  const onChange = safeGet(pr, "onChange");
  const onComplete = safeGet(pr, "onComplete");
  // One search box by default everywhere (web mirror); cascade is
  // correction-only behind its toggle, never shown alongside search.
  const cityFirst = safeGet(pr, "cityFirst") !== false;
  const i18n = hookI18n();
  const t = makeTr(i18n);
  const lang = strOf(safeGet(i18n, "lang"), 16) || "ar";
  const themeRec = hookTheme();
  const rawPalette = recOf(safeGet(themeRec, "palette"));
  const palette = {};
  for (const key of ["text", "textMuted", "textSubtle", "primary",
      "surfaceCard", "border", "bg"]) {
      palette[key] = strOf(safeGet(rawPalette, key), 64) || undefined;
  }
  const levels = levelsFor(country);
  const [openLevelRaw, setOpenLevelRaw] = useState(null);
  const [optionsRaw, setOptionsRaw] = useState([]);
  const [loadingRaw, setLoadingRaw] = useState(false);
  const [queryRaw, setQueryRaw] = useState("");
  const [fetchErrorRaw, setFetchErrorRaw] = useState("");
  const [cityQRaw, setCityQRaw] = useState("");
  const [cityOptionsRaw, setCityOptionsRaw] = useState([]);
  const [cityLoadingRaw, setCityLoadingRaw] = useState(false);
  const [cascadeOpenRaw, setCascadeOpenRaw] = useState(false);
  const openLevel = LOCATION_LEVELS.includes(openLevelRaw)
      ? openLevelRaw : null;
  const setOpenLevel = (v) => safeSet(setOpenLevelRaw,
      LOCATION_LEVELS.includes(v) ? v : null);
  const options = cleanRows(optionsRaw, 200);
  const setOptions = (v) => safeSet(setOptionsRaw, v);
  const loading = loadingRaw === true;
  const setLoading = (v) => safeSet(setLoadingRaw, v === true);
  const query = strOf(queryRaw, 200);
  const setQuery = boundedSetter(setQueryRaw, 200);
  const fetchError = strOf(fetchErrorRaw, 300);
  const setFetchError = boundedSetter(setFetchErrorRaw, 300);
  const cityQ = strOf(cityQRaw, 200);
  const setCityQ = boundedSetter(setCityQRaw, 200);
  const cityOptions = cleanRows(cityOptionsRaw, 30);
  const setCityOptions = (v) => safeSet(setCityOptionsRaw, v);
  const cityLoading = cityLoadingRaw === true;
  const setCityLoading = (v) => safeSet(setCityLoadingRaw, v === true);
  const cascadeOpen = cascadeOpenRaw === true;
  const setCascadeOpen = (v) => safeSet(setCascadeOpenRaw,
      typeof v === "function" ? v(cascadeOpen) === true : v === true);
  const cityDebounceRef = useRef(null);
  const debounceRef = useRef(null);
  const requestRef = useRef(0);
  const pickRef = useRef(false);

  // Unmount: cancel pending debounced searches and invalidate any
  // in-flight children request so nothing fetches or setStates after
  // the picker is gone.
  useEffect(() => () => {
    try {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        if (cityDebounceRef.current) clearTimeout(cityDebounceRef.current);
        requestRef.current = clampOf(requestRef.current, 0, 1000000, 0) + 1;
    } catch { /* noop */ }
  }, []);

  // Country switch resets: nodes from another country never display.
  const sel = useMemo(() => {
    const out = {};
    const rec = recOf(value);
    for (const lvl of LOCATION_LEVELS) {
      const node = cleanNode(safeGet(rec, lvl));
      if (node && (!node.country || node.country === country)) {
          out[lvl] = node;
      }
    }
    return out;
  }, [value, country]);

  const [detailRaw, setDetailRaw] = useState(null);
  const leaf = leafNode(sel);
  const leafId = leaf ? strOf(leaf.id, 128) : "";
  useEffect(() => {
    if (!leafId) { safeSet(setDetailRaw, null); return undefined; }
    let alive = true;
    fetchLocationDetail(leafId, country, lang).then((d) => {
      if (alive) safeSet(setDetailRaw, d);
    });
    return () => { alive = false; };
  }, [leafId, country, lang]);
  const detail = detailRaw && strOf(safeGet(detailRaw, "id"), 128) === leafId
      ? detailRaw : null;

  const fetchChildren = (lvl, q) => {
    const cleanLvl = LOCATION_LEVELS.includes(lvl) ? lvl : "adm1";
    const cleanQ = strOf(q, 200);
    const idx = levels.indexOf(cleanLvl);
    const parent = idx > 0 ? sel[levels[idx - 1]] : null;
    const params = { lang, country, limit: 800, level: cleanLvl };
    if (parent && parent.id != null) params.parent_id = parent.id;
    if (cleanQ.trim()) params.q = cleanQ.trim();
    const req = clampOf(requestRef.current, 0, 1000000, 0) + 1;
    try { requestRef.current = req; } catch { /* noop */ }
    setLoading(true);
    setFetchError("");
    reqOf("get", "/locations/children", { params })
      .then(async (r) => {
        let data = cleanRows(safeGet(r, "data"), 200);
        // Smart widening — a parent may skip a layer (governorate whose
        // children are districts directly, city whose children are
        // villages). Only when browsing unfiltered.
        const widerByLevel = { adm2: "adm2,adm3", adm3: "adm3,city" };
        if (data.length === 0 && parent && parent.id != null
            && !cleanQ.trim() && safeGet(widerByLevel, cleanLvl)) {
          try {
              const r2 = await reqOf("get", "/locations/children", {
                params: { ...params, level: widerByLevel[cleanLvl] },
              });
              data = cleanRows(safeGet(r2, "data"), 200);
          } catch { data = []; }
        }
        if (requestRef.current === req) setOptions(data);
      })
      .catch((e) => {
        if (requestRef.current !== req) return;
        const status = strOf(safeGet(safeGet(e, "response"), "status"), 16);
        const message = strOf(safeGet(e, "message"), 200);
        const detail = `${status} ${message}`.trim();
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
    const cleanText = strOf(text, 200);
    setQuery(cleanText);
    try {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => {
          if (openLevel) fetchChildren(openLevel, cleanText);
        }, 300);
    } catch { /* noop */ }
  };

  const emitChange = (next) => callbackOf(onChange, undefined, next);

  const handlePick = (lvl, item) => {
    // Keep ancestors, set this level, clear descendants. A widened row
    // may carry a deeper level than the row it was picked from — store
    // it under its own level and fill ancestors from its path_ids only
    // when we already have them selected.
    const cleanItem = cleanNode(item);
    if (!cleanItem) return;
    const cleanLvl = LOCATION_LEVELS.includes(lvl) ? lvl : "adm1";
    const next = { ...sel };
    const i = levels.indexOf(cleanLvl);
    for (let j = Math.max(0, i); j < levels.length; j++) {
        delete next[levels[j]];
    }
    next[cleanItem.level || cleanLvl] = cleanItem;
    emitChange(next);
    // Advance: open the next level immediately instead of closing
    // and making the user hunt for the next field. A widened row
    // (deeper than the level picked from) completes the cascade.
    const pickedLevel = cleanItem.level || cleanLvl;
    const pickedIdx = levels.indexOf(pickedLevel);
    const nextLevel = pickedIdx >= 0 ? levels[pickedIdx + 1] : null;
    if (nextLevel && pickedLevel === cleanLvl) {
      setOpenLevel(nextLevel);
    } else {
      setOpenLevel(null);
      callbackOf(onComplete, undefined, next);
    }
  };

  const handleCityPick = async (item) => {
    const cleanItem = cleanNode(item);
    if (!cleanItem || !busyGuard(pickRef)) return;
    setCityQ("");
    setCityOptions([]);
    try {
      const sel2 = await fetchSelectionById(cleanItem.id, country, lang);
      if (Object.keys(sel2).length) {
        emitChange(sel2);
        callbackOf(onComplete, undefined, sel2);
        return;
      }
    } catch { /* fall through to local pick */ }
    finally { busyDone(pickRef); }
    handlePick(cleanItem.level || "adm2", cleanItem);
  };

  const onCityQueryChange = (text) => {
    const cleanText = strOf(text, 200);
    setCityQ(cleanText);
    setFetchError("");
    try {
        if (cityDebounceRef.current) {
            clearTimeout(cityDebounceRef.current);
        }
    } catch { /* noop */ }
    if (cleanText.trim().length < 2) { setCityOptions([]); return; }
    try {
        cityDebounceRef.current = setTimeout(async () => {
          setCityLoading(true);
          try {
            const res = await reqOf("get", "/locations/children", {
              params: {
                lang, country, limit: 30,
                level: country === "EG" ? "adm2,adm3,city" : "adm2,adm3",
                q: cleanText.trim(),
              },
            });
            setCityOptions(cleanRows(safeGet(res, "data"), 30));
          } catch {
            setCityOptions([]);
            setFetchError(connErrorText);
          } finally {
            setCityLoading(false);
          }
        }, 300);
    } catch { /* noop */ }
  };

  const handleClear = (lvl) => {
    const cleanLvl = LOCATION_LEVELS.includes(lvl) ? lvl : "adm1";
    const next = { ...sel };
    const i = levels.indexOf(cleanLvl);
    for (let j = Math.max(0, i); j < levels.length; j++) {
        delete next[levels[j]];
    }
    emitChange(next);
  };

  const styles = makeStyles(palette);
  const showCascade = !cityFirst || cascadeOpen;
  const citySearchTitle = t("ابحث عن المدينة أو الحي");
  const citySearchPlaceholder = t("اكتب اسم المدينة أو الحي…");
  const noResultsText = t("لا توجد نتائج");
  const noResultsText2 = t("لا توجد نتائج");
  const cascadeToggleText = t("تصحيح يدوي حسب المنطقة والمدينة والحي");
  const chooseText = t("اختر");
  const clearLabel = t("مسح الموقع");
  const closeLabel = t("إغلاق");
  const searchPlaceholder = t("ابحث...");
  const connErrorText = t("خطأ في الاتصال");
  const toggleCascade = () => setCascadeOpen((v) => !v);
  const closeModal = () => setOpenLevel(null);

  return (
    <View>
      {cityFirst && (
        <View style={styles.row}>
          <Text style={styles.label} accessibilityRole="header"
              accessibilityLabel={citySearchTitle}>{citySearchTitle}</Text>
          <View style={styles.search}>
            <SearchIcon size={18} color={palette.textMuted} />
            <TextInput value={cityQ} onChangeText={onCityQueryChange}
              accessibilityLabel={citySearchPlaceholder}
              placeholder={citySearchPlaceholder}
              placeholderTextColor={palette.textSubtle}
              style={styles.searchInput} testID="location-city-search" />
            {cityLoading ? <ActivityIndicator size="small" color={palette.primary} /> : null}
          </View>
          {cityQ.trim().length >= 2 && (
            <View testID="location-city-results">
              {cityOptions.length === 0 && !cityLoading ? (
                <Text style={[styles.empty, fetchError && { color: palette.danger }]} accessibilityRole="text"
                    accessibilityLabel={fetchError ? connErrorText : noResultsText}>{fetchError ? connErrorText : noResultsText}</Text>
              ) : cityOptions.map((item) => (
                <TouchableOpacity key={item.id} onPress={() => handleCityPick(item)}
                  accessibilityRole="button"
                  accessibilityLabel={item.name}
                  accessibilityState={{ disabled: false }}
                  style={styles.option} testID={`location-city-opt-${item.id}`}>
                  <Text style={styles.optionText} accessibilityRole="text"
                    accessibilityLabel={item.name}>{item.name}</Text>
                  <Text style={{ fontSize: 12, color: palette.textMuted }}>
                    {labelFor(t, country, item.level || "adm2")}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
          {sel.adm2 ? (
            <View testID="location-selected-summary" style={styles.chipRow}>
              <MapPin size={16} color={palette.primary} />
              <Text style={[styles.chipText, { flex: 1 }]} numberOfLines={1}>
                {[sel.adm1, sel.adm2, sel.adm3, sel.city].filter(Boolean)
                  .map((n) => n.name || n.name_short_ar || n.name_ar || "").filter(Boolean).join(" ← ")}
              </Text>
              <TouchableOpacity onPress={() => handleClear("adm1")}
                testID="location-selected-clear" accessibilityRole="button"
                accessibilityLabel={clearLabel} style={styles.clearBtn}>
                <Text style={{ color: palette.textMuted, fontSize: 14 }}>×</Text>
              </TouchableOpacity>
            </View>
          ) : null}
          <TouchableOpacity onPress={toggleCascade}
            testID="location-cascade-toggle"
            accessibilityRole="button"
            accessibilityLabel={cascadeToggleText}
            accessibilityState={{ expanded: cascadeOpen }}>
            <Text style={{ fontSize: 14, fontWeight: "700", color: palette.primaryText, paddingVertical: 14 }}
              accessibilityRole="text" accessibilityLabel={cascadeToggleText}>
              {cascadeToggleText}
            </Text>
          </TouchableOpacity>
        </View>
      )}
      {showCascade && levels.map((lvl, i) => {
        const prevSelected = i === 0 || sel[levels[i - 1]];
        const node = sel[lvl];
        return (
          <View key={lvl} style={styles.row}>
            <Text style={styles.label} accessibilityRole="header"
              accessibilityLabel={labelFor(t, country, lvl)}>{labelFor(t, country, lvl)}</Text>
            <View style={styles.chipRow}>
              <TouchableOpacity
                onPress={() => prevSelected && setOpenLevel(lvl)}
                disabled={!prevSelected}
                accessibilityRole="button"
                accessibilityLabel={labelFor(t, country, lvl)}
                accessibilityState={{ disabled: !prevSelected,
                    expanded: openLevel === lvl }}
                style={[styles.chip, !prevSelected && styles.chipDisabled]}
                testID={`location-picker-${lvl}`}
              >
                <MapPin size={16} color={palette.primary} />
                <Text style={[styles.chipText, !node && { color: palette.textSubtle }]} numberOfLines={1}
                  accessibilityRole="text"
                  accessibilityLabel={node ? node.name : chooseText}>
                  {node ? node.name : chooseText}
                </Text>
                <ChevronDown size={18} color={palette.textMuted} />
              </TouchableOpacity>
              {node ? (
                <TouchableOpacity
                  onPress={() => handleClear(lvl)}
                  style={styles.clearBtn}
                  testID={`location-clear-${lvl}`}
                  accessibilityRole="button"
                  accessibilityLabel={clearLabel}
                  accessibilityState={{ disabled: false }}
                >
                  <X size={18} color={palette.textMuted} />
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        );
      })}

      {detail ? (
        <Text testID="location-detail" accessibilityRole="text"
          accessibilityLabel={strOf(safeGet(detail, "name"), 300)}
          style={{ fontSize: 12, color: palette.textMuted, marginBottom: 10, textAlign: "auto" }}>
          {strOf(safeGet(detail, "name"), 300)}
          {safeGet(detail, "level") ? ` · ${labelFor(t, country, strOf(safeGet(detail, "level"), 32))}` : ""}
        </Text>
      ) : null}

      <Modal visible={!!openLevel} animationType="slide" transparent onRequestClose={closeModal}>
        <View style={styles.modalBg}>
          <Pressable accessibilityRole="button" accessibilityLabel={closeLabel}
            onPress={closeModal}
            style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle} accessibilityRole="header"
                accessibilityLabel={labelFor(t, country, openLevel || "adm2")}>{labelFor(t, country, openLevel || "adm2")}</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={closeLabel}
                accessibilityState={{ disabled: false }} style={styles.closeBtn}
                onPress={closeModal} testID="location-picker-close">
                <X size={24} color={palette.text} />
              </TouchableOpacity>
            </View>
            <View style={styles.search}>
              <SearchIcon size={18} color={palette.textMuted} />
              <TextInput
                value={query}
                onChangeText={onQueryChange}
                accessibilityLabel={searchPlaceholder}
                placeholder={searchPlaceholder}
                placeholderTextColor={palette.textSubtle}
                style={styles.searchInput}
                testID="location-picker-search"
              />
              {loading ? <ActivityIndicator size="small" color={palette.primary} /> : null}
            </View>
            <FlatList
              data={options}
              keyExtractor={(it) => strOf(safeGet(it, "id"), 128)}
              {...FLAT_PERF}
              renderItem={({ item }) => {
                const cleanItem = cleanNode(item);
                if (!cleanItem) return null;
                const curNode = sel[cleanItem.level || openLevel];
                const isCur = Boolean(curNode)
                    && strOf(curNode.id, 128) === strOf(cleanItem.id, 128);
                return (
                  <TouchableOpacity
                    onPress={() => handlePick(openLevel, cleanItem)}
                    accessibilityRole="button"
                    accessibilityLabel={cleanItem.name}
                    accessibilityState={{ selected: isCur }}
                    style={styles.option}
                    testID={`location-opt-${cleanItem.id}`}
                  >
                    <Text style={[styles.optionText, isCur && { color: palette.primaryText, fontWeight: "800" }]}
                      accessibilityRole="text"
                      accessibilityLabel={cleanItem.name}>
                      {cleanItem.name}
                    </Text>
                    {isCur ? <Check size={18} color={palette.primary} /> : null}
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                loading ? (
                  <ActivityIndicator color={palette.primary} style={{ marginTop: 24 }} />
                ) : fetchError ? (
                  <View style={{ padding: 16 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 }}>
                      <TriangleAlert size={16} color={palette.danger} />
                      <Text style={{ fontSize: 12, color: palette.danger, textAlign: "center" }}
                      accessibilityRole="alert" accessibilityLabel={connErrorText}>{connErrorText}</Text>
                    </View>
                    <TouchableOpacity accessibilityRole="button" testID="location-picker-retry"
                      accessibilityLabel={t("إعادة المحاولة")}
                      onPress={() => openLevel && fetchChildren(openLevel, query)}
                      style={styles.retryBtn}>
                      <Text style={{ color: palette.primaryText, fontWeight: "700", fontSize: 14 }}>{t("إعادة المحاولة")}</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <Text style={styles.empty} accessibilityRole="text"
                    accessibilityLabel={noResultsText2}>{noResultsText2}</Text>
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
  label: { fontSize: 14, fontWeight: "700", color: palette.text, marginBottom: 6, textAlign: "auto" },
  closeBtn: { width: 44, height: 44, borderRadius: 999, alignItems: "center", justifyContent: "center", backgroundColor: palette.surfaceCard },
  retryBtn: { minHeight: 48, alignSelf: "center", justifyContent: "center", paddingHorizontal: 16, marginTop: 8 },
  chipRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  chip: {
    flex: 1, flexDirection: "row", alignItems: "center", gap: 8,
    backgroundColor: palette.surfaceCard, borderRadius: 14,
    paddingHorizontal: 14, minHeight: 52,
    borderWidth: 1, borderColor: palette.border,
  },
  chipDisabled: { opacity: 0.45 },
  chipText: { flex: 1, fontSize: 14, color: palette.text, textAlign: "auto" },
  clearBtn: {
    width: 44, height: 44, alignItems: "center", justifyContent: "center",
    backgroundColor: palette.surfaceCard, borderRadius: 14,
    borderWidth: 1, borderColor: palette.border,
  },
  modalBg: { flex: 1, backgroundColor: palette.mediaOverlay, justifyContent: "flex-end" },
  sheet: {
    height: "78%", backgroundColor: palette.bg,
    borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 16,
  },
  sheetHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  sheetTitle: { fontSize: 18, fontWeight: "900", color: palette.text },
  search: {
    flexDirection: "row", alignItems: "center", gap: 8,
    backgroundColor: palette.surfaceCard, borderRadius: 14,
    paddingHorizontal: 14, minHeight: 52, marginBottom: 10,
    borderWidth: 1, borderColor: palette.border,
  },
  searchInput: { flex: 1, fontSize: 16, minHeight: 48, color: palette.text, paddingVertical: 0, textAlign: "auto" },
  option: {
    flexDirection: "row", justifyContent: "space-between", alignItems: "center",
    minHeight: 52, paddingHorizontal: 6,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border,
  },
  optionText: { fontSize: 16, color: palette.text, flex: 1, textAlign: "auto" },
  empty: { textAlign: "center", color: palette.textMuted, paddingTop: 32 },
});
