// ProfileScreen — rebuilt to match web ProfilePage visual polish.
// Shows: header card (avatar + name + verified + stats), quick actions grid, full menu list.
import { useEffect, useState, useCallback, useRef } from "react";
import { showFeedback } from "../feedbackStore";
import { useI18n } from "../I18nContext";
import { View, Text, ScrollView, TouchableOpacity, Image, StyleSheet, ActivityIndicator, StatusBar } from "react-native";
import Constants from "expo-constants";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation, useFocusEffect } from "@react-navigation/native";
import { Platform, Linking, I18nManager } from "react-native";
import { User, Heart, ListIcon, LogOut, Settings, Info, FileText, Mail, Shield, ChevronLeft, ChevronRight, Sparkles, Bell, Bookmark, Users as UsersIcon, Award, MapPin, Gavel, Flame, Tag, Download, Apple, Smartphone, LayoutDashboard, Flag, CalendarClock, BookOpen } from "lucide-react-native";
import { useAuth } from "../AuthContext";
import api, { formatApiError } from "../api";
import { useThemeMode } from "../ThemeContext";
import { colors, radius, shadow } from "../theme";
import CountrySwitcher from "../components/CountrySwitcher";
import KycPanelMobile from "../components/KycPanelMobile";
import MyTrustDataPanelMobile from "../components/MyTrustDataPanelMobile";
import { thumbUrl } from "../imageUrl";
import { Skeleton } from "../components/ui";
import { reportChromeScroll } from "../scrollChrome";
import { tabBarClearanceOf } from "../motionMath";

function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function recordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function plainCopyOf(v) {
  const rec = recordOf(v);
  const out = {};
  let keys = [];
  try { keys = Object.keys(rec).slice(0, 200); } catch (_) { keys = []; }
  for (const key of keys) out[key] = field(rec, key);
  return out;
}
function recordOrNull(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? plainCopyOf(v) : null;
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}
const paletteOf = (p) => ({ ...colors, ...recordOf(p) });
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function idOf(v) { return textOf(v, 200).trim(); }
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function countOf(v) {
  return Math.min(1000000000, Math.max(0, Math.floor(finiteOf(v, 0))));
}
function numberTextOf(v) { return countOf(v).toLocaleString("en-US"); }
function rowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const row of v.slice(0, 500)) {
    if (row && typeof row === "object" && !Array.isArray(row)) out.push(plainCopyOf(row));
  }
  return out;
}
function useTOf(tRaw) {
  return useCallback((v) => {
    try {
      const r = typeof tRaw === "function" ? tRaw(v) : v;
      return typeof r === "string" && r ? r.slice(0, 500) : v;
    } catch (_) { return v; }
  }, [tRaw]);
}
function safeUserOf(v) { return recordOrNull(v); }
function navigateOf(nav, route, params) {
  try {
    const navigate = field(nav, "navigate");
    if (typeof navigate === "function" && /^[A-Za-z][A-Za-z0-9_]*$/.test(textOf(route, 80))) {
      navigate(route, params);
    }
  } catch (_) {}
}
function callOf(fn, ...args) {
  if (typeof fn !== "function") return undefined;
  return fn(...args);
}
function errorTextOf(err, fallback) {
  try {
    const formatted = typeof formatApiError === "function" ? formatApiError(err) : "";
    return textOf(formatted, 500) || fallback;
  } catch (_) { return fallback; }
}
function alertOf(title, message, buttons) {
  try { showFeedback(textOf(title, 300), message == null ? undefined : textOf(message, 1000), buttons); } catch (_) {}
}

const shadowCard = recordOf(field(shadow, "card"));
const shadowSoft = recordOf(field(shadow, "soft"));
function dateTextOf(v) {
  const text = textOf(v, 100);
  if (!text) return "";
  const parsed = new Date(text);
  if (!Number.isFinite(parsed.getTime())) return ""; // invalid date: no display
  try { return parsed.toLocaleDateString(); } catch (_) { return ""; }
}
function thumbOf(uri) {
  const text = textOf(uri, 2000).trim();
  if (!text) return "";
  try { return textOf(typeof thumbUrl === "function" ? thumbUrl(text, 300) : text, 2000); }
  catch (_) { return ""; }
}
function httpsUrlOf(v) {
  const url = textOf(v, 2000).trim();
  return /^https:\/\//i.test(url) ? url : ""; // empty/non-https url: no open
}
function openUrlOf(v) {
  const url = httpsUrlOf(v);
  if (!url) return;
  try {
    const opened = Linking.openURL(url);
    if (opened && typeof opened.catch === "function") opened.catch(() => {});
  } catch (_) {}
}

