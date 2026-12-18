import "react-native-gesture-handler";
import { OWN_HOSTS, DEEP_LINK_PREFIXES } from "./src/siteConfig";
import { installLatinDigitsPolicy } from "./src/latinDigits";

installLatinDigitsPolicy();

// ---------- Runtime crash trap ----------
// Captures the FIRST uncaught error during bundle evaluation OR initial render
// so it shows up clearly on Expo Go instead of a generic "App entry not found".
// Stored in globalThis so ErrorBoundary can render it on screen.
if (typeof global !== "undefined" && global.ErrorUtils && !global.__APP_CRASH_TRAP_INSTALLED__) {
    global.__APP_CRASH_TRAP_INSTALLED__ = true;
    const prev = global.ErrorUtils.getGlobalHandler && global.ErrorUtils.getGlobalHandler();
    global.ErrorUtils.setGlobalHandler((err, isFatal) => {
        try {
            global.__APP_RUNTIME_ERROR__ = {
                message: String(err && err.message) || String(err),
                stack: String(err && err.stack || "").split("\n").slice(0, 25).join("\n"),
                isFatal: !!isFatal,
                at: Date.now(),
            };
            // eslint-disable-next-line no-console
            console.error("[APP_RUNTIME_ERROR]", global.__APP_RUNTIME_ERROR__);
        } catch (_) {}
        if (prev) prev(err, isFatal);
    });
}

import { useEffect, useRef, useState } from "react";
import { NavigationContainer, useNavigationContainerRef } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { StatusBar } from "expo-status-bar";
import { ActivityIndicator, Appearance, View, I18nManager, Text, AppState } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as Linking from "expo-linking";
import FloatingTabBar from "./src/components/FloatingTabBar";
import AIAssistantFab from "./src/components/AIAssistantFab";
import { AuthProvider, useAuth } from "./src/AuthContext";
import ErrorBoundary from "./src/ErrorBoundary";
import { I18nProvider } from "./src/I18nContext";
import { CountryProvider } from "./src/CountryContext";
import { ThemeModeProvider, useThemeMode, GATE_BG } from "./src/ThemeContext";
import HomeScreen from "./src/screens/HomeScreen";
import { LoginScreen, RegisterScreen } from "./src/screens/AuthScreens";
import { ForgotPasswordScreen, ResetPasswordScreen } from "./src/screens/PasswordReset";
import { CategoriesScreen, CategoryListingsScreen, NotificationsScreen, SettingsScreen, StaticPageScreen, NotifSettingsScreen, SavedSearchesScreen, SavedSearchResultsScreen, FollowingScreen, MfaSecurityScreen } from "./src/screens/MoreScreens";
import SearchScreen from "./src/screens/SearchScreen";
import SellerProfileScreen from "./src/screens/SellerProfile";
import OffersScreen from "./src/screens/OffersScreen";
import PhoneVerificationScreen from "./src/screens/PhoneVerificationScreen";
import ListingDetailScreen from "./src/screens/ListingDetailScreen";
import ProfileScreen from "./src/screens/ProfileScreen";
import PostScreen from "./src/screens/PostScreen";
import ChatScreen from "./src/screens/ChatScreen";
import MapScreen from "./src/screens/MapScreen";
import ReelsScreen from "./src/screens/ReelsScreen";
import { FavoritesScreen, WatchlistScreen, MyListingsScreen, DealsScreen } from "./src/screens/OtherScreens";
import AuctionsScreen from "./src/screens/AuctionsScreen";
import FlightsScreen from "./src/screens/FlightsScreen";
import WalletScreen from "./src/screens/WalletScreen";
import AIAssistantScreen from "./src/screens/AIAssistantScreen";
import AdminDashboardScreen from "./src/screens/AdminDashboardScreen";
import { BuyRequestsScreen, SupportTicketsScreen } from "./src/screens/WorkflowScreens";
import { MyApplicationsScreen, CompanyScreen } from "./src/screens/JobsScreens";
import { MyCarsScreen } from "./src/screens/MyCarsScreen";
import { SellerDashboardScreen, MyReportsScreen } from "./src/screens/SellerOpsScreens";
import { ViewingsScreen, GuidesScreen } from "./src/screens/TrustScreens";
import { AdjacentScreen } from "./src/screens/AdjacentScreens";
import { ReauditGapsScreen } from "./src/screens/ReauditGapsScreen";
import { HiddenListingsScreen, VerifySellerScreen, CompareScreen, MarketReportScreen, CarReportScreen } from "./src/screens/ParityScreens";
import { TrustSweepScreen } from "./src/screens/TrustSweepScreens";
import { PriceAlertsScreen, SessionsScreen, SupportTicketDetailScreen, ReferralLeaderboardScreen, CallHistoryScreen, StorefrontSettingsScreen } from "./src/screens/JourneyScreens";
import { theme, colors } from "./src/theme";
import { registerForNotifications, setNotificationNavigationRef } from "./src/notifications";
import { useI18n } from "./src/I18nContext";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { noteAppSession } from "./src/ratingPrompt";
import { trackEvent, startAnalyticsSession, endAnalyticsSession } from "./src/analytics";

