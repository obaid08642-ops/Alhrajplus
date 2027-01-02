import { StyleSheet, Text, View } from "react-native";
import { MapPin } from "lucide-react-native";
import { useThemeMode } from "../ThemeContext";
import { useI18n } from "../I18nContext";

// Consumer web owns its map implementation (MapCanvas with the RTL
// text plugin); the mobile web export shows the location summary
// instead of embedding a second map.
export default function ListingMap({ lat, lng, testID }) {
  const { palette } = useThemeMode();
  const { t } = useI18n();
  const hasPin = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))
    && lat !== null && lng !== null && lat !== undefined && lng !== undefined;
  return (
    <View style={[styles.frame, { borderColor: palette.border, backgroundColor: palette.surfaceElevated }]}
      testID={testID || "listing-map"}>
      <MapPin size={22} color={palette.primaryText} />
      <Text style={[styles.text, { color: palette.textMuted }]}>
        {hasPin
          ? `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`
          : t("موقع الإعلان")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    minHeight: 72, borderRadius: 24, borderWidth: 1, alignItems: "center",
    justifyContent: "center", gap: 6, padding: 16,
  },
  text: { fontSize: 14, fontWeight: "700" },
});
