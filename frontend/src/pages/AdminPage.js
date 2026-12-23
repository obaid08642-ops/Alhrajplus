import InsightsPanel from "@/components/admin/InsightsPanel";
import { useCallback, useEffect, useState } from "react";
import ControlsPanel from "@/components/admin/ControlsPanel";
import { useNavigate, Link, useLocation } from "react-router-dom";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { Shield, Users, FileText, Flag, Palette, Image as ImageIcon, BarChart3, Trash2, Check, X, Plus, Edit2, Bell, Sparkles, DollarSign, Search as SearchIcon, Monitor, Gift, RefreshCw, Download, ShoppingBag, LifeBuoy, Menu, LayoutDashboard, ArrowUpRight, HelpCircle } from "lucide-react";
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
    const [adminCountry, setAdminCountry] = useState(() => { try { return localStorage.getItem("hp_admin_country") || "ALL"; } catch { return "ALL"; } });
    const pickCountry = (v) => { setAdminCountry(v); try { localStorage.setItem("hp_admin_country", v); } catch {} };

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
                <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
                    {groups.map((g) => (
                        <div key={g.title}>
                            <div className="px-2 mb-1.5 text-[10px] font-arabic font-bold tracking-wide text-white/40 uppercase">{g.title}</div>
                            <div className="space-y-0.5">
                                {g.keys.map((k) => byKey[k]).filter(Boolean).map((tb) => (
                                    <button key={tb.key} data-testid={`admin-tab-${tb.key}`} onClick={() => { setTab(tb.key); setNavOpen(false); }} className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl font-arabic font-bold text-[13px] transition ${tab === tb.key ? "bg-[var(--brand-gold)] text-[var(--brand-navy)]" : "text-white/75 hover:bg-white/10 hover:text-white"}`}>
                                        <tb.icon className="w-4 h-4 shrink-0" /> <span className="truncate">{tb.label}</span>
                                    </button>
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
                    <span className="ms-auto">{countrySelect}</span>
                </div>
                <div className="px-3 sm:px-6 lg:px-8 pb-24 max-w-[1400px] mx-auto w-full">
                {tab === "overview" && <OverviewPanel country={adminCountry} onOpenReports={() => setTab("reports")} />}
                {tab === "stats" && <StatsPanel />}
                {tab === "analytics" && <AnalyticsPanel />}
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
                {tab === "users" && <UsersPanel />}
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
        </div>
    );
}










// Data integrity tool — always previews first; mutations need confirmation and remain reversible.



