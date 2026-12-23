import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, SafeAreaView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Camera, GeoJSONSource, Layer, Map } from "@maplibre/maplibre-react-native";
import { Search as SearchIcon } from "lucide-react-native";
import * as Location from "expo-location";
import api from "../api";
import { theme } from "../theme";
import { useNavigation } from "@react-navigation/native";
import { useI18n } from "../I18nContext";
import StandaloneFloatingTabBar from "../components/StandaloneFloatingTabBar";

const RIYADH = { lat: 24.7136, lng: 46.6753 };
const OSM_RASTER_STYLE = {
  version: 8,
  name: "Haraj Plus OSM",
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
  },
  layers: [{ id: "osm", type: "raster", source: "osm" }],
};

function coordOf(v, min, max) {
  if (typeof v !== "number" && !(typeof v === "string" && v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}
function validCoordinate(item) {
  return !!item && typeof item === "object" && !Array.isArray(item)
    && coordOf(item.lat, -90, 90) !== null && coordOf(item.lng, -180, 180) !== null;
}
function mapRowOf(item) {
  if (!validCoordinate(item)) return null;
  const id = typeof item.id === "number" && Number.isSafeInteger(item.id) && item.id > 0 ? String(item.id)
    : typeof item.id === "string" && item.id.trim() && item.id.length <= 128 ? item.id.trim() : null;
  if (!id) return null;
  return { id, lat: coordOf(item.lat, -90, 90), lng: coordOf(item.lng, -180, 180),
    title: typeof item.title === "string" ? item.title.slice(0, 200) : "",
    category: typeof item.category === "string" ? item.category.slice(0, 64) : "" };
}
const MAP_CATEGORIES = new Set(["", "cars", "realestate", "phones", "jobs", "services"]);

export default function MapScreen() {
  const { t } = useI18n();
  const nav = useNavigation();
  const cameraRef = useRef(null);
  const seqRef = useRef(0);
  const centeredRef = useRef("");
  const loadedRef = useRef(false);
  const [items, setItems] = useState([]);
  const [myPos, setMyPos] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [err, setErr] = useState(null);

  const [reloadTick, setReloadTick] = useState(0);
  useEffect(() => {
    const seq = ++seqRef.current;
    const timer = setTimeout(async () => {
      try {
        const params = { limit: 500 };
        if (MAP_CATEGORIES.has(category) && category) params.category = category;
        if (query.trim()) params.q = query.trim().slice(0, 120);
        const { data } = await api.get("/listings/map/nearby", { params });
        if (seq !== seqRef.current) return;
        const rows = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
        setItems(rows.slice(0, 500).map(mapRowOf).filter(Boolean));
        setErr(null);
      } catch (error) {
        if (seq !== seqRef.current) return;
        setErr("load_failed");
        if (!loadedRef.current) setItems([]);
      } finally {
        if (seq === seqRef.current) { loadedRef.current = true; setLoading(false); }
      }
    }, 350);
    return () => { clearTimeout(timer); if (seqRef.current === seq) seqRef.current++; };
  }, [category, query, reloadTick]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const permission = await Location.requestForegroundPermissionsAsync();
        if (!alive || !permission?.granted) return;
        const position = await Location.getCurrentPositionAsync({});
        const lat = coordOf(position?.coords?.latitude, -90, 90);
        const lng = coordOf(position?.coords?.longitude, -180, 180);
        if (alive && lat !== null && lng !== null) setMyPos({ lat, lng });
      } catch (_) {}
    })();
    return () => { alive = false; };
  }, []);

  const visibleItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return items.filter(item => {
      if (!validCoordinate(item)) return false;
      return !normalizedQuery || String(item.title || "").toLowerCase().includes(normalizedQuery) || String(item.category || "").toLowerCase().includes(normalizedQuery);
    });
  }, [items, query]);

  const collection = useMemo(() => ({
    type: "FeatureCollection",
    features: visibleItems.map((item, index) => ({
      type: "Feature",
      id: item.id,
      properties: {
        id: item.id,
        matched: Boolean(query.trim()),
        featured: index % 3 === 1,
        title: item.title || "",
      },
      geometry: { type: "Point", coordinates: [Number(item.lng), Number(item.lat)] },
    })),
  }), [query, visibleItems]);

  const center = useMemo(() => myPos || (visibleItems[0] ? { lat: Number(visibleItems[0].lat), lng: Number(visibleItems[0].lng) } : RIYADH), [myPos, visibleItems]);
  useEffect(() => {
    // Ease only for my position / first result — re-centering on every
    // filter change fought the user's own pan/zoom.
    const key = myPos ? `me:${center.lat},${center.lng}` : visibleItems[0] ? "first" : "";
    if (!key || centeredRef.current === key) return;
    centeredRef.current = key;
    try { cameraRef.current?.easeTo?.({ center: [center.lng, center.lat], zoom: 11, duration: 450, easing: "ease" }); } catch (_) {}
  }, [center.lat, center.lng, myPos, visibleItems]);

  const openListing = useCallback(event => {
    const feature = event?.nativeEvent?.features?.[0];
    // Phase 5 closure: a cluster press zooms in — it must never
    // navigate to a bogus listing id (the cluster's own feature id).
    if (feature?.properties?.point_count) {
      const coords = feature.geometry?.coordinates;
      const lng = Array.isArray(coords) ? coordOf(coords[0], -180, 180) : null;
      const lat = Array.isArray(coords) ? coordOf(coords[1], -90, 90) : null;
      if (lng !== null && lat !== null) { try { cameraRef.current?.easeTo?.({ center: [lng, lat], zoom: 13, duration: 450, easing: "ease" }); } catch (_) {} }
      return;
    }
    const rawId = feature?.properties?.id;
    const id = typeof rawId === "number" && Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId)
      : typeof rawId === "string" && rawId.trim() && rawId.length <= 128 ? rawId.trim() : null;
    if (id) { try { nav?.navigate?.("ListingDetail", { id }); } catch (_) {} }
  }, [nav]);

  if (loading) {
    return <View style={styles.center} testID="map-screen">
      <ActivityIndicator size="large" color={theme.colors.primary} />
      <Text style={styles.loadingText}>{t("جاري تحميل الخريطة...")}</Text>
    </View>;
  }

  const chips = [["", t("الكل")], ["cars", t("سيارات")], ["realestate", t("عقارات")], ["phones", t("جوالات")], ["jobs", t("وظائف")], ["services", t("خدمات")]];
  return <SafeAreaView style={styles.wrap} testID="map-screen">
    <View style={styles.header}>
      <Text style={styles.title}>{t("خريطة الإعلانات")}</Text>
      <Text style={styles.sub}>{visibleItems.length} {t("إعلان بالقرب منك")}</Text>
      <View style={styles.searchRow}>
        <SearchIcon size={16} color={theme.colors.primary} />
        <TextInput value={query} onChangeText={(v) => setQuery(typeof v === "string" ? v.slice(0, 120) : "")} placeholder={t("ابحث في الخريطة...")} placeholderTextColor="#94A3B8" style={styles.searchInput} testID="map-search-input" returnKeyType="search" maxLength={120} accessibilityLabel={t("ابحث في الخريطة...")} />
      </View>
      <View style={styles.chipsRow}>
        {chips.map(([value, label]) => <TouchableOpacity key={value || "all"} onPress={() => setCategory(MAP_CATEGORIES.has(value) ? value : "")} style={[styles.chip, category === value && styles.chipActive]} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: category === value }}><Text style={[styles.chipText, category === value && styles.chipTextActive]}>{label}</Text></TouchableOpacity>)}
      </View>
    </View>
    <View style={styles.mapWrap}>
      <Map mapStyle={OSM_RASTER_STYLE} style={styles.map} logo={false} attribution={true} compass scaleBar androidView="texture" onDidFailLoadingMap={() => setErr("map_load_failed")}>
        <Camera ref={cameraRef} initialViewState={{ center: [center.lng, center.lat], zoom: 11 }} />
        <GeoJSONSource id="listings" data={collection} onPress={openListing} cluster clusterRadius={48} clusterMaxZoomLevel={13} hitbox={{ top: 24, right: 24, bottom: 24, left: 24 }}>
          <Layer id="listing-cluster" type="circle" filter={["has", "point_count"]} paint={{ "circle-radius": ["step", ["get", "point_count"], 16, 10, 20, 50, 26], "circle-color": theme.colors.brandSky, "circle-opacity": 0.9, "circle-stroke-color": "#FFFFFF", "circle-stroke-width": 2 }} />
          <Layer id="listing-cluster-count" type="symbol" filter={["has", "point_count"]} layout={{ "text-field": ["get", "point_count_abbreviated"], "text-size": 12 }} paint={{ "text-color": "#FFFFFF" }} />
          <Layer id="listing-glow" type="circle" filter={["!", ["has", "point_count"]]} paint={{ "circle-radius": ["case", ["get", "matched"], 25, 18], "circle-color": ["case", ["get", "matched"], "#B5E61D", theme.colors.brandSky], "circle-opacity": 0.18, "circle-stroke-color": ["case", ["get", "matched"], "#B5E61D", theme.colors.brandSky], "circle-stroke-width": 2 }} />
          <Layer id="listing-core" type="circle" filter={["!", ["has", "point_count"]]} paint={{ "circle-radius": ["case", ["get", "matched"], 10, 7], "circle-color": ["case", ["get", "matched"], "#B5E61D", ["case", ["get", "featured"], "#FF8C00", "#FFFFFF"]], "circle-stroke-color": "#FF8C00", "circle-stroke-width": 2 }} />
        </GeoJSONSource>
        {myPos && <GeoJSONSource id="my-location" data={{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [myPos.lng, myPos.lat] } }}><Layer id="my-location-ring" type="circle" paint={{ "circle-radius": 15, "circle-color": theme.colors.brandSky, "circle-opacity": 0.22 }} /><Layer id="my-location-core" type="circle" paint={{ "circle-radius": 7, "circle-color": theme.colors.brandSky, "circle-stroke-color": "#FFFFFF", "circle-stroke-width": 3 }} /></GeoJSONSource>}
      </Map>
      {err ? <View style={styles.error}><Text style={styles.errorText}>{t("تعذر تحديث الخريطة، حاول مرة أخرى.")}</Text><TouchableOpacity onPress={() => { setErr(null); setReloadTick((n) => n + 1); }} accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")}><Text style={styles.errorText}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View>
      : visibleItems.length === 0 ? <View style={styles.error}><Text style={styles.errorText}>{t("لا توجد إعلانات في هذه المنطقة")}</Text></View> : null}
    </View>
    <StandaloneFloatingTabBar />
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: theme.colors.bg },
  center: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: theme.colors.bg },
  loadingText: { marginTop: 10, color: theme.colors.textMuted },
  header: { padding: 12, backgroundColor: theme.colors.surface, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  title: { fontSize: 16, fontWeight: "900", color: theme.colors.text, textAlign: "right" },
  sub: { fontSize: 11, color: theme.colors.textMuted, textAlign: "right", marginTop: 2 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "#F1F5F9", borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, marginTop: 8 },
  searchInput: { flex: 1, fontSize: 13, color: theme.colors.text, textAlign: "right", paddingVertical: 0 },
  chipsRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8, direction: "rtl" },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, backgroundColor: theme.colors.surfaceElevated, borderWidth: 1, borderColor: theme.colors.border },
  chipActive: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  chipText: { fontSize: 10, color: theme.colors.textMuted, fontWeight: "700" },
  chipTextActive: { color: theme.colors.primaryFg },
  mapWrap: { flex: 1, overflow: "hidden" },
  map: { flex: 1 },
  error: { position: "absolute", top: 12, alignSelf: "center", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: "rgba(127,29,29,0.92)" },
  errorText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
});
