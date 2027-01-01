const InsightsPanel = lazy(() => import("@/components/admin/InsightsPanel"));
import { useCallback, useEffect, useRef, useState, lazy, Suspense } from "react";
const ControlsPanel = lazy(() => import("@/components/admin/ControlsPanel"));
import { useNavigate as rawUseNavigate, Link, useLocation as rawUseLocation } from "react-router-dom";
import api from "@/lib/api";
import useFocusTrap from "@/hooks/useFocusTrap";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { Shield, Users, FileText, Flag, Palette, BarChart3, Trash2, Check, X, Plus, Edit2, Bell, Sparkles, Search as SearchIcon, Monitor, RefreshCw, Download, ShoppingBag, LifeBuoy, Menu, LayoutDashboard, ArrowUpRight, HelpCircle, Star, Clock, Command } from "lucide-react";
import { tr as rawTr } from "@/contexts/I18nContext";
import { canAccessAdminConsole as rawCanAccessAdminConsole, adminConsoleRole as rawAdminConsoleRole, adminMfaEnrollmentRequired as rawAdminMfaEnrollmentRequired } from "@/lib/accessControl";
import { ADMIN_TAB_KEYS, tabKeysForRole, isTabAllowedForRole, resolveAdminTab, countrySelectorApplies, countryScopeKind } from "@/lib/adminTabs";
const AnalyticsPanel = lazy(() => import("@/components/admin/AnalyticsPanel"));
const ModerationPanel = lazy(() => import("@/components/admin/ModerationPanel"));
const ListingsPanel = lazy(() => import("@/components/admin/ListingsPanel"));
const UsersPanel = lazy(() => import("@/components/admin/UsersPanel"));
const AdminNotificationsPanel = lazy(() => import("@/components/admin/AdminNotificationsPanel"));
const FraudPanel = lazy(() => import("@/components/admin/FraudPanel"));
const OverviewPanel = lazy(() => import("@/components/admin/OverviewPanel"));
const TeamPanel = lazy(() => import("@/components/admin/TeamPanel"));
const ReportsCenterPanel = lazy(() => import("@/components/admin/ReportsCenterPanel"));
const LocationsPanel = lazy(() => import("@/components/admin/LocationsPanel"));
const AIProvidersPanel = lazy(() => import("@/components/admin/AIProvidersPanel"));
const AdminBuyRequestsPanel = lazy(() => import("@/components/admin/AdminBuyRequestsPanel"));
const AdminSupportPanel = lazy(() => import("@/components/admin/AdminSupportPanel"));
const AdminQuestionsPanel = lazy(() => import("@/components/admin/AdminQuestionsPanel"));
const VisitorsPanel = lazy(() => import("@/components/admin/VisitorsPanel"));
const LogsPanel = lazy(() => import("@/components/admin/LogsPanel"));
const ThemePanel = lazy(() => import("@/components/admin/ThemePanel"));
const MonitoringPanel = lazy(() => import("@/components/admin/MonitoringPanel"));
const CoinsReferralsPanel = lazy(() => import("@/components/admin/CoinsReferralsPanel"));
const SEOPanel = lazy(() => import("@/components/admin/SEOPanel"));
const StatsPanel = lazy(() => import("@/components/admin/StatsPanel"));
const ListingLifecyclePanel = lazy(() => import("@/components/admin/ListingLifecyclePanel"));
const DataIntegrityPanel = lazy(() => import("@/components/admin/DataIntegrityPanel"));
const ReportsPanel = lazy(() => import("@/components/admin/ReportsPanel"));
const AppealsPanel = lazy(() => import("@/components/admin/AppealsPanel"));
const LicenceReviewPanel = lazy(() => import("@/components/admin/LicenceReviewPanel"));
const KycReviewPanel = lazy(() => import("@/components/admin/KycReviewPanel"));
const SeriousnessAppealsPanel = lazy(() => import("@/components/admin/SeriousnessAppealsPanel"));
const BannedWordsPanel = lazy(() => import("@/components/admin/BannedWordsPanel"));
const AdminToolsPanel = lazy(() => import("@/components/admin/OpsPanels").then((m) => ({ default: m.AdminToolsPanel })));
const FeatureFlagsPanel = lazy(() => import("@/components/admin/OpsPanels").then((m) => ({ default: m.FeatureFlagsPanel })));
const MediaCleanupPanel = lazy(() => import("@/components/admin/OpsPanels").then((m) => ({ default: m.MediaCleanupPanel })));
import { filterAdminTabs as rawFilterAdminTabs, toggleFavorite as rawToggleFavorite, pushRecent as rawPushRecent, readKeyList as rawReadKeyList, writeKeyList as rawWriteKeyList, safeCountryScope as rawSafeCountryScope } from "@/lib/adminCrm";

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function tr(v) { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : safeStr(v, 2000); } catch (_) { return safeStr(v, 2000); } }
const ADMIN_COUNTRY_CODES = ["ALL","SA","AE","KW","QA","BH","OM","EG"];
function safeTabKey(v) { try { return typeof v === "string" && ADMIN_TAB_KEYS.includes(v) ? v : ""; } catch (_) { return ""; } }
function safeAdminCountryScope(v) { try { const r = rawSafeCountryScope(v); if (typeof r === "string" && ADMIN_COUNTRY_CODES.includes(r)) return r; } catch (_) {} try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return ADMIN_COUNTRY_CODES.includes(s) ? s : "ALL"; } catch (_) { return "ALL"; } }
function sanitizeKeyList(v, cap = 35) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(v) ? v : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 200)) { const k = safeTabKey(it); if (k && !seen.has(k)) { seen.add(k); out.push(k); if (out.length >= cap) break; } } return out; }
function readKeyList(storage, key, cap) { try { return sanitizeKeyList(rawReadKeyList(storage, key, cap), cap || 35); } catch (_) { return []; } }
function writeKeyList(storage, key, list) { if (!key) return; try { rawWriteKeyList(storage, key, sanitizeKeyList(list)); } catch (_) {} }
function pushRecent(prev, key) { const base = sanitizeKeyList(prev, 6); const k = safeTabKey(key); if (!k) return base; try { const r = sanitizeKeyList(rawPushRecent(base, k), 6); if (r.length) return r; } catch (_) {} return [k, ...base.filter((x) => x !== k)].slice(0, 6); }
function toggleFavorite(prev, key) { const base = sanitizeKeyList(prev); const k = safeTabKey(key); if (!k) return base; try { return sanitizeKeyList(rawToggleFavorite(base, k)); } catch (_) { return base.includes(k) ? base.filter((x) => x !== k) : [...base, k]; } }
function filterAdminTabs(tabs, q) { let raw = []; try { raw = rawFilterAdminTabs(Array.isArray(tabs) ? tabs : [], safeStr(q, 60)); } catch (_) { raw = []; } const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const t of arr.slice(0, 100)) { try { if (!isObj(t)) continue; const k = safeTabKey(t.key); if (!k || seen.has(k)) continue; seen.add(k); out.push({ key: k, label: safeStr(t.label, 200), icon: t.icon }); } catch (_) {} } return out; }
function canAccessAdmin(user) { try { return !!rawCanAccessAdminConsole(user); } catch (_) { return false; } }
function consoleRole(user) { try { const r = rawAdminConsoleRole(user); return r === "admin" || r === "moderator" ? r : null; } catch (_) { return null; } }
function mfaEnrollmentRequired(user) { try { return !!rawAdminMfaEnrollmentRequired(user); } catch (_) { return false; } }
function safeUserCountry(user) { try { const c = isObj(user) && typeof user.country_code === "string" ? user.country_code.trim().toUpperCase() : ""; return /^[A-Z]{2}$/.test(c) ? c : ""; } catch (_) { return ""; } }
function safeAuth() { try { const r = rawUseAuth(); if (!isObj(r)) return { user: null, loading: false }; let user = null, loading = false; try { user = r.user ?? null; } catch (_) {} try { loading = r.loading === true; } catch (_) {} return { user, loading }; } catch (_) { return { user: null, loading: false }; } }
function safeLocation() { try { const r = rawUseLocation(); if (!isObj(r)) return { search: "", pathname: "" }; let search = "", pathname = ""; try { search = safeStr(r.search, 500); } catch (_) {} try { pathname = safeStr(r.pathname, 200); } catch (_) {} return { search, pathname }; } catch (_) { return { search: "", pathname: "" }; } }
function safeUserLabel(user) { try { if (!isObj(user)) return ""; return safeStr(user.name, 200) || safeStr(user.email, 200); } catch (_) { return ""; } }
function safeStorage() { try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (_) { return null; } }

