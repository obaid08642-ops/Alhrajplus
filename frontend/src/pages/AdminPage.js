import InsightsPanel from "@/components/admin/InsightsPanel";
import { useCallback, useEffect, useRef, useState } from "react";
import ControlsPanel from "@/components/admin/ControlsPanel";
import { useNavigate, Link, useLocation } from "react-router-dom";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { Shield, Users, FileText, Flag, Palette, Image as ImageIcon, BarChart3, Trash2, Check, X, Plus, Edit2, Bell, Sparkles, DollarSign, Search as SearchIcon, Monitor, Gift, RefreshCw, Download, ShoppingBag, LifeBuoy, Menu, LayoutDashboard, ArrowUpRight, HelpCircle, Star, Clock, Command } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import { canAccessAdmin } from "@/lib/accessControl";
import AnalyticsPanel from "@/components/admin/AnalyticsPanel";
import ModerationPanel from "@/components/admin/ModerationPanel";
import ListingsPanel from "@/components/admin/ListingsPanel";
import UsersPanel from "@/components/admin/UsersPanel";
import AdminNotificationsPanel from "@/components/admin/AdminNotificationsPanel";
import FraudPanel from "@/components/admin/FraudPanel";
import OverviewPanel from "@/components/admin/OverviewPanel";
import TeamPanel from "@/components/admin/TeamPanel";
import ReportsCenterPanel from "@/components/admin/ReportsCenterPanel";
import AdsPanel from "@/components/admin/AdsPanel";
import LocationsPanel from "@/components/admin/LocationsPanel";
import AIProvidersPanel from "@/components/admin/AIProvidersPanel";
import AdminBuyRequestsPanel from "@/components/admin/AdminBuyRequestsPanel";
import AdminSupportPanel from "@/components/admin/AdminSupportPanel";
import AdminQuestionsPanel from "@/components/admin/AdminQuestionsPanel";
import VisitorsPanel from "@/components/admin/VisitorsPanel";
import ReferralsPanel from "@/components/admin/ReferralsPanel";
import LogsPanel from "@/components/admin/LogsPanel";
import ThemePanel from "@/components/admin/ThemePanel";
import EconomyPanel from "@/components/admin/EconomyPanel";
import FinancePanel from "@/components/admin/FinancePanel";
import MonitoringPanel from "@/components/admin/MonitoringPanel";
import SEOPanel from "@/components/admin/SEOPanel";
import StatsPanel from "@/components/admin/StatsPanel";
import ListingLifecyclePanel from "@/components/admin/ListingLifecyclePanel";
import DataIntegrityPanel from "@/components/admin/DataIntegrityPanel";
import ReportsPanel from "@/components/admin/ReportsPanel";
import AppealsPanel from "@/components/admin/AppealsPanel";
import LicenceReviewPanel from "@/components/admin/LicenceReviewPanel";
import KycReviewPanel from "@/components/admin/KycReviewPanel";
import SeriousnessAppealsPanel from "@/components/admin/SeriousnessAppealsPanel";
import BannedWordsPanel from "@/components/admin/BannedWordsPanel";
import { AdminToolsPanel, FeatureFlagsPanel, MediaCleanupPanel } from "@/components/admin/OpsPanels";
import { filterAdminTabs, toggleFavorite, pushRecent, readKeyList, writeKeyList, safeCountryScope } from "@/lib/adminCrm";

const ECONOMY_DEFAULTS = { welcome_coins: 30, referral_coins: 20, share_open_coins: 1, referral_enabled: true, share_rewards_enabled: true, boost_products: [] };

