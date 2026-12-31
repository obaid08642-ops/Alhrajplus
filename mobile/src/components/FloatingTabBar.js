// FloatingTabBar — ONE unified Shaary bottom bar (batch 2), used both
// as the bottom-tab navigator's tabBar and standalone inside stack
// screens (Map). StandaloneFloatingTabBar.js is a re-export shim.
//
// Identity values (brief + owner-approved 2026-12-30): floating bar
// with 12 side margin, 72 tall, radius 30. Liquid glass (owner
// 2027-01-01): surface at 82% (light) / 86% (dark) alpha with a
// bright top edge so content shows through softly; expo-blur is
// still not a dependency, so there is no true backdrop blur on
// native — alpha is kept high enough that labels stay readable
// over busy listing photos (honest limit, recorded in the report).
// The active tab is one measured pill that glides between slots.
// Center add capsule is the vertical lime 56x80 protruding
// 24 above the bar with a 7 page-background ring. Active icon is the
// darker orange token (palette.navActive, #C24E00 in light); the
// unread count is notify coral with BLACK text (palette.onNotify).
// Hidden above the keyboard and inside chat (the chat screen is a
// stack screen without this bar; the tab bar also hides itself when
// the focused route is a chat route or opts out via tabBarStyle).
import {
  View, Text, TouchableOpacity, StyleSheet, Animated, I18nManager,
  Keyboard, Platform,
} from "react-native";
import { useEffect, useRef, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import { Home, Film, MessageCircle, User, Plus } from "lucide-react-native";
import * as Haptics from "expo-haptics";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { useAuth } from "../AuthContext";
import api from "../api";
import { colors as tokenColors } from "../theme";
import { LIQUID_MOTION, hexWithAlpha } from "../motionMath";
import { useReducedMotion } from "./ui/motion";

export const BAR_HEIGHT = 72;
export const BAR_MARGIN = 12;
export const BAR_RADIUS = 30;
export const FAB_W = 56;
export const FAB_H = 80;
export const FAB_PROTRUDE = 24;
export const FAB_RING = 7;

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);

export function tabBarGeometryOf(width, bottomInset) {
  const W = Number.isFinite(width) && width > 0 ? Math.min(width, 10000) : 360;
  const inset = Number.isFinite(bottomInset)
    ? Math.max(0, Math.min(bottomInset, 200)) : 0;
  return {
    W,
    barWidth: Math.max(0, W - BAR_MARGIN * 2),
    barHeight: BAR_HEIGHT,
    barBottom: BAR_MARGIN + inset,
    // Capsule bottom sits 16 above the bar's bottom edge so its top
    // protrudes exactly FAB_PROTRUDE above the 68-tall bar; the
    // anchor subtracts the 7 ring that wraps the capsule.
    fabBottom: BAR_MARGIN + inset + (BAR_HEIGHT - FAB_H + FAB_PROTRUDE) - FAB_RING,
  };
}

export function tabBarColorOf(v) {
  return typeof v === "string" && v.trim() && v.trim().length <= 64
    && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : null;
}

export function tabBarColorsOf(palette, isDark) {
  const p = isRecord(palette) ? palette : {};
  return {
    isDark: isDark === true,
    surface: tabBarColorOf(p.surface),
    border: tabBarColorOf(p.border),
    bg: tabBarColorOf(p.bg),
    activeColor: tabBarColorOf(p.navActive),
    activeBg: tabBarColorOf(p.navActiveBg),
    inactiveColor: tabBarColorOf(p.navInactive),
    lime: tabBarColorOf(p.lime),
    onLime: tabBarColorOf(p.onLime),
    notify: tabBarColorOf(p.notify),
    onNotify: tabBarColorOf(p.onNotify),
  };
}

export function tabLabelOf(t, key) {
  if (typeof t !== "function") return key;
  try { const v = t(key); return typeof v === "string" && v ? v : key; }
  catch (_) { return key; }
}

