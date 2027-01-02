import "@/App.css";
import { BrowserRouter, Routes, Route, Navigate, Link, useLocation, useParams, useNavigationType } from "react-router-dom";
import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { HelmetProvider } from "react-helmet-async";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { I18nProvider, useI18n, tr } from "@/contexts/I18nContext";
import { trackEvent, trackSessionHeartbeat, getAnalyticsConsent } from "@/lib/analytics";
import { adminMfaEnrollmentRequired, canAccessAdminConsole } from "@/lib/accessControl";
import { CountryProvider, useCountry } from "@/contexts/CountryContext";
import { sanitizeReturnTo } from "@/lib/guestGate";
import { barePathOf } from "@/lib/barePath";
import { FeatureFlagsProvider } from "@/contexts/FeatureFlagsContext";
import TopBar from "@/components/layout/TopBar";
import BackBar from "@/components/layout/BackBar";
import SplashScreen from "@/components/SplashScreen";
import { detectPlatform } from "@/lib/platform";
// CountryPicker renders null until showPicker (only set by a user click
// via openPicker), and SmartAppBanner renders null on desktop/unknown —
// lazy + gated below so first paint pays for neither chunk.
const CountryPicker = lazy(() => import("@/components/CountryPicker"));
const SmartAppBanner = lazy(() => import("@/components/SmartAppBanner"));
// SiteBanner renders null until GET /site/banner returns text (disabled
// by default), and Footer sits below the fold: neither belongs in
// the entry chunk. Layout withholds Footer only on own-CTA mobile
// frames (map/post/chat/reels/listing).
const SiteBanner = lazy(() => import("@/components/SiteBanner"));
const OfflineBanner = lazy(() => import("@/components/OfflineBanner"));
const Footer = lazy(() => import("@/components/layout/Footer"));
// Name onboarding: renders null unless a logged-in user has no display
// name (email-OTP/social signup), so lazy keeps it off the entry chunk.
const NameOnboardingGate = lazy(() => import("@/components/NameOnboardingGate"));
// Interest picker + keyboard shortcuts: lazy, render nothing for
// returning users / until a shortcut key is pressed.
const InterestsOnboarding = lazy(() => import("@/components/InterestsOnboarding"));
const KeyboardShortcuts = lazy(() => import("@/components/KeyboardShortcuts"));
const BottomNav = lazy(() => import("@/components/layout/BottomNav"));
// Sonner (~62 KB source) must not sit in the entry chunk for a toast
// surface that is empty at first paint: LazyToaster loads at boot in
// parallel and flushes queued lib/toast calls on mount.
const LazyToaster = lazy(() => import("@/components/LazyToaster"));
// Speed budget (entry gzip ceiling): these render null for the
// overwhelmingly common first paint, so they must not sit in the
// entry chunk. SessionUnknownCard only shows when the session is
// unverifiable; AnalyticsConsentBanner only until consent is
// decided (gated in App below, so returning visitors never fetch it).
const SessionUnknownCard = lazy(() => import("@/components/account/SessionUnknownCard"));
const AnalyticsConsentBanner = lazy(() => import("@/components/AnalyticsConsentBanner"));
import HomePage from "@/pages/HomePage";
// Auth screens lazy: entry visitors (home/SEO landings) should not pay for them.
const AuthModule = () => import("@/pages/Auth");
const LoginPage = lazy(() => AuthModule().then((m) => ({ default: m.LoginPage })));
const RegisterPage = lazy(() => AuthModule().then((m) => ({ default: m.RegisterPage })));
const ForgotPasswordPage = lazy(() => AuthModule().then((m) => ({ default: m.ForgotPasswordPage })));
const ResetPasswordPage = lazy(() => AuthModule().then((m) => ({ default: m.ResetPasswordPage })));
import { NoIndexSEO } from "@/components/NoIndexSEO"; // split from SEO.js: entry must not pull ListingSEO/PageSEO (~18.4KB source)

// Heavy pages — lazy loaded for faster initial bundle (saves ~300KB from main chunk)
const ListingDetail = lazy(() => import("@/pages/ListingDetail"));
const SellerStorefrontPage = lazy(() => import("@/pages/SellerStorefrontPage"));
const PostListing = lazy(() => import("@/pages/PostListing"));
const ChatPage = lazy(() => import("@/pages/ChatPage"));
const ProfilePage = lazy(() => import("@/pages/ProfilePage"));
const SearchAndMapModule = () => import("@/pages/SearchAndMap");
const SearchPage = lazy(() => SearchAndMapModule().then((m) => ({ default: m.SearchPage })));
const MapPage = lazy(() => SearchAndMapModule().then((m) => ({ default: m.MapPage })));
const AdminPage = lazy(() => import("@/pages/AdminPage"));
const ReelsPage = lazy(() => import("@/pages/ReelsPage"));
const AuctionsPage = lazy(() => import("@/pages/AuctionsPage"));
const DealsPage = lazy(() => import("@/pages/DealsPage"));
const AIAssistantWidget = lazy(() => import("@/components/AIAssistantWidget"));
const VerifyEmailPage = lazy(() => import("@/pages/VerifyEmailPage"));
const CancelDeletionPage = lazy(() => import("@/pages/CancelDeletionPage"));
// Internal identity preview (batch 1) with sample/fake content:
// the import itself is behind the build-time flag, so a production
// build (flag unset) dead-code-eliminates the page and its sample
// data from the bundle entirely -- not merely an unregistered route
// whose chunk still ships. Guard: frontendHardening.test.js.
const DesignPreviewPage = process.env.REACT_APP_DESIGN_PREVIEW === "1"
    ? lazy(() => import("@/pages/DesignPreviewPage"))
    : null;