export default function ProfileScreen() {
  const i18n = plainCopyOf(safeHookValue(useI18n));
  const t = useTOf(field(i18n, "t"));
  const themeMode = plainCopyOf(safeHookValue(useThemeMode));
  const isDark = field(themeMode, "isDark") === true;
  const palette = paletteOf(field(themeMode, "palette")); const s = makeStyles(palette);
  const auth = plainCopyOf(safeHookValue(useAuth));
  const user = safeUserOf(field(auth, "user"));
  const logout = field(auth, "logout");
  const sessionState = textOf(field(auth, "sessionState"), 20);
  const refreshUser = field(auth, "refresh");
  const nav = safeHookValue(useNavigation);
  const insets = plainCopyOf(safeHookValue(useSafeAreaInsets));
  const topInset = Math.min(200, Math.max(0, finiteOf(field(insets, "top"), 0)));
  const aliveRef = useRef(true);
  const navRef = useRef(0);
  const loadSeqRef = useRef(0);
  const phoneRef = useRef(false);
  const verifyRef = useRef(false);
  const logoutRef = useRef(false);
  useEffect(() => () => { aliveRef.current = false; }, []);
  const go = (routeName, params) => {
    const now = Date.now();
    if (now - navRef.current < 600) return; // double-tap nav guard
    navRef.current = now;
    navigateOf(nav, routeName, params);
  };
  const [stats, setStats] = useState(null);
  const [verification, setVerification] = useState(null);
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const hasUser = !!user;
  const load = useCallback(async () => {
    if (!hasUser) return;
    const seq = ++loadSeqRef.current;
    const current = () => aliveRef.current && loadSeqRef.current === seq;
    const get = (url) => {
      try {
        const p = api.get(url);
        return (p && typeof p.catch === "function" ? p : Promise.resolve(null))
          .catch(() => ({ data: null }));
      } catch (_) { return Promise.resolve({ data: null }); }
    };
    try {
      const [st, v] = await Promise.all([
        get("/auth/me/stats"), get("/users/me/verification"),
      ]);
      if (!current()) return; // stale/unmounted: no setState
      setStats(recordOrNull(field(st, "data")));
      setVerification(recordOrNull(field(v, "data")));
    } catch (_) {}
  }, [hasUser]);
  const onProfileFocus = useCallback(() => { load(); }, [load]);
  useFocusEffect(onProfileFocus);
  if (!user) {
    return <ScrollView style={{
      flex: 1,
      backgroundColor: palette.bg
    }} contentContainerStyle={{ paddingBottom: tabBarClearanceOf(insets.bottom) }}>
                <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor={palette.bg} />
                <View testID="profile-guest" style={[s.guestWrap, {
        paddingTop: topInset + 60
      }]}>
                    <View style={s.guestAvatar}>
                        <View style={[StyleSheet.absoluteFillObject, { backgroundColor: palette.primary }]} />
                        <User size={36} color={palette.onPrimary} />
                    </View>
                    <Text style={s.guestTitle}>{sessionState === "unverified" ? t("تعذر التحقق من جلستك") : t("مرحباً بك في شاري")}</Text>
                    <Text style={s.guestSub}>{sessionState === "unverified" ? t("حسابك ما زال مسجلًا على هذا الجهاز. تحقق من الاتصال ثم أعد المحاولة.") : t("سجّل دخولك لإدارة إعلاناتك ومفضلتك")}</Text>
                    <View style={{
          flexDirection: "row",
          gap: 10,
          marginTop: 16
        }}>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تسجيل الدخول")} onPress={() => go("Login", { returnTo: "Main" })} style={s.guestPrimaryBtn} testID="profile-guest-login-btn">
                            <Text style={s.guestPrimaryText}>{t("تسجيل الدخول")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("حساب جديد")} onPress={() => go("Register")} style={s.guestSecondaryBtn} testID="profile-guest-register-btn">
                            <Text style={s.guestSecondaryText}>{t("حساب جديد")}</Text>
                        </TouchableOpacity>
                    </View>
                    <View style={[s.menuCard, { alignSelf: "stretch", marginHorizontal: 0, marginTop: 20 }]} testID="profile-guest-menu">
                        <MenuRow icon={Settings} label={t("الإعدادات واللغة والدولة")} onPress={() => go("Settings")} testID="profile-guest-settings" />
                        <MenuRow icon={Shield} label={t("مركز السلامة")} onPress={() => go("StaticPage", { slug: "safety" })} testID="profile-guest-safety" />
                        <MenuRow icon={FileText} label={t("الشروط والأحكام")} onPress={() => go("StaticPage", { slug: "terms" })} testID="profile-guest-terms" />
                        <MenuRow icon={Shield} label={t("سياسة الخصوصية")} onPress={() => go("StaticPage", { slug: "privacy" })} testID="profile-guest-privacy" />
                        <MenuRow icon={Mail} label={t("تواصل معنا")} onPress={() => go("StaticPage", { slug: "contact" })} testID="profile-guest-contact" last />
                    </View>
                </View>
            </ScrollView>;
  }
  const togglePhoneVisibility = async () => {
    if (!user || phoneRef.current) return; // double-tap phone guard
    phoneRef.current = true;
    setPhoneBusy(true);
    try {
      const next = field(user, "show_phone") === false ? true : false;
      await api.put("/users/me", { show_phone: next });
      try { await callOf(refreshUser); } catch (_) {}
      if (aliveRef.current) alertOf(next ? t("أصبح رقم جوالك مرئياً للمشترين") : t("تم إخفاء رقم جوالك"));
    } catch (e) {
      if (aliveRef.current) alertOf(t("خطأ"), errorTextOf(e, t("تعذر التحديث")));
    } finally {
      phoneRef.current = false;
      if (aliveRef.current) setPhoneBusy(false);
    }
  };
  const resendVerification = async () => {
    if (verifyRef.current) return; // double-tap verify guard
    verifyRef.current = true;
    setVerifyBusy(true);
    try {
      // The endpoint requires {email} (U-119: the body-less post
      // always answered 400) and replies with a generic success.
      const accountEmail = textOf(field(user, "email"), 254).trim();
      const response = plainCopyOf(await api.post("/auth/resend-verification", { email: accountEmail }));
      const data = plainCopyOf(field(response, "data"));
      if (field(data, "already_verified") === true) {
        if (aliveRef.current) alertOf(t("تم"), t("بريدك موثّق بالفعل"));
        try { await callOf(refreshUser); } catch (_) {}
      } else if (field(data, "sent") === false) {
        if (aliveRef.current) alertOf(t("تنبيه"), t("تعذر إرسال بريد التحقق"));
      } else if (aliveRef.current) {
        alertOf(t("تم"), `${t("تم إرسال بريد التحقق")}\n${t("تحقق من بريدك الإلكتروني")}`);
      }
    } catch (e) {
      if (aliveRef.current) alertOf(t("خطأ"), errorTextOf(e, t("تعذر إرسال بريد التحقق")));
    } finally {
      verifyRef.current = false;
      if (aliveRef.current) setVerifyBusy(false);
    }
  };
  const onLogout = () => {
    alertOf(t("تأكيد"), t("هل تريد تسجيل الخروج؟"), [{
      text: t("إلغاء"),
      style: "cancel"
    }, {
      text: t("خروج"),
      style: "destructive",
      onPress: async () => {
        if (logoutRef.current) return; // double-tap logout guard
        logoutRef.current = true;
        try { await callOf(logout); } catch (_) {}
        logoutRef.current = false;
        if (aliveRef.current) go("HomeTab");
      }
    }]);
  };
  const userName = textOf(field(user, "name"), 200).trim();
  const userEmail = textOf(field(user, "email"), 254).trim();
  const avatarUri = thumbOf(field(user, "avatar"));
  const ratingCount = countOf(field(stats, "rating_count"));
  const ratingAvg = Math.min(5, Math.max(0, finiteOf(field(stats, "rating_avg"), 0)));
  const verificationTier = textOf(field(verification, "tier"), 30);
  const identityExpiry = dateTextOf(field(verification, "identity_expires_at"));
  const versionText = textOf(field(plainCopyOf(field(Constants, "expoConfig")), "version"), 30)
    || textOf(field(plainCopyOf(field(Constants, "manifest")), "version"), 30) || "1.0.0";
  return <ScrollView style={{
    flex: 1,
    backgroundColor: palette.bg
  }} contentContainerStyle={{
    paddingBottom: tabBarClearanceOf(insets.bottom)
  }} showsVerticalScrollIndicator={false} onScroll={(e) => reportChromeScroll(e?.nativeEvent?.contentOffset?.y)} scrollEventThrottle={64}>
            <StatusBar barStyle="light-content" backgroundColor={palette.brandBlack} />

            {/* Hero / Profile header */}
            <View style={[s.heroWrap, {
      paddingTop: topInset + 14
    }]}>
                <View style={[StyleSheet.absoluteFillObject, { backgroundColor: palette.brandBlack }]} />
                <View style={[s.heroBlob, {
        top: -50,
        right: -50,
        backgroundColor: palette.primaryTintBg
      }]} />
                <View style={[s.heroBlob, {
        bottom: -50,
        left: -50,
        backgroundColor: palette.primaryTintBg
      }]} />

                <View style={s.heroInner}>
                    <View style={s.countrySwitcherWrap} testID="profile-country-switcher">
                        <CountrySwitcher tintLight />
                    </View>
                    <View style={s.avatarBox}>
                        {avatarUri ? <Image accessibilityLabel={userName || t("مستخدم")} source={{
            uri: avatarUri
          }} style={s.avatarImg} /> : <View style={[s.avatarImg, { backgroundColor: palette.primary, alignItems: "center", justifyContent: "center" }]}>
                                <Text style={s.avatarTxt}>{(userName || "U").slice(0, 1).toUpperCase()}</Text>
                            </View>}
                        {field(user, "verified") === true && <View style={s.verifiedBadge}><Award size={16} color={palette.onPrimary} /></View>}
                    </View>
                    <Text style={s.heroName} numberOfLines={1}>{userName || t("مستخدم")}</Text>
                    <Text style={s.heroEmail} numberOfLines={1}>{userEmail}</Text>

                    {/* Stats */}
                    {!stats && <View testID="profile-stats-skeleton" style={{ marginTop: 14, width: "80%" }}><Skeleton variant="list" lines={1} /></View>}
                    <View style={s.statsRow}>
                        <Stat label={t("إعلانات")} value={stats ? numberTextOf(field(stats, "total_listings")) : "—"} />
                        <View style={s.statDivider} />
                        <Stat label={t("مفضلة")} value={stats ? numberTextOf(field(stats, "favorites_count")) : "—"} />
                        <View style={s.statDivider} />
                        <Stat label={t("تقييم")} value={ratingCount > 0 ? ratingAvg.toFixed(1) : "—"} />
                    </View>
                </View>
            </View>

            {verification && <View style={[s.infoCard, shadowCard]} testID="profile-verification-card">
                    <View style={s.infoIcon}><Shield size={24} color={palette.primary} /></View>
                    <View style={{ flex: 1 }}>
                        <Text style={s.infoLabel}>{t("مستوى التوثيق")}</Text>
                        <Text style={s.infoSub}>
                            {verificationTier === "identity" ? t("هوية موثّقة") : verificationTier === "contact" ? t("جوال موثّق") : t("غير موثّق")}
                            {field(verification, "identity_expired") === true ? ` · ${t("انتهى توثيق الهوية")}` : identityExpiry ? ` · ${t("توثيق الهوية سارٍ حتى")} ${identityExpiry}` : ""}
                        </Text>
                    </View>
                </View>}

            <MyTrustDataPanelMobile />
            <KycPanelMobile />

            {/* Quick actions grid */}
            <View style={s.quickGrid}>
                <QuickTile icon={ListIcon} label={t("إعلاناتي")} tint={palette.primaryText} tintBg={palette.primaryTintBg} onPress={() => go("MyListings")} />
                <QuickTile icon={Heart} label={t("المفضلة")} tint={palette.primaryText} tintBg={palette.primaryTintBg} onPress={() => go("Favorites")} />
                <QuickTile icon={Sparkles} label={t("المساعد")} tint={palette.primaryText} tintBg={palette.primaryTintBg} onPress={() => go("AIAssistant")} />
                <QuickTile icon={Gavel} label={t("المزادات")} tint={palette.primaryText} tintBg={palette.primaryTintBg} onPress={() => go("Auctions")} />
                <QuickTile icon={Tag} label={t("العروض")} tint={palette.primaryText} tintBg={palette.primaryTintBg} onPress={() => go("Offers")} />
                <QuickTile icon={Flame} label={t("الصفقات")} tint={palette.primaryText} tintBg={palette.primaryTintBg} onPress={() => go("Deals")} />
                <QuickTile icon={MapPin} label={t("الخريطة")} tint={palette.primaryText} tintBg={palette.primaryTintBg} onPress={() => go("Map")} />
                <QuickTile icon={Bookmark} label={t("محفوظات")} tint={palette.primaryText} tintBg={palette.primaryTintBg} onPress={() => go("SavedSearches")} />
            </View>

            {/* Menu list */}
            <View style={[s.menuCard, shadowCard]}>
                <MenuSection label={t("نشاطي والبيع والشراء")} testID="profile-menu-section-activity" />
                <MenuRow icon={Sparkles} label={t("العملات المكتسبة والدعوات")} onPress={() => go("Coins")} testID="menu-coins" />
                <MenuRow icon={LayoutDashboard} label={t("لوحة البائع")} onPress={() => go("SellerDashboard")} testID="menu-seller-dashboard" />
                <MenuRow icon={Settings} label={t("إعدادات واجهة المتجر")} onPress={() => go("StorefrontSettings")} testID="profile-storefront" />
                <MenuRow icon={Flag} label={t("بلاغاتي")} onPress={() => go("MyReports")} testID="menu-my-reports" />
                <MenuRow icon={CalendarClock} label={t("مواعيد المعاينة")} onPress={() => go("Viewings")} testID="menu-viewings" />
                <MenuRow icon={CalendarClock} label={t("الحزم والحجز والإيجار والمقايضة")} onPress={() => go("Adjacent")} testID="menu-adjacent" />
                <MenuRow icon={Flag} label={t("طلبات الشراء")} onPress={() => go("BuyRequests")} testID="menu-buy-requests" />
                <MenuRow icon={FileText} label={t("تقديماتي")} onPress={() => go("MyApplications")} testID="menu-my-applications" />
                <MenuRow icon={Settings} label={t("ملف سيارتي")} onPress={() => go("MyCars")} testID="menu-my-cars" />
                <MenuRow icon={UsersIcon} label={t("متابعاتي")} onPress={() => go("Following")} testID="menu-following" />
                <MenuRow icon={Flag} label={t("الإعلانات المخفية")} onPress={() => go("HiddenListings")} testID="menu-hidden-listings" />
                <MenuRow icon={Sparkles} label={t("القسم المجاني — عطاء وإعادة استخدام")} onPress={() => go("FreeSection")} testID="menu-free-section" />
                <MenuRow icon={LayoutDashboard} label={t("المعارض والوكالات — مجانًا")} onPress={() => go("Entities")} testID="menu-entities" />
                <MenuRow icon={Bell} label={t("قائمة المتابعة")} onPress={() => go("Watchlist")} testID="profile-watchlist" />
                <MenuSection label={t("حسابي والأمان")} testID="profile-menu-section-account" />
                <MenuRow icon={User} label={t("إعدادات الحساب")} onPress={() => go("AccountSettings")} testID="menu-account-settings" />
                <MenuRow icon={Settings} label={t("الإعدادات")} onPress={() => go("Settings")} testID="menu-settings" />
                <MenuRow icon={Bell} label={t("الإشعارات")} onPress={() => go("Notifications")} testID="menu-notifications" />
                <MenuRow icon={Bell} label={t("تنبيهات الأسعار")} onPress={() => go("PriceAlerts")} testID="profile-price-alerts" />
                <MenuRow icon={CalendarClock} label={t("مركز الثقة — التقييم الأعمى والجدية والتوثيق")} onPress={() => go("Trust")} testID="menu-trust" />
                <MenuRow icon={Shield} label={t("التحقق من البائع")} onPress={() => go("VerifySeller")} testID="menu-verify-seller" />
                <MenuRow icon={Shield} label={t("جلسات تسجيل الدخول")} onPress={() => go("Sessions")} testID="profile-sessions" />
                <MenuRow icon={Shield} label={t("التحقق بخطوتين")} onPress={() => go("MfaSecurity")} testID="profile-mfa" />
                <MenuRow icon={Smartphone} label={t("سجل المكالمات الصوتية")} onPress={() => go("CallHistory")} testID="profile-call-history" />
                {field(user, "email_verified") !== true && <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إعادة إرسال بريد التحقق")} accessibilityState={{ disabled: verifyBusy, busy: verifyBusy }} onPress={resendVerification} activeOpacity={0.65} disabled={verifyBusy} style={[s.menuRow, s.menuRowBorder]} testID="profile-resend-verification">
                    <Mail size={20} color={palette.primary} />
                    <Text style={s.menuLabel}>{t("إعادة إرسال بريد التحقق")}</Text>
                    {verifyBusy ? <ActivityIndicator size="small" color={palette.primary} /> : (I18nManager.isRTL ? <ChevronLeft size={16} color={palette.textMuted} /> : <ChevronRight size={16} color={palette.textMuted} />)}
                </TouchableOpacity>}
                <MenuRow icon={Smartphone} label={field(user, "phone_verified") === true ? t("رقم الهاتف موثّق") : t("إضافة وتوثيق رقم الهاتف")} onPress={() => go("PhoneVerification")} testID="profile-phone-verification" />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={field(user, "show_phone") === false ? t("إظهار رقم جوالي للمشترين") : t("إخفاء رقم جوالي عن المشترين")} accessibilityState={{ disabled: phoneBusy, busy: phoneBusy }} onPress={togglePhoneVisibility} activeOpacity={0.65} disabled={phoneBusy} style={[s.menuRow, s.menuRowBorder]} testID="profile-toggle-phone">
                    <MapPin size={20} color={palette.primary} />
                    <Text style={s.menuLabel}>
                        {field(user, "show_phone") === false ? t("إظهار رقم جوالي للمشترين") : t("إخفاء رقم جوالي عن المشترين")}
                    </Text>
                    {phoneBusy ? <ActivityIndicator size="small" color={palette.primary} /> : (I18nManager.isRTL ? <ChevronLeft size={16} color={palette.textMuted} /> : <ChevronRight size={16} color={palette.textMuted} />)}
                </TouchableOpacity>
                <MenuSection label={t("المساعدة والمعلومات")} testID="profile-menu-section-help" />
                <MenuRow icon={Mail} label={t("الدعم والمساعدة")} onPress={() => go("Support")} testID="profile-support" />
                <MenuRow icon={BookOpen} label={t("أدلة الشراء الآمن")} onPress={() => go("Guides")} testID="menu-guides" />
                <MenuRow icon={Sparkles} label={t("وكيل الشراء")} onPress={() => go("BuyingAgent")} testID="menu-buying-agent" />
                <MenuRow icon={BookOpen} label={t("مقارنة منصات الإعلانات المبوبة")} onPress={() => go("Compare")} testID="menu-compare" />
                <MenuRow icon={BookOpen} label={t("تقرير أسعار السوق")} onPress={() => go("MarketReport")} testID="menu-market-report" />
                <MenuRow icon={Info} label={t("عن التطبيق")} onPress={() => go("StaticPage", {
        slug: "about"
      })} />
                <MenuRow icon={Shield} label={t("مركز السلامة")} onPress={() => go("StaticPage", {
        slug: "safety"
      })} testID="profile-safety" />
                <MenuRow icon={FileText} label={t("الشروط والأحكام")} onPress={() => go("StaticPage", {
        slug: "terms"
      })} testID="profile-terms" />
                <MenuRow icon={Shield} label={t("سياسة الخصوصية")} onPress={() => go("StaticPage", {
        slug: "privacy"
      })} testID="profile-privacy" />
                <MenuRow icon={Shield} label={t("سياسة المجانية وعدم الدفع")} onPress={() => go("StaticPage", {
        slug: "refunds"
      })} testID="profile-refunds" />
                <MenuRow icon={LogOut} label={t("تسجيل الخروج")} tint={palette.danger} danger onPress={onLogout} last />
            </View>

            {/* Download App card — mobile users see their store as primary, others secondary */}
            <DownloadAppCardMobile t={t} />

            <Text style={s.versionText} testID="profile-version">v{versionText}</Text>
        </ScrollView>;
}