export default function AdminPage() {
    const { user, loading } = safeAuth();
    const rawNav = (() => { try { return rawUseNavigate(); } catch (_) { return null; } })();
    const nav = useCallback((to) => { if (!["/", "/settings?security=mfa"].includes(to)) return; try { if (typeof rawNav === "function") rawNav(to); } catch (_) {} }, [rawNav]);
    const location = safeLocation();
    const [tab, setTab] = useState(() => {
        // Batch 3: appeal notifications deep-link to /admin/appeals.
        let q = "";
        try { q = safeTabKey(new URLSearchParams(location.search).get("tab")); } catch (_) { q = ""; }
        if (location.pathname.endsWith("/admin/appeals") || q === "appeals") return "appeals";
        return q || "overview";
    });
    const [navOpen, setNavOpen] = useState(false);
    // Admin scope/favorites/recents are per-account storage: a
    // selector left by a previous admin/moderator on this device
    // must never scope (or 404-pin) the next staff account. Legacy
    // unscoped keys are ignored and purged on logout.
    const adminUid = (() => { try { const id = isObj(user) ? user.id : null; return typeof id === "string" || typeof id === "number" ? String(id).slice(0, 128) : ""; } catch { return ""; } })();
    const adminKey = useCallback((name) => (adminUid ? `hp_admin_${name}:${adminUid}` : null), [adminUid]);
    const [adminCountry, setAdminCountry] = useState("ALL");
    const pickCountry = (v) => { const c = safeAdminCountryScope(v); setAdminCountry(c); try { const st = safeStorage(); const k = adminKey("country"); if (st && k) st.setItem(k, c); } catch {} };
    // Command palette (Ctrl/Cmd+K), favorites, recents, nav filter:
    // 32 tabs are only usable if any section is 2 keystrokes away.
    const [paletteOpen, setPaletteOpen] = useState(false);
    const paletteTrapRef = useFocusTrap(() => setPaletteOpen(false), paletteOpen === true);
    const [paletteQ, setPaletteQ] = useState("");
    const [navQ, setNavQ] = useState("");
    const [favorites, setFavorites] = useState([]);
    const [recents, setRecents] = useState([]);
    const adminLoadedForRef = useRef("");
    useEffect(() => {
        if (!adminUid || adminLoadedForRef.current === adminUid) return;
        adminLoadedForRef.current = adminUid;
        try {
            const st = safeStorage();
            setAdminCountry(safeAdminCountryScope(st ? st.getItem(adminKey("country")) : "ALL"));
            setFavorites(readKeyList(st, adminKey("favorites")));
            setRecents(readKeyList(st, adminKey("recents"), 6));
        } catch { /* scoped prefs are best-effort */ }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [adminUid]);
    const paletteInputRef = useRef(null);
    const role = consoleRole(user);
    const openTab = useCallback((key) => {
        const safeKey = safeTabKey(key);
        if (!safeKey || !isTabAllowedForRole(role, safeKey)) return;
        setTab(safeKey); setNavOpen(false); setPaletteOpen(false); setPaletteQ("");
        setRecents((prev) => { const next = pushRecent(prev, safeKey); writeKeyList(safeStorage(), adminKey("recents"), next); return next; });
        try {
            const url = new URL(window.location.href);
            url.searchParams.set("tab", safeKey);
            window.history.replaceState(null, "", url);
        } catch { /* deep-link sync is best-effort */ }
    }, [role, adminKey]);
    const toggleFav = (key) => { if (!safeTabKey(key)) return; setFavorites((prev) => { const next = toggleFavorite(prev, key); writeKeyList(safeStorage(), adminKey("favorites"), next); return next; }); };
    useEffect(() => {
        const onKey = (e) => {
            try {
                const k = e && typeof e.key === "string" ? e.key : "";
                if ((e.ctrlKey === true || e.metaKey === true) && k.toLowerCase() === "k") { if (typeof e.preventDefault === "function") e.preventDefault(); setPaletteOpen((v) => v !== true); }
                if (k === "Escape") setPaletteOpen(false);
            } catch (_) {}
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);
    useEffect(() => { if (paletteOpen === true) { try { paletteInputRef.current?.focus?.(); } catch (_) {} } }, [paletteOpen]);

    useEffect(() => {
        if (loading || canAccessAdmin(user)) return;
        // Staff who still owe MFA enrollment go to MFA setup with a
        // destination, never a silent bounce home (audit 12c H2).
        nav(mfaEnrollmentRequired(user) ? "/settings?security=mfa" : "/");
    }, [user, loading, nav]);

    const safeTab = resolveAdminTab(role, safeTabKey(tab)) || "overview";
    const ownCountry = safeUserCountry(user);
    // No ALL scope exists server-side (one country DB per staff
    // request); a legacy stored "ALL" resolves to the admin's own
    // country instead of claiming a global view that never happens.
    const storedCountry = safeAdminCountryScope(adminCountry);
    const safeAdminCountry = role === "moderator"
        ? (ownCountry || "SA")
        : (storedCountry !== "ALL" ? storedCountry : (ownCountry || "SA"));
    const safeFavorites = sanitizeKeyList(favorites).filter((k) => isTabAllowedForRole(role, k));
    const safeRecents = sanitizeKeyList(recents, 6).filter((k) => isTabAllowedForRole(role, k));
    const safePaletteQ = safeStr(paletteQ, 60);
    const safeNavQ = safeStr(navQ, 60);
    const safeNavOpen = navOpen === true;
    const safePaletteOpen = paletteOpen === true;
    const safeUserName = safeUserLabel(user);
    if (loading || !user) return <div className="p-10 text-center font-arabic">{tr("جاري التحميل...")}</div>;
    if (!canAccessAdmin(user)) return null;

    const allTabs = [
        { key: "overview", label: tr("نظرة عامة"), icon: BarChart3 },
        { key: "stats", label: tr("الإحصائيات"), icon: BarChart3 },
        { key: "analytics", label: tr("تحليلات CRM"), icon: BarChart3 },
        { key: "visitors", label: tr("الزوار المباشرون"), icon: Monitor },
        { key: "moderation", label: tr("مراجعة الإعلانات"), icon: Shield },
        { key: "appeals", label: tr("استئنافات الرفض"), icon: Shield },
        { key: "licences", label: tr("مراجعة توثيق التراخيص"), icon: Shield },
        { key: "kyc", label: tr("مراجعة توثيق الهوية"), icon: Shield },
        { key: "seriousness", label: tr("اعتراضات الجدية"), icon: Shield },
        { key: "questions", label: tr("مراجعة الأسئلة والأجوبة"), icon: HelpCircle },
        { key: "banned_words", label: tr("الكلمات المحظورة"), icon: Flag },
        { key: "listings", label: tr("جميع الإعلانات"), icon: FileText },
        { key: "lifecycle", label: tr("عمر وتنظيف الإعلانات"), icon: Trash2 },
        { key: "data_integrity", label: tr("سلامة البيانات"), icon: Shield },
        { key: "users", label: tr("المستخدمون"), icon: Users },
        { key: "team", label: tr("الفريق والصلاحيات"), icon: Shield },
        { key: "controls", label: tr("تحكمات الموقع"), icon: Shield },
        { key: "reports", label: tr("البلاغات"), icon: Flag },
        { key: "insights", label: tr("تقارير السوق"), icon: BarChart3 },
        { key: "reports_center", label: tr("مركز التقارير"), icon: BarChart3 },
        { key: "seo", label: tr("SEO"), icon: SearchIcon },
        { key: "monitoring", label: tr("المراقبة والتنبيهات"), icon: Monitor },
        { key: "notifications", label: tr("الإشعارات"), icon: Bell },
        { key: "fraud", label: tr("كشف الاحتيال"), icon: Shield },
        { key: "geo", label: tr("المدن والأحياء"), icon: SearchIcon },
        { key: "logs", label: tr("سجلات الأدمن"), icon: Shield },
        { key: "theme", label: tr("الهوية البصرية"), icon: Palette },
        { key: "buy_requests", label: tr("طلبات الشراء"), icon: ShoppingBag },
        { key: "support", label: tr("تذاكر الدعم"), icon: LifeBuoy },
        { key: "ai", label: tr("مزودو الذكاء الاصطناعي"), icon: Sparkles },
        { key: "ops", label: tr("أعلام الميزات وتنظيف الوسائط"), icon: Flag },
        { key: "coins_referrals", label: tr("مراجعة الإحالات والعملات المكتسبة"), icon: Sparkles },
    ];

    const allowedKeys = new Set(tabKeysForRole(role));
    const tabs = allTabs.filter((t) => allowedKeys.has(t.key));
    const paletteResults = filterAdminTabs(tabs, safePaletteQ).slice(0, 12);
    const navMatches = new Set(filterAdminTabs(tabs, safeNavQ).map((t) => t.key));
    const groups = [
        { title: tr("الرئيسية"), keys: ["overview", "stats", "analytics", "visitors"] },
        { title: tr("الإدارة والمحتوى"), keys: ["moderation", "appeals", "licences", "kyc", "seriousness", "questions", "listings", "lifecycle", "data_integrity", "users", "team", "buy_requests", "support", "reports"] },
        { title: tr("النمو والتقارير"), keys: ["insights", "reports_center", "coins_referrals"] },
        { title: tr("النظام والتحكم"), keys: ["controls", "ops", "banned_words", "notifications", "fraud", "geo", "seo", "monitoring", "logs", "theme", "ai"] },
    ];
    const byKey = Object.fromEntries(tabs.map((t) => [t.key, t]));
    const ADMIN_COUNTRIES = [
        { code: "SA", label: tr("السعودية") },
        { code: "AE", label: tr("الإمارات") },
        { code: "KW", label: tr("الكويت") },
        { code: "QA", label: tr("قطر") },
        { code: "BH", label: tr("البحرين") },
        { code: "OM", label: tr("عُمان") },
        { code: "EG", label: tr("مصر") },
    ];
    // The selector renders only where the panel actually forwards the
    // scope to the API; elsewhere an honest note replaces it, and a
    // moderator (pinned server-side to their own country) never sees
    // a selector that could name another country.
    const showCountrySelect = role === "admin" && countrySelectorApplies(safeTab);
    const countrySelect = showCountrySelect ? (
        <select aria-label={tr("الدولة")} value={safeAdminCountry} onChange={(e) => pickCountry(e.target.value)} data-testid="admin-country-select" className="bg-[var(--brand-black)] text-[var(--on-media)] border border-[var(--border-strong)] rounded-xl px-2.5 py-1.5 text-xs font-arabic font-bold outline-none">
            {ADMIN_COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
        </select>
    ) : (
        <span data-testid="admin-country-scope-note" className="text-[12px] font-arabic-body opacity-70">
            {role === "moderator"
                ? `${tr("نطاق الإشراف")}: ${ownCountry || tr("دولتك")}`
                : countryScopeKind(safeTab) === "internal"
                    ? tr("فلتر الدولة داخل هذا القسم")
                    : `${tr("نطاق دولتك فقط")}: ${ownCountry || tr("دولتك")}`}
        </span>
    );

    const current = byKey[safeTab];

    return (
        <div className="min-h-screen bg-[var(--bg)]" data-testid="admin-shell">
            {/* Mobile top bar */}
            <div className="lg:hidden sticky top-0 z-40 flex items-center gap-3 px-4 py-3 bg-[var(--brand-black)] text-[var(--on-media)]">
                <button type="button" onClick={() => setNavOpen(true)} aria-label={tr("القائمة")} aria-expanded={safeNavOpen} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-[var(--media-overlay)]" data-testid="admin-menu-btn"><Menu className="w-5 h-5" /></button>
                <Shield className="w-5 h-5 text-[var(--lime)]" />
                <h1 className="font-arabic font-bold text-sm">{tr("لوحة التحكم")}</h1>
                <span className="text-[var(--on-media)] text-xs font-arabic-body truncate">{current?.label}</span>
                <span className="ms-auto">{countrySelect}</span>
            </div>

            {/* Backdrop (mobile) */}
            {safeNavOpen && <div role="presentation" className="fixed inset-0 bg-[var(--media-overlay)] z-40 lg:hidden" onClick={() => setNavOpen(false)} />}

            {/* Sidebar — the admin console has its own identity: always-dark
                brand black with a lime accent, independent of the site theme. */}
            <aside className={`fixed inset-y-0 start-0 z-50 w-72 bg-[var(--brand-black)] text-[var(--on-media)] flex-col flex ${safeNavOpen ? "" : "max-lg:hidden"}`} data-testid="admin-sidebar">
                <div className="flex items-center gap-2.5 px-5 py-5 border-b border-[var(--border-strong)]">
                    <span className="w-9 h-9 rounded-xl bg-[var(--lime)]/15 flex items-center justify-center"><Shield className="w-5 h-5 text-[var(--lime)]" /></span>
                    <div className="min-w-0">
                        <div className="font-arabic font-black leading-tight">{tr("لوحة التحكم")}</div>
                        <div className="text-[12px] text-[var(--on-media)] font-arabic-body truncate">{role === "moderator" ? tr("إشراف على المحتوى والبلاغات في دولتك") : tr("إدارة كاملة لمنصة شاري")}</div>
                    </div>
                    <button type="button" onClick={() => setNavOpen(false)} aria-label={tr("إغلاق")} className="lg:hidden ms-auto flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-[var(--media-overlay)]"><X className="w-4 h-4" /></button>
                </div>
                <div className="px-3 pt-3">
                    <button type="button" data-testid="admin-palette-open" onClick={() => setPaletteOpen(true)} className="w-full flex items-center gap-2 px-3 min-h-[48px] rounded-xl bg-[var(--media-overlay)] hover:bg-[var(--media-overlay)] text-[var(--on-media)] text-[14px] font-arabic font-bold">
                        <Command className="w-4 h-4" />{tr("بحث سريع في الأقسام")}
                        <span className="ms-auto text-[12px] font-latin bg-[var(--media-overlay)] rounded px-1.5 py-0.5">Ctrl+K</span>
                    </button>
                    <input aria-label={tr("تصفية القائمة")} data-testid="admin-nav-filter" value={safeNavQ} onChange={(e) => setNavQ(safeStr(e?.target?.value, 60))} placeholder={tr("تصفية القائمة...")} className="mt-2 w-full bg-[var(--media-overlay)] border border-[var(--border-strong)] rounded-xl px-3 min-h-[48px] text-sm font-arabic-body text-[var(--on-media)] placeholder:text-[var(--on-media)] outline-none" />
                </div>
                <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
                    {!safeNavQ && safeFavorites.length > 0 && (
                        <div>
                            <div className="px-2 mb-1.5 text-[12px] font-arabic font-bold tracking-wide text-[var(--on-media)] uppercase flex items-center gap-1"><Star className="w-3.5 h-3.5" />{tr("المفضلة")}</div>
                            <div className="space-y-0.5">{safeFavorites.map((k) => byKey[k]).filter(Boolean).map((tb) => (
                                <button type="button" key={`fav-${tb.key}`} data-testid={`admin-fav-${tb.key}`} onClick={() => openTab(tb.key)} className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl font-arabic font-bold text-[14px] ${safeTab === tb.key ? "bg-[var(--lime)] text-[var(--brand-black)]" : "text-[var(--on-media)] hover:bg-[var(--media-overlay)] hover:text-[var(--on-media)]"}`}><tb.icon className="w-4 h-4 shrink-0" /><span className="truncate">{tb.label}</span></button>
                            ))}</div>
                        </div>
                    )}
                    {!safeNavQ && safeRecents.filter((k) => k !== safeTab).length > 0 && (
                        <div>
                            <div className="px-2 mb-1.5 text-[12px] font-arabic font-bold tracking-wide text-[var(--on-media)] uppercase flex items-center gap-1"><Clock className="w-3.5 h-3.5" />{tr("الأخيرة")}</div>
                            <div className="flex flex-wrap gap-1.5 px-1">{safeRecents.filter((k) => k !== safeTab).slice(0, 5).map((k) => byKey[k]).filter(Boolean).map((tb) => (
                                <button type="button" key={`recent-${tb.key}`} data-testid={`admin-recent-${tb.key}`} onClick={() => openTab(tb.key)} className="px-2.5 min-h-[44px] rounded-full bg-[var(--media-overlay)] hover:bg-[var(--media-overlay)] text-[var(--on-media)] text-xs font-arabic font-bold">{tb.label}</button>
                            ))}</div>
                        </div>
                    )}
                    {groups.filter((g) => g.keys.some((k) => byKey[k] && navMatches.has(k))).map((g) => (
                        <div key={g.title}>
                            <div className="px-2 mb-1.5 text-[12px] font-arabic font-bold tracking-wide text-[var(--on-media)] uppercase">{g.title}</div>
                            <div className="space-y-0.5">
                                {g.keys.map((k) => byKey[k]).filter((tb) => tb && navMatches.has(tb.key)).map((tb) => (
                                    <div key={tb.key} className="flex items-center gap-1">
                                        <button type="button" data-testid={`admin-tab-${tb.key}`} onClick={() => openTab(tb.key)} className={`flex-1 flex items-center gap-2.5 px-3 py-2 rounded-xl font-arabic font-bold text-[14px] transition ${safeTab === tb.key ? "bg-[var(--lime)] text-[var(--brand-black)]" : "text-[var(--on-media)] hover:bg-[var(--media-overlay)] hover:text-[var(--on-media)]"}`}>
                                            <tb.icon className="w-4 h-4 shrink-0" /> <span className="truncate">{tb.label}</span>
                                        </button>
                                        <button type="button" aria-label={tr("المفضلة")} aria-pressed={safeFavorites.includes(tb.key)} data-testid={`admin-star-${tb.key}`} onClick={() => toggleFav(tb.key)} className={`flex min-h-11 min-w-11 items-center justify-center rounded-lg ${safeFavorites.includes(tb.key) ? "text-[var(--lime)]" : "text-[var(--on-media)] hover:text-[var(--on-media)]"}`}><Star className="w-4 h-4" fill={safeFavorites.includes(tb.key) ? "currentColor" : "none"} /></button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ))}
                </nav>
                <div className="px-4 py-4 border-t border-[var(--border-strong)]">
                    <div className="text-xs font-arabic-body text-[var(--on-media)] truncate mb-2">{safeUserName}</div>
                    <Link to="/" className="flex items-center gap-1.5 text-[14px] font-arabic font-bold text-[var(--lime)] hover:underline"><ArrowUpRight className="w-4 h-4" />{tr("العودة للموقع")}</Link>
                </div>
            </aside>

            {/* Content */}
            <div className="lg:ps-72">
                <div className="hidden lg:flex items-center gap-3 px-8 py-5">
                    <LayoutDashboard className="w-5 h-5 text-[var(--accent-text)]" />
                    <p className="font-arabic font-black text-xl text-[var(--text)]">{current?.label}</p>
                    {showCountrySelect && <span className="text-xs font-arabic-body text-[var(--text-muted)]">{`${tr("النطاق")}: ${safeAdminCountry}`}</span>}
                    <button type="button" data-testid="admin-palette-open-desktop" onClick={() => setPaletteOpen(true)} className="ms-auto flex items-center gap-2 px-3 min-h-[48px] rounded-xl bg-[var(--surface)] border border-[var(--border)] text-sm font-arabic font-bold text-[var(--text-muted)]"><SearchIcon className="w-4 h-4" />{tr("بحث سريع")}<span className="text-[12px] font-latin bg-[var(--surface-elevated)] rounded px-1.5 py-0.5">Ctrl+K</span></button>
                    <span>{countrySelect}</span>
                </div>
                <div className="px-3 sm:px-6 lg:px-8 pb-6 max-w-[1400px] mx-auto w-full">
                <Suspense fallback={<div className="py-16 text-center text-sm font-arabic-body text-[var(--text-muted)]" aria-busy="true">…</div>}>
                {safeTab === "overview" && <OverviewPanel country={safeAdminCountry} onOpenReports={() => openTab("reports")} />}
                {safeTab === "stats" && <StatsPanel />}
                {safeTab === "analytics" && <AnalyticsPanel country={safeAdminCountry} />}
                {safeTab === "visitors" && <VisitorsPanel />}
                {safeTab === "moderation" && <ModerationPanel country={safeAdminCountry} />}
                {safeTab === "appeals" && <AppealsPanel country={safeAdminCountry} />}
                {safeTab === "licences" && <LicenceReviewPanel country={safeAdminCountry} />}
                {safeTab === "kyc" && <KycReviewPanel country={safeAdminCountry} />}
                {safeTab === "seriousness" && <SeriousnessAppealsPanel country={safeAdminCountry} />}
                {safeTab === "questions" && <AdminQuestionsPanel country={safeAdminCountry} />}
                {safeTab === "banned_words" && <BannedWordsPanel />}
                {safeTab === "listings" && <ListingsPanel country={safeAdminCountry} />}
                {safeTab === "lifecycle" && <ListingLifecyclePanel country={safeAdminCountry} />}
                {safeTab === "data_integrity" && <DataIntegrityPanel />}
                {safeTab === "users" && <UsersPanel country={safeAdminCountry} />}
                {safeTab === "team" && <TeamPanel country={safeAdminCountry} />}
                {safeTab === "controls" && <ControlsPanel />}
                {safeTab === "reports" && <ReportsPanel country={safeAdminCountry} />}
                {safeTab === "insights" && <InsightsPanel country={safeAdminCountry} />}
                {safeTab === "reports_center" && <ReportsCenterPanel country={safeAdminCountry} />}
                {safeTab === "seo" && <SEOPanel />}
                {safeTab === "monitoring" && <MonitoringPanel />}
                {safeTab === "notifications" && <AdminNotificationsPanel />}
                {safeTab === "fraud" && <FraudPanel country={safeAdminCountry} />}
                {safeTab === "geo" && <LocationsPanel country={safeAdminCountry} />}
                {safeTab === "logs" && <LogsPanel />}
                {safeTab === "theme" && <ThemePanel />}
                {safeTab === "buy_requests" && <AdminBuyRequestsPanel />}
                {safeTab === "support" && <AdminSupportPanel />}
                {safeTab === "ai" && <AIProvidersPanel />}
                {safeTab === "ops" && <><FeatureFlagsPanel /><MediaCleanupPanel /><AdminToolsPanel /></>}
                {safeTab === "coins_referrals" && <CoinsReferralsPanel />}
                </Suspense>
                </div>
            </div>
            {safePaletteOpen && (
                <div role="presentation" className="fixed inset-0 z-[300] bg-[var(--media-overlay)] flex items-start justify-center px-3 pt-[10vh]" data-testid="admin-command-palette" onClick={(e) => { if (e.target === e.currentTarget) setPaletteOpen(false); }}>
                    <div ref={paletteTrapRef} role="dialog" aria-modal="true" aria-label={tr("بحث سريع في الأقسام")} className="w-full max-w-lg bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden shadow-2xl">
                        <input ref={paletteInputRef} data-testid="admin-palette-input" value={safePaletteQ} onChange={(e) => setPaletteQ(safeStr(e?.target?.value, 60))}
                            onKeyDown={(e) => { try { if (e?.key === "Enter" && paletteResults[0]) openTab(paletteResults[0].key); } catch (_) {} }}
                            placeholder={tr("اكتب اسم القسم... (مثال: مستخدمون، بلاغات، تقارير)")} aria-label={tr("بحث سريع في الأقسام")}
                            className="w-full px-4 min-h-[56px] bg-transparent border-b border-[var(--border)] text-base font-arabic-body text-[var(--text)] outline-none" />
                        <div className="max-h-[50vh] overflow-y-auto p-2">
                            {paletteResults.map((tb) => (
                                <button key={tb.key} type="button" data-testid={`admin-palette-${tb.key}`} onClick={() => openTab(tb.key)} className="w-full flex items-center gap-3 px-3 min-h-[48px] rounded-xl hover:bg-[var(--surface-elevated)] text-start">
                                    <tb.icon className="w-4 h-4 text-[var(--primary-text)] shrink-0" />
                                    <span className="font-arabic font-bold text-sm text-[var(--text)]">{tb.label}</span>
                                    {safeFavorites.includes(tb.key) && <Star className="w-4 h-4 text-[var(--accent-text)] ms-auto" fill="currentColor" />}
                                </button>
                            ))}
                            {paletteResults.length === 0 && <div className="p-6 text-center text-sm font-arabic-body text-[var(--text-muted)]">{tr("لا توجد نتائج")}</div>}
                        </div>
                        <div className="px-4 py-2 border-t border-[var(--border)] text-[12px] font-arabic-body text-[var(--text-muted)]">{tr("Enter لفتح أول نتيجة · Esc للإغلاق · Ctrl+K للبحث السريع في أي وقت")}</div>
                    </div>
                </div>
            )}
        </div>
    );
}










// Data integrity tool — always previews first; mutations need confirmation and remain reversible.