const NotificationsPage = lazy(() => import("@/pages/NotificationsPage"));
const CoinsPage = lazy(() => import("@/pages/CoinsPage"));
const AuthCallback = lazy(() => import("@/components/AuthCallback"));
const XAuthCallback = lazy(() => import("@/pages/XAuthCallback"));
const SnapAuthCallback = lazy(() => import("@/pages/SnapAuthCallback"));
const StaticPagesModule = () => import("@/pages/StaticPages");
const SettingsPage = lazy(() => StaticPagesModule().then((m) => ({ default: m.SettingsPage })));
const TermsPage = lazy(() => StaticPagesModule().then((m) => ({ default: m.TermsPage })));
const PrivacyPage = lazy(() => StaticPagesModule().then((m) => ({ default: m.PrivacyPage })));
const RefundsPage = lazy(() => StaticPagesModule().then((m) => ({ default: m.RefundsPage })));
const AboutPage = lazy(() => StaticPagesModule().then((m) => ({ default: m.AboutPage })));
const ContactPage = lazy(() => StaticPagesModule().then((m) => ({ default: m.ContactPage })));
const SafetyPage = lazy(() => StaticPagesModule().then((m) => ({ default: m.SafetyPage })));
const DownloadPage = lazy(() => import("@/pages/DownloadPage"));
const AccountCollectionPage = lazy(() => import("@/pages/AccountCollectionPage"));
const WorkflowPage = lazy(() => import("@/pages/WorkflowPage"));
const BanAppealPage = lazy(() => import("@/pages/BanAppealPage"));
const MyApplicationsPage = lazy(() => import("@/pages/MyApplicationsPage"));
const MyCarsPage = lazy(() => import("@/pages/MyCarsPage"));
const CarReportPage = lazy(() => import("@/pages/MyCarsPage").then((m) => ({ default: m.CarReportPage })));
const CompanyPage = lazy(() => import("@/pages/CompanyPage"));
// S3 intent landings (city×category, make-model, jobs sector): lazy so
// the entry bundle does not grow; see pages/IntentLandingPage.js.
const IntentLandingPage = lazy(() => import("@/pages/IntentLandingPage"));
// Category hub is an S3 landing too: lazy so its gate/capsule code
// (and intentFacts) stays out of the entry bundle.
const CategoryPage = lazy(() => import("@/pages/CategoryPage"));
// S4 local buy-answer page: lazy, consumes /api/seo/answer.
const AnswerPage = lazy(() => import("@/pages/AnswerPage"));
// S5 competitor comparison: lazy, consumes /api/seo/compare.
const ComparePage = lazy(() => import("@/pages/ComparePage"));
const BuyingAgentPage = lazy(() => import("@/pages/BuyingAgentPage"));
const CompareBar = lazy(() => import("@/components/CompareBar"));
// S5 market price reports + buying guides: lazy, consume
// /api/seo/market-report and /api/seo/guide(s).
const MarketReportPage = lazy(() => import("@/pages/MarketReportPage"));
const GuidePage = lazy(() => import("@/pages/GuidePage"));
const VerifySellerPage = lazy(() => import("@/pages/VerifySellerPage"));
// Batch 3 seller ops: lazy so dashboard/reports stay out of entry.
const SellerDashboardPage = lazy(() => import("@/pages/SellerDashboardPage"));
const MyReportsPage = lazy(() => import("@/pages/MyReportsPage"));
const ViewingsPage = lazy(() => import("@/pages/ViewingsPage"));
const AdjacentPage = lazy(() => import("@/pages/AdjacentPage"));
const FreeSectionPage = lazy(() => import("@/pages/FreeSectionPage"));
const EntitiesPage = lazy(() => import("@/pages/EntitiesPage").then((m) => ({ default: m.EntitiesPage })));
const EntityPage = lazy(() => import("@/pages/EntitiesPage").then((m) => ({ default: m.EntityPage })));
const TrustPage = lazy(() => import("@/pages/TrustPage"));
const PriceAlertsPage = lazy(() => import("@/components/account/AccountPanels").then((m) => ({ default: () => (<div className="max-w-3xl mx-auto px-3 sm:px-6 py-5 pb-6"><m.PriceAlertsPanel /></div>) })));

function PageFallback() {
    return (
        <div className="min-h-[50vh] flex items-center justify-center">
            <div className="w-10 h-10 border-4 border-[var(--primary)] border-t-transparent rounded-full animate-spin"></div>
        </div>
    );
}

function ScrollToTop() {
    const { pathname } = useLocation();
    const navigationType = useNavigationType();
    const firstRef = useRef(true);
    useEffect(() => {
        // SPA navigation kept the previous page's scroll offset (a
        // listing opened from a scrolled feed started mid-page).
        // Skip the first mount so browser scroll restoration and
        // in-page anchors on hard loads keep working. Skip POP too:
        // back/forward must restore where the user was in the feed,
        // not dump them at the top (defect-hunt 2026-12-31).
        if (firstRef.current) { firstRef.current = false; return; }
        if (navigationType === "POP") return;
        window.scrollTo(0, 0);
    }, [pathname, navigationType]);
    return null;
}