function DownloadAppCardMobile(props) {
  const palette = paletteOf(field(safeHookValue(useThemeMode), "palette")); const s = makeStyles(palette);
    const i18n = plainCopyOf(safeHookValue(useI18n));
    const t = useTOf(field(i18n, "t") || field(props, "t"));
    const openRef = useRef(0);
    const platformOS = textOf(field(Platform, "OS"), 20);
    const isIOS = platformOS === "ios";
    const isAndroid = platformOS === "android";
    // Store URLs are read from Expo extra config so we never hardcode them.
    const extra = plainCopyOf(field(plainCopyOf(field(Constants, "expoConfig")), "extra"));
    const APPSTORE = httpsUrlOf(field(extra, "appStoreUrl"));
    const PLAY = httpsUrlOf(field(extra, "playStoreUrl"));
    const APPGALLERY = httpsUrlOf(field(extra, "appGalleryUrl"));
    const open = (u) => {
        const now = Date.now();
        if (now - openRef.current < 600) return; // double-tap open guard
        openRef.current = now;
        openUrlOf(u);
    };
    const stores = [
        { key: "appstore", label: "App Store", sub: "iOS", url: APPSTORE, Icon: Apple, match: isIOS },
        { key: "playstore", label: "Google Play", sub: "Android", url: PLAY, Icon: Smartphone, match: isAndroid },
        { key: "appgallery", label: "AppGallery", sub: "Huawei", url: APPGALLERY, Icon: Download, match: false },
    ];
    const primary = stores.find((st) => st.match && st.url) || null;
    const others = primary ? stores.filter((st) => st.key !== primary.key) : stores;
    const PrimaryIcon = primary && typeof primary.Icon === "function" ? primary.Icon : Download;
    return (
        <View style={s.dlCard} testID="profile-download-card">
            <View style={s.dlHeader}>
                <Download size={20} color={palette.primary} strokeWidth={2.4} />
                <Text style={s.dlTitle}>{t("حمّل التطبيق")}</Text>
            </View>
            <Text style={s.dlSub}>{t("تجربة أسرع، إشعارات فورية، ومميزات حصرية على الجوال.")}</Text>
            {primary && (
                <TouchableOpacity accessibilityRole="link" accessibilityLabel={`${t("نزّل من")} ${primary.label}`} onPress={() => open(primary.url)} style={s.dlPrimary} activeOpacity={0.85} testID={`download-primary-${primary.key}`}>
                    <PrimaryIcon size={22} color={palette.onPrimary} strokeWidth={2.4} />
                    <Text style={s.dlPrimaryText}>{`${t("نزّل من")} ${primary.label}`}</Text>
                </TouchableOpacity>
            )}
            <View style={s.dlOthersRow}>
                {others.map((st) => {
                    const StoreIcon = typeof st.Icon === "function" ? st.Icon : Download;
                    return (
                    <TouchableOpacity
                        key={st.key}
                        accessibilityRole="link"
                        accessibilityLabel={st.label}
                        accessibilityState={{ disabled: !st.url }}
                        disabled={!st.url}
                        onPress={() => open(st.url)}
                        style={[s.dlOther, !st.url && s.dlOtherDisabled]}
                        testID={`download-store-${st.key}`}
                        activeOpacity={0.75}
                    >
                        <StoreIcon size={20} color={st.url ? palette.text : palette.textMuted} />
                        <Text style={[s.dlOtherLabel, !st.url && { color: palette.textMuted }]}>{st.label}</Text>
                        <Text style={s.dlOtherSub}>{st.url ? st.sub : t("قريباً")}</Text>
                    </TouchableOpacity>
                    );
                })}
            </View>
        </View>
    );
}
function Stat(props) {
  const palette = paletteOf(field(safeHookValue(useThemeMode), "palette")); const s = makeStyles(palette);
  const label = textOf(field(props, "label"), 200);
  const value = textOf(field(props, "value"), 100) || "—";
  return <View accessibilityLabel={`${label}: ${value}`} style={{
    flex: 1,
    alignItems: "center"
  }}>
            <Text style={s.statValue}>{value}</Text>
            <Text style={s.statLabel}>{label}</Text>
        </View>;
}
function QuickTile(props) {
  const palette = paletteOf(field(safeHookValue(useThemeMode), "palette")); const s = makeStyles(palette);
  const Icon = typeof field(props, "icon") === "function" ? field(props, "icon") : User;
  const label = textOf(field(props, "label"), 200);
  const tint = textOf(field(props, "tint"), 40) || palette.primary;
  const tintBg = textOf(field(props, "tintBg"), 60) || palette.primaryTintBg;
  const onPress = field(props, "onPress");
  const pressRef = useRef(0);
  const press = () => {
    const now = Date.now();
    if (now - pressRef.current < 600) return; // double-tap tile guard
    pressRef.current = now;
    try { callOf(onPress); } catch (_) {}
  };
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} onPress={press} style={s.tileBtn} activeOpacity={0.85}>
            <View style={[s.tileIcon, {
      backgroundColor: tintBg
    }]}>
                <Icon size={22} color={tint} strokeWidth={2.2} />
            </View>
            <Text style={s.tileLabel}>{label}</Text>
        </TouchableOpacity>;
}
function MenuSection(props) {
  const palette = paletteOf(field(safeHookValue(useThemeMode), "palette")); const s = makeStyles(palette);
  const label = textOf(field(props, "label"), 300);
  const testID = textOf(field(props, "testID"), 100) || undefined;
  return <View style={s.menuSection} testID={testID} accessibilityRole="header"><Text style={s.menuSectionLabel}>{label}</Text></View>;
}
function MenuRow(props) {
  const palette = paletteOf(field(safeHookValue(useThemeMode), "palette")); const s = makeStyles(palette);
  const Icon = typeof field(props, "icon") === "function" ? field(props, "icon") : Info;
  const label = textOf(field(props, "label"), 300);
  const onPress = field(props, "onPress");
  const tint = textOf(field(props, "tint"), 40) || palette.primary;
  const last = field(props, "last") === true;
  const testID = textOf(field(props, "testID"), 100) || undefined;
  const pressRef = useRef(0);
  const press = () => {
    const now = Date.now();
    if (now - pressRef.current < 600) return; // double-tap menu guard
    pressRef.current = now;
    try { callOf(onPress); } catch (_) {}
  };
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} onPress={press} activeOpacity={0.65} style={[s.menuRow, !last && s.menuRowBorder]} testID={testID}>
            <Icon size={20} color={tint} />
            <Text style={[s.menuLabel, field(props, "danger") === true && {
      color: palette.danger
    }]}>{label}</Text>
            {I18nManager.isRTL ? <ChevronLeft size={16} color={palette.textMuted} /> : <ChevronRight size={16} color={palette.textMuted} />}
        </TouchableOpacity>;
}
const makeStyles = (palette) => StyleSheet.create({
  // Guest
  guestWrap: {
    alignItems: "center",
    paddingHorizontal: 24
  },
  guestAvatar: {
    width: 80,
    height: 80,
    borderRadius: 999,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14
  },
  guestTitle: {
    fontSize: 18,
    fontWeight: "900",
    color: palette.text
  },
  guestSub: {
    fontSize: 12,
    color: palette.textMuted,
    textAlign: "center",
    marginTop: 4
  },
  guestPrimaryBtn: { minHeight: 44, justifyContent: "center",
    backgroundColor: palette.primary,
    borderRadius: 999,
    paddingHorizontal: 22,
    paddingVertical: 10
  },
  guestPrimaryText: {
    color: palette.onPrimary,
    fontSize: 14,
    fontWeight: "800"
  },
  guestSecondaryBtn: { minHeight: 44, justifyContent: "center",
    backgroundColor: palette.surface,
    borderRadius: 999,
    paddingHorizontal: 22,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: palette.border
  },
  guestSecondaryText: {
    color: palette.text,
    fontSize: 14,
    fontWeight: "800"
  },
  // Hero
  heroWrap: {
    paddingBottom: 24,
    overflow: "hidden",
    position: "relative"
  },
  heroBlob: {
    position: "absolute",
    width: 200,
    height: 200,
    borderRadius: 999
  },
  heroInner: {
    alignItems: "center",
    paddingHorizontal: 20
  },
  countrySwitcherWrap: {
    position: "absolute",
    top: 4,
    end: 16,
    zIndex: 5
  },
  avatarBox: {
    width: 88,
    height: 88,
    position: "relative"
  },
  avatarImg: {
    width: 88,
    height: 88,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 3,
    borderColor: palette.border
  },
  avatarTxt: {
    color: palette.onPrimary,
    fontSize: 38,
    fontWeight: "900"
  },
  verifiedBadge: {
    position: "absolute",
    bottom: 0,
    end: 0,
    width: 26,
    height: 26,
    borderRadius: 999,
    backgroundColor: palette.success,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: palette.secondary
  },
  heroName: {
    color: palette.onMedia,
    fontSize: 18,
    fontWeight: "900",
    marginTop: 10
  },
  heroEmail: {
    color: palette.onMedia,
    fontSize: 14,
    marginTop: 2
  },
  statsRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 16,
    backgroundColor: palette.onMediaSoft,
    borderRadius: 16,
    paddingVertical: 10,
    paddingHorizontal: 20,
    alignSelf: "stretch"
  },
  statValue: {
    color: palette.onMedia,
    fontSize: 16,
    fontWeight: "900"
  },
  statLabel: {
    color: palette.onMedia,
    fontSize: 12,
    marginTop: 2
  },
  statDivider: {
    width: 1,
    height: 24,
    backgroundColor: palette.surfaceElevated
  },
  // Verification info card
  infoCard: {
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: 18,
    padding: 14,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: palette.primaryTintBg,
    borderWidth: 1,
    borderColor: palette.warning
  },
  infoIcon: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: palette.primaryTintBg,
    alignItems: "center",
    justifyContent: "center",
    marginEnd: 10
  },
  infoLabel: { fontSize: 16, fontWeight: "700", color: palette.warning },
  infoSub: { fontSize: 12, color: palette.warning, marginTop: 2 },
  // Quick grid
  quickGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    paddingHorizontal: 8,
    marginTop: 14,
    gap: 0
  },
  tileBtn: {
    width: "25%",
    minHeight: 64,
    alignItems: "center",
    paddingVertical: 10,
    gap: 5
  },
  tileIcon: {
    width: 48,
    height: 48,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center"
  },
  tileLabel: {
    fontSize: 12,
    fontWeight: "800",
    color: palette.text
  },
  // Menu
  menuCard: {
    backgroundColor: palette.surface,
    borderRadius: 20,
    marginHorizontal: 14,
    marginTop: 14,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: palette.border,
    ...shadowSoft
  },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
    minHeight: 52
  },
  menuRowBorder: {
    borderBottomWidth: 1,
    borderColor: palette.border
  },
  menuLabel: {
    flex: 1,
    fontSize: 16,
    fontWeight: "700",
    color: palette.text
  },
  menuSection: {
    paddingHorizontal: 14,
    paddingTop: 16,
    paddingBottom: 6,
    backgroundColor: palette.surfaceElevated
  },
  menuSectionLabel: {
    fontSize: 12,
    fontWeight: "900",
    color: palette.textMuted
  },
  versionText: {
    textAlign: "center",
    color: palette.textMuted,
    fontSize: 12,
    marginTop: 20
  },
  // Download App card
  dlCard: {
    backgroundColor: palette.surfaceCard,
    borderRadius: 20,
    marginHorizontal: 12,
    marginTop: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: palette.primaryTintBg,
    ...shadowCard
  },
  dlHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 6
  },
  dlTitle: {
    fontSize: 16,
    fontWeight: "900",
    color: palette.text
  },
  dlSub: {
    fontSize: 14,
    color: palette.textMuted,
    marginBottom: 12,
    lineHeight: 17
  },
  dlPrimary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: palette.primary,
    paddingVertical: 14,
    borderRadius: 16,
    marginBottom: 10,
    shadowColor: palette.brandBlack,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 6
  },
  dlPrimaryText: {
    color: palette.onPrimary,
    fontWeight: "900",
    fontSize: 14
  },
  dlOthersRow: {
    flexDirection: "row",
    gap: 8
  },
  dlOther: {
    flex: 1,
    alignItems: "center",
    gap: 4,
    paddingVertical: 12,
    backgroundColor: palette.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.border
  },
  dlOtherDisabled: {
    opacity: 0.55
  },
  dlOtherLabel: {
    fontSize: 12,
    fontWeight: "800",
    color: palette.text
  },
  dlOtherSub: {
    fontSize: 12,
    color: palette.textMuted
  }
});