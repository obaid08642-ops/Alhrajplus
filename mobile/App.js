import "react-native-gesture-handler";
// Native splash (expo-splash-screen plugin in app.json): hold it
// until DirectionGate knows language/theme so the first real frame
// never flashes LTR or the wrong background. Guarded require: an
// older dev client without the native module must still boot (the
// OS then auto-hides its splash as before).
let SplashScreen = null;
try { SplashScreen = require("expo-splash-screen"); } catch (_) {}
try { SplashScreen?.preventAutoHideAsync?.(); } catch (_) {}
let splashHidden = false;
function hideNativeSplash() {
    if (splashHidden) return;
    splashHidden = true;
    try { SplashScreen?.hideAsync?.()?.catch?.(() => {}); } catch (_) {}
}
// Never trap the user on the splash: hard cap even if storage hangs.
setTimeout(hideNativeSplash, 3000);
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { OWN_HOSTS, DEEP_LINK_PREFIXES } from "./src/siteConfig";
import { parseDeepLink, stripCountryPrefix, isPublicLinkSection, isPublicLinkScreen, withMainUnderlay } from "./src/deepLink";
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
import { NavigationContainer, useNavigationContainerRef, getStateFromPath as defaultGetStateFromPath } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { StatusBar } from "expo-status-bar";
import { ActivityIndicator, Appearance, View, I18nManager, Text, AppState, TouchableOpacity } from "react-native";
import { ChevronLeft, ChevronRight } from "lucide-react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { tabBarClearanceOf } from "./src/motionMath";
import * as Linking from "expo-linking";
import FloatingTabBar from "./src/components/FloatingTabBar";
import AIAssistantFab from "./src/components/AIAssistantFab";
import { AuthProvider, useAuth } from "./src/AuthContext";
import NameOnboardingGate from "./src/components/NameOnboardingGate";
import OfflineBanner from "./src/components/OfflineBanner";
import SiteBannerMobile from "./src/components/SiteBannerMobile";
import { FeedbackHost } from "./src/components/ui/feedback";
import PushPermissionPriming from "./src/components/PushPermissionPriming";
import ErrorBoundary from "./src/ErrorBoundary";
import { I18nProvider } from "./src/I18nContext";
import { CountryProvider, useCountry } from "./src/CountryContext";
import { startSyncCoordinator, stopSyncCoordinator } from "./src/syncWiring";
import { ThemeModeProvider, useThemeMode, GATE_BG } from "./src/ThemeContext";
import { useShaaryFonts } from "./src/fonts";
import HomeScreen from "./src/screens/HomeScreen";
// Lazy screen loading (first-paint): only HomeScreen is imported eagerly.
// Every other screen module is required on first navigation via
// React Navigation getComponent, so its module body (and screen-only
// imports) does not evaluate during cold start. Deep links still work:
// getComponent is called when the linked route mounts.
const getLoginScreen = () => require("./src/screens/AuthScreens").LoginScreen;
const getRegisterScreen = () => require("./src/screens/AuthScreens").RegisterScreen;
const getForgotPasswordScreen = () => require("./src/screens/PasswordReset").ForgotPasswordScreen;
const getResetPasswordScreen = () => require("./src/screens/PasswordReset").ResetPasswordScreen;
const getVerifyEmailScreen = () => require("./src/screens/PasswordReset").VerifyEmailScreen;
const getCategoriesScreen = () => require("./src/screens/MoreScreens").CategoriesScreen;
const getCategoryListingsScreen = () => require("./src/screens/MoreScreens").CategoryListingsScreen;
const getNotificationsScreen = () => require("./src/screens/MoreScreens").NotificationsScreen;
const getSettingsScreen = () => require("./src/screens/MoreScreens").SettingsScreen;
const getAccountSettingsScreen = () => require("./src/screens/AccountSettingsScreen").default;
const getStaticPageScreen = () => require("./src/screens/MoreScreens").StaticPageScreen;
const getNotifSettingsScreen = () => require("./src/screens/MoreScreens").NotifSettingsScreen;
const getSavedSearchesScreen = () => require("./src/screens/MoreScreens").SavedSearchesScreen;
const getSavedSearchResultsScreen = () => require("./src/screens/MoreScreens").SavedSearchResultsScreen;
const getFollowingScreen = () => require("./src/screens/MoreScreens").FollowingScreen;
const getMfaSecurityScreen = () => require("./src/screens/MoreScreens").MfaSecurityScreen;
const getSearchScreen = () => require("./src/screens/SearchScreen").default;
const getSellerProfileScreen = () => require("./src/screens/SellerProfile").default;
const getOffersScreen = () => require("./src/screens/OffersScreen").default;
const getPhoneVerificationScreen = () => require("./src/screens/PhoneVerificationScreen").default;
const getListingDetailScreen = () => require("./src/screens/ListingDetailScreen").default;
const getProfileScreen = () => require("./src/screens/ProfileScreen").default;
const getCoinsScreen = () => require("./src/screens/CoinsScreen").default;
const getPostScreen = () => require("./src/screens/PostScreen").default;
const getChatScreen = () => require("./src/screens/ChatScreen").default;
const getMapScreen = () => require("./src/screens/MapScreen").default;
const getReelsScreen = () => require("./src/screens/ReelsScreen").default;
const getFavoritesScreen = () => require("./src/screens/OtherScreens").FavoritesScreen;
const getWatchlistScreen = () => require("./src/screens/OtherScreens").WatchlistScreen;
const getMyListingsScreen = () => require("./src/screens/OtherScreens").MyListingsScreen;
const getDealsScreen = () => require("./src/screens/OtherScreens").DealsScreen;
const getAuctionsScreen = () => require("./src/screens/AuctionsScreen").default;
const getAIAssistantScreen = () => require("./src/screens/AIAssistantScreen").default;
const getBuyingAgentScreen = () => require("./src/screens/BuyingAgentScreen").default;
const getBuyRequestsScreen = () => require("./src/screens/WorkflowScreens").BuyRequestsScreen;
const getSupportTicketsScreen = () => require("./src/screens/WorkflowScreens").SupportTicketsScreen;
const getMyApplicationsScreen = () => require("./src/screens/JobsScreens").MyApplicationsScreen;
const getCompanyScreen = () => require("./src/screens/JobsScreens").CompanyScreen;
const getMyCarsScreen = () => require("./src/screens/MyCarsScreen").MyCarsScreen;
const getSellerDashboardScreen = () => require("./src/screens/SellerOpsScreens").SellerDashboardScreen;
const getMyReportsScreen = () => require("./src/screens/SellerOpsScreens").MyReportsScreen;
const getViewingsScreen = () => require("./src/screens/TrustScreens").ViewingsScreen;
const getGuidesScreen = () => require("./src/screens/TrustScreens").GuidesScreen;
const getAdjacentScreen = () => require("./src/screens/AdjacentScreens").AdjacentScreen;
const getFreeSectionScreen = () => require("./src/screens/FreeGrowthScreens").FreeSectionScreen;
const getEntitiesScreen = () => require("./src/screens/FreeGrowthScreens").EntitiesScreen;
const getEntityScreen = () => require("./src/screens/FreeGrowthScreens").EntityScreen;
const getReauditGapsScreen = () => require("./src/screens/ReauditGapsScreen").ReauditGapsScreen;
const getHiddenListingsScreen = () => require("./src/screens/ParityScreens").HiddenListingsScreen;
const getVerifySellerScreen = () => require("./src/screens/ParityScreens").VerifySellerScreen;
const getCompareScreen = () => require("./src/screens/ParityScreens").CompareScreen;
const getMarketReportScreen = () => require("./src/screens/ParityScreens").MarketReportScreen;
const getCarReportScreen = () => require("./src/screens/ParityScreens").CarReportScreen;
const getTrustSweepScreen = () => require("./src/screens/TrustSweepScreens").TrustSweepScreen;
const getPriceAlertsScreen = () => require("./src/screens/JourneyScreens").PriceAlertsScreen;
const getSessionsScreen = () => require("./src/screens/JourneyScreens").SessionsScreen;
const getSupportTicketDetailScreen = () => require("./src/screens/JourneyScreens").SupportTicketDetailScreen;
const getBanAppealScreen = () => require("./src/screens/JourneyScreens").BanAppealScreen;
const getCallHistoryScreen = () => require("./src/screens/JourneyScreens").CallHistoryScreen;
const getStorefrontSettingsScreen = () => require("./src/screens/JourneyScreens").StorefrontSettingsScreen;
import { initNotifications, registerForNotifications, setNotificationNavigationRef, setNotificationCountrySwitcher } from "./src/notifications";
import { registerVoipPush } from "./src/calls/voipPush";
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
              getComponent={getReelsScreen}
              options={{ tabBarStyle: { display: "none" } }}
            />
            <Tab.Screen name="ChatTab" getComponent={getChatScreen} />
            <Tab.Screen name="ProfileTab" getComponent={getProfileScreen} />
        </Tab.Navigator>
    );
}