const TAB_NAMES = ["HomeTab", "ReelsTab", "ChatTab", "ProfileTab"];
const CHAT_ROUTE_NAMES = ["ChatTab", "Chat", "ChatRoom", "Conversation"];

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
    currentName: current && typeof current.name === "string" ? current.name : null,
    hidden: (isRecord(opts.tabBarStyle) && opts.tabBarStyle.display === "none")
      || opts.tabBarVisible === false || opts.tabBarVisible === "false"
      || CHAT_ROUTE_NAMES.includes(current?.name),
  };
}

export function tabPressAllowedOf(ev) {
  return !(isRecord(ev) && ev.defaultPrevented === true);
}

export function standaloneTabKeyOf(activeKey) {
  return TAB_NAMES.includes(activeKey) ? activeKey : null;
}

export function unreadOfConversations(data) {
  const rows = Array.isArray(data) ? data
    : (isRecord(data) && Array.isArray(data.items) ? data.items : []);
  return rows.reduce((sum, c) => {
    const n = Number(isRecord(c) ? c.unread : NaN);
    return sum + (Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0);
  }, 0);
}

function useKeyboardOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const show = Keyboard.addListener(showEvent, () => setOpen(true));
    const hide = Keyboard.addListener(hideEvent, () => setOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return open;
}

function useChatUnread() {
  const auth = useAuth();
  const user = isRecord(auth) ? auth.user : null;
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!user) { setUnread(0); return undefined; }
    let cancelled = false;
    const fetchUnread = async () => {
      try {
        const { data } = await api.get("/chat/conversations");
        if (!cancelled) setUnread(unreadOfConversations(data));
      } catch (_) {}
    };
    fetchUnread();
    const id = setInterval(fetchUnread, 30000);
    return () => { cancelled = true; clearInterval(id); };
  }, [user]);
  return unread;
}

/**
 * Shared bar. mode "tabs": driven by the tab navigator state.
 * mode "standalone": embedded in a stack screen; activeKey names the
 * logically active tab and presses navigate via Main.
 */
