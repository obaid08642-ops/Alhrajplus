// FloatingTabBar — floating publication action with a transparent notch.
// The bar color follows the administrator-controlled navigation theme.
// The lime-green capsule is intentionally independent and hangs over a real
// SVG cut-out so page content remains visible around it.
import { View, Text, TouchableOpacity, StyleSheet, Animated, I18nManager, useWindowDimensions } from "react-native";
import { useEffect, useRef } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { Home, Film, MessageCircle, User, Plus } from "lucide-react-native";
import * as Haptics from "expo-haptics";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { useFeatureFlags } from "../featureFlags";

const BAR_HEIGHT = 48; // >=48dp touch target (was 32)
const HOLE_RADIUS = 46;
const FAB_W = 52;
const FAB_H = 74;
const FAB_SUBMERGE = 34;
const FLOATING_FAB_COLOR = "#B7F20A";
const FLOATING_FAB_FOREGROUND = "#062C1F";

// The inner circle is a true hole through the SVG bar. No white or blurred
// backing view is rendered behind the capsule, so page content shows through.
function buildBarPath(W, totalH) {
  const cx = W / 2;
  const r = HOLE_RADIUS;
  return [
    `M 0 0`,
    `L ${W} 0`,
    `L ${W} ${totalH}`,
    `L 0 ${totalH}`,
    `Z`,
    `M ${cx - r} 0`,
    `a ${r} ${r} 0 1 0 ${r * 2} 0`,
    `a ${r} ${r} 0 1 0 ${-r * 2} 0`,
    `Z`,
  ].join(" ");
}


const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);

export function premiumNavigationOf(flags) {
  const v = isRecord(flags) ? flags.premium_navigation : undefined;
  return v === undefined || v === true;
}

export function tabBarGeometryOf(width, bottomInset) {
  const W = Number.isFinite(width) && width > 0 ? Math.min(width, 10000) : 360;
  const inset = Number.isFinite(bottomInset)
    ? Math.max(0, Math.min(bottomInset, 200)) : 0;
  const barTotalH = BAR_HEIGHT + inset;
  return { W, barTotalH, fabBottom: barTotalH - FAB_SUBMERGE,
    barPath: buildBarPath(W, barTotalH) };
}

export function tabBarColorOf(v) {
  return typeof v === "string" && v.trim() && v.trim().length <= 64
    && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : null;
}

export function tabBarColorsOf(palette, isDark) {
  const p = isRecord(palette) ? palette : {};
  const dark = isDark === true;
  return {
    isDark: dark,
    surface: tabBarColorOf(p.navBg) || tabBarColorOf(p.primary) || undefined,
    activeColor: tabBarColorOf(p.navActive)
      || tabBarColorOf(dark ? p.text : p.primaryFg) || undefined,
    inactiveColor: tabBarColorOf(p.navInactive)
      || (dark ? "rgba(231,238,248,0.78)" : "rgba(255,255,255,0.78)"),
  };
}


export function tabLabelOf(t, key) {
  if (typeof t !== "function") return key;
  try { const v = t(key); return typeof v === "string" && v ? v : key; }
  catch (_) { return key; }
}

const TAB_NAMES = ["HomeTab", "ReelsTab", "ChatTab", "ProfileTab"];

export function floatingTabViewOf(state, descriptors) {
  const routes = isRecord(state) && Array.isArray(state.routes) ? state.routes : [];
  const index = Number.isSafeInteger(state?.index)
    && state.index >= 0 && state.index < routes.length ? state.index : -1;
  const current = index >= 0 && isRecord(routes[index]) ? routes[index] : null;
  const key = current && (typeof current.key === "string"
    || Number.isSafeInteger(current.key)) ? current.key : null;
  const entry = key != null && isRecord(descriptors)
    && Object.prototype.hasOwnProperty.call(descriptors, key)
    ? descriptors[key] : null;
  const opts = isRecord(entry) && isRecord(entry.options) ? entry.options : {};
  const tabIndexes = {};
  for (const name of TAB_NAMES) {
    tabIndexes[name] = routes.findIndex((r) => isRecord(r) && r.name === name);
  }
  return {
    index,
    tabIndexes,
    currentKey: key,
    hidden: (isRecord(opts.tabBarStyle) && opts.tabBarStyle.display === "none")
      || opts.tabBarVisible === false || opts.tabBarVisible === "false",
  };
}

export function tabPressAllowedOf(ev) {
  return !(isRecord(ev) && ev.defaultPrevented === true);
}