function AnalyticsRouteTracker() {
    const location = useLocation();
    const { user } = useAuth();
    const sessionStartedRef = useRef(false);
    const sessionEndedRef = useRef(false);
    useEffect(() => {
        // One navigation event, not two: page_view and screen_view
        // carried identical payloads (the admin funnel reads
        // page_view), so screen_view was a duplicate POST per route.
        trackEvent("page_view");
    }, [location.pathname, location.search]);
    // D4: one session_start per signed-in app session.
    useEffect(() => {
        if (user && user !== false && !sessionStartedRef.current) {
            sessionStartedRef.current = true;
            trackEvent("session_start");
        }
        if (user === false) sessionStartedRef.current = false;
    }, [user]);
    useEffect(() => {
        // D4: session_end on tab hide / unload (once per hide episode), and a
        // lighter heartbeat: 5min, skipped while the tab is hidden
        // (page_view/session_start already prove liveness at mount).
        const endSession = () => {
            if (sessionEndedRef.current) return;
            sessionEndedRef.current = true;
            trackEvent("session_end");
        };
        const onVisibility = () => {
            if (document.hidden) endSession();
            else sessionEndedRef.current = false;
        };
        const heartbeat = () => { if (!document.hidden) trackSessionHeartbeat(); };
        const timer = window.setInterval(heartbeat, 300000);
        window.addEventListener("beforeunload", endSession);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener("beforeunload", endSession);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, []);
    return null;
}

function PublicWebMcpBridge() {
    useEffect(() => {
        // WebMCP is an early-preview capability present in almost no
        // browser: only fetch its chunk when the host actually
        // exposes modelContext, keeping it out of the entry bundle.
        if (typeof navigator === "undefined" || !navigator.modelContext
            || typeof navigator.modelContext.provideContext !== "function") return undefined;
        let cancelled = false;
        let cleanup;
        import("@/lib/webMcp").then((m) => {
            if (cancelled) return;
            const registered = m.registerPublicWebMcp();
            if (typeof registered === "function") cleanup = registered;
        }).catch(() => {});
        return () => { cancelled = true; if (typeof cleanup === "function") cleanup(); };
    }, []);
    return null;
}

// Routes outside Layout (auth, download, callbacks, admin, design
// preview) still get exactly one <main> landmark + skip target.
function BareMain({ children }) {
    return (
        <>
            <a href="#main-content" data-testid="skip-link"
                className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:start-2 focus:z-[100] focus:bg-[var(--primary)] focus:text-[var(--primary-fg)] focus:px-4 focus:py-2 focus:rounded-xl focus:font-bold">
                {tr("تخطَّ إلى المحتوى")}
            </a>
            <main id="main-content" tabIndex={-1} className="outline-none">
                {children}
            </main>
        </>
    );
}

function AdminRoute({ children }) {
    const { user, loading } = useAuth();
    if (loading) return <PageFallback />;
    if (!canAccessAdminConsole(user)) {
        // Staff (admin/moderator) who still owe MFA enrollment are
        // sent to MFA setup, never silently bounced (S07).
        const destination = adminMfaEnrollmentRequired(user) ? "/settings?security=mfa" : (user ? "/profile" : "/login");
        return <Navigate to={destination} replace />;
    }
    return children;
}

// S10: a signed-in user never sees login/register again (returning
// to the gated action instead), and an unverifiable session shows
// the honest unknown state rather than a sign-in form that could
// create a second account over a live session.
function AuthRoute({ children }) {
    const { user, loading, sessionState } = useAuth();
    const location = useLocation();
    if (loading && sessionState === "checking") return <PageFallback />;
    if (user && sessionState !== "unknown") {
        const params = new URLSearchParams(location.search || "");
        const dest = sanitizeReturnTo(params.get("returnTo")) || "/profile";
        return <Navigate to={dest} replace />;
    }
    if (sessionState === "unknown" && !user) {
        return <Layout><SessionUnknownCard /></Layout>;
    }
    return <BareMain>{children}</BareMain>;
}

// S21: global sync coordinator follows the signed-in account
// (account country scope, same as chat queues).
function SyncBridge() {
    const { user } = useAuth();
    const userId = user && typeof user === "object" ? user.id : null;
    // Sync identity is the ACCOUNT country: queued chat/draft work
    // belongs to the account, and keying it by the browsing market
    // stranded it whenever browsing switched away.
    const cc = (user && user.country_code) || null;
    useEffect(() => {
        // The sync engine (outbox + chat offline queue + signed
        // upload + media blobs) is signed-in-only machinery: load
        // its chunk on demand so guests never pay for it in entry.
        if (!userId || !cc) return undefined;
        let cancelled = false;
        let started = false;
        import("@/lib/syncWiring").then((m) => {
            if (cancelled) return;
            started = true;
            m.startSyncCoordinator({ userId, countryCode: cc });
        }).catch(() => {});
        return () => {
            cancelled = true;
            if (started) import("@/lib/syncWiring").then((m) => m.stopSyncCoordinator()).catch(() => {});
        };
    }, [userId, cc]);
    return null;
}

function Layout({ children, hideNav = false }) {
    const { isRTL } = useI18n();
    const { pathname } = useLocation();
    // One bottom-reserve owner (post-740 audit): pages used to add
    // pb-24/28 on top of this 124px reserve, leaving 220px+ of empty
    // space under every page. Posting/listing hide the glass bar and
    // carry their own sticky action bar, so their reserve is that
    // bar's height instead; desktop listing keeps room so the fixed
    // CTA never covers the footer's last row.
    const bare = barePathOf(pathname);
    const bottomReserve = hideNav ? ""
        // /map owns its floating-bar reserve (MAP_BOTTOM_RESERVE
        // padding inside its 100dvh frame); adding the layout
        // reserve too double-counted it and clipped the map sheet.
        : bare === "/map" ? ""
        : bare === "/post"
            ? "pb-[calc(96px+env(safe-area-inset-bottom,0px))] lg:pb-0"
            : /^\/listing\/[^/]+/.test(bare)
                ? "pb-[calc(108px+env(safe-area-inset-bottom,0px))] lg:pb-24"
                : "pb-[calc(124px+env(safe-area-inset-bottom,0px))] lg:pb-0";
    const { user } = useAuth();
    // OfflineBanner pulls the sync-engine chunk: mount it only for
    // signed-in users (sync states) or once the browser actually
    // goes offline, so online guests never fetch that chunk.
    const [offlineSeen, setOfflineSeen] = useState(
        () => typeof navigator !== "undefined" && navigator.onLine === false);
    useEffect(() => {
        const onOffline = () => setOfflineSeen(true);
        window.addEventListener("offline", onOffline);
        return () => window.removeEventListener("offline", onOffline);
    }, []);
    const showOfflineBanner = offlineSeen || !!(user && typeof user === "object");
    // Same platforms SmartAppBanner itself shows on; desktop/unknown never
    // mount it, so its chunk is never fetched there.
    const appBannerPlatform = detectPlatform();
    // BottomNav is `lg:hidden`: only mount (and fetch) it below
    // 1024px — desktop also skips BottomNav's
    // 15s unread polling, which previously ran while CSS-hidden.
    // tracking viewport changes so rotation/resize across the breakpoint
    // still shows/hides it exactly like the CSS did.
    const [isDesktop, setIsDesktop] = useState(
        () => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches
    );
    useEffect(() => {
        const mq = window.matchMedia("(min-width: 1024px)");
        const onChange = (e) => setIsDesktop(e.matches);
        mq.addEventListener("change", onChange);
        return () => mq.removeEventListener("change", onChange);
    }, []);
    // Identity brief: delay the app-download banner — it must not greet
    // the visitor above the header. Mount it only after 20s on the page
    // or once the visitor has actually scrolled into the content.
    const [appBannerReady, setAppBannerReady] = useState(false);
    useEffect(() => {
        if (appBannerReady) return undefined;
        const timer = setTimeout(() => setAppBannerReady(true), 20000);
        const onScroll = () => { if (window.scrollY > 600) setAppBannerReady(true); };
        window.addEventListener("scroll", onScroll, { passive: true });
        return () => { clearTimeout(timer); window.removeEventListener("scroll", onScroll); };
    }, [appBannerReady]);
    return (
        <div className={`min-h-screen bg-[var(--bg)] ${bottomReserve}`} dir={isRTL ? "rtl" : "ltr"}>
            <a href="#main-content" data-testid="skip-link"
                className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:start-2 focus:z-[100] focus:bg-[var(--primary)] focus:text-[var(--primary-fg)] focus:px-4 focus:py-2 focus:rounded-xl focus:font-bold">
                {tr("تخطَّ إلى المحتوى")}
            </a>
            {showOfflineBanner && (<Suspense fallback={null}><OfflineBanner /></Suspense>)}
            {!hideNav && (
                <Suspense fallback={null}><SiteBanner /></Suspense>
            )}
            {!hideNav && appBannerReady && ["ios", "android", "huawei"].includes(appBannerPlatform) && (
                <Suspense fallback={null}><SmartAppBanner /></Suspense>
            )}
            {!hideNav && <TopBar />}
            {!hideNav && <BackBar />}
            <Suspense fallback={null}><NameOnboardingGate /></Suspense>
            <Suspense fallback={null}><InterestsOnboarding /></Suspense>
            <Suspense fallback={null}><KeyboardShortcuts /></Suspense>
            {/* Exactly one <main> landmark per route (post-746 audit):
                Layout owns it; pages render plain containers, so
                pages that had their own <main> no longer nest/duplicate
                it and pages that had none are no longer landmark-less.
                The skip link above targets this element. */}
            <main id="main-content" tabIndex={-1} className="outline-none">
                {children}
            </main>
            <Suspense fallback={null}><CompareBar /></Suspense>
            {/* Footer on desktop always; on mobile too (compact form)
                except own-CTA frames it would push/clip. */}
            {!hideNav && (isDesktop
                || !/^\/(map|post|chat|reels|listing\/)/.test(bare)) && (
                <Suspense fallback={null}><Footer /></Suspense>
            )}
            {!hideNav && !isDesktop && (
                <Suspense fallback={null}><BottomNav /></Suspense>
            )}
        </div>
    );
}

// AppRouter: handles OAuth callback fragment detection + main routes
const COUNTRY_ROUTE_CODES = ["sa", "ae", "kw", "qa", "bh", "om", "eg"];

function AppRouter() {
    const location = useLocation();
    const { setCountry } = useCountry();
    // Canonical country URLs are /{cc}/... (sitemap locs, SEO landings,
    // deep links). The SEO sections are proxied to the Worker, but the
    // SPA-owned pages under a country prefix (/{cc}/ home, /{cc}/deals,
    // /{cc}/register, /{cc}/login) must render here with that country
    // active — previously they fell through to the SPA 404 and the
    // Egypt sitemap home / deals card looked broken. Sync once per
    // pathname so a manual country switch afterwards is not overridden.
    useEffect(() => {
        const m = /^\/(sa|ae|kw|qa|bh|om|eg)(?:\/(deals|register|login|listing|category|city|model|jobs|market|answer|guides|compare|terms|privacy|refunds|safety|about|contact|search|map|seller|store|company|free|entities|entity|auctions|buying-agent|download|trust|trust-transparency|adjacent|reels)(?:\/|$)|\/?$)/.exec(location.pathname || "");
        // Public surfaces only, visit-only "link" source: a shared
        // foreign link must not permanently pin the browsing market,
        // and account routes (/{cc}/profile|settings|post) must
        // never move browsing at all.
        if (m) { try { setCountry(m[1].toUpperCase(), { source: "link" }); } catch (_) {} }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [location.pathname]);
    // Subscribe to i18n: many pages/panels call the imported tr() without
    // useI18n(), and React bails out on unchanged element identity, so
    // without a consumer here they would keep the Arabic fallback after a
    // language chunk lands (or after a language switch) until navigation.
    // Re-rendering the router recreates route elements (state preserved).
    useI18n();
    const { showPicker } = useCountry();
    // Detect any OAuth callback hash (legacy Emergent #session_id= AND new Google #access_token=)
    // This catch-all is critical: even if the URL is "/" or "/foo", if hash contains tokens,
    // we route to AuthCallback so they get captured before being lost.
    if (location.hash?.includes("access_token=") || location.hash?.includes("session_id=")) {
        return <Suspense fallback={<PageFallback />}><NoIndexSEO /><BareMain><AuthCallback /></BareMain></Suspense>;
    }
    return (
        <Suspense fallback={<PageFallback />}>
        {showPicker && (
            <Suspense fallback={null}><CountryPicker /></Suspense>
        )}
        <Routes>
            {DesignPreviewPage && (
                <Route path="/__design-preview" element={<><NoIndexSEO /><BackBar /><BareMain><DesignPreviewPage /></BareMain></>} />
            )}
            <Route path="/login" element={<><NoIndexSEO /><BackBar /><AuthRoute><LoginPage /></AuthRoute></>} />
            <Route path="/register" element={<><NoIndexSEO /><BackBar /><AuthRoute><RegisterPage /></AuthRoute></>} />
            <Route path="/forgot-password" element={<><NoIndexSEO /><BackBar /><BareMain><ForgotPasswordPage /></BareMain></>} />
            <Route path="/reset-password" element={<><NoIndexSEO /><BackBar /><BareMain><ResetPasswordPage /></BareMain></>} />
            <Route path="/verify-email" element={<><NoIndexSEO /><BackBar /><BareMain><VerifyEmailPage /></BareMain></>} />
            <Route path="/cancel-deletion" element={<><NoIndexSEO /><BackBar /><BareMain><CancelDeletionPage mode="cancel" /></BareMain></>} />
            <Route path="/delete-account" element={<><NoIndexSEO /><BackBar /><BareMain><CancelDeletionPage mode="confirm-delete" /></BareMain></>} />
            <Route path="/download" element={<><BackBar /><BareMain><DownloadPage /></BareMain></>} />
            <Route path="/auth/callback" element={<><NoIndexSEO /><BackBar /><BareMain><AuthCallback /></BareMain></>} />
            <Route path="/auth/google/callback" element={<><NoIndexSEO /><BackBar /><BareMain><AuthCallback /></BareMain></>} />
            <Route path="/auth/x/callback" element={<><NoIndexSEO /><BackBar /><BareMain><XAuthCallback /></BareMain></>} />
            <Route path="/auth/snapchat/callback" element={<><NoIndexSEO /><BackBar /><BareMain><SnapAuthCallback /></BareMain></>} />
            <Route path="/" element={<Layout><HomePage /></Layout>} />
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-home`} path={`/${cc}`} element={<Layout><HomePage /></Layout>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-deals`} path={`/${cc}/deals`} element={<Layout><DealsPage /></Layout>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-register`} path={`/${cc}/register`} element={<><NoIndexSEO /><BackBar /><AuthRoute><RegisterPage /></AuthRoute></>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-login`} path={`/${cc}/login`} element={<><NoIndexSEO /><BackBar /><AuthRoute><LoginPage /></AuthRoute></>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-profile`} path={`/${cc}/profile`} element={<><NoIndexSEO /><Layout><ProfilePage /></Layout></>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-settings`} path={`/${cc}/settings`} element={<><NoIndexSEO /><Layout><SettingsPage /></Layout></>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-forgot`} path={`/${cc}/forgot-password`} element={<><NoIndexSEO /><BackBar /><BareMain><ForgotPasswordPage /></BareMain></>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-reset`} path={`/${cc}/reset-password`} element={<><NoIndexSEO /><BackBar /><BareMain><ResetPasswordPage /></BareMain></>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-verify`} path={`/${cc}/verify-email`} element={<><NoIndexSEO /><BackBar /><BareMain><VerifyEmailPage /></BareMain></>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-post`} path={`/${cc}/post`} element={<><NoIndexSEO /><Layout><PostListing /></Layout></>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-listing`} path={`/${cc}/listing/:id`} element={<Layout><ListingDetail /></Layout>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-category`} path={`/${cc}/category/:categoryKey`} element={<Layout><CategoryPage /></Layout>} />
            ))}
            <Route path="/category/:categoryKey" element={<Layout><CategoryPage /></Layout>} />
            {/* Canonical country-prefixed SEO landings (/{cc}/city/...,
                /{cc}/guides, /{cc}/compare ...): the sitemap/Worker
                canonical form. Without these routes the merged
                shell+snapshot document booted the SPA into its 404
                page for every canonical landing URL (post-739 audit);
                only listing/category/store had country variants. */}
            {COUNTRY_ROUTE_CODES.flatMap((cc) => [
                <Route key={`${cc}-city-model`} path={`/${cc}/city/:slug/model/:categoryKey/:brand/:model`} element={<Layout><IntentLandingPage kind="city-make-model" /></Layout>} />,
                <Route key={`${cc}-city-jobs`} path={`/${cc}/city/:slug/jobs/:sector`} element={<Layout><IntentLandingPage kind="jobs-city" /></Layout>} />,
                <Route key={`${cc}-city-market`} path={`/${cc}/city/:slug/market/:categoryKey/:brand/:model`} element={<Layout><MarketReportPage kind="model-city" /></Layout>} />,
                <Route key={`${cc}-city-cat`} path={`/${cc}/city/:slug/:categoryKey`} element={<Layout><IntentLandingPage kind="city-category" /></Layout>} />,
                <Route key={`${cc}-city`} path={`/${cc}/city/:slug`} element={<Layout><IntentLandingPage kind="city" /></Layout>} />,
                <Route key={`${cc}-model`} path={`/${cc}/model/:categoryKey/:brand/:model`} element={<Layout><IntentLandingPage kind="make-model" /></Layout>} />,
                <Route key={`${cc}-jobs`} path={`/${cc}/jobs/:sector`} element={<Layout><IntentLandingPage kind="jobs-segment" /></Layout>} />,
                <Route key={`${cc}-answer`} path={`/${cc}/answer/:kind/:slug/:categoryKey`} element={<Layout><AnswerPage /></Layout>} />,
                <Route key={`${cc}-market-city`} path={`/${cc}/market/city/:slug/:categoryKey`} element={<Layout><MarketReportPage kind="city-category" /></Layout>} />,
                <Route key={`${cc}-market`} path={`/${cc}/market/:categoryKey/:brand/:model`} element={<Layout><MarketReportPage kind="model-country" /></Layout>} />,
                <Route key={`${cc}-guides`} path={`/${cc}/guides`} element={<Layout><GuidePage /></Layout>} />,
                <Route key={`${cc}-guide`} path={`/${cc}/guides/:slug`} element={<Layout><GuidePage /></Layout>} />,
                <Route key={`${cc}-compare`} path={`/${cc}/compare`} element={<Layout><ComparePage /></Layout>} />,
            ])}
            {/* S3 intent landings: human pages at the same URLs the bot
                surfaces serve, with the same facts and quality gate. */}
            <Route path="/city/:slug/model/:categoryKey/:brand/:model" element={<Layout><IntentLandingPage kind="city-make-model" /></Layout>} />
            <Route path="/city/:slug/jobs/:sector" element={<Layout><IntentLandingPage kind="jobs-city" /></Layout>} />
            <Route path="/model/:categoryKey/:brand/:model" element={<Layout><IntentLandingPage kind="make-model" /></Layout>} />
            <Route path="/jobs/:sector" element={<Layout><IntentLandingPage kind="jobs-segment" /></Layout>} />
            <Route path="/city/:slug/:categoryKey" element={<Layout><IntentLandingPage kind="city-category" /></Layout>} />
            <Route path="/city/:slug" element={<Layout><IntentLandingPage kind="city" /></Layout>} />
            <Route path="/answer/:kind/:slug/:categoryKey" element={<Layout><AnswerPage /></Layout>} />
            {/* S5 market reports + guides: human pages at the same
                URLs the bot surfaces serve, same facts and gate. */}
            <Route path="/market/city/:slug/:categoryKey" element={<Layout><MarketReportPage kind="city-category" /></Layout>} />
            <Route path="/market/:categoryKey/:brand/:model" element={<Layout><MarketReportPage kind="model-country" /></Layout>} />
            <Route path="/city/:slug/market/:categoryKey/:brand/:model" element={<Layout><MarketReportPage kind="model-city" /></Layout>} />
            <Route path="/guides" element={<Layout><GuidePage /></Layout>} />
            <Route path="/guides/:slug" element={<Layout><GuidePage /></Layout>} />
            <Route path="/listing/:id" element={<Layout><ListingDetail /></Layout>} />
            <Route path="/seller/:sellerId" element={<Layout><SellerStorefrontPage /></Layout>} />
            <Route path="/store/:storeSlug" element={<Layout><SellerStorefrontPage /></Layout>} />
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-store`} path={`/${cc}/store/:storeSlug`} element={<Layout><SellerStorefrontPage /></Layout>} />
            ))}
            <Route path="/company/:employerId" element={<Layout><CompanyPage /></Layout>} />
            <Route path="/my-applications" element={<><NoIndexSEO /><Layout><MyApplicationsPage /></Layout></>} />
            <Route path="/my-cars" element={<><NoIndexSEO /><Layout><MyCarsPage /></Layout></>} />
            <Route path="/car-report/:carId" element={<><NoIndexSEO /><Layout><CarReportPage /></Layout></>} />
            <Route path="/post" element={<><NoIndexSEO /><Layout><PostListing /></Layout></>} />
            <Route path="/chat" element={<><NoIndexSEO /><Layout><ChatPage /></Layout></>} />
            <Route path="/profile" element={<><NoIndexSEO /><Layout><ProfilePage /></Layout></>} />
            <Route path="/favorites" element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />
            <Route path="/watchlist" element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />
            <Route path="/price-alerts" element={<><NoIndexSEO /><Layout><PriceAlertsPage /></Layout></>} />
            <Route path="/my-listings" element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />
            <Route path="/seller-dashboard" element={<><NoIndexSEO /><Layout><SellerDashboardPage /></Layout></>} />
            <Route path="/my-reports" element={<><NoIndexSEO /><Layout><MyReportsPage /></Layout></>} />
            <Route path="/viewings" element={<><NoIndexSEO /><Layout><ViewingsPage /></Layout></>} />
            <Route path="/adjacent" element={<><NoIndexSEO /><Layout><AdjacentPage /></Layout></>} />
            <Route path="/free" element={<Layout><FreeSectionPage /></Layout>} />
            <Route path="/entities" element={<Layout><EntitiesPage /></Layout>} />
            <Route path="/entity/:entityId" element={<Layout><EntityPage /></Layout>} />
            {/* Journey merge: seller tools live inside the seller dashboard
                (one seller surface); the old URL keeps working. */}
            <Route path="/seller-tools" element={<Navigate to="/seller-dashboard#seller-tools" replace />} />
            <Route path="/trust" element={<><NoIndexSEO /><Layout><TrustPage /></Layout></>} />
            {/* Alias opens the public transparency tab directly
                (defect-hunt): redirecting to /trust landed on the
                ratings tab and bounced guests to login. */}
            <Route path="/trust-transparency" element={<><NoIndexSEO /><Layout><TrustPage initialTab="transparency" /></Layout></>} />
            <Route path="/viewings/:id" element={<><NoIndexSEO /><Layout><ViewingsPage /></Layout></>} />
            <Route path="/offers" element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />
            <Route path="/following" element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />
            <Route path="/saved-searches" element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />
            <Route path="/hidden-listings" element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />
            <Route path="/buy-requests" element={<><NoIndexSEO /><Layout><WorkflowPage kind="buy" /></Layout></>} />
            <Route path="/verify-seller" element={<><NoIndexSEO /><Layout><VerifySellerPage /></Layout></>} />
            <Route path="/support" element={<><NoIndexSEO /><Layout><WorkflowPage kind="support" /></Layout></>} />
            <Route path="/support/:ticketId" element={<><NoIndexSEO /><Layout><WorkflowPage kind="support" /></Layout></>} />
            <Route path="/ban-appeal" element={<><NoIndexSEO /><Layout><BanAppealPage /></Layout></>} />
            <Route path="/notifications" element={<><NoIndexSEO /><Layout><NotificationsPage /></Layout></>} />
            <Route path="/search" element={<><NoIndexSEO /><Layout><SearchPage /></Layout></>} />
            <Route path="/map" element={<><NoIndexSEO /><Layout><MapPage /></Layout></>} />
            {/* Country-prefixed twins (discover audit 2027-01-01):
                /{cc}/compare|category|listing existed but
                /{cc}/search|map|favorites fell to the SPA 404, so a
                canonical-style shared search/favorites link died.
                Search/map are public (country syncs from the link
                above); favorites is an account surface, so its
                prefix must never move the browsing market. */}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-search`} path={`/${cc}/search`} element={<><NoIndexSEO /><Layout><SearchPage /></Layout></>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-map`} path={`/${cc}/map`} element={<><NoIndexSEO /><Layout><MapPage /></Layout></>} />
            ))}
            {COUNTRY_ROUTE_CODES.map((cc) => (
                <Route key={`${cc}-favorites`} path={`/${cc}/favorites`} element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />
            ))}
            <Route path="/admin" element={<><NoIndexSEO /><BackBar /><BareMain><AdminRoute><AdminPage /></AdminRoute></BareMain></>} />
            {/* Appeal deep links land on the same console tab. */}
            <Route path="/admin/appeals" element={<Navigate to="/admin?tab=appeals" replace />} />
            <Route path="/reels" element={<><NoIndexSEO /><Layout hideNav><ReelsPage /></Layout></>} />
            <Route path="/auctions" element={<Layout><AuctionsPage /></Layout>} />
            <Route path="/flights" element={<Navigate to="/" replace />} />
            <Route path="/deals" element={<Layout><DealsPage /></Layout>} />
            <Route path="/compare" element={<Layout><ComparePage /></Layout>} />
            <Route path="/buying-agent" element={<><NoIndexSEO /><Layout><BuyingAgentPage /></Layout></>} />
            <Route path="/coins" element={<><NoIndexSEO /><Layout><CoinsPage /></Layout></>} />
            <Route path="/referral" element={<Navigate to="/coins" replace />} />
            <Route path="/wallet" element={<Navigate to="/coins" replace />} />
            <Route path="/settings" element={<><NoIndexSEO /><Layout><SettingsPage /></Layout></>} />
            <Route path="/terms" element={<Layout><TermsPage /></Layout>} />
            <Route path="/privacy" element={<Layout><PrivacyPage /></Layout>} />
            <Route path="/refunds" element={<Layout><RefundsPage /></Layout>} />
            <Route path="/about" element={<Layout><AboutPage /></Layout>} />
            <Route path="/contact" element={<Layout><ContactPage /></Layout>} />
            <Route path="/safety" element={<Layout><SafetyPage /></Layout>} />
            {/* Country-prefixed legal/static pages (/{cc}/privacy …):
                the mobile deep-link resolver and per-country sitemaps
                already use this form, but the SPA had no route, so a
                shared /eg/privacy link landed on the 404 page. Same
                complete page, country/dialect synced from the URL. */}
            {COUNTRY_ROUTE_CODES.flatMap((cc) => [
                <Route key={`${cc}-terms`} path={`/${cc}/terms`} element={<Layout><TermsPage /></Layout>} />,
                <Route key={`${cc}-privacy`} path={`/${cc}/privacy`} element={<Layout><PrivacyPage /></Layout>} />,
                <Route key={`${cc}-refunds`} path={`/${cc}/refunds`} element={<Layout><RefundsPage /></Layout>} />,
                <Route key={`${cc}-about`} path={`/${cc}/about`} element={<Layout><AboutPage /></Layout>} />,
                <Route key={`${cc}-contact`} path={`/${cc}/contact`} element={<Layout><ContactPage /></Layout>} />,
                <Route key={`${cc}-safety`} path={`/${cc}/safety`} element={<Layout><SafetyPage /></Layout>} />,
                <Route key={`${cc}-delete-account`} path={`/${cc}/delete-account`} element={<><NoIndexSEO /><BackBar /><BareMain><CancelDeletionPage mode="confirm-delete" /></BareMain></>} />,
                <Route key={`${cc}-cancel-deletion`} path={`/${cc}/cancel-deletion`} element={<><NoIndexSEO /><BackBar /><BareMain><CancelDeletionPage mode="cancel" /></BareMain></>} />,
            ])}
            {/* Post-746 audit: every remaining bare SPA route also
                answers under /{cc}/... (shared country links to
                /eg/seller/..., /sa/auctions, /kw/coins, /eg/chat
                previously hit the SPA 404 while the bare form
                worked). Public sections sync browsing from the URL
                (regex above); account sections render the same page
                scoped by the ACCOUNT country and never move browsing.
                Admin and OAuth callbacks stay unprefixed by design. */}
            {COUNTRY_ROUTE_CODES.flatMap((cc) => [
                <Route key={`${cc}-seller`} path={`/${cc}/seller/:sellerId`} element={<Layout><SellerStorefrontPage /></Layout>} />,
                <Route key={`${cc}-company`} path={`/${cc}/company/:employerId`} element={<Layout><CompanyPage /></Layout>} />,
                <Route key={`${cc}-free`} path={`/${cc}/free`} element={<Layout><FreeSectionPage /></Layout>} />,
                <Route key={`${cc}-entities`} path={`/${cc}/entities`} element={<Layout><EntitiesPage /></Layout>} />,
                <Route key={`${cc}-entity`} path={`/${cc}/entity/:entityId`} element={<Layout><EntityPage /></Layout>} />,
                <Route key={`${cc}-auctions`} path={`/${cc}/auctions`} element={<Layout><AuctionsPage /></Layout>} />,
                <Route key={`${cc}-buying-agent`} path={`/${cc}/buying-agent`} element={<><NoIndexSEO /><Layout><BuyingAgentPage /></Layout></>} />,
                <Route key={`${cc}-download`} path={`/${cc}/download`} element={<><BackBar /><BareMain><DownloadPage /></BareMain></>} />,
                <Route key={`${cc}-trust`} path={`/${cc}/trust`} element={<><NoIndexSEO /><Layout><TrustPage /></Layout></>} />,
                <Route key={`${cc}-trust-transparency`} path={`/${cc}/trust-transparency`} element={<><NoIndexSEO /><Layout><TrustPage initialTab="transparency" /></Layout></>} />,
                <Route key={`${cc}-adjacent`} path={`/${cc}/adjacent`} element={<><NoIndexSEO /><Layout><AdjacentPage /></Layout></>} />,
                <Route key={`${cc}-reels`} path={`/${cc}/reels`} element={<><NoIndexSEO /><Layout hideNav><ReelsPage /></Layout></>} />,
                <Route key={`${cc}-flights`} path={`/${cc}/flights`} element={<Navigate to={`/${cc}`} replace />} />,
                <Route key={`${cc}-coins`} path={`/${cc}/coins`} element={<><NoIndexSEO /><Layout><CoinsPage /></Layout></>} />,
                <Route key={`${cc}-referral`} path={`/${cc}/referral`} element={<Navigate to={`/${cc}/coins`} replace />} />,
                <Route key={`${cc}-wallet`} path={`/${cc}/wallet`} element={<Navigate to={`/${cc}/coins`} replace />} />,
                <Route key={`${cc}-chat`} path={`/${cc}/chat`} element={<><NoIndexSEO /><Layout><ChatPage /></Layout></>} />,
                <Route key={`${cc}-notifications`} path={`/${cc}/notifications`} element={<><NoIndexSEO /><Layout><NotificationsPage /></Layout></>} />,
                <Route key={`${cc}-watchlist`} path={`/${cc}/watchlist`} element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />,
                <Route key={`${cc}-price-alerts`} path={`/${cc}/price-alerts`} element={<><NoIndexSEO /><Layout><PriceAlertsPage /></Layout></>} />,
                <Route key={`${cc}-my-listings`} path={`/${cc}/my-listings`} element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />,
                <Route key={`${cc}-seller-dashboard`} path={`/${cc}/seller-dashboard`} element={<><NoIndexSEO /><Layout><SellerDashboardPage /></Layout></>} />,
                <Route key={`${cc}-seller-tools`} path={`/${cc}/seller-tools`} element={<Navigate to={`/${cc}/seller-dashboard#seller-tools`} replace />} />,
                <Route key={`${cc}-my-reports`} path={`/${cc}/my-reports`} element={<><NoIndexSEO /><Layout><MyReportsPage /></Layout></>} />,
                <Route key={`${cc}-viewings`} path={`/${cc}/viewings`} element={<><NoIndexSEO /><Layout><ViewingsPage /></Layout></>} />,
                <Route key={`${cc}-viewing`} path={`/${cc}/viewings/:id`} element={<><NoIndexSEO /><Layout><ViewingsPage /></Layout></>} />,
                <Route key={`${cc}-offers`} path={`/${cc}/offers`} element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />,
                <Route key={`${cc}-following`} path={`/${cc}/following`} element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />,
                <Route key={`${cc}-saved-searches`} path={`/${cc}/saved-searches`} element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />,
                <Route key={`${cc}-hidden-listings`} path={`/${cc}/hidden-listings`} element={<><NoIndexSEO /><Layout><AccountCollectionPage /></Layout></>} />,
                <Route key={`${cc}-buy-requests`} path={`/${cc}/buy-requests`} element={<><NoIndexSEO /><Layout><WorkflowPage kind="buy" /></Layout></>} />,
                <Route key={`${cc}-verify-seller`} path={`/${cc}/verify-seller`} element={<><NoIndexSEO /><Layout><VerifySellerPage /></Layout></>} />,
                <Route key={`${cc}-support`} path={`/${cc}/support`} element={<><NoIndexSEO /><Layout><WorkflowPage kind="support" /></Layout></>} />,
                <Route key={`${cc}-support-ticket`} path={`/${cc}/support/:ticketId`} element={<><NoIndexSEO /><Layout><WorkflowPage kind="support" /></Layout></>} />,
                <Route key={`${cc}-ban-appeal`} path={`/${cc}/ban-appeal`} element={<><NoIndexSEO /><Layout><BanAppealPage /></Layout></>} />,
                <Route key={`${cc}-my-applications`} path={`/${cc}/my-applications`} element={<><NoIndexSEO /><Layout><MyApplicationsPage /></Layout></>} />,
                <Route key={`${cc}-my-cars`} path={`/${cc}/my-cars`} element={<><NoIndexSEO /><Layout><MyCarsPage /></Layout></>} />,
                <Route key={`${cc}-car-report`} path={`/${cc}/car-report/:carId`} element={<><NoIndexSEO /><Layout><CarReportPage /></Layout></>} />,
            ])}
            <Route path="*" element={<><NoIndexSEO /><Layout><div className="mx-auto max-w-xl px-4 py-20 text-center" data-testid="not-found"><p className="text-5xl font-bold text-[var(--text)]">404</p><h1 className="mt-3 text-xl font-bold text-[var(--text)]">{tr("الصفحة غير موجودة")}</h1><Link to="/" className="mt-6 inline-block rounded-xl bg-[var(--primary)] px-5 py-3 text-sm font-bold text-[var(--primary-fg)]">{tr("العودة للرئيسية")}</Link></div></Layout></>} />
        </Routes>
        </Suspense>
    );
}