// S21: global sync coordinator follows the account (account country).
function SyncBridge() {
    const { user } = useAuth();
    const userId = user && typeof user === "object" ? user.id : null;
    // Account country, never browsing: queued work belongs to the
    // account and must not strand when browsing switches market.
    const cc = (user && user.country_code) || null;
    useEffect(() => {
        if (userId && cc) startSyncCoordinator({ userId, countryCode: cc });
        else stopSyncCoordinator();
    }, [userId, cc]);
    return null;
}

// S26: push-permission priming banner (value first, OS prompt only
// on explicit tap). Registration on login no longer prompts cold.
function PushPrimingBridge() {
    const { user } = useAuth();
    return <PushPermissionPriming signedIn={Boolean(user)} />;
}

function Navigation() {
    const insets = useSafeAreaInsets();
    const { palette } = useThemeMode();
    const { user, loading, sessionState, refresh, mfaChallenge } = useAuth();
    const { setCountry: setBrowseCountry } = useCountry();
    const { t } = useI18n();
    // Container-level ref — works OUTSIDE any navigator (unlike useNavigation).
    // Passed down to the global floating FAB so it can navigate without hooks.
    const navRef = useNavigationContainerRef();

    // Listeners + Android channels bind at startup for everyone
    // (guest taps must route; channels must pre-exist any push).
    // Only token registration below is gated on login.
    useEffect(() => { initNotifications(); }, []);
    // Push taps naming a public surface in another country switch
    // browsing first (see notifications.js); account taps do not.
    useEffect(() => {
        setNotificationCountrySwitcher(setBrowseCountry);
        return () => setNotificationCountrySwitcher(null);
    }, [setBrowseCountry]);

    useEffect(() => {
        if (user) {
            registerForNotifications();
            // Killed-app ringing seam: no-op with a named reason until
            // the native PushKit/FCM module + credentials exist.
            try { registerVoipPush(); } catch (_) {}
        }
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

    // An MFA challenge can arrive with no auth screen mounted (cold
    // deep-link callback, or social sign-in from Register): only
    // Login renders the MFA form, so route there or the challenge
    // expires unseen. Keyed by challenge id + nav readiness so
    // backing out of Login does not bounce the user straight back.
    const [navReady, setNavReady] = useState(false);
    const mfaRoutedRef = useRef(null);
    const mfaChallengeId = mfaChallenge && typeof mfaChallenge === "object"
        ? mfaChallenge.id : null;
    useEffect(() => {
        if (!mfaChallengeId || !navReady || loading) return;
        if (mfaRoutedRef.current === mfaChallengeId) return;
        try {
            if (!navRef.isReady()) return;
            const route = navRef.getCurrentRoute();
            mfaRoutedRef.current = mfaChallengeId;
            if (!route || route.name !== "Login") {
                navRef.navigate("Login");
            }
        } catch (_) {}
    }, [mfaChallengeId, navReady, loading, navRef]);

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
                const allowed = parsed.protocol === "shaary:" || OWN_HOSTS.includes(parsed.hostname);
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
        prefixes: [Linking.createURL("/"), "shaary://", ...DEEP_LINK_PREFIXES],
        getStateFromPath: (path, options) => {
            const parsed = parseDeepLink(`https://${OWN_HOSTS[0]}/${String(path).replace(/^\/+/, "")}`, OWN_HOSTS);
            if (parsed.ok) {
                // The link's country is authoritative for public
                // surfaces: switch browsing (visit-only "link"
                // source) or the screen fetches under the stored
                // market. Account screens never move browsing.
                if (parsed.country && isPublicLinkScreen(parsed.screen)) {
                    try { setBrowseCountry(parsed.country, { source: "link" }); } catch (_) {}
                }
                return withMainUnderlay({ routes: [{ name: parsed.screen, params: parsed.params }] });
            }
            if (parsed.reason === "country_conflict" || parsed.reason === "country_unsupported") {
                return undefined;
            }
            const { path: stripped, country } = stripCountryPrefix(path);
            if (country && isPublicLinkSection(String(stripped).split(/[/?#]/)[0])) {
                try { setBrowseCountry(country, { source: "link" }); } catch (_) {}
            }
            const state = defaultGetStateFromPath(stripped, options);
            if (state && country) {
                let route = state.routes?.[state.routes.length - 1];
                while (route?.state?.routes?.length) {
                    route = route.state.routes[route.state.routes.length - 1];
                }
                if (route) route.params = { ...(route.params || {}), country };
            }
            return withMainUnderlay(state);
        },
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
                // S5 city/store/static/trust-transparency URLs are
                // canonicalised in src/deepLink.js parseDeepLink
                // (city -> Search/CategoryListings, store ->
                // SellerProfile, terms/... -> StaticPage,
                // trust-transparency -> Trust); the alias route
                // names were removed in the journey merge.
                Categories: "categories",
                Search: "search",
                Map: "map",
                Notifications: "notifications",
                Auctions: "auctions",
                Deals: "deals",
                MyListings: "my-listings",
                Coins: "coins",
                SellerDashboard: "seller-dashboard",
                MyReports: "my-reports",
                // Admin is web-only (parity decision): no mobile
                // admin screen, menu row or deep link is registered.
                Viewings: "viewings/:id?",
                Adjacent: "adjacent",
                FreeSection: "free",
                Entities: "entities",
                Entity: "entity/:entityId",
                Trust: "trust",
                Guides: "guides/:slug?",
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
                BuyingAgent: "buying-agent",
                Settings: "settings",
                AccountSettings: "settings/account",
                MfaSecurity: "settings/mfa",
                Sessions: "settings/sessions",
                PriceAlerts: "price-alerts",
                SupportTicketDetail: "support/:ticketId",
                BanAppeal: "ban-appeal",
                CallHistory: "calls",
                StorefrontSettings: "settings/storefront",
                NotifSettings: "settings/notifications",
                SavedSearches: "saved-searches",
                Following: "following",
                StaticPage: "page/:slug",
                VerifyEmail: "verify-email",
                Login: "login",
                Register: "register",
                ForgotPassword: "forgot-password",
                ResetPassword: "reset-password",
            },
        },
    };

    if (loading) {
        return (
            <View style={{ flex: 1, justifyContent: "center", alignItems: "center", gap: 14, backgroundColor: palette.bg }}
                accessibilityRole="progressbar" accessibilityLabel={t("جاري التحميل...")}>
                <ActivityIndicator size="large" color={palette.primaryText} />
                <Text style={{ fontSize: 16, fontWeight: "700", color: palette.textMuted }}>{t("جاري التحميل...")}</Text>
            </View>
        );
    }

    return (
        <NavigationContainer
            ref={navRef}
            linking={linking}
            onReady={() => { setNotificationNavigationRef(navRef.current); setNavReady(true); }}
        >
            <Stack.Navigator
                screenOptions={({ navigation }) => ({
                    headerStyle: { backgroundColor: palette.surface, height: 52 },
                    headerTitleStyle: { fontWeight: "800", color: palette.text, fontSize: 16 },
                    headerTintColor: palette.navActive,
                    headerShadowVisible: false,
                    headerTitleAlign: "center",
                    // Swipe back from anywhere on the screen (iOS
                    // full-screen gesture), not only the edge;
                    // Android keeps its system back gesture/button.
                    gestureEnabled: true,
                    fullScreenGestureEnabled: true,
                    gestureDirection: "horizontal",
                    // Deep-link / notification cold start mounts a stack
                    // screen as the FIRST route: the native header then
                    // shows no back button and there is no bottom bar,
                    // trapping the user. Always render our own back:
                    // pop when possible, otherwise land on Main tabs.
                    headerLeft: ({ canGoBack }) => {
                        const BackIcon = I18nManager.isRTL ? ChevronRight : ChevronLeft;
                        return (
                            <TouchableOpacity
                                testID="stack-header-back"
                                accessibilityRole="button"
                                accessibilityLabel={t("العودة")}
                                hitSlop={8}
                                style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
                                onPress={() => {
                                    try {
                                        if (canGoBack) navRef.current?.goBack();
                                        else navRef.current?.reset({ index: 0, routes: [{ name: "Main" }] });
                                    } catch (_) {}
                                }}
                            >
                                <BackIcon size={24} color={palette.navActive} />
                            </TouchableOpacity>
                        );
                    },
                })}
            >
                {/* Main tabs are accessible to guests too — auth-required actions push Login */}
                <Stack.Screen name="Main" component={TabsNavigator} options={{ headerShown: false }} />
                <Stack.Screen name="ListingDetail" getComponent={getListingDetailScreen} options={{ title: t("تفاصيل الإعلان") }} />
                <Stack.Screen name="Post" getComponent={getPostScreen} options={{ headerShown: false }} />
                <Stack.Screen name="Favorites" getComponent={getFavoritesScreen} options={{ title: t("المفضلة") }} />
                <Stack.Screen name="Watchlist" getComponent={getWatchlistScreen} options={{ title: t("قائمة المتابعة") }} />
                <Stack.Screen name="MyListings" getComponent={getMyListingsScreen} options={{ title: t("إعلاناتي") }} />
                <Stack.Screen name="Coins" getComponent={getCoinsScreen} options={{ title: t("العملات المكتسبة والدعوات") }} />
                <Stack.Screen name="SellerDashboard" getComponent={getSellerDashboardScreen} options={{ title: t("لوحة البائع") }} />
                <Stack.Screen name="MyReports" getComponent={getMyReportsScreen} options={{ title: t("بلاغاتي") }} />
                <Stack.Screen name="Viewings" getComponent={getViewingsScreen} options={{ title: t("مواعيد المعاينة") }} />
                <Stack.Screen name="Adjacent" getComponent={getAdjacentScreen} options={{ title: t("الحزم والحجز والإيجار والمقايضة") }} />
                <Stack.Screen name="FreeSection" getComponent={getFreeSectionScreen} options={{ title: t("القسم المجاني — عطاء وإعادة استخدام") }} />
                <Stack.Screen name="Entities" getComponent={getEntitiesScreen} options={{ title: t("المعارض والوكالات — مجانًا") }} />
                <Stack.Screen name="Entity" getComponent={getEntityScreen} options={{ title: t("صفحة الكيان") }} />
                <Stack.Screen name="SellerTools" getComponent={getReauditGapsScreen} options={{ title: t("أدوات البائع والبحث") }} />
                <Stack.Screen name="Trust" getComponent={getTrustSweepScreen} options={{ title: t("مركز الثقة — التقييم الأعمى والجدية والتوثيق") }} />
                <Stack.Screen name="Guides" getComponent={getGuidesScreen} options={{ title: t("أدلة الشراء الآمن") }} />
                <Stack.Screen name="Chat" getComponent={getChatScreen} options={{ headerShown: false }} />
                <Stack.Screen name="Search" getComponent={getSearchScreen} options={{ headerShown: false }} />
                <Stack.Screen name="Categories" getComponent={getCategoriesScreen} options={{ title: t("التصنيفات") }} />
                <Stack.Screen name="CategoryListings" getComponent={getCategoryListingsScreen} options={({ route }) => ({ title: route.params?.name || t("التصنيفات") })} />
                <Stack.Screen name="Notifications" getComponent={getNotificationsScreen} options={{ title: t("الإشعارات") }} />
                <Stack.Screen name="NotifSettings" getComponent={getNotifSettingsScreen} options={{ title: t("إعدادات الإشعارات") }} />
                <Stack.Screen name="SavedSearches" getComponent={getSavedSearchesScreen} options={{ title: t("الأبحاث المحفوظة") }} />
                <Stack.Screen name="SavedSearchResults" getComponent={getSavedSearchResultsScreen} options={({ route }) => ({ title: route.params?.title || t("نتائج البحث") })} />
                <Stack.Screen name="Following" getComponent={getFollowingScreen} options={{ title: t("متابعاتي") }} />
                <Stack.Screen name="Settings" getComponent={getSettingsScreen} options={{ title: t("الإعدادات") }} />
                <Stack.Screen name="AccountSettings" getComponent={getAccountSettingsScreen} options={{ title: t("إعدادات الحساب") }} />
                <Stack.Screen name="MfaSecurity" getComponent={getMfaSecurityScreen} options={{ title: t("التحقق بخطوتين") }} />
                <Stack.Screen name="StaticPage" getComponent={getStaticPageScreen} options={({ route }) => ({ title: t({ terms: "الشروط والأحكام", privacy: "سياسة الخصوصية", about: "عن التطبيق", contact: "تواصل معنا", safety: "مركز السلامة", refunds: "سياسة المجانية وعدم الدفع" }[route.params?.slug || route.params?.key] || "") })} />
                <Stack.Screen name="SellerProfile" getComponent={getSellerProfileScreen} options={{ title: t("الملف الشخصي للبائع") }} />
                <Stack.Screen name="Offers" getComponent={getOffersScreen} options={{ title: t("العروض والمفاوضات") }} />
                <Stack.Screen name="PhoneVerification" getComponent={getPhoneVerificationScreen} options={{ title: t("توثيق رقم الهاتف") }} />
                <Stack.Screen name="Map" getComponent={getMapScreen} options={{ title: t("الخريطة") }} />
                <Stack.Screen name="Deals" getComponent={getDealsScreen} options={{ title: t("صفقات اليوم") }} />
                <Stack.Screen name="Auctions" getComponent={getAuctionsScreen} options={{ title: t("المزادات") }} />
                <Stack.Screen name="AIAssistant" getComponent={getAIAssistantScreen} options={{ title: t("المساعد الذكي") }} />
                <Stack.Screen name="BuyingAgent" getComponent={getBuyingAgentScreen} options={{ title: t("وكيل الشراء") }} />
                <Stack.Screen name="BuyRequests" getComponent={getBuyRequestsScreen} options={{ title: t("طلبات الشراء") }} />
                <Stack.Screen name="Support" getComponent={getSupportTicketsScreen} options={{ title: t("الدعم والمساعدة") }} />
                <Stack.Screen name="SupportTicketDetail" getComponent={getSupportTicketDetailScreen} options={{ title: t("تفاصيل تذكرة الدعم") }} />
                <Stack.Screen name="BanAppeal" getComponent={getBanAppealScreen} options={{ title: t("استئناف حظر الحساب") }} />
                <Stack.Screen name="PriceAlerts" getComponent={getPriceAlertsScreen} options={{ title: t("تنبيهات الأسعار") }} />
                <Stack.Screen name="Sessions" getComponent={getSessionsScreen} options={{ title: t("جلسات تسجيل الدخول") }} />
                <Stack.Screen name="CallHistory" getComponent={getCallHistoryScreen} options={{ title: t("سجل المكالمات الصوتية") }} />
                <Stack.Screen name="StorefrontSettings" getComponent={getStorefrontSettingsScreen} options={{ title: t("إعدادات واجهة المتجر") }} />
                <Stack.Screen name="MyApplications" getComponent={getMyApplicationsScreen} options={{ title: t("تقديماتي") }} />
                <Stack.Screen name="MyCars" getComponent={getMyCarsScreen} options={{ title: t("ملف سيارتي") }} />
                <Stack.Screen name="Company" getComponent={getCompanyScreen} options={{ title: t("جهة التوظيف") }} />
                <Stack.Screen name="HiddenListings" getComponent={getHiddenListingsScreen} options={{ title: t("الإعلانات المخفية") }} />
                <Stack.Screen name="VerifySeller" getComponent={getVerifySellerScreen} options={{ title: t("التحقق من البائع") }} />
                <Stack.Screen name="Compare" getComponent={getCompareScreen} options={{ title: t("مقارنة منصات الإعلانات المبوبة") }} />
                <Stack.Screen name="MarketReport" getComponent={getMarketReportScreen} options={{ title: t("تقرير أسعار السوق") }} />
                <Stack.Screen name="CarReport" getComponent={getCarReportScreen} options={{ title: t("تقرير تاريخ السيارة") }} />
                {/* Auth screens — always available so guests can sign up */}
                <Stack.Screen name="Login" getComponent={getLoginScreen} options={{ headerShown: false }} />
                <Stack.Screen name="Register" getComponent={getRegisterScreen} options={{ title: t("إنشاء حساب") }} />
                <Stack.Screen name="ForgotPassword" getComponent={getForgotPasswordScreen} options={{ title: t("نسيت كلمة المرور؟") }} />
                <Stack.Screen name="ResetPassword" getComponent={getResetPasswordScreen} options={{ title: t("إعادة تعيين كلمة المرور") }} />
                <Stack.Screen name="VerifyEmail" getComponent={getVerifyEmailScreen} options={{ title: t("تأكيد البريد الإلكتروني") }} />
            </Stack.Navigator>
            {/* Global floating AI assistant — draggable, closable, persists position.
                Receives the container ref so it can navigate without using
                useNavigation (which would crash since it's outside any navigator). */}
            <AIAssistantFab navRef={navRef} />
            {sessionState === "unverified" && (
                <View testID="session-unverified-banner" style={{ position: "absolute", bottom: tabBarClearanceOf(insets.bottom), start: 16, end: 16, backgroundColor: palette.warningBg, borderRadius: 16, padding: 12, flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <Text style={{ flex: 1, fontSize: 14, fontWeight: "700", color: palette.warning, textAlign: "auto" }}>
                        {t("تعذر التحقق من جلستك بسبب الاتصال. حسابك ما زال مسجلًا على هذا الجهاز.")}
                    </Text>
                    <Text
                        testID="session-unverified-retry"
                        accessibilityRole="button"
                        onPress={() => { try { refresh(); } catch (_) {} }}
                        style={{ fontSize: 14, fontWeight: "700", color: palette.warning, paddingVertical: 14, paddingHorizontal: 8, minHeight: 44 }}
                    >
                        {t("إعادة المحاولة")}
                    </Text>
                </View>
            )}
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
            if (alive) { setReady(true); hideNativeSplash(); }
        })();
        return () => { alive = false; };
    }, []);
    if (!ready) return <View style={{ flex: 1, backgroundColor: gateBg }} />;
    return children;
}

export default function App() {
    // Identity fonts load non-blocking; system fallback until ready.
    useShaaryFonts();
    return (
        <GestureHandlerRootView style={{ flex: 1 }}>
        <ErrorBoundary>
            <SafeAreaProvider>
                <DirectionGate>
                    <I18nProvider>
                        <ThemeModeProvider>
                            <AuthProvider>
                                <CountryProvider>
                                    <SyncBridge />
                                    {/* Global offline signal: the banner
                                        existed but was only mounted inside
                                        the unregistered admin summary
                                        screen, so normal users never saw
                                        it. Renders null while online. */}
                                    <View style={{ flex: 1 }}>
                                        <SiteBannerMobile />
                                        <OfflineBanner />
                                        <PushPrimingBridge />
                                        <View style={{ flex: 1 }}>
                                            <Navigation />
                                        </View>
                                    </View>
                                    {/* Global Toast/Dialog host for
                                        showFeedback() — every former
                                        Alert.alert site renders here. */}
                                    <FeedbackHost />
                                    <NameOnboardingGate />
                                    <ThemedStatusBar />
                                </CountryProvider>
                            </AuthProvider>
                        </ThemeModeProvider>
                    </I18nProvider>
                </DirectionGate>
            </SafeAreaProvider>
        </ErrorBoundary>
        </GestureHandlerRootView>
    );
}

function ThemedStatusBar() {
    const { isDark } = useThemeMode();
    return <StatusBar style={isDark ? "light" : "dark"} />;
}