export default function AdminPage() {
    const { user, loading } = useAuth();
    const nav = useNavigate();
    const location = useLocation();
    const [tab, setTab] = useState(() => {
        // Batch 3: appeal notifications deep-link to /admin/appeals.
        const q = new URLSearchParams(location.search).get("tab");
        if (location.pathname.endsWith("/admin/appeals") || q === "appeals") return "appeals";
        return q || "overview";
    });
    const [navOpen, setNavOpen] = useState(false);
    const [adminCountry, setAdminCountry] = useState(() => { try { return safeCountryScope(localStorage.getItem("hp_admin_country")); } catch { return "ALL"; } });
    const pickCountry = (v) => { const c = safeCountryScope(v); setAdminCountry(c); try { localStorage.setItem("hp_admin_country", c); } catch {} };
    // Command palette (Ctrl/Cmd+K), favorites, recents, nav filter:
    // 35 tabs are only usable if any section is 2 keystrokes away.
    const [paletteOpen, setPaletteOpen] = useState(false);
    const [paletteQ, setPaletteQ] = useState("");
    const [navQ, setNavQ] = useState("");
    const [favorites, setFavorites] = useState(() => readKeyList(typeof localStorage !== "undefined" ? localStorage : null, "hp_admin_favorites"));
    const [recents, setRecents] = useState(() => readKeyList(typeof localStorage !== "undefined" ? localStorage : null, "hp_admin_recents", 6));
    const paletteInputRef = useRef(null);
    const openTab = useCallback((key) => {
        setTab(key); setNavOpen(false); setPaletteOpen(false); setPaletteQ("");
        setRecents((prev) => { const next = pushRecent(prev, key); writeKeyList(typeof localStorage !== "undefined" ? localStorage : null, "hp_admin_recents", next); return next; });
        try {
            const url = new URL(window.location.href);
            url.searchParams.set("tab", key);
            window.history.replaceState(null, "", url);
        } catch { /* deep-link sync is best-effort */ }
    }, []);
    const toggleFav = (key) => setFavorites((prev) => { const next = toggleFavorite(prev, key); writeKeyList(typeof localStorage !== "undefined" ? localStorage : null, "hp_admin_favorites", next); return next; });
    useEffect(() => {
        const onKey = (e) => {
            if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === "k") { e.preventDefault(); setPaletteOpen((v) => !v); }
            if (e.key === "Escape") setPaletteOpen(false);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);
    useEffect(() => { if (paletteOpen) paletteInputRef.current?.focus(); }, [paletteOpen]);

    useEffect(() => {
        if (!loading && !canAccessAdmin(user)) nav("/");
    }, [user, loading, nav]);

    if (loading || !user) return <div className="p-10 text-center font-arabic">{tr("جاري التحميل...")}</div>;
    if (!canAccessAdmin(user)) return null;

    const tabs = [
        { key: "overview", label: tr("نظرة عامة"), icon: BarChart3 },
        { key: "stats", label: tr("الإحصائيات"), icon: BarChart3 },
        { key: "analytics", label: tr("تحليلات CRM"), icon: BarChart3 },
        { key: "visitors", label: tr("الزوار المباشرون"), icon: Monitor },
        { key: "referrals", label: tr("الإحالات والنمو"), icon: Gift },
        { key: "economy", label: tr("الاقتصاد والترويج"), icon: DollarSign },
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
        { key: "finance", label: tr("المالية"), icon: DollarSign },
        { key: "seo", label: tr("SEO"), icon: SearchIcon },
        { key: "monitoring", label: tr("المراقبة والتنبيهات"), icon: Monitor },
        { key: "notifications", label: tr("الإشعارات"), icon: Bell },
        { key: "fraud", label: tr("كشف الاحتيال"), icon: Shield },
        { key: "ads", label: tr("الإعلانات"), icon: ImageIcon },
        { key: "geo", label: tr("المدن والأحياء"), icon: SearchIcon },
        { key: "logs", label: tr("سجلات الأدمن"), icon: Shield },
        { key: "theme", label: tr("الهوية البصرية"), icon: Palette },
        { key: "buy_requests", label: tr("طلبات الشراء"), icon: ShoppingBag },
        { key: "support", label: tr("تذاكر الدعم"), icon: LifeBuoy },
        { key: "ai", label: tr("مزودو الذكاء الاصطناعي"), icon: Sparkles },
        { key: "ops", label: tr("أعلام الميزات وتنظيف الوسائط"), icon: Flag },
    ];

    const paletteResults = filterAdminTabs(tabs, paletteQ).slice(0, 12);
    const navMatches = new Set(filterAdminTabs(tabs, navQ).map((t) => t.key));
    const groups = [
        { title: tr("الرئيسية"), keys: ["overview", "stats", "analytics", "visitors"] },
        { title: tr("الإدارة والمحتوى"), keys: ["moderation", "appeals", "licences", "kyc", "seriousness", "questions", "listings", "lifecycle", "data_integrity", "users", "team", "buy_requests", "support", "reports"] },
        { title: tr("النمو والتقارير"), keys: ["referrals", "economy", "finance", "insights", "reports_center"] },
        { title: tr("النظام والتحكم"), keys: ["controls", "ops", "banned_words", "notifications", "fraud", "ads", "geo", "seo", "monitoring", "logs", "theme", "ai"] },
    ];
    const byKey = Object.fromEntries(tabs.map((t) => [t.key, t]));
    const ADMIN_COUNTRIES = [
        { code: "ALL", label: tr("كل الدول") },
        { code: "SA", label: tr("السعودية") },
        { code: "AE", label: tr("الإمارات") },
        { code: "KW", label: tr("الكويت") },
        { code: "QA", label: tr("قطر") },
        { code: "BH", label: tr("البحرين") },
        { code: "OM", label: tr("عُمان") },
        { code: "EG", label: tr("مصر") },
    ];
    const countrySelect = (
        <select aria-label={tr("الدولة")} value={adminCountry} onChange={(e) => pickCountry(e.target.value)} data-testid="admin-country-select" className="bg-[var(--brand-navy)] text-white border border-white/20 rounded-xl px-2.5 py-1.5 text-xs font-arabic font-bold outline-none">
            {ADMIN_COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
        </select>
    );

    const current = byKey[tab];

    return (
        <div className="min-h-screen bg-[var(--bg)]" data-testid="admin-shell">
            {/* Mobile top bar */}
            <div className="lg:hidden sticky top-0 z-40 flex items-center gap-3 px-4 py-3 bg-[var(--brand-navy)] text-white">
                <button onClick={() => setNavOpen(true)} aria-label={tr("القائمة")} aria-expanded={navOpen} className="p-2.5 rounded-lg hover:bg-white/10" data-testid="admin-menu-btn"><Menu className="w-5 h-5" /></button>
                <Shield className="w-5 h-5 text-[var(--brand-gold)]" />
                <span className="font-arabic font-black text-sm">{tr("لوحة التحكم")}</span>
                <span className="text-white/50 text-xs font-arabic-body truncate">{current?.label}</span>
                <span className="ms-auto">{countrySelect}</span>
            </div>

            {/* Backdrop (mobile) */}
            {navOpen && <div className="fixed inset-0 bg-black/50 z-40 lg:hidden" onClick={() => setNavOpen(false)} />}

            {/* Sidebar — the admin console has its own identity: always-dark
                navy with a gold accent, independent of the site theme. */}
            <aside className={`fixed inset-y-0 start-0 z-50 w-72 bg-[var(--brand-navy)] text-white flex-col flex ${navOpen ? "" : "max-lg:hidden"}`} data-testid="admin-sidebar">
                <div className="flex items-center gap-2.5 px-5 py-5 border-b border-white/10">
                    <span className="w-9 h-9 rounded-xl bg-[var(--brand-gold)]/15 flex items-center justify-center"><Shield className="w-5 h-5 text-[var(--brand-gold)]" /></span>
                    <div className="min-w-0">
                        <div className="font-arabic font-black leading-tight">{tr("لوحة التحكم")}</div>
                        <div className="text-[11px] text-white/50 font-arabic-body truncate">{tr("إدارة كاملة لمنصة الحراج بلس")}</div>
                    </div>
                    <button onClick={() => setNavOpen(false)} aria-label={tr("إغلاق")} className="lg:hidden ms-auto p-2.5 rounded-lg hover:bg-white/10"><X className="w-4 h-4" /></button>
                </div>
                <div className="px-3 pt-3">
                    <button type="button" data-testid="admin-palette-open" onClick={() => setPaletteOpen(true)} className="w-full flex items-center gap-2 px-3 min-h-[48px] rounded-xl bg-white/10 hover:bg-white/15 text-white/80 text-[13px] font-arabic font-bold">
                        <Command className="w-4 h-4" />{tr("بحث سريع في الأقسام")}
                        <span className="ms-auto text-[10px] font-latin bg-white/10 rounded px-1.5 py-0.5">Ctrl+K</span>
                    </button>
                    <input aria-label={tr("تصفية القائمة")} data-testid="admin-nav-filter" value={navQ} onChange={(e) => setNavQ(e.target.value.slice(0, 60))} placeholder={tr("تصفية القائمة...")} className="mt-2 w-full bg-white/10 border border-white/10 rounded-xl px-3 min-h-[48px] text-sm font-arabic-body text-white placeholder:text-white/40 outline-none" />
                </div>
                <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
                    {!navQ && favorites.length > 0 && (
                        <div>
                            <div className="px-2 mb-1.5 text-[10px] font-arabic font-bold tracking-wide text-white/40 uppercase flex items-center gap-1"><Star className="w-3 h-3" />{tr("المفضلة")}</div>
                            <div className="space-y-0.5">{favorites.map((k) => byKey[k]).filter(Boolean).map((tb) => (
                                <button key={`fav-${tb.key}`} data-testid={`admin-fav-${tb.key}`} onClick={() => openTab(tb.key)} className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl font-arabic font-bold text-[13px] ${tab === tb.key ? "bg-[var(--brand-gold)] text-[var(--brand-navy)]" : "text-white/75 hover:bg-white/10 hover:text-white"}`}><tb.icon className="w-4 h-4 shrink-0" /><span className="truncate">{tb.label}</span></button>
                            ))}</div>
                        </div>
                    )}
                    {!navQ && recents.filter((k) => k !== tab).length > 0 && (
                        <div>
                            <div className="px-2 mb-1.5 text-[10px] font-arabic font-bold tracking-wide text-white/40 uppercase flex items-center gap-1"><Clock className="w-3 h-3" />{tr("الأخيرة")}</div>
                            <div className="flex flex-wrap gap-1.5 px-1">{recents.filter((k) => k !== tab).slice(0, 5).map((k) => byKey[k]).filter(Boolean).map((tb) => (
                                <button key={`recent-${tb.key}`} data-testid={`admin-recent-${tb.key}`} onClick={() => openTab(tb.key)} className="px-2.5 min-h-[36px] rounded-full bg-white/10 hover:bg-white/20 text-white/80 text-xs font-arabic font-bold">{tb.label}</button>
                            ))}</div>
                        </div>
                    )}
                    {groups.map((g) => (
                        <div key={g.title}>
                            <div className="px-2 mb-1.5 text-[10px] font-arabic font-bold tracking-wide text-white/40 uppercase">{g.title}</div>
                            <div className="space-y-0.5">
                                {g.keys.map((k) => byKey[k]).filter((tb) => tb && navMatches.has(tb.key)).map((tb) => (
                                    <div key={tb.key} className="flex items-center gap-1">
                                        <button data-testid={`admin-tab-${tb.key}`} onClick={() => openTab(tb.key)} className={`flex-1 flex items-center gap-2.5 px-3 py-2 rounded-xl font-arabic font-bold text-[13px] transition ${tab === tb.key ? "bg-[var(--brand-gold)] text-[var(--brand-navy)]" : "text-white/75 hover:bg-white/10 hover:text-white"}`}>
                                            <tb.icon className="w-4 h-4 shrink-0" /> <span className="truncate">{tb.label}</span>
                                        </button>
                                        <button type="button" aria-label={tr("المفضلة")} aria-pressed={favorites.includes(tb.key)} data-testid={`admin-star-${tb.key}`} onClick={() => toggleFav(tb.key)} className={`p-2 rounded-lg ${favorites.includes(tb.key) ? "text-[var(--brand-gold)]" : "text-white/30 hover:text-white/70"}`}><Star className="w-4 h-4" fill={favorites.includes(tb.key) ? "currentColor" : "none"} /></button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ))}
                </nav>
                <div className="px-4 py-4 border-t border-white/10">
                    <div className="text-xs font-arabic-body text-white/60 truncate mb-2">{user?.name || user?.email || ""}</div>
                    <Link to="/" className="flex items-center gap-1.5 text-[13px] font-arabic font-bold text-[var(--brand-gold)] hover:underline"><ArrowUpRight className="w-4 h-4" />{tr("العودة للموقع")}</Link>
                </div>
            </aside>

            {/* Content */}
            <main className="lg:ps-72">
                <div className="hidden lg:flex items-center gap-3 px-8 py-5">
                    <LayoutDashboard className="w-5 h-5 text-[var(--accent)]" />
                    <h1 className="font-arabic font-black text-xl text-[var(--text)]">{current?.label}</h1>
                    <span className="text-xs font-arabic-body text-[var(--text-muted)]">{adminCountry === "ALL" ? tr("النطاق: كل الدول") : `${tr("النطاق")}: ${adminCountry}`}</span>
                    <button type="button" data-testid="admin-palette-open-desktop" onClick={() => setPaletteOpen(true)} className="ms-auto flex items-center gap-2 px-3 min-h-[48px] rounded-xl bg-[var(--surface)] border border-[var(--border)] text-sm font-arabic font-bold text-[var(--text-muted)]"><SearchIcon className="w-4 h-4" />{tr("بحث سريع")}<span className="text-[10px] font-latin bg-[var(--surface-elevated)] rounded px-1.5 py-0.5">Ctrl+K</span></button>
                    <span>{countrySelect}</span>
                </div>
                <div className="px-3 sm:px-6 lg:px-8 pb-24 max-w-[1400px] mx-auto w-full">
                {tab === "overview" && <OverviewPanel country={adminCountry} onOpenReports={() => openTab("reports")} />}
                {tab === "stats" && <StatsPanel />}
                {tab === "analytics" && <AnalyticsPanel country={adminCountry} />}
                {tab === "visitors" && <VisitorsPanel />}
                {tab === "referrals" && <ReferralsPanel />}
                {tab === "economy" && <EconomyPanel />}
                {tab === "moderation" && <ModerationPanel />}
                {tab === "appeals" && <AppealsPanel country={adminCountry} />}
                {tab === "licences" && <LicenceReviewPanel country={adminCountry} />}
                {tab === "kyc" && <KycReviewPanel country={adminCountry} />}
                {tab === "seriousness" && <SeriousnessAppealsPanel country={adminCountry} />}
                {tab === "questions" && <AdminQuestionsPanel country={adminCountry} />}
                {tab === "banned_words" && <BannedWordsPanel />}
                {tab === "listings" && <ListingsPanel />}
                {tab === "lifecycle" && <ListingLifecyclePanel />}
                {tab === "data_integrity" && <DataIntegrityPanel />}
                {tab === "users" && <UsersPanel country={adminCountry} />}
                {tab === "team" && <TeamPanel />}
                {tab === "controls" && <ControlsPanel />}
                {tab === "reports" && <ReportsPanel country={adminCountry} />}
                {tab === "insights" && <InsightsPanel country={adminCountry} />}
                {tab === "reports_center" && <ReportsCenterPanel country={adminCountry} />}
                {tab === "finance" && <FinancePanel />}
                {tab === "seo" && <SEOPanel />}
                {tab === "monitoring" && <MonitoringPanel />}
                {tab === "notifications" && <AdminNotificationsPanel />}
                {tab === "fraud" && <FraudPanel country={adminCountry} />}
                {tab === "ads" && <AdsPanel />}
                {tab === "geo" && <LocationsPanel country={adminCountry} />}
                {tab === "logs" && <LogsPanel />}
                {tab === "theme" && <ThemePanel />}
                {tab === "buy_requests" && <AdminBuyRequestsPanel />}
                {tab === "support" && <AdminSupportPanel />}
                {tab === "ai" && <AIProvidersPanel />}
                {tab === "ops" && <><FeatureFlagsPanel /><MediaCleanupPanel /><AdminToolsPanel /></>}
                </div>
            </main>
            {paletteOpen && (
                <div className="fixed inset-0 z-[300] bg-black/60 flex items-start justify-center px-3 pt-[10vh]" data-testid="admin-command-palette" role="dialog" aria-modal="true" aria-label={tr("بحث سريع في الأقسام")} onClick={() => setPaletteOpen(false)}>
                    <div className="w-full max-w-lg bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
                        <input ref={paletteInputRef} data-testid="admin-palette-input" value={paletteQ} onChange={(e) => setPaletteQ(e.target.value.slice(0, 60))}
                            onKeyDown={(e) => { if (e.key === "Enter" && paletteResults[0]) openTab(paletteResults[0].key); }}
                            placeholder={tr("اكتب اسم القسم... (مثال: مستخدمون، بلاغات، تقارير)")} aria-label={tr("بحث سريع في الأقسام")}
                            className="w-full px-4 min-h-[56px] bg-transparent border-b border-[var(--border)] text-base font-arabic-body text-[var(--text)] outline-none" />
                        <div className="max-h-[50vh] overflow-y-auto p-2">
                            {paletteResults.map((tb) => (
                                <button key={tb.key} type="button" data-testid={`admin-palette-${tb.key}`} onClick={() => openTab(tb.key)} className="w-full flex items-center gap-3 px-3 min-h-[48px] rounded-xl hover:bg-[var(--surface-elevated)] text-start">
                                    <tb.icon className="w-4 h-4 text-[var(--primary)] shrink-0" />
                                    <span className="font-arabic font-bold text-sm text-[var(--text)]">{tb.label}</span>
                                    {favorites.includes(tb.key) && <Star className="w-3.5 h-3.5 text-[var(--brand-gold)] ms-auto" fill="currentColor" />}
                                </button>
                            ))}
                            {paletteResults.length === 0 && <div className="p-6 text-center text-sm font-arabic-body text-[var(--text-muted)]">{tr("لا توجد نتائج")}</div>}
                        </div>
                        <div className="px-4 py-2 border-t border-[var(--border)] text-[11px] font-arabic-body text-[var(--text-muted)]">{tr("Enter لفتح أول نتيجة · Esc للإغلاق · Ctrl+K للبحث السريع في أي وقت")}</div>
                    </div>
                </div>
            )}
        </div>
    );
}










// Data integrity tool — always previews first; mutations need confirmation and remain reversible.



