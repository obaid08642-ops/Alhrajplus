import { useCallback, useRef } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Camera, Map, Marker } from "@maplibre/maplibre-react-native";
import {
  Baby, BookOpen, Briefcase, Building2, CarFront, Dumbbell, Forklift,
  Gamepad2, Gavel, HeartPulse, House, Laptop, Leaf, MapPin, PawPrint,
  Shirt, Smartphone, Sofa, Ticket, UtensilsCrossed, Wrench,
} from "lucide-react-native";
import { useThemeMode } from "../ThemeContext";
import { useI18n } from "../I18nContext";
import { categoryMarkerKind, countryCenter, MAP_STYLE_DEFAULT_URL } from "../reelsMap";

// Embedded single-pin map shared by listing detail (read-only,
// category-icon marker at the listing location) and post listing
// (tap-to-pin picker, parity with web PostListing). Arabic labels
// shape natively in MapLibre Native; no RTL plugin needed here.
const MARKER_ICONS = {
  car: CarFront, phone: Smartphone, home: House, laptop: Laptop,
  sofa: Sofa, shirt: Shirt, briefcase: Briefcase, paw: PawPrint,
  wrench: Wrench, forklift: Forklift, gamepad: Gamepad2, baby: Baby,
  book: BookOpen, dumbbell: Dumbbell, leaf: Leaf,
  utensils: UtensilsCrossed, heart: HeartPulse, building: Building2,
  ticket: Ticket, gavel: Gavel, pin: MapPin,
};

function coordOf(v, min, max) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

export default function ListingMap({
  lat, lng, category, countryCode, onPinChange, height = 220, testID,
}) {
  const { palette } = useThemeMode();
  const { t } = useI18n();
  const styles = makeStyles(palette);
  const cameraRef = useRef(null);
  const pinLat = coordOf(lat, -90, 90);
  const pinLng = coordOf(lng, -180, 180);
  const hasPin = pinLat !== null && pinLng !== null;
  const fallback = countryCenter(countryCode);
  const center = hasPin
    ? { lat: pinLat, lng: pinLng }
    : fallback || { lat: 24.7136, lng: 46.6753 };
  const zoom = hasPin ? 14 : (fallback ? fallback.zoom : 6);
  const Icon = MARKER_ICONS[categoryMarkerKind(category)] || MapPin;
  const editable = typeof onPinChange === "function";

  const onPress = useCallback((event) => {
    if (!editable) return;
    const lngLat = event?.nativeEvent?.lngLat || event?.lngLat;
    const nextLng = Array.isArray(lngLat) ? coordOf(lngLat[0], -180, 180) : null;
    const nextLat = Array.isArray(lngLat) ? coordOf(lngLat[1], -90, 90) : null;
    if (nextLat !== null && nextLng !== null) {
      onPinChange({ lat: nextLat, lng: nextLng });
    }
  }, [editable, onPinChange]);

  return (
    <View style={[styles.frame, { height }]} testID={testID || "listing-map"}>
      <Map mapStyle={MAP_STYLE_DEFAULT_URL} style={styles.map}
        logo={false} attribution compass={false} scaleBar={false}
        androidView="texture" onPress={onPress}>
        <Camera ref={cameraRef}
          initialViewState={{ center: [center.lng, center.lat], zoom }} />
        {hasPin ? (
          <Marker id="listing-pin" lngLat={[pinLng, pinLat]} anchor="bottom">
            <View style={styles.marker} testID="listing-map-pin">
              <Icon size={18} color={palette.onMedia} />
            </View>
          </Marker>
        ) : null}
      </Map>
      {editable ? (
        <View style={styles.hint} pointerEvents="none">
          <Text style={styles.hintText}>
            {hasPin ? t("اضغط على الخريطة لتعديل الدبوس") : t("اضغط على الخريطة لتحديد الموقع")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (palette) => StyleSheet.create({
  frame: {
    borderRadius: 24, overflow: "hidden", borderWidth: 1,
    borderColor: palette.border, backgroundColor: palette.surfaceElevated,
  },
  map: { flex: 1 },
  marker: {
    width: 40, height: 40, borderRadius: 999, alignItems: "center",
    justifyContent: "center", backgroundColor: palette.primary,
    borderWidth: 2.5, borderColor: palette.surface,
    shadowColor: palette.brandBlack, shadowOpacity: 0.3,
    shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 6,
  },
  hint: {
    position: "absolute", top: 10, alignSelf: "center", borderRadius: 999,
    paddingHorizontal: 14, paddingVertical: 7, backgroundColor: palette.brandBlack,
  },
  hintText: { color: palette.onMedia, fontSize: 12, fontWeight: "800" },
});
