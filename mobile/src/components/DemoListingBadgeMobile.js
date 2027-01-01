// «عيّنة للعرض — ليست للبيع» badge for is_demo=1 listings
// (docs/SAMPLE-SEED-STUDY-20270101-AR.md step 1, mobile half).
// One shared pill so the card (grid + wide) and the detail banner
// always carry the exact same explicit label; renders nothing for
// a real listing.
import { View, Text } from "react-native";
import { Icon } from "./ui/Icon";
import { colors } from "../theme";
import { useThemeMode } from "../ThemeContext";
import { useI18n } from "../I18nContext";
import { isDemoListing } from "../demoListing";

function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}

export function DemoListingBadgeMobile(props) {
  const listing = field(props, "listing");
  const large = field(props, "large") === true;
  const tFn = field(safeHookValue(useI18n), "t");
  const t = (v) => {
    try {
      const r = typeof tFn === "function" ? tFn(v) : v;
      return typeof r === "string" && r ? r.slice(0, 500) : v;
    } catch (_) { return v; }
  };
  const palette = { ...colors, ...(field(safeHookValue(useThemeMode), "palette") || {}) };
  if (!isDemoListing(listing)) return null;
  const label = t("عيّنة للعرض — ليست للبيع");
  const id = field(listing, "id");
  return (
    <View
      testID={id != null ? `demo-badge-${id}` : "demo-badge"}
      accessible
      accessibilityLabel={label}
      style={{
        alignSelf: "flex-start",
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        backgroundColor: palette.warningBg || palette.primaryTintBg,
        borderWidth: 1,
        borderColor: palette.warning,
        borderRadius: 999,
        paddingHorizontal: large ? 12 : 8,
        paddingVertical: large ? 5 : 3,
        marginBottom: 4,
      }}
    >
      <Icon name="eye" size={large ? 18 : 16} color={palette.warning} strokeWidth={2.4} />
      <Text style={{ color: palette.warning, fontSize: large ? 14 : 12, fontWeight: "900" }}>
        {label}
      </Text>
    </View>
  );
}

export default DemoListingBadgeMobile;