function ShaaryTabBar({ mode, state, descriptors, navigation, activeKey }) {
  const i18n = useI18n();
  const t = (key) => tabLabelOf(i18n?.t, key);
  const theme = useThemeMode();
  const colors = tabBarColorsOf(theme?.palette, theme?.isDark);
  const insets = useSafeAreaInsets();
  const keyboardOpen = useKeyboardOpen();
  const unread = useChatUnread();
  const fabPress = useRef(new Animated.Value(1)).current;
  const reducedMotion = useReducedMotion();
  const tabLayouts = useRef({});
  const pillX = useRef(new Animated.Value(0)).current;
  const pillW = useRef(new Animated.Value(0)).current;
  const pillReady = useRef(false);
  const postAtRef = useRef(0);
  const tabNavRef = useRef({ name: null, at: 0 });
  const fabAnimRef = useRef(null);
  useEffect(() => () => {
    try { fabAnimRef.current?.stop?.(); } catch (_) {}
    try { fabPress.stopAnimation?.(); } catch (_) {}
  }, [fabPress]);

  const view = mode === "tabs" ? floatingTabViewOf(state, descriptors) : null;
  const focusedName = mode === "tabs"
    ? (view.index >= 0 ? state.routes[view.index]?.name : null)
    : standaloneTabKeyOf(activeKey);
  useEffect(() => {
    const layout = focusedName ? tabLayouts.current[focusedName] : null;
    if (!layout) return;
    const targetX = layout.x + 4;
    const targetW = Math.max(0, layout.width - 8);
    if (!pillReady.current || reducedMotion) {
      pillX.setValue(targetX); pillW.setValue(targetW);
      pillReady.current = true;
      return;
    }
    Animated.parallel([
      Animated.spring(pillX, { toValue: targetX, useNativeDriver: false,
        damping: LIQUID_MOTION.pillSpring.damping,
        stiffness: LIQUID_MOTION.pillSpring.stiffness,
        mass: LIQUID_MOTION.pillSpring.mass }),
      Animated.spring(pillW, { toValue: targetW, useNativeDriver: false,
        damping: LIQUID_MOTION.pillSpring.damping,
        stiffness: LIQUID_MOTION.pillSpring.stiffness,
        mass: LIQUID_MOTION.pillSpring.mass }),
    ]).start();
  }, [focusedName, reducedMotion, pillX, pillW]);

  if (keyboardOpen || (view && view.hidden)) return null;

  const geometry = tabBarGeometryOf(0, insets?.bottom);

  const goToPost = () => {
    const now = Date.now();
    if (now - postAtRef.current < 600) return;
    postAtRef.current = now;
    try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)?.catch(() => {}); } catch (_) {}
    try { fabAnimRef.current?.stop?.(); } catch (_) {}
    // Approved press motion: scale .97 in 120ms, spring return.
    fabAnimRef.current = Animated.sequence([
      Animated.timing(fabPress, { toValue: 0.97, duration: 120, useNativeDriver: true }),
      Animated.spring(fabPress, { toValue: 1, useNativeDriver: true, speed: 30, bounciness: 10 }),
    ]);
    fabAnimRef.current.start();
    try {
      if (mode === "tabs") {
        const parent = typeof navigation?.getParent === "function"
          ? navigation.getParent() : null;
        if (typeof parent?.navigate === "function") parent.navigate("Post");
        else postAtRef.current = 0;
      } else if (typeof navigation?.navigate === "function") {
        navigation.navigate("Post");
      } else postAtRef.current = 0;
    } catch (_) { postAtRef.current = 0; }
  };

  const pressTab = (tabName) => {
    if (mode === "tabs") {
      const routeIndex = view.tabIndexes[tabName] ?? -1;
      if (routeIndex === -1) return;
      let ev = null;
      try {
        if (typeof navigation?.emit === "function") {
          const route = state.routes[routeIndex];
          ev = navigation.emit({ type: "tabPress",
            target: isRecord(route) ? route.key : tabName,
            canPreventDefault: true });
        }
      } catch (_) { ev = null; }
      if (view.index !== routeIndex && tabPressAllowedOf(ev)
        && typeof navigation?.navigate === "function") {
        try { navigation.navigate(tabName); } catch (_) {}
      }
      return;
    }
    if (!standaloneTabKeyOf(tabName) || typeof navigation?.navigate !== "function") return;
    const now = Date.now();
    const last = tabNavRef.current;
    if (last.name === tabName && now - last.at < 600) return;
    tabNavRef.current = { name: tabName, at: now };
    try { navigation.navigate("Main", { screen: tabName }); }
    catch (_) { tabNavRef.current = { name: null, at: 0 }; }
  };

  const TABS_LTR = [
    { name: "HomeTab", icon: Home, label: t("الرئيسية") },
    { name: "ReelsTab", icon: Film, label: t("قصص") },
    { name: "_SPACER", icon: null, label: "" },
    { name: "ChatTab", icon: MessageCircle, label: t("رسائلي"), badge: unread },
    { name: "ProfileTab", icon: User, label: t("حسابي") },
  ];
  const TABS = I18nManager.isRTL ? [...TABS_LTR].reverse() : TABS_LTR;
  const testPrefix = mode === "tabs" ? "tab" : "standalone-tab";

  return (
    <View pointerEvents="box-none" style={styles.wrap}>
      <View
        pointerEvents="box-none"
        style={[styles.bar, {
          marginHorizontal: BAR_MARGIN,
          marginBottom: geometry.barBottom,
          backgroundColor: hexWithAlpha(colors.surface,
            colors.isDark ? LIQUID_MOTION.glassAlphaDark
                : LIQUID_MOTION.glassAlphaLight),
          borderColor: colors.border,
        }]}
        testID={mode === "tabs" ? "tab-bar-surface" : "standalone-tab-bar-surface"}
      >
        <View style={styles.tabsRow}>
          <Animated.View pointerEvents="none" testID="tab-bar-pill"
            style={[styles.tabPill, {
              backgroundColor: colors.activeBg,
              transform: [{ translateX: pillX }],
              width: pillW,
            }]} />
          {TABS.map((tab) => { const palette = theme?.palette || {};
            if (tab.name === "_SPACER") return <View key="spacer" style={styles.spacer} />;
            const focused = focusedName === tab.name;
            const Icon = tab.icon;
            return (
              <TouchableOpacity
                key={tab.name}
                onLayout={(e) => {
                  tabLayouts.current[tab.name] = e.nativeEvent.layout;
                  if (focusedName === tab.name && !pillReady.current) {
                    pillX.setValue(e.nativeEvent.layout.x + 4);
                    pillW.setValue(Math.max(0, e.nativeEvent.layout.width - 8));
                    pillReady.current = true;
                  }
                }}
                onPress={() => pressTab(tab.name)}
                activeOpacity={0.7}
                style={styles.tabBtn}
                testID={`${testPrefix}-${tab.name}`}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                accessibilityState={{ selected: focused }}
              >
                <View
                  testID={`${testPrefix}-icon-${tab.name}`}
                  style={styles.iconHalo}
                >
                  <Icon
                    size={22}
                    color={focused ? colors.activeColor : colors.inactiveColor}
                    strokeWidth={focused ? 2.6 : 2}
                  />
                  {tab.badge > 0 && (
                    <View
                      testID={`${testPrefix}-badge-${tab.name}`}
                      style={[styles.badge, { backgroundColor: palette.notify }]}
                    >
                      <Text style={[styles.badgeText, { color: palette.onNotify }]}>
                        {tab.badge > 99 ? "99+" : tab.badge}
                      </Text>
                    </View>
                  )}
                </View>
                <Text
                  style={[styles.tabLabel, {
                    color: focused ? colors.activeColor : colors.inactiveColor,
                    fontWeight: focused ? "700" : "400",
                  }]}
                  numberOfLines={1}
                >
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <View pointerEvents="box-none" style={[styles.fabAnchor, { bottom: geometry.fabBottom }]}>
        <Animated.View style={{ transform: [{ scale: fabPress }] }}>
          <TouchableOpacity
            onPress={goToPost}
            activeOpacity={0.85}
            style={[styles.fab, {
              backgroundColor: colors.lime,
              borderColor: colors.bg,
            }]}
            testID={mode === "tabs" ? "tab-fab-post" : "standalone-tab-fab"}
            accessibilityRole="button"
            accessibilityLabel={t("أضف إعلان")}
          >
            <Plus size={26} color={colors.onLime} strokeWidth={3} />
            <Text style={[styles.fabLabel, { color: colors.onLime }]} numberOfLines={2}>
              {t("أضف")}{"\n"}{t("إعلان")}
            </Text>
          </TouchableOpacity>
        </Animated.View>
      </View>
    </View>
  );
}

export default function FloatingTabBar({ state, descriptors, navigation }) {
  return (
    <ShaaryTabBar mode="tabs" state={state} descriptors={descriptors}
      navigation={navigation} />
  );
}

export function StandaloneFloatingTabBar({ activeKey = null }) {
  const navigation = useNavigation();
  return (
    <ShaaryTabBar mode="standalone" navigation={navigation}
      activeKey={activeKey} />
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
  bar: {
    height: BAR_HEIGHT,
    borderRadius: BAR_RADIUS,
    borderWidth: 1,
    borderTopWidth: 1.5,
    shadowColor: tokenColors.brandBlack,
    shadowOpacity: 0.18,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  tabsRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
  },
  tabPill: {
    position: "absolute",
    left: 0,
    top: 8,
    height: 56,
    borderRadius: 999,
  },
  tabBtn: {
    flex: 1,
    minHeight: 60,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  spacer: {
    width: FAB_W + FAB_RING * 2,
  },
  iconHalo: {
    minWidth: 36,
    height: 32,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  tabLabel: {
    fontSize: 12,
    textAlign: "center",
    includeFontPadding: false,
  },
  badge: {
    position: "absolute",
    top: -6,
    end: -8,
    minWidth: 22,
    height: 22,
    borderRadius: 999,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 12,
    fontWeight: "700",
    includeFontPadding: false,
  },
  fabAnchor: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 10,
  },
  fab: {
    width: FAB_W + FAB_RING * 2,
    height: FAB_H + FAB_RING * 2,
    borderRadius: 999,
    borderWidth: FAB_RING,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 2,
    shadowColor: tokenColors.brandBlack,
    shadowOpacity: 0.25,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  fabLabel: {
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 13,
    marginTop: 1,
    textAlign: "center",
    includeFontPadding: false,
  },
});