function App() {
    // Skip splash for OAuth callbacks, error redirects from /login, and direct deep links
    const skipSplash = typeof window !== "undefined" && (
        // Brand splash only on home landings: a deep link (listing,
        // deals, category from search/share) must paint content
        // immediately, not sit under a 450ms overlay.
        !/^\/(sa|ae|kw|qa|bh|om|eg)?\/?$/.test(window.location.pathname) ||
        window.location.pathname.startsWith("/auth/") ||
        window.location.hash?.includes("access_token=") ||
        window.location.hash?.includes("session_id=")
    );
    const [consentUndecided] = useState(() => getAnalyticsConsent() === null);
    const [showSplash, setShowSplash] = useState(() => {
        if (skipSplash) return false;
        // Blocked storage throws on access; splash state must never
        // crash the whole app at boot.
        try { return !sessionStorage.getItem("hp_splash_shown"); }
        catch (_) { return false; }
    });
    useEffect(() => {
        if (showSplash) {
            const t = setTimeout(() => {
                setShowSplash(false);
                try { sessionStorage.setItem("hp_splash_shown", "1"); } catch (_) {}
            }, 450);
            return () => clearTimeout(t);
        }
    }, [showSplash]);

    return (
        <HelmetProvider>
            <I18nProvider>
                <ThemeProvider>
                    <AuthProvider>
                        <CountryProvider>
                            <SyncBridge />
                            <FeatureFlagsProvider>
                                {showSplash && <SplashScreen />}
                                <BrowserRouter>
                                    <Suspense fallback={null}><LazyToaster /></Suspense>
                                    <ScrollToTop />
                                    <AnalyticsRouteTracker />
                                    {consentUndecided && (<Suspense fallback={null}><AnalyticsConsentBanner /></Suspense>)}
                                    <PublicWebMcpBridge />
                                    <AppRouter />
                                    <Suspense fallback={null}>
                                        <AIAssistantWidget />
                                    </Suspense>
                                </BrowserRouter>
                            </FeatureFlagsProvider>
                        </CountryProvider>
                    </AuthProvider>
                </ThemeProvider>
            </I18nProvider>
        </HelmetProvider>
    );
}

export default App;
