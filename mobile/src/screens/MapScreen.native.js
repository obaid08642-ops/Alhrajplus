import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Camera, GeoJSONSource, Layer, Map } from "@maplibre/maplibre-react-native";
import { Search as SearchIcon } from "lucide-react-native";
import * as Location from "expo-location";
import api from "../api";
import { useThemeMode } from "../ThemeContext";
import { font } from "../theme";
import { useNavigation } from "@react-navigation/native";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import StandaloneFloatingTabBar from "../components/StandaloneFloatingTabBar";
import {
  cleanMapPins, countryCenter, isTimeoutError, mapParams, tileStyleUrl,
  MAP_STYLE_DEFAULT_URL,
} from "../reelsMap";
import { majorToMinor } from "../currency";

// S19: OpenFreeMap vector style (production, free, no key;
// attribution via MapLibre). Never tile.openstreetmap.org.
function coordOf(v, min, max) {
  if (typeof v !== "number" && !(typeof v === "string" && v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export default function MapScreen() {
  const { palette } = useThemeMode();
  const styles = makeStyles(palette);
  const { t } = useI18n();
  const nav = useNavigation();
  const countryCtx = useCountry();
  const country = typeof countryCtx?.country === "string" ? countryCtx.country : "";
  const cameraRef = useRef(null);
  const seqRef = useRef(0);
  const centeredRef = useRef("");
  const loadedRef = useRef(false);
  const [items, setItems] = useState([]);
  const [myPos, setMyPos] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [cityId, setCityId] = useState("");
  const [categories, setCategories] = useState([]);
  const [cities, setCities] = useState([]);
  const [bounds, setBounds] = useState(null);
  const [radiusKm, setRadiusKm] = useState(0);
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [tiles, setTiles] = useState(undefined);
  const [center, setCenter] = useState(null);
  const [coverage, setCoverage] = useState(null);
  const [err, setErr] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    api.get("/meta/categories", { params: country ? { country_code: country } : {} })
      .then(({ data }) => {
        if (!alive) return;
        const rows = Array.isArray(data?.items) ? data.items : [];
        setCategories(rows.filter((c) => c && typeof c.id === "string").slice(0, 50)
          .map((c) => ({ id: c.id, name: String(c.name_ar || c.name || "").slice(0, 60) })));
      }).catch(() => { if (alive) setCategories([]); });
    api.get("/locations/children", {
      params: { ...(country ? { country } : {}), level: "adm2", limit: 200 },
    }).then(({ data }) => {
      if (!alive) return;
      const rows = Array.isArray(data?.items) ? data.items : [];
      setCities(rows.filter((c) => c && typeof c.id === "string").slice(0, 100)
        .map((c) => ({ id: c.id, name: String(c.name_ar || c.name || "").slice(0, 60) })));
    }).catch(() => { if (alive) setCities([]); });
    return () => { alive = false; };
  }, [country]);

  useEffect(() => {
    const seq = ++seqRef.current;
    const timer = setTimeout(async () => {
      try {
        const near = myPos && radiusKm > 0
          ? { lat: myPos.lat, lng: myPos.lng, radius_km: radiusKm } : null;
        const toMinor = (v) => {
          const n = Number(v);
          return v !== "" && Number.isFinite(n) && n >= 0
            ? majorToMinor(n, country) : undefined;
        };
        const params = mapParams({
          country, categoryId: categoryId || undefined,
          cityId: cityId || undefined, q: query,
          bounds: near ? null : bounds, near,
          minPriceMinor: toMinor(minPrice), maxPriceMinor: toMinor(maxPrice),
        });
        const { data } = await api.get("/listings/map/nearby", { params, timeout: 15000 });
        if (seq !== seqRef.current) return;
        if (!data || !Array.isArray(data.items)) {
          setErr("load_failed");
          if (!loadedRef.current) setItems([]);
          return;
        }
        setItems(cleanMapPins(data.items));
        setTiles(data.tiles && typeof data.tiles === "object" ? data.tiles : undefined);
        setCenter(data.center && typeof data.center === "object" ? data.center : null);
        setCoverage(data.coverage && typeof data.coverage === "object" ? data.coverage : null);
        setErr(null);
      } catch (error) {
        if (seq !== seqRef.current) return;
        setErr(isTimeoutError(error) ? "timeout" : "load_failed");
        if (!loadedRef.current) setItems([]);
      } finally {
        if (seq === seqRef.current) { loadedRef.current = true; setLoading(false); }
      }
    }, 350);
    return () => { clearTimeout(timer); if (seqRef.current === seq) seqRef.current++; };
  }, [categoryId, cityId, query, bounds, radiusKm, minPrice, maxPrice,
    myPos, country, reloadTick]);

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

  const styleUrl = tileStyleUrl(tiles) || null;
  const collection = useMemo(() => ({
    type: "FeatureCollection",
    features: items.map((item) => ({
      type: "Feature",
      id: item.id,
      properties: {
        id: item.id,
        title: item.title || "",
        price_label: item.price !== null && item.price > 0
          ? `${item.price.toLocaleString()} ${item.currency_code}` : "",
        distance_km: item.distance_km,
      },
      geometry: { type: "Point", coordinates: [item.lng, item.lat] },
    })),
  }), [items]);

  const fallbackCenter = countryCenter(country);
  const centerPoint = myPos
    || (center && coordOf(center.lat, -90, 90) !== null
      ? { lat: center.lat, lng: center.lng } : null)
    || (fallbackCenter ? { lat: fallbackCenter.lat, lng: fallbackCenter.lng } : null)
    || { lat: 24.7136, lng: 46.6753 };
  const centerZoom = myPos ? 12
    : (center && Number.isFinite(center.zoom) ? center.zoom
      : fallbackCenter ? fallbackCenter.zoom : 6);
  useEffect(() => {
    const key = myPos ? `me:${centerPoint.lat},${centerPoint.lng}`
      : center ? `c:${centerPoint.lat},${centerPoint.lng}` : "";
    if (!key || centeredRef.current === key) return;
    centeredRef.current = key;
    try {
      cameraRef.current?.easeTo?.({
        center: [centerPoint.lng, centerPoint.lat],
        zoom: centerZoom, duration: 450, easing: "ease",
      });
    } catch (_) {}
  }, [centerPoint.lat, centerPoint.lng, centerZoom, myPos, center]);

  const openListing = useCallback((event) => {
    const feature = event?.nativeEvent?.features?.[0];
    if (feature?.properties?.point_count) {
      const coords = feature.geometry?.coordinates;
      const lng = Array.isArray(coords) ? coordOf(coords[0], -180, 180) : null;
      const lat = Array.isArray(coords) ? coordOf(coords[1], -90, 90) : null;
      if (lng !== null && lat !== null) {
        try { cameraRef.current?.easeTo?.({ center: [lng, lat], zoom: 13, duration: 450, easing: "ease" }); } catch (_) {}
      }
      return;
    }
    const rawId = feature?.properties?.id;
    const id = typeof rawId === "string" && rawId.trim() && rawId.length <= 128
      ? rawId.trim() : null;
    if (id) { try { nav?.navigate?.("ListingDetail", { id }); } catch (_) {} }
  }, [nav]);

  const onRegionChange = useCallback((event) => {
    // MapLibre RN region event carries visible bounds; refetch pins
    // for the new viewport (debounced by the load effect).
    const props = event?.nativeEvent?.properties || event?.properties || {};
    const b = props.visibleBounds || props.bounds;
    if (Array.isArray(b) && b.length === 2 &&
        Array.isArray(b[0]) && Array.isArray(b[1])) {
      const lngs = [coordOf(b[0][0], -180, 180), coordOf(b[1][0], -180, 180)];
      const lats = [coordOf(b[0][1], -90, 90), coordOf(b[1][1], -90, 90)];
      if (lngs.every((v) => v !== null) && lats.every((v) => v !== null)) {
        setBounds((prev) => {
          const next = {
            min_lat: Math.min(...lats), max_lat: Math.max(...lats),
            min_lng: Math.min(...lngs), max_lng: Math.max(...lngs),
          };
          const key = (x) => x
            ? [x.min_lat, x.max_lat, x.min_lng, x.max_lng]
              .map((v) => v.toFixed(3)).join(",") : "";
          return key(prev) === key(next) ? prev : next;
        });
      }
    }
  }, []);

  if (loading) {
    return <View style={styles.center} testID="map-screen">
      <ActivityIndicator size="large" color={palette.primary} />
      <Text style={styles.loadingText}>{t("جاري تحميل الخريطة...")}</Text>
    </View>;
  }

  const chipRow = (rows, value, setter, allLabel, testPrefix) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.chipsRow}>
      {[{ id: "", name: allLabel }, ...rows].map((c) => (
        <TouchableOpacity key={c.id || "all"} testID={`${testPrefix}-${c.id || "all"}`}
          onPress={() => setter(c.id)} accessibilityRole="button"
          accessibilityLabel={c.name} accessibilityState={{ selected: value === c.id }}
          style={[styles.chip, value === c.id && styles.chipActive]}>
          <Text style={[styles.chipText, value === c.id && styles.chipTextActive]}>{c.name}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  );
  const emptyText = coverage && coverage.active_listings > 0 &&
    coverage.with_coordinates === 0
    ? t("توجد إعلانات نشطة لكن بلا إحداثيات بعد")
    : t("لا توجد إعلانات بإحداثيات مطابقة في هذه المنطقة");
  const subText = myPos && radiusKm > 0
    ? `${items.length} ${t("إعلان بالقرب منك")}`
    : `${items.length} ${t("إعلان على الخريطة")}`;

  return <SafeAreaView style={styles.wrap} testID="map-screen">
    <View style={styles.header}>
      <Text style={styles.title}>{t("خريطة الإعلانات")}</Text>
      <Text style={styles.sub}>{subText}</Text>
      {coverage ? (
        <Text style={styles.sub} testID="map-coverage">
          {t("إعلانات بإحداثيات")}: {coverage.with_coordinates} / {coverage.active_listings}
          {coverage.coverage_pct != null ? ` (${coverage.coverage_pct}%)` : ""}
        </Text>
      ) : null}
      <View style={styles.searchRow}>
        <SearchIcon size={18} color={palette.primary} />
        <TextInput value={query} onChangeText={(v) => setQuery(typeof v === "string" ? v.slice(0, 120) : "")} placeholder={t("ابحث في الخريطة...")} placeholderTextColor={palette.textMuted} style={styles.searchInput} testID="map-search-input" returnKeyType="search" maxLength={120} accessibilityLabel={t("ابحث في الخريطة...")} />
      </View>
      {chipRow(categories, categoryId, setCategoryId, t("كل الفئات"), "map-category")}
      {chipRow(cities, cityId, setCityId, t("كل المدن"), "map-city")}
      <View style={styles.filterRow}>
        <TextInput placeholderTextColor={palette.textMuted} value={minPrice} onChangeText={(v) => setMinPrice(String(v).replace(/[^0-9.]/g, "").slice(0, 12))}
          placeholder={t("أدنى سعر")} keyboardType="numeric" testID="map-min-price"
          accessibilityLabel={t("أدنى سعر")} style={styles.priceInput} />
        <TextInput placeholderTextColor={palette.textMuted} value={maxPrice} onChangeText={(v) => setMaxPrice(String(v).replace(/[^0-9.]/g, "").slice(0, 12))}
          placeholder={t("أعلى سعر")} keyboardType="numeric" testID="map-max-price"
          accessibilityLabel={t("أعلى سعر")} style={styles.priceInput} />
        {[0, 5, 10, 25, 50].map((km) => (
          <TouchableOpacity key={km} testID={`map-radius-${km}`}
            onPress={() => setRadiusKm(km)} accessibilityRole="button"
            accessibilityState={{ selected: radiusKm === km }}
            style={[styles.chip, radiusKm === km && styles.chipActive]}>
            <Text style={[styles.chipText, radiusKm === km && styles.chipTextActive]}>
              {km === 0 ? t("كل المسافات") : `${km} ${t("كم")}`}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
    <View style={styles.mapWrap}>
      {styleUrl ? (
        <Map mapStyle={styleUrl || MAP_STYLE_DEFAULT_URL} style={styles.map}
          logo={false} attribution compass scaleBar androidView="texture"
          onDidFailLoadingMap={() => setErr("map_load_failed")}
          onRegionDidChange={onRegionChange}>
          <Camera ref={cameraRef}
            initialViewState={{ center: [centerPoint.lng, centerPoint.lat], zoom: centerZoom }} />
          <GeoJSONSource id="listings" data={collection} onPress={openListing}
            cluster clusterRadius={48} clusterMaxZoomLevel={13}
            hitbox={{ top: 24, right: 24, bottom: 24, left: 24 }}>
            <Layer id="listing-cluster" type="circle" filter={["has", "point_count"]}
              paint={{ "circle-radius": ["step", ["get", "point_count"], 16, 10, 20, 50, 26], "circle-color": palette.primary, "circle-opacity": 0.9, "circle-stroke-color": palette.surface, "circle-stroke-width": 2 }} />
            <Layer id="listing-cluster-count" type="symbol" filter={["has", "point_count"]}
              layout={{ "text-field": ["get", "point_count_abbreviated"], "text-size": 12 }}
              paint={{ "text-color": palette.onPrimary }} />
            <Layer id="listing-core" type="circle" filter={["!", ["has", "point_count"]]}
              paint={{ "circle-radius": 9, "circle-color": palette.primary, "circle-stroke-color": palette.surface, "circle-stroke-width": 2 }} />
            <Layer id="listing-price" type="symbol" filter={["!", ["has", "point_count"]]}
              layout={{ "text-field": ["get", "price_label"], "text-size": 11, "text-offset": [0, 1.4], "text-anchor": "top" }}
              paint={{ "text-color": palette.primaryText, "text-halo-color": palette.surface, "text-halo-width": 1.5 }} />
          </GeoJSONSource>
          {myPos && <GeoJSONSource id="my-location" data={{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [myPos.lng, myPos.lat] } }}><Layer id="my-location-ring" type="circle" paint={{ "circle-radius": 15, "circle-color": palette.primary, "circle-opacity": 0.22 }} /><Layer id="my-location-core" type="circle" paint={{ "circle-radius": 7, "circle-color": palette.primary, "circle-stroke-color": palette.surface, "circle-stroke-width": 3 }} /></GeoJSONSource>}
        </Map>
      ) : (
        <View style={styles.center} testID="map-tiles-blocked">
          <Text style={styles.loadingText}>{t("مزود بلاطات الخريطة غير مهيأ حاليًا")}</Text>
        </View>
      )}
      {err ? <View style={styles.error} testID="map-error">
        <Text style={styles.errorText}>
          {err === "timeout"
            ? t("انتهت مهلة تحميل الخريطة، تحقق من الاتصال وحاول مجددًا")
            : t("تعذر تحديث الخريطة، حاول مرة أخرى.")}
        </Text>
        <TouchableOpacity onPress={() => { setErr(null); setReloadTick((n) => n + 1); }} accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} testID="map-retry-btn"><Text style={styles.errorText}>{t("إعادة المحاولة")}</Text></TouchableOpacity>
      </View>
      : items.length === 0 ? <View style={styles.empty} testID="map-empty"><Text style={styles.emptyText}>{emptyText}</Text></View> : null}
    </View>
    <StandaloneFloatingTabBar />
  </SafeAreaView>;
}

const makeStyles = (palette) => StyleSheet.create({
  wrap: { flex: 1, backgroundColor: palette.bg },
  center: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: palette.bg },
  loadingText: { marginTop: 10, color: palette.textMuted },
  header: { paddingHorizontal: 14, paddingVertical: 12, backgroundColor: palette.surface, borderBottomWidth: 1, borderBottomColor: palette.border },
  title: { fontSize: 20, fontFamily: font.headingFamily, fontWeight: "700", color: palette.text, textAlign: "right" },
  sub: { fontSize: 12, color: palette.textMuted, textAlign: "right", marginTop: 2 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: palette.surface, borderWidth: 2, borderColor: palette.borderStrong, borderRadius: 999, paddingHorizontal: 16, minHeight: 52, marginTop: 8 },
  searchInput: { flex: 1, fontSize: 16, color: palette.text, textAlign: "right", paddingVertical: 0 },
  chipsRow: { flexDirection: "row", gap: 6, paddingVertical: 6, paddingEnd: 12 },
  chip: { minHeight: 48, justifyContent: "center", paddingHorizontal: 14, borderRadius: 999, backgroundColor: palette.surfaceElevated, borderWidth: 1, borderColor: palette.border },
  chipActive: { backgroundColor: palette.primary, borderColor: palette.primary },
  chipText: { fontSize: 14, color: palette.textMuted, fontWeight: "700" },
  chipTextActive: { color: palette.primaryFg },
  filterRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 4 },
  priceInput: { minWidth: 84, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 999, paddingHorizontal: 14, minHeight: 48, fontSize: 16, color: palette.text, textAlign: "right" },
  mapWrap: { flex: 1, overflow: "hidden" },
  map: { flex: 1 },
  error: { position: "absolute", top: 12, alignSelf: "center", maxWidth: "92%", paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999, backgroundColor: palette.danger, flexDirection: "row", alignItems: "center", gap: 10 },
  empty: { position: "absolute", top: 12, alignSelf: "center", maxWidth: "92%", paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border },
  emptyText: { color: palette.text, fontSize: 14, fontWeight: "700", textAlign: "center" },
  errorText: { color: palette.onDanger, fontSize: 14, fontWeight: "700" },
});