// Apply RTL at module load from a saved language when available; otherwise
// follow the device locale. Arabic and Urdu are RTL; unsupported locale lookup
// deterministically falls back to Arabic.
function deviceLanguageIsRTL() {
    try {
        const locale = Intl?.DateTimeFormat?.().resolvedOptions?.().locale || "ar";
        const language = String(locale).toLowerCase().split("-")[0].split("_")[0];
        return language === "ar" || language === "ur";
    } catch (_) {
        // Product fallback: Arabic is the default whenever the device locale
        // cannot be resolved.
        return true;
    }
}


const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

function TabsNavigator() {
    return (
        <Tab.Navigator
            tabBar={(props) => <FloatingTabBar {...props} />}
            screenOptions={{ headerShown: false }}
        >
            <Tab.Screen name="HomeTab" component={HomeScreen} />
            <Tab.Screen
              name="ReelsTab"
              component={ReelsScreen}
              options={{ tabBarStyle: { display: "none" } }}
            />
            <Tab.Screen name="ChatTab" component={ChatScreen} />
            <Tab.Screen name="ProfileTab" component={ProfileScreen} />
        </Tab.Navigator>
    );
}

function Navigation() {
    const { user, loading } = useAuth();
    const { t } = useI18n();
    // Container-level ref — works OUTSIDE any navigator (unlike useNavigation).
    // Passed down to the global floating FAB so it can navigate without hooks.
    const navRef = useNavigationContainerRef();

    useEffect(() => {
        if (user) registerForNotifications();
    }, [user]);

    // D4 analytics session lifecycle: session_start on foreground (and as a
    // fresh session on login), session_end on background. "inactive" (iOS
    // control centre / call banner) deliberately does not end the session.
    useEffect(() => {
        startAnalyticsSession({ source: "app_foreground" });
        const sub = AppState.addEventListener("change", (state) => {
            if (state === "active") startAnalyticsSession({ source: "app_foreground" });
            else if (state === "background") endAnalyticsSession({ source: "app_background" });
        });
        return () => sub.remove();
    }, []);

    const wasLoggedInRef = useRef(null);
    useEffect(() => {
        if (user === null) return; // still restoring the session
        const loggedIn = !!user;
        // Guest -> logged-in transition only; a restored session already
        // emitted session_start on foreground above.
        if (wasLoggedInRef.current === false && loggedIn) {
            startAnalyticsSession({ force: true, source: "login" });
        }
        wasLoggedInRef.current = loggedIn;
    }, [user]);

    useEffect(() => {
        const trackIncomingLink = (value) => {
            if (!value) return;
            try {
                const parsed = new URL(value);
                const allowed = parsed.protocol === "harajplus:" || OWN_HOSTS.includes(parsed.hostname);
                if (!allowed) return;
                const listingId = parsed.pathname.match(/^\/listing\/([^/?#]+)/)?.[1];
                trackEvent("screen_view", { path: parsed.pathname || "/", listing_id: listingId, category: "app_deep_link" });
            } catch (_) {}
        };
        Linking.getInitialURL().then(trackIncomingLink).catch(() => {});
        const subscription = Linking.addEventListener("url", ({ url }) => trackIncomingLink(url));
        return () => subscription.remove();
    }, []);

    // Deep-link config so notifications/URLs route to the right screen.
    const linking = {
        prefixes: [Linking.createURL("/"), "harajplus://", ...DEEP_LINK_PREFIXES],
        config: {
            screens: {
                Main: {
                    screens: {
                        HomeTab: "",
                        ReelsTab: "reels",
                        ChatTab: "chat",
                        ProfileTab: "profile",
                    },
                },
                ListingDetail: "listing/:id",
                SellerProfile: "seller/:sellerId",
                Company: "company/:employerId",
                MyApplications: "my-applications",
                Chat: "chat-thread/:to?",
                CategoryListings: "category/:categoryKey",
                // S5 deep-link map (backend/seo_s5.py DEEP_LINK_ROUTES):
                // /city/:slug/:categoryKey -> category list in that
                // city; /city/:slug -> Search pre-filtered by city.
                CityCategory: "city/:slug/:categoryKey",
                CitySearch: "city/:slug",
                Categories: "categories",
                Search: "search",
                Map: "map",
                Wallet: "wallet",
                Notifications: "notifications",
                Auctions: "auctions",
                Flights: "flights",
                Deals: "deals",
                MyListings: "my-listings",
                SellerDashboard: "seller-dashboard",
                MyReports: "my-reports",
                AdminDashboard: "admin-dashboard",
                Viewings: "viewings/:id?",
                Adjacent: "adjacent",
                Trust: "trust",
                Guides: "guides",
                SellerTools: "seller-tools",
                HiddenListings: "hidden-listings",
                VerifySeller: "verify-seller",
                Compare: "compare",
                MarketReport: "market-report",
                CarReport: "car-report/:carId",
                Watchlist: "watchlist",
                Offers: "offers",
                PhoneVerification: "phone-verification",
                BuyRequests: "buy-requests",
                Support: "support",
                MyCars: "my-cars",
                Favorites: "favorites",
                Post: "post",
                AIAssistant: "ai",
                Settings: "settings",
                MfaSecurity: "settings/mfa",
                Sessions: "settings/sessions",
                PriceAlerts: "price-alerts",
                SupportTicketDetail: "support/:ticketId",
                ReferralLeaderboard: "referral/leaderboard",
                CallHistory: "calls",
                StorefrontSettings: "settings/storefront",
                NotifSettings: "settings/notifications",
                SavedSearches: "saved-searches",
                Following: "following",
                StaticPage: "page/:slug",
                Login: "login",
                Register: "register",
                ForgotPassword: "forgot-password",
                ResetPassword: "reset-password",
            },
        },
    };

    if (loading) {
        return (
            <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: theme.colors.bg }}>
                <ActivityIndicator size="large" color={theme.colors.primary} />
            </View>
        );
    }

    return (
        <NavigationContainer
            ref={navRef}
            linking={linking}
            onReady={() => setNotificationNavigationRef(navRef.current)}
        >
            <Stack.Navigator
                screenOptions={{
                    headerStyle: { backgroundColor: colors.surface, height: 52 },
                    headerTitleStyle: { fontWeight: "800", color: colors.text, fontSize: 15 },
                    headerTintColor: colors.primary,
                    headerShadowVisible: false,
                    headerTitleAlign: "center",
                }}
            >
                {/* Main tabs are accessible to guests too — auth-required actions push Login */}
                <Stack.Screen name="Main" component={TabsNavigator} options={{ headerShown: false }} />
                <Stack.Screen name="ListingDetail" component={ListingDetailScreen} options={{ title: t("تفاصيل الإعلان") }} />
                <Stack.Screen name="Post" component={PostScreen} options={{ headerShown: false }} />
                <Stack.Screen name="Favorites" component={FavoritesScreen} options={{ title: t("المفضلة") }} />
                <Stack.Screen name="Watchlist" component={WatchlistScreen} options={{ title: t("قائمة المتابعة") }} />
                <Stack.Screen name="MyListings" component={MyListingsScreen} options={{ title: t("إعلاناتي") }} />
                <Stack.Screen name="SellerDashboard" component={SellerDashboardScreen} options={{ title: t("لوحة البائع") }} />
                <Stack.Screen name="MyReports" component={MyReportsScreen} options={{ title: t("بلاغاتي") }} />
                <Stack.Screen name="Viewings" component={ViewingsScreen} options={{ title: t("مواعيد المعاينة") }} />
                <Stack.Screen name="Adjacent" component={AdjacentScreen} options={{ title: t("الحزم والحجز والإيجار والمقايضة") }} />
                <Stack.Screen name="SellerTools" component={ReauditGapsScreen} options={{ title: t("أدوات البائع والبحث") }} />
                <Stack.Screen name="Trust" component={TrustSweepScreen} options={{ title: t("مركز الثقة — التقييم الأعمى والجدية والتوثيق") }} />
                <Stack.Screen name="Guides" component={GuidesScreen} options={{ title: t("أدلة الشراء الآمن") }} />
                <Stack.Screen name="Chat" component={ChatScreen} options={{ headerShown: false }} />
                <Stack.Screen name="Search" component={SearchScreen} options={{ headerShown: false }} />
                <Stack.Screen name="Categories" component={CategoriesScreen} options={{ title: t("التصنيفات") }} />
                <Stack.Screen name="CategoryListings" component={CategoryListingsScreen} options={({ route }) => ({ title: route.params?.name || "" })} />
                <Stack.Screen name="CityCategory" component={CategoryListingsScreen} options={({ route }) => ({ title: route.params?.name || "" })} />
                <Stack.Screen name="CitySearch" component={SearchScreen} options={{ headerShown: false }} />
                <Stack.Screen name="Notifications" component={NotificationsScreen} options={{ title: t("الإشعارات") }} />
                <Stack.Screen name="NotifSettings" component={NotifSettingsScreen} options={{ title: t("إعدادات الإشعارات") }} />
                <Stack.Screen name="SavedSearches" component={SavedSearchesScreen} options={{ title: t("الأبحاث المحفوظة") }} />
                <Stack.Screen name="SavedSearchResults" component={SavedSearchResultsScreen} options={({ route }) => ({ title: route.params?.title || t("نتائج البحث") })} />
                <Stack.Screen name="Following" component={FollowingScreen} options={{ title: t("متابعاتي") }} />
                <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: t("الإعدادات") }} />
                <Stack.Screen name="MfaSecurity" component={MfaSecurityScreen} options={{ title: t("التحقق بخطوتين") }} />
                <Stack.Screen name="StaticPage" component={StaticPageScreen} options={{ title: "" }} />
                <Stack.Screen name="SellerProfile" component={SellerProfileScreen} options={{ title: t("الملف الشخصي للبائع") }} />
                <Stack.Screen name="Offers" component={OffersScreen} options={{ title: t("العروض والمفاوضات") }} />
                <Stack.Screen name="PhoneVerification" component={PhoneVerificationScreen} options={{ title: t("توثيق رقم الهاتف") }} />
                <Stack.Screen name="Map" component={MapScreen} options={{ title: t("الخريطة") }} />
                <Stack.Screen name="Deals" component={DealsScreen} options={{ title: t("صفقات اليوم") }} />
                <Stack.Screen name="Auctions" component={AuctionsScreen} options={{ title: t("المزادات") }} />
                <Stack.Screen name="Flights" component={FlightsScreen} options={{ title: t("حجز الطيران") }} />
                <Stack.Screen name="Wallet" component={WalletScreen} options={{ title: t("محفظتي") }} />
                <Stack.Screen name="AIAssistant" component={AIAssistantScreen} options={{ title: t("المساعد الذكي") }} />
                <Stack.Screen name="AdminDashboard" component={AdminDashboardScreen} options={{ title: t("لوحة الإدارة") }} />
                <Stack.Screen name="BuyRequests" component={BuyRequestsScreen} options={{ title: t("طلبات الشراء") }} />
                <Stack.Screen name="Support" component={SupportTicketsScreen} options={{ title: t("الدعم والمساعدة") }} />
                <Stack.Screen name="SupportTicketDetail" component={SupportTicketDetailScreen} options={{ title: t("تفاصيل تذكرة الدعم") }} />
                <Stack.Screen name="PriceAlerts" component={PriceAlertsScreen} options={{ title: t("تنبيهات الأسعار") }} />
                <Stack.Screen name="Sessions" component={SessionsScreen} options={{ title: t("جلسات تسجيل الدخول") }} />
                <Stack.Screen name="ReferralLeaderboard" component={ReferralLeaderboardScreen} options={{ title: t("لوحة صدارة الإحالات") }} />
                <Stack.Screen name="CallHistory" component={CallHistoryScreen} options={{ title: t("سجل المكالمات الصوتية") }} />
                <Stack.Screen name="StorefrontSettings" component={StorefrontSettingsScreen} options={{ title: t("إعدادات واجهة المتجر") }} />
                <Stack.Screen name="MyApplications" component={MyApplicationsScreen} options={{ title: t("تقديماتي") }} />
                <Stack.Screen name="MyCars" component={MyCarsScreen} options={{ title: t("ملف سيارتي") }} />
                <Stack.Screen name="Company" component={CompanyScreen} options={{ title: t("جهة التوظيف") }} />
                <Stack.Screen name="HiddenListings" component={HiddenListingsScreen} options={{ title: t("الإعلانات المخفية") }} />
                <Stack.Screen name="VerifySeller" component={VerifySellerScreen} options={{ title: t("التحقق من البائع") }} />
                <Stack.Screen name="Compare" component={CompareScreen} options={{ title: t("مقارنة منصات الإعلانات المبوبة") }} />
                <Stack.Screen name="MarketReport" component={MarketReportScreen} options={{ title: t("تقرير أسعار السوق") }} />
                <Stack.Screen name="CarReport" component={CarReportScreen} options={{ title: t("تقرير تاريخ السيارة") }} />
                {/* Auth screens — always available so guests can sign up */}
                <Stack.Screen name="Login" component={LoginScreen} options={{ headerShown: false }} />
                <Stack.Screen name="Register" component={RegisterScreen} options={{ title: t("إنشاء حساب") }} />
                <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} options={{ title: t("نسيت كلمة المرور؟") }} />
                <Stack.Screen name="ResetPassword" component={ResetPasswordScreen} options={{ title: t("إعادة تعيين كلمة المرور") }} />
            </Stack.Navigator>
            {/* Global floating AI assistant — draggable, closable, persists position.
                Receives the container ref so it can navigate without using
                useNavigation (which would crash since it's outside any navigator). */}
            <AIAssistantFab navRef={navRef} />
        </NavigationContainer>
    );
}

