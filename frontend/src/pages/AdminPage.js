import InsightsPanel from "@/components/admin/InsightsPanel";
import { useCallback, useEffect, useState } from "react";
import ControlsPanel from "@/components/admin/ControlsPanel";
import { useNavigate, Link } from "react-router-dom";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { Shield, Users, FileText, Flag, Palette, Image as ImageIcon, BarChart3, Trash2, Check, X, Plus, Edit2, Bell, Sparkles, DollarSign, Search as SearchIcon, Monitor, Gift, RefreshCw, Download, ShoppingBag, LifeBuoy } from "lucide-react";
import { tr } from "@/contexts/I18nContext";
import { canAccessAdmin } from "@/lib/accessControl";
import AnalyticsPanel from "@/components/admin/AnalyticsPanel";
import ModerationPanel from "@/components/admin/ModerationPanel";
import ListingsPanel from "@/components/admin/ListingsPanel";
import UsersPanel from "@/components/admin/UsersPanel";
import AdminNotificationsPanel from "@/components/admin/AdminNotificationsPanel";
import OverviewPanel from "@/components/admin/OverviewPanel";
import TeamPanel from "@/components/admin/TeamPanel";
import ReportsCenterPanel from "@/components/admin/ReportsCenterPanel";
import AdsPanel from "@/components/admin/AdsPanel";
import GeoPanel from "@/components/admin/GeoPanel";
import AIProvidersPanel from "@/components/admin/AIProvidersPanel";
import AdminBuyRequestsPanel from "@/components/admin/AdminBuyRequestsPanel";
import AdminSupportPanel from "@/components/admin/AdminSupportPanel";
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
import BannedWordsPanel from "@/components/admin/BannedWordsPanel";

const ECONOMY_DEFAULTS = { welcome_coins: 10, referral_coins: 25, share_open_coins: 2, referral_enabled: true, share_rewards_enabled: true, boost_products: [] };

export default function AdminPage() {
    const { user, loading } = useAuth();
    const nav = useNavigate();
    const [tab, setTab] = useState("overview");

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
        { key: "ads", label: tr("الإعلانات"), icon: ImageIcon },
        { key: "geo", label: tr("المدن والأحياء"), icon: SearchIcon },
        { key: "logs", label: tr("سجلات الأدمن"), icon: Shield },
        { key: "theme", label: tr("الهوية البصرية"), icon: Palette },
        { key: "buy_requests", label: tr("طلبات الشراء"), icon: ShoppingBag },
        { key: "support", label: tr("تذاكر الدعم"), icon: LifeBuoy },
        { key: "ai", label: tr("مزودو الذكاء الاصطناعي"), icon: Sparkles },
    ];

    return (
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <h1 className="font-arabic font-black text-2xl sm:text-3xl text-[var(--text)] mb-1 flex items-center gap-2">
                <Shield className="w-6 h-6 text-[var(--accent)]" /> لوحة الإدارة
            </h1>
            <p className="text-sm text-[var(--text-muted)] font-arabic-body mb-5">{tr("إدارة كاملة لمنصة الحراج بلس")}</p>

            <div className="flex gap-2 overflow-x-auto no-scrollbar mb-5 pb-2">
                {tabs.map((tb) => (
                    <button key={tb.key} data-testid={`admin-tab-${tb.key}`} onClick={() => setTab(tb.key)} className={`shrink-0 flex items-center gap-1.5 px-4 py-2 rounded-full font-arabic font-bold text-sm border ${tab === tb.key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>
                        <tb.icon className="w-4 h-4" /> {tb.label}
                    </button>
                ))}
            </div>

            {tab === "overview" && <OverviewPanel />}
            {tab === "stats" && <StatsPanel />}
            {tab === "analytics" && <AnalyticsPanel />}
            {tab === "visitors" && <VisitorsPanel />}
            {tab === "referrals" && <ReferralsPanel />}
            {tab === "economy" && <EconomyPanel />}
            {tab === "moderation" && <ModerationPanel />}
            {tab === "banned_words" && <BannedWordsPanel />}
            {tab === "listings" && <ListingsPanel />}
            {tab === "lifecycle" && <ListingLifecyclePanel />}
            {tab === "data_integrity" && <DataIntegrityPanel />}
            {tab === "users" && <UsersPanel />}
            {tab === "team" && <TeamPanel />}
            {tab === "controls" && <ControlsPanel />}
            {tab === "reports" && <ReportsPanel />}
            {tab === "insights" && <InsightsPanel />}
            {tab === "reports_center" && <ReportsCenterPanel />}
            {tab === "finance" && <FinancePanel />}
            {tab === "seo" && <SEOPanel />}
            {tab === "monitoring" && <MonitoringPanel />}
            {tab === "notifications" && <AdminNotificationsPanel />}
            {tab === "ads" && <AdsPanel />}
            {tab === "geo" && <GeoPanel />}
            {tab === "logs" && <LogsPanel />}
            {tab === "theme" && <ThemePanel />}
            {tab === "buy_requests" && <AdminBuyRequestsPanel />}
            {tab === "support" && <AdminSupportPanel />}
            {tab === "ai" && <AIProvidersPanel />}
        </div>
    );
}








function FinanceCard({ label, value, suffix }) {
    return (
        <div className="bg-[var(--surface)] rounded-xl p-3 border border-[var(--border)]">
            <div className="text-xs font-arabic-body text-[var(--text-muted)]">{label}</div>
            <div className="font-latin font-black text-xl text-[var(--text)] mt-1">{Number(value).toLocaleString()} {suffix && <span className="text-xs text-[var(--text-muted)]">{suffix}</span>}</div>
        </div>
    );
}



function SEOField({ label, value, onChange, testid, textarea }) {
    return (
        <div>
            <label className="block text-xs font-arabic font-bold text-[var(--text)] mb-1">{label}</label>
            {textarea ? (
                <textarea data-testid={testid} value={value || ""} onChange={(e) => onChange(e.target.value)} rows={3} className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl p-2.5 text-sm font-mono" />
            ) : (
                <input data-testid={testid} value={value || ""} onChange={(e) => onChange(e.target.value)} className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl p-2.5 text-sm font-arabic-body" />
            )}
        </div>
    );
}



// Data integrity tool — always previews first; mutations need confirmation and remain reversible.

function IntegrityMetric({ testId, value, label, danger }) {
    return <div className={`rounded-2xl p-4 border ${danger ? "border-[var(--danger)] bg-red-500/5" : "border-[var(--border)] bg-[var(--surface)]"}`}><div className="font-latin font-black text-3xl text-[var(--text)]" data-testid={testId}>{Number(value || 0)}</div><div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{label}</div></div>;
}






function ColorField({ label, value, onChange }) {
    return (
        <div>
            <label className="block text-sm font-bold mb-1 text-[var(--text)]">{label}</label>
            <div className="flex items-center gap-2">
                <input type="color" value={value || "#000000"} onChange={(e) => onChange(e.target.value)} className="w-12 h-10 rounded-xl border border-[var(--border)] cursor-pointer" />
                <input value={value || ""} onChange={(e) => onChange(e.target.value)} className="flex-1 bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-mono" />
            </div>
        </div>
    );
}
