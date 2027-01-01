import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator, FlatList, Image, SafeAreaView, ScrollView, StyleSheet,
  Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { Camera, GeoJSONSource, Layer, Map, Marker } from "@maplibre/maplibre-react-native";
import {
  Baby, BookOpen, Briefcase, CarFront, Dumbbell, Forklift, Gamepad2, Gavel,
  HeartPulse, House, Laptop, Leaf, LocateFixed, MapPin, PawPrint, Shirt,
  SlidersHorizontal, Smartphone, Sofa, Search as SearchIcon, Ticket,
  UtensilsCrossed, Wrench, X, Building2,
} from "lucide-react-native";
import * as Location from "expo-location";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import api from "../api";
import { useThemeMode } from "../ThemeContext";
import { useNavigation } from "@react-navigation/native";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import StandaloneFloatingTabBar from "../components/StandaloneFloatingTabBar";
import {
  categoryMarkerKind, cleanMapPins, countryCenter, isTimeoutError, mapParams,
  tileStyleUrl, MAP_BOTTOM_RESERVE, MAP_STYLE_DEFAULT_URL,
} from "../reelsMap";
import { majorToMinor } from "../currency";
import { toLatinDigits } from "../latinDigits";
import { showFeedback } from "../feedbackStore";

// Discovery map, Uber/Careem shape (parity with web MapPage):
// the map owns the screen between the safe-area top and a hard
// bottom boundary above the floating tab bar
// (MAP_BOTTOM_RESERVE + bottom inset) — content never pans or
// scrolls under the bar. Search pill + category chips float fixed
// over the map (map moves underneath), secondary filters live in
// one clean sheet, markers are category-icon price pills, and
// listings ride in a bottom card strip synced with marker taps.
// Arabic basemap labels need no RTL plugin here: MapLibre Native
// (Android/iOS) shapes/bidi-orders text in the SDK; the reversed
// labels were a web GL JS gap, fixed there with the RTL plugin.
// Basemap: OpenFreeMap vector style (production, free, no key;
// attribution via MapLibre). Never tile.openstreetmap.org.

const MARKER_ICONS = {
  car: CarFront, phone: Smartphone, home: House, laptop: Laptop,
  sofa: Sofa, shirt: Shirt, briefcase: Briefcase, paw: PawPrint,
  wrench: Wrench, forklift: Forklift, gamepad: Gamepad2, baby: Baby,
  book: BookOpen, dumbbell: Dumbbell, leaf: Leaf,
  utensils: UtensilsCrossed, heart: HeartPulse, building: Building2,
  ticket: Ticket, gavel: Gavel, pin: MapPin,
};
// DOM/RN view markers are heavier than GL layers; cap rendered
// markers and keep the rest reachable in the card strip.
const MARKER_CAP = 60;