// Direction gate: hold the first frame until the saved language is known
// and I18nManager is set, so the UI never paints LTR and then flips to RTL
// after mount (the pre-fix behaviour). The native splash covers this brief
// wait; forceRTL before first mount applies cleanly without a reload.
function DirectionGate({ children }) {
    const [ready, setReady] = useState(false);
    // Paint the gate in the theme background, never white: start
    // from the device scheme synchronously, then honour the saved
    // explicit choice read alongside the language.
    const [gateBg, setGateBg] = useState(() =>
        Appearance.getColorScheme() === "dark" ? GATE_BG.dark : GATE_BG.light);
    useEffect(() => {
        noteAppSession();
        let alive = true;
        (async () => {
            try {
                // Independent reads — fetch in parallel instead of serially
                // blocking the first frame on two storage round-trips.
                const [savedTheme, saved] = await Promise.all([
                    AsyncStorage.getItem("hp_dark_mode").catch(() => null),
                    AsyncStorage.getItem("hp_lang").catch(() => null),
                ]);
                if (alive && (savedTheme === "1" || savedTheme === "0")) {
                    setGateBg(savedTheme === "1" ? GATE_BG.dark : GATE_BG.light);
                }
                const wantRTL = saved === "ar" || saved === "ur" || (!saved && deviceLanguageIsRTL());
                if (I18nManager.isRTL !== wantRTL) {
                    I18nManager.allowRTL(wantRTL);
                    I18nManager.forceRTL(wantRTL);
                }
            } catch (_) {}
            if (alive) setReady(true);
        })();
        return () => { alive = false; };
    }, []);
    if (!ready) return <View style={{ flex: 1, backgroundColor: gateBg }} />;
    return children;
}

export default function App() {
    return (
        <ErrorBoundary>
            <SafeAreaProvider>
                <DirectionGate>
                    <I18nProvider>
                        <ThemeModeProvider>
                            <AuthProvider>
                                <CountryProvider>
                                    <Navigation />
                                    <ThemedStatusBar />
                                </CountryProvider>
                            </AuthProvider>
                        </ThemeModeProvider>
                    </I18nProvider>
                </DirectionGate>
            </SafeAreaProvider>
        </ErrorBoundary>
    );
}

function ThemedStatusBar() {
    const { isDark } = useThemeMode();
    return <StatusBar style={isDark ? "light" : "dark"} />;
}