export default function FloatingTabBar({ state, descriptors, navigation }) {
  const i18n = useI18n();
  const t = (key) => tabLabelOf(i18n?.t, key);
  const theme = useThemeMode();
  const { isDark, surface, activeColor, inactiveColor } =
    tabBarColorsOf(theme?.palette, theme?.isDark);
  const premiumNavigationEnabled = premiumNavigationOf(useFeatureFlags());
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const view = floatingTabViewOf(state, descriptors);
  const hidden = view.hidden;
  const fabPress = useRef(new Animated.Value(1)).current;
  const postAtRef = useRef(0);
  const fabAnimRef = useRef(null);
  useEffect(() => () => {
    try { fabAnimRef.current?.stop?.(); } catch (_) {}
    try { fabPress.stopAnimation?.(); } catch (_) {}
  }, [fabPress]);

  const TABS_LTR = [
    { name: "HomeTab", icon: Home, label: t("الرئيسية") },
    { name: "ReelsTab", icon: Film, label: t("قصص") },
    { name: "_SPACER", icon: null, label: "" },
    { name: "ChatTab", icon: MessageCircle, label: t("رسائلي") },
    { name: "ProfileTab", icon: User, label: t("حسابي") },
  ];
  const TABS = I18nManager.isRTL ? [...TABS_LTR].reverse() : TABS_LTR;

  if (hidden) return null;

  const goToPost = () => {
    const now = Date.now();
    if (now - postAtRef.current < 600) return; // double-tap guard
    postAtRef.current = now;
    try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)?.catch(() => {}); } catch (_) {}
    try { fabAnimRef.current?.stop?.(); } catch (_) {}
    fabAnimRef.current = Animated.sequence([
      Animated.spring(fabPress, { toValue: 0.86, useNativeDriver: true, speed: 50, bounciness: 0 }),
      Animated.spring(fabPress, { toValue: 1, useNativeDriver: true, speed: 30, bounciness: 10 }),
    ]);
    fabAnimRef.current.start();
    try {
      const parent = typeof navigation?.getParent === "function"
        ? navigation.getParent() : null;
      if (typeof parent?.navigate === "function") parent.navigate("Post");
      else postAtRef.current = 0;
    } catch (_) { postAtRef.current = 0; }
  };

  const { W, barTotalH, barPath, fabBottom } =
    tabBarGeometryOf(windowWidth, insets?.bottom);

  return (
    <View pointerEvents="box-none" style={styles.wrap}>
      <View pointerEvents="box-none" style={[styles.fabAnchor, { bottom: fabBottom }]}>
        <Animated.View style={{ transform: [{ scale: fabPress }] }}>
          <TouchableOpacity
            onPress={goToPost}
            activeOpacity={0.85}
            style={styles.fab}
            testID="tab-fab-post"
            accessibilityRole="button"
            accessibilityLabel={t("أضف إعلان")}
          >
            <Plus size={24} color={FLOATING_FAB_FOREGROUND} strokeWidth={3.2} />
            <Text style={styles.fabLabel} numberOfLines={1}>{t("أضف إعلان")}</Text>
          </TouchableOpacity>
        </Animated.View>
      </View>

      <View style={[styles.barOuter, { width: W, height: barTotalH }]}>
        <Svg width={W} height={barTotalH} style={StyleSheet.absoluteFillObject}>
          <Path d={barPath} fill={surface} fillRule="evenodd" />
        </Svg>

        <View style={[styles.tabsRow, { height: BAR_HEIGHT, paddingBottom: 0 }]}>
          {TABS.map((tab) => {
            if (tab.name === "_SPACER") return <View key="spacer" style={styles.spacer} />;
            const routeIndex = view.tabIndexes[tab.name] ?? -1;
            if (routeIndex === -1) return <View key={tab.name} style={styles.spacer} />;
            const focused = view.index === routeIndex;
            const Icon = tab.icon;
            const onPress = () => {
              let ev = null;
              try {
                if (typeof navigation?.emit === "function") {
                  const route = state.routes[routeIndex];
                  ev = navigation.emit({ type: "tabPress",
                    target: isRecord(route) ? route.key : tab.name,
                    canPreventDefault: true });
                }
              } catch (_) { ev = null; }
              if (!focused && tabPressAllowedOf(ev)
                && typeof navigation?.navigate === "function") {
                try { navigation.navigate(tab.name); } catch (_) {}
              }
            };
            return (
              <TouchableOpacity
                key={tab.name}
                onPress={onPress}
                activeOpacity={0.7}
                style={styles.tabBtn}
                testID={`tab-${tab.name}`}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                accessibilityState={{ selected: focused }}
              >
                <View testID={`tab-icon-${tab.name}`} style={[styles.iconHalo, focused && premiumNavigationEnabled && { backgroundColor: isDark ? "rgba(231,238,248,0.14)" : "rgba(255,255,255,0.16)" }]}>
                  <Icon size={18} color={focused ? activeColor : inactiveColor} strokeWidth={focused ? 2.6 : 2} />
                </View>
                <Text style={[styles.tabLabel, { color: focused ? activeColor : inactiveColor, fontWeight: focused ? "900" : "700" }]} numberOfLines={1}>
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
  },
  barOuter: {
    position: "relative",
  },
  tabsRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
  },
  tabBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  spacer: {
    width: HOLE_RADIUS * 2 + 8,
  },
  iconHalo: {
    minWidth: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 5,
  },
  tabLabel: {
    fontSize: 9.5,
    textAlign: "center",
    includeFontPadding: false,
  },
  fabAnchor: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 10,
    height: FAB_H,
    justifyContent: "flex-end",
  },
  fab: {
    width: FAB_W,
    height: FAB_H,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: FLOATING_FAB_COLOR,
    paddingHorizontal: 4,
    paddingVertical: 8,
    shadowColor: "#02201A",
    shadowOpacity: 0.30,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 5 },
    elevation: 8,
  },
  fabLabel: {
    color: FLOATING_FAB_FOREGROUND,
    fontSize: 9.5,
    fontWeight: "900",
    marginTop: 2,
    textAlign: "center",
  },
});