function coordOf(v, min, max) {
  if (typeof v !== "number" && !(typeof v === "string" && v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export default function MapScreen(props) {
  // Deep-link params (/map?category=<slug>&sub=<slug> or
  // category_id/subcategory_id): resolved against the category
  // payload below (web #737 map subcategory parity). Previously
  // the screen took no props and dropped them entirely.
  const routeParams = (props && props.route && props.route.params) || {};
  const paramKey = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v.trim()) ? v.trim() : "");
  const linkCategory = paramKey(routeParams.category);
  const linkSub = paramKey(routeParams.sub);
  const linkCategoryId = paramKey(routeParams.category_id);
  const linkSubcategoryId = paramKey(routeParams.subcategory_id);
  const { palette } = useThemeMode();
  const styles = makeStyles(palette);
  const { t } = useI18n();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  const countryCtx = useCountry();
  const country = typeof countryCtx?.country === "string" ? countryCtx.country : "";
  const cameraRef = useRef(null);
  const stripRef = useRef(null);
  const seqRef = useRef(0);
  const centeredRef = useRef("");
  const loadedRef = useRef(false);
  const [items, setItems] = useState([]);
  const [myPos, setMyPos] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState(linkCategoryId);
  const [subcategoryId, setSubcategoryId] = useState(linkSubcategoryId);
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
  const [selectedId, setSelectedId] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    api.get("/meta/categories", { params: country ? { country_code: country, view: "summary" } : { view: "summary" } })
      .then(({ data }) => {
        if (!alive) return;
        const rows = Array.isArray(data?.items) ? data.items : [];
        const mapped = rows.filter((c) => c && typeof c.id === "string" && c.key !== "all").slice(0, 50)
          .map((c) => ({
            id: c.id, key: String(c.key || "").slice(0, 64),
            name: String(c.name_ar || c.name || "").slice(0, 60),
            subcategories: (Array.isArray(c.subcategories) ? c.subcategories : [])
              .filter((x) => x && typeof x.id === "string").slice(0, 100)
              .map((x) => ({ id: x.id, key: String(x.key || "").slice(0, 64),
                name: String(x.name_ar || x.name || "").slice(0, 60) })),
          }));
        setCategories(mapped);
        // Resolve legacy slug links once categories are known.
        if (linkCategory && !linkCategoryId) {
          const parent = mapped.find((c) => c.key === linkCategory);
          if (parent) {
            setCategoryId((prev) => prev || parent.id);
            if (linkSub && !linkSubcategoryId) {
              const sub = parent.subcategories.find((x) => x.key === linkSub);
              if (sub) setSubcategoryId((prev) => prev || sub.id);
            }
          }
        }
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
          country, categoryId: subcategoryId || categoryId || undefined,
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
  }, [categoryId, subcategoryId, cityId, query, bounds, radiusKm, minPrice, maxPrice,
    myPos, country, reloadTick]);

  const locate = useCallback(async (explicit = false) => {
    try {
      // Opening the map must not cold-fire the OS location prompt:
      // auto-locate only when permission is already granted; the
      // locate button tap is the explicit request moment, and a
      // denial there explains itself instead of failing silently.
      const permission = explicit
        ? await Location.requestForegroundPermissionsAsync()
        : await Location.getForegroundPermissionsAsync();
      if (!permission?.granted) {
        if (explicit) showFeedback(t("إذن"), t("نحتاج صلاحية الموقع"));
        return;
      }
      const position = await Location.getCurrentPositionAsync({});
      const lat = coordOf(position?.coords?.latitude, -90, 90);
      const lng = coordOf(position?.coords?.longitude, -180, 180);
      if (lat !== null && lng !== null) {
        setMyPos({ lat, lng });
        if (!radiusKm) setRadiusKm(25);
        try {
          cameraRef.current?.easeTo?.({
            center: [lng, lat], zoom: 13, duration: 550, easing: "ease",
          });
        } catch (_) {}
      }
    } catch (_) {}
  }, [radiusKm, t]);

  useEffect(() => { locate(false); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const styleUrl = tileStyleUrl(tiles) || null;
  const myLocationData = useMemo(() => (myPos ? {
    type: "Feature", properties: {},
    geometry: { type: "Point", coordinates: [myPos.lng, myPos.lat] },
  } : null), [myPos]);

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

  const openListing = useCallback((id) => {
    if (id) { try { nav?.navigate?.("ListingDetail", { id }); } catch (_) {} }
  }, [nav]);

  const selectPin = useCallback((item, index) => {
    setSelectedId(item.id);
    try {
      stripRef.current?.scrollToIndex?.({
        index, animated: true, viewPosition: 0.5,
      });
    } catch (_) {}
  }, []);

  const onRegionChange = useCallback((event) => {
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

  const hasSubRow = categories.some(
    (c) => c.id === categoryId && c.subcategories.length > 0);
  const overlayTop = hasSubRow ? 180 : 132;
  const bottomReserve = MAP_BOTTOM_RESERVE + Math.max(0, insets?.bottom || 0);
  const activeFilterCount = [cityId, subcategoryId, minPrice, maxPrice, radiusKm > 0 ? "r" : ""]
    .filter(Boolean).length;
  const emptyText = coverage && coverage.active_listings > 0 &&
    coverage.with_coordinates === 0
    ? t("توجد إعلانات نشطة لكن بلا إحداثيات بعد")
    : t("لا توجد إعلانات بإحداثيات مطابقة في هذه المنطقة");

  if (loading) {
    return <View style={styles.center} testID="map-screen">
      <ActivityIndicator size="large" color={palette.primary} />
      <Text style={styles.loadingText}>{t("جاري تحميل الخريطة...")}</Text>
    </View>;
  }

  const chip = (label, active, onPress, testID, Icon) => (
    <TouchableOpacity key={testID} testID={testID} onPress={onPress}
      accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={[styles.chip, active && styles.chipActive]}>
      {Icon ? <Icon size={16} color={active ? palette.onMedia : palette.primaryText} /> : null}
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={styles.wrap} testID="map-screen">
      <View style={[styles.mapFrame, { marginBottom: bottomReserve }]}>
        {styleUrl ? (
          <Map mapStyle={styleUrl || MAP_STYLE_DEFAULT_URL} style={styles.map}
            logo={false} attribution compass scaleBar androidView="texture"
            onDidFailLoadingMap={() => setErr("map_load_failed")}
            onRegionDidChange={onRegionChange}>
            <Camera ref={cameraRef}
              initialViewState={{ center: [centerPoint.lng, centerPoint.lat], zoom: centerZoom }} />
            {items.slice(0, MARKER_CAP).map((item, index) => {
              const Icon = MARKER_ICONS[categoryMarkerKind(item.category)] || MapPin;
              const selected = selectedId === item.id;
              return (
                <Marker key={item.id} id={`map-pin-${item.id}`}
                  lngLat={[item.lng, item.lat]} anchor="bottom"
                  selected={selected} onPress={() => selectPin(item, index)}>
                  <TouchableOpacity testID={`map-pin-${item.id}`}
                    onPress={() => selectPin(item, index)}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.title || t("إعلان")}${item.is_demo ? ` — ${t("عيّنة للعرض — ليست للبيع")}` : ""}`}
                    accessibilityState={{ selected }}
                    style={[styles.marker, selected && styles.markerSelected]}>
                    <Icon size={16}
                      color={selected ? palette.onMedia : palette.primaryText} />
                    {item.price !== null && item.price > 0 ? (
                      <Text style={[styles.markerText, selected && styles.markerTextSelected]}>
                        {`${item.price.toLocaleString()} ${item.currency_code}`}
                      </Text>
                    ) : null}
                  </TouchableOpacity>
                </Marker>
              );
            })}
            {myLocationData && (
              <GeoJSONSource id="my-location" data={myLocationData}>
                <Layer id="my-location-ring" type="circle"
                  paint={{ "circle-radius": 15, "circle-color": palette.primary, "circle-opacity": 0.22 }} />
                <Layer id="my-location-core" type="circle"
                  paint={{ "circle-radius": 7, "circle-color": palette.primary, "circle-stroke-color": palette.surface, "circle-stroke-width": 3 }} />
              </GeoJSONSource>
            )}
          </Map>
        ) : (
          <View style={styles.center} testID="map-tiles-blocked">
            <Text style={styles.loadingText}>{t("مزود بلاطات الخريطة غير مهيأ حاليًا")}</Text>
          </View>
        )}

        {/* Fixed search pill + filters (map pans underneath) */}
        <View style={styles.searchBar} testID="map-search-bar">
          <View style={styles.searchPill}>
            <SearchIcon size={20} color={palette.primaryText} />
            <TextInput value={query}
              onChangeText={(v) => setQuery(typeof v === "string" ? v.slice(0, 120) : "")}
              placeholder={t("ابحث في الخريطة...")} placeholderTextColor={palette.textMuted}
              style={styles.searchInput} testID="map-search-input"
              returnKeyType="search" maxLength={120}
              accessibilityLabel={t("ابحث في الخريطة...")} />
            {query ? (
              <TouchableOpacity testID="map-search-clear" onPress={() => setQuery("")}
                accessibilityRole="button" accessibilityLabel={t("مسح")} style={styles.clearBtn}>
                <X size={16} color={palette.textMuted} />
              </TouchableOpacity>
            ) : null}
          </View>
          <TouchableOpacity testID="map-filters-btn" onPress={() => setFiltersOpen((o) => !o)}
            accessibilityRole="button" accessibilityLabel={t("الفلاتر")}
            accessibilityState={{ expanded: filtersOpen }} style={styles.roundBtn}>
            <SlidersHorizontal size={20} color={palette.text} />
            {activeFilterCount > 0 ? (
              <View style={styles.filterBadge}>
                <Text style={styles.filterBadgeText}>{activeFilterCount}</Text>
              </View>
            ) : null}
          </TouchableOpacity>
        </View>

        {/* Category chips, fixed under search */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
          style={styles.chipsScroll} contentContainerStyle={styles.chipsRow}
          testID="map-category-chips">
          {chip(t("كل الفئات"), !categoryId, () => { setCategoryId(""); setSubcategoryId(""); }, "map-category-all", null)}
          {categories.map((c) => chip(
            c.name, categoryId === c.id, () => { setCategoryId(c.id); setSubcategoryId(""); },
            `map-category-${c.key || c.id}`,
            MARKER_ICONS[categoryMarkerKind(c.key)] || MapPin,
          ))}
        </ScrollView>

        {(() => {
          const parent = categories.find((c) => c.id === categoryId);
          if (!parent || !parent.subcategories.length) return null;
          return (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
              style={styles.subChipsScroll} contentContainerStyle={styles.chipsRow}
              testID="map-subcategory-chips">
              {chip(t("الفئة الفرعية"), !subcategoryId,
                () => setSubcategoryId(""), "map-subcategory-all", null)}
              {parent.subcategories.map((x) => chip(
                x.name, subcategoryId === x.id,
                () => setSubcategoryId(x.id),
                `map-subcategory-${x.key || x.id}`, null))}
            </ScrollView>
          );
        })()}

        {/* Clean secondary filters sheet */}
        {filtersOpen ? (
          <View style={[styles.filtersSheet, { top: overlayTop }]} testID="map-filters-sheet">
            <View style={styles.filtersHead}>
              <Text style={styles.filtersTitle}>{t("الفلاتر")}</Text>
              <TouchableOpacity testID="map-filters-clear"
                onPress={() => { setCityId(""); setSubcategoryId(""); setMinPrice(""); setMaxPrice(""); setRadiusKm(0); }}
                accessibilityRole="button" style={styles.clearFiltersBtn}>
                <Text style={styles.clearFiltersText}>{t("مسح كل الفلاتر")}</Text>
              </TouchableOpacity>
            </View>
            <ScrollView style={styles.filtersScroll} keyboardShouldPersistTaps="handled">
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipsRow}>
              {chip(t("كل المدن"), !cityId, () => setCityId(""), "map-city-all", null)}
              {cities.map((c) => chip(c.name, cityId === c.id,
                () => setCityId(c.id), `map-city-${c.id}`, null))}
            </ScrollView>
            <View style={styles.priceRow}>
              <TextInput placeholderTextColor={palette.textMuted} value={minPrice}
                onChangeText={(v) => setMinPrice(toLatinDigits(String(v)).replace(/[^0-9.]/g, "").slice(0, 12))}
                placeholder={t("أدنى سعر")} keyboardType="numeric" testID="map-min-price"
                accessibilityLabel={t("أدنى سعر")} style={styles.priceInput} />
              <TextInput placeholderTextColor={palette.textMuted} value={maxPrice}
                onChangeText={(v) => setMaxPrice(toLatinDigits(String(v)).replace(/[^0-9.]/g, "").slice(0, 12))}
                placeholder={t("أعلى سعر")} keyboardType="numeric" testID="map-max-price"
                accessibilityLabel={t("أعلى سعر")} style={styles.priceInput} />
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipsRow}>
              {[0, 5, 10, 25, 50].map((km) => chip(
                km === 0 ? t("كل المسافات") : `${km} ${t("كم")}`,
                radiusKm === km, () => setRadiusKm(km), `map-radius-${km}`, null,
              ))}
            </ScrollView>
            </ScrollView>
            <TouchableOpacity testID="map-filters-apply" onPress={() => setFiltersOpen(false)}
              accessibilityRole="button" style={styles.applyBtn}>
              <Text style={styles.applyText}>{`${t("عرض النتائج")} (${items.length})`}</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        <TouchableOpacity testID="map-locate-btn" onPress={() => locate(true)}
          accessibilityRole="button" accessibilityLabel={t("موقعي الحالي")}
          style={styles.locateBtn}>
          <LocateFixed size={24} color={palette.primaryText} />
        </TouchableOpacity>
        <View style={styles.countPill} testID="map-count">
          <Text style={styles.countText}>{`${items.length} ${t("إعلان على الخريطة")}`}</Text>
        </View>
        {coverage ? (
          <Text style={styles.coverageSr} testID="map-coverage">
            {`${t("إعلانات بإحداثيات")}: ${coverage.with_coordinates} / ${coverage.active_listings}`}
          </Text>
        ) : null}

        {err ? (
          <View style={[styles.error, { top: overlayTop }]} testID="map-error">
            <Text style={styles.errorText}>
              {err === "timeout"
                ? t("انتهت مهلة تحميل الخريطة، تحقق من الاتصال وحاول مجددًا")
                : t("تعذر تحديث الخريطة، حاول مرة أخرى.")}
            </Text>
            <TouchableOpacity onPress={() => { setErr(null); setReloadTick((n) => n + 1); }}
              accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")} testID="map-retry-btn"
              hitSlop={12} style={{ minHeight: 44, justifyContent: "center" }}>
              <Text style={styles.errorRetry}>{t("إعادة المحاولة")}</Text>
            </TouchableOpacity>
          </View>
        ) : items.length === 0 ? (
          <View style={[styles.empty, { top: overlayTop }]} testID="map-empty">
            <Text style={styles.emptyText}>{emptyText}</Text>
          </View>
        ) : null}

        {/* Bottom listing card strip */}
        {items.length > 0 ? (
          <FlatList ref={stripRef} data={items.slice(0, 30)} horizontal
            keyExtractor={(it) => it.id} showsHorizontalScrollIndicator={false}
            style={styles.cardStrip} contentContainerStyle={styles.cardStripContent}
            testID="map-pin-list" snapToInterval={284} decelerationRate="fast"
            onScrollToIndexFailed={() => {}}
            renderItem={({ item }) => {
              const Icon = MARKER_ICONS[categoryMarkerKind(item.category)] || MapPin;
              const selected = selectedId === item.id;
              return (
                <TouchableOpacity testID={`map-card-${item.id}`}
                  onPress={() => { setSelectedId(item.id); openListing(item.id); }}
                  accessibilityRole="button"
                  accessibilityLabel={item.title || t("إعلان")}
                  style={[styles.card, selected && styles.cardSelected]}>
                  {item.image ? (
                    <Image source={{ uri: item.image }} style={styles.cardImage} />
                  ) : (
                    <View style={styles.cardImageFallback}>
                      <Icon size={32} color={palette.primaryText} />
                    </View>
                  )}
                  <View style={styles.cardBody}>
                    {item.is_demo ? (
                      <Text style={styles.demoBadge}>{t("عيّنة للعرض — ليست للبيع")}</Text>
                    ) : null}
                    <Text style={styles.cardTitle} numberOfLines={1}>{item.title}</Text>
                    <Text style={styles.cardPrice}>
                      {item.price !== null && item.price > 0
                        ? `${item.price.toLocaleString()} ${item.currency_code}`
                        : t("السعر عند التواصل")}
                    </Text>
                    <Text style={styles.cardMeta} numberOfLines={1}>
                      {[item.city, item.distance_km !== null ? `${item.distance_km} ${t("كم")}` : ""]
                        .filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            }} />
        ) : null}
      </View>
      <StandaloneFloatingTabBar />
    </SafeAreaView>
  );
}

const makeStyles = (palette) => StyleSheet.create({
  wrap: { flex: 1, backgroundColor: palette.bg },
  center: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: palette.bg },
  loadingText: { marginTop: 10, color: palette.textMuted },
  // Hard bottom boundary above the floating bar (marginBottom set
  // inline from MAP_BOTTOM_RESERVE + safe-area inset).
  mapFrame: {
    flex: 1, marginHorizontal: 12, marginTop: 12, borderRadius: 28,
    overflow: "hidden", borderWidth: 1, borderColor: palette.border,
    backgroundColor: palette.surfaceElevated,
  },
  map: { flex: 1 },
  searchBar: {
    position: "absolute", top: 12, start: 12, end: 12,
    flexDirection: "row", alignItems: "center", gap: 8,
  },
  searchPill: {
    flex: 1, flexDirection: "row", alignItems: "center", gap: 8,
    backgroundColor: palette.surface, borderWidth: 1,
    borderColor: palette.border, borderRadius: 999,
    paddingHorizontal: 16, minHeight: 52,
    shadowColor: palette.brandBlack, shadowOpacity: 0.18,
    shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 6,
  },
  searchInput: { flex: 1, fontSize: 15, color: palette.text, textAlign: "auto", paddingVertical: 0 },
  clearBtn: {
    width: 44, height: 44, borderRadius: 999, alignItems: "center",
    justifyContent: "center", backgroundColor: palette.surfaceElevated,
  },
  roundBtn: {
    width: 52, height: 52, borderRadius: 999, alignItems: "center",
    justifyContent: "center", backgroundColor: palette.surface,
    borderWidth: 1, borderColor: palette.border,
    shadowColor: palette.brandBlack, shadowOpacity: 0.18,
    shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 6,
  },
  filterBadge: {
    position: "absolute", top: -4, end: -4, minWidth: 20, height: 20,
    borderRadius: 999, paddingHorizontal: 5, alignItems: "center",
    justifyContent: "center", backgroundColor: palette.primary,
  },
  filterBadgeText: { color: palette.onPrimary, fontSize: 12, fontWeight: "900" },
  chipsScroll: { position: "absolute", top: 76, start: 0, end: 0 },
  // Subcategory row sits BELOW the category row (76 + 44 chip + 8
  // gap); sharing chipsScroll stacked both rows at top:76 and the
  // subcategory row hid the category row entirely.
  subChipsScroll: { position: "absolute", top: 128, start: 0, end: 0 },
  chipsRow: { flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingVertical: 2 },
  chip: {
    minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6,
    justifyContent: "center", paddingHorizontal: 14, borderRadius: 999,
    backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border,
    shadowColor: palette.brandBlack, shadowOpacity: 0.14,
    shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 4,
  },
  chipActive: { backgroundColor: palette.brandBlack, borderColor: palette.brandBlack },
  chipText: { fontSize: 13, color: palette.text, fontWeight: "700" },
  chipTextActive: { color: palette.onMedia },
  filtersSheet: {
    position: "absolute", top: 132, start: 12, end: 12, gap: 10,
    maxHeight: "72%",
    backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border,
    borderRadius: 24, padding: 16,
    shadowColor: palette.brandBlack, shadowOpacity: 0.22,
    shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 10,
  },
  filtersHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  filtersScroll: { flexShrink: 1 },
  filtersTitle: { fontSize: 15, fontWeight: "900", color: palette.text },
  clearFiltersBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  clearFiltersText: { fontSize: 13, fontWeight: "700", color: palette.primaryText },
  priceRow: { flexDirection: "row", gap: 8 },
  priceInput: {
    flex: 1, backgroundColor: palette.surfaceElevated, borderWidth: 1,
    borderColor: palette.border, borderRadius: 16, paddingHorizontal: 14,
    minHeight: 48, fontSize: 15, color: palette.text, textAlign: "auto",
  },
  applyBtn: {
    minHeight: 52, borderRadius: 999, alignItems: "center",
    justifyContent: "center", backgroundColor: palette.primary,
  },
  applyText: { color: palette.onPrimary, fontSize: 15, fontWeight: "900" },
  locateBtn: {
    position: "absolute", end: 12, bottom: 132, width: 52, height: 52,
    borderRadius: 999, alignItems: "center", justifyContent: "center",
    backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border,
    shadowColor: palette.brandBlack, shadowOpacity: 0.18,
    shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 6,
  },
  countPill: {
    position: "absolute", start: 12, bottom: 132, borderRadius: 999,
    paddingHorizontal: 14, paddingVertical: 8, backgroundColor: palette.brandBlack,
  },
  countText: { color: palette.onMedia, fontSize: 12, fontWeight: "900" },
  coverageSr: { position: "absolute", width: 1, height: 1, opacity: 0 },
  marker: {
    minHeight: 44, justifyContent: "center",
    flexDirection: "row", alignItems: "center", gap: 5,
    backgroundColor: palette.surface, borderWidth: 1.5,
    borderColor: palette.borderStrong, borderRadius: 999,
    paddingHorizontal: 10, paddingVertical: 6,
    shadowColor: palette.brandBlack, shadowOpacity: 0.25,
    shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 6,
  },
  markerSelected: { backgroundColor: palette.brandBlack, borderColor: palette.brandBlack },
  markerText: { fontSize: 12, fontWeight: "900", color: palette.primaryText },
  markerTextSelected: { color: palette.onMedia },
  error: {
    position: "absolute", top: 132, alignSelf: "center", maxWidth: "92%",
    paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999,
    backgroundColor: palette.danger, flexDirection: "row",
    alignItems: "center", gap: 10,
  },
  errorText: { color: palette.onDanger, fontSize: 13, fontWeight: "700" },
  errorRetry: { color: palette.onDanger, fontSize: 13, fontWeight: "900", textDecorationLine: "underline" },
  empty: {
    position: "absolute", top: 132, alignSelf: "center", maxWidth: "92%",
    paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999,
    backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border,
  },
  emptyText: { color: palette.text, fontSize: 13, fontWeight: "700", textAlign: "center" },
  cardStrip: { position: "absolute", start: 0, end: 0, bottom: 12 },
  cardStripContent: { paddingHorizontal: 12, gap: 10 },
  card: {
    width: 272, flexDirection: "row", gap: 12, alignItems: "center",
    backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border,
    borderRadius: 22, padding: 10,
    shadowColor: palette.brandBlack, shadowOpacity: 0.2,
    shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 8,
  },
  cardSelected: { borderColor: palette.primary, borderWidth: 2 },
  cardImage: { width: 76, height: 76, borderRadius: 16 },
  cardImageFallback: {
    width: 76, height: 76, borderRadius: 16, alignItems: "center",
    justifyContent: "center", backgroundColor: palette.primaryTintBg,
  },
  cardBody: { flex: 1, gap: 3 },
  demoBadge: {
    alignSelf: "flex-start", overflow: "hidden", borderRadius: 999,
    paddingHorizontal: 8, paddingVertical: 2, fontSize: 12, fontWeight: "900",
    backgroundColor: palette.warningBg, color: palette.warning,
  },
  cardTitle: { fontSize: 14, fontWeight: "700", color: palette.text, textAlign: "auto" },
  cardPrice: { fontSize: 15, fontWeight: "900", color: palette.primaryText, textAlign: "auto" },
  cardMeta: { fontSize: 12, color: palette.textMuted, textAlign: "auto" },
});
