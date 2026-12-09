import InsightsPanel from "@/components/admin/InsightsPanel";
import { useCallback, useEffect, useState } from "react";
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
import AdsPanel from "@/components/admin/AdsPanel";
import GeoPanel from "@/components/admin/GeoPanel";
import AIProvidersPanel from "@/components/admin/AIProvidersPanel";
import AdminBuyRequestsPanel from "@/components/admin/AdminBuyRequestsPanel";
import AdminSupportPanel from "@/components/admin/AdminSupportPanel";
import VisitorsPanel from "@/components/admin/VisitorsPanel";
import ReferralsPanel from "@/components/admin/ReferralsPanel";
import LogsPanel from "@/components/admin/LogsPanel";
import ThemePanel from "@/components/admin/ThemePanel";

const ECONOMY_DEFAULTS = { welcome_coins: 10, referral_coins: 25, share_open_coins: 2, referral_enabled: true, share_rewards_enabled: true, boost_products: [] };

export default function AdminPage() {
    const { user, loading } = useAuth();
    const nav = useNavigate();
    const [tab, setTab] = useState("stats");

    useEffect(() => {
        if (!loading && !canAccessAdmin(user)) nav("/");
    }, [user, loading, nav]);

    if (loading || !user) return <div className="p-10 text-center font-arabic">{tr("جاري التحميل...")}</div>;
    if (!canAccessAdmin(user)) return null;

    const tabs = [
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
        { key: "reports", label: tr("البلاغات"), icon: Flag },
        { key: "insights", label: tr("تقارير السوق"), icon: BarChart3 },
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

            {tab === "stats" && <StatsPanel />}
            {tab === "insights" && <InsightsPanel />}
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
            {tab === "reports" && <ReportsPanel />}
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






function EconomyPanel() {
    const [config, setConfig] = useState(ECONOMY_DEFAULTS);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");
    const load = useCallback(async () => {
        setLoading(true); setError("");
        try { const { data } = await api.get("/economy/config"); setConfig({ ...ECONOMY_DEFAULTS, ...(data || {}) }); }
        catch (e) { setError(e?.response?.data?.detail || tr("تعذر تحميل إعدادات الاقتصاد")); }
        finally { setLoading(false); }
    }, []);
    useEffect(() => { load(); }, [load]);
    const patchProduct = (index, key, value) => setConfig((old) => ({ ...old, boost_products: old.boost_products.map((product, i) => i === index ? { ...product, [key]: value } : product) }));
    const addProduct = () => setConfig((old) => ({ ...old, boost_products: [...old.boost_products, { id: `boost_${old.boost_products.length + 1}`, cost: 100, duration_hours: 24, strength: 1 }] }));
    const save = async () => {
        setSaving(true); setNotice(""); setError("");
        try {
            const payload = { ...config, welcome_coins: Number(config.welcome_coins), referral_coins: Number(config.referral_coins), share_open_coins: Number(config.share_open_coins), boost_products: config.boost_products.map((p) => ({ id: String(p.id || "").trim().toLowerCase(), cost: Number(p.cost), duration_hours: Number(p.duration_hours), strength: Number(p.strength) })) };
            const { data } = await api.put("/admin/economy/config", payload);
            setConfig({ ...ECONOMY_DEFAULTS, ...(data || {}) }); setNotice(tr("تم حفظ إعدادات الاقتصاد"));
        } catch (e) { setError(e?.response?.data?.detail || tr("تعذر حفظ الإعدادات. تحقق من حقول المنتجات.")); }
        finally { setSaving(false); }
    };
    return <div className="space-y-4" data-testid="admin-economy-panel">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("الاقتصاد والترويج")}</h2><p className="text-xs text-[var(--text-muted)]">{tr("الـCoins مخصصة للترويج فقط؛ لا توجد مكافآت نقدية أو بوابة شحن.")}</p></div><button onClick={load} className="p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" title={tr("تحديث")}><RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /></button></div>
        {error && <div className="p-3 rounded-xl bg-red-500/10 text-red-600 text-sm">{error}</div>}{notice && <div className="p-3 rounded-xl bg-emerald-500/10 text-emerald-700 text-sm">{notice}</div>}
        <section className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)] space-y-4"><div className="grid grid-cols-1 sm:grid-cols-3 gap-3">{[["welcome_coins", "Coins الترحيب"], ["referral_coins", "Coins الإحالة المؤهلة"], ["share_open_coins", "Coins فتح المشاركة"]].map(([key, label]) => <label key={key} className="text-sm font-arabic font-bold">{tr(label)}<input type="number" min="0" max="100000" value={config[key]} onChange={(e) => setConfig({ ...config, [key]: e.target.value })} className="block mt-1 w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 font-latin" /></label>)}</div><div className="flex flex-wrap gap-5 text-sm"><label className="inline-flex items-center gap-2"><input type="checkbox" checked={!!config.referral_enabled} onChange={(e) => setConfig({ ...config, referral_enabled: e.target.checked })} />{tr("تفعيل مكافآت الإحالة")}</label><label className="inline-flex items-center gap-2"><input type="checkbox" checked={!!config.share_rewards_enabled} onChange={(e) => setConfig({ ...config, share_rewards_enabled: e.target.checked })} />{tr("تفعيل مكافآت فتح المشاركة")}</label></div></section>
        <section className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)] space-y-3"><div className="flex items-center justify-between"><div><h3 className="font-arabic font-black text-lg">{tr("منتجات الترويج")}</h3><p className="text-xs text-[var(--text-muted)]">{tr("مدة وقوة وتكلفة مضبوطة من الخادم، بحد أقصى 10 منتجات.")}</p></div><button onClick={addProduct} disabled={config.boost_products.length >= 10} className="flex items-center gap-1 px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-sm disabled:opacity-50"><Plus className="w-4 h-4" />{tr("منتج")}</button></div><div className="space-y-2">{config.boost_products.map((product, index) => <div key={`${product.id}-${index}`} className="grid grid-cols-2 sm:grid-cols-[1.7fr_1fr_1fr_1fr_auto] gap-2 items-end p-3 rounded-xl bg-[var(--surface-elevated)]"><label className="text-xs">ID<input value={product.id} maxLength="80" onChange={(e) => patchProduct(index, "id", e.target.value)} className="mt-1 block w-full bg-[var(--surface)] border border-[var(--border)] rounded-lg px-2 py-2 font-mono" /></label><label className="text-xs">{tr("التكلفة")}<input type="number" min="1" max="1000000" value={product.cost} onChange={(e) => patchProduct(index, "cost", e.target.value)} className="mt-1 block w-full bg-[var(--surface)] border border-[var(--border)] rounded-lg px-2 py-2 font-latin" /></label><label className="text-xs">{tr("الساعات")}<input type="number" min="1" max="744" value={product.duration_hours} onChange={(e) => patchProduct(index, "duration_hours", e.target.value)} className="mt-1 block w-full bg-[var(--surface)] border border-[var(--border)] rounded-lg px-2 py-2 font-latin" /></label><label className="text-xs">{tr("القوة")}<input type="number" min="1" max="100" value={product.strength} onChange={(e) => patchProduct(index, "strength", e.target.value)} className="mt-1 block w-full bg-[var(--surface)] border border-[var(--border)] rounded-lg px-2 py-2 font-latin" /></label><button onClick={() => setConfig((old) => ({ ...old, boost_products: old.boost_products.filter((_, i) => i !== index) }))} className="p-2 text-red-600 rounded-lg hover:bg-red-500/10" title={tr("حذف")}><Trash2 className="w-4 h-4" /></button></div>)}{!loading && config.boost_products.length === 0 && <div className="p-5 text-center text-sm text-[var(--text-muted)]">{tr("لا توجد منتجات؛ أضف منتجاً ثم احفظ.")}</div>}</div><button onClick={save} disabled={saving || loading} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl font-arabic font-bold disabled:opacity-50">{saving ? tr("حفظ...") : tr("حفظ إعدادات الاقتصاد")}</button></section>
    </div>;
}

function FinancePanel() {
    const [finance, setFinance] = useState(null);
    useEffect(() => {
        api.get("/admin/finance/summary").then(({ data }) => setFinance(data)).catch(() => setFinance({}));
    }, []);
    return (
        <div className="space-y-4">
            <div className="bg-gradient-to-br from-emerald-50 to-amber-50 dark:from-emerald-900/20 dark:to-amber-900/20 rounded-2xl p-5 border border-[var(--border)]">
                <h3 className="font-arabic font-black text-lg text-[var(--text)] mb-3 flex items-center gap-2"><DollarSign className="w-5 h-5 text-emerald-600" /> {tr("ملخص المالية")}</h3>
                {finance === null ? <div className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div> : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <FinanceCard label={tr("إجمالي العمولات")} value={finance.total_commission || 0} suffix="ر.س" />
                        <FinanceCard label={tr("معاملات هذا الشهر")} value={finance.this_month_count || 0} />
                        <FinanceCard label={tr("محافظ المستخدمين")} value={finance.total_wallets || 0} suffix="ر.س" />
                        <FinanceCard label={tr("سحوبات معلقة")} value={finance.pending_withdrawals || 0} />
                    </div>
                )}
            </div>
            <div className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)]">
                <h4 className="font-arabic font-bold text-base text-[var(--text)] mb-3">{tr("أعلى البائعين")}</h4>
                <div className="text-sm text-[var(--text-muted)] font-arabic-body">{tr("ستظهر هنا عند تفعيل المعاملات والبائعين الموثقين.")}</div>
            </div>
            <div className="bg-amber-50 dark:bg-amber-900/20 rounded-2xl p-4 border border-amber-300/40 text-sm font-arabic-body text-amber-900 dark:text-amber-200">
                {tr("ℹ️ نظام العمولات والمحافظ سيُفعّل بعد ربط بوابة الدفع (Stripe). حالياً جميع المعاملات بين البائع والمشتري مباشرة وبدون رسوم.")}
            </div>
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

function MonitoringPanel() {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState("");
    const load = useCallback(async () => {
        setLoading(true); setError("");
        try { const { data: next } = await api.get("/admin/monitoring"); setData(next); }
        catch (e) { setError(e?.response?.data?.detail || tr("تعذر تحميل حالة المراقبة")); }
        finally { setLoading(false); }
    }, []);
    useEffect(() => { load(); const id = window.setInterval(load, 60000); return () => window.clearInterval(id); }, [load]);
    const run = async () => {
        setRunning(true); setError("");
        try { await api.post("/admin/monitoring/run"); await load(); }
        catch (e) { setError(e?.response?.data?.detail || tr("تعذر تنفيذ الفحص")); }
        finally { setRunning(false); }
    };
    if (loading && !data) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    const latest = data?.latest;
    const statusStyles = { healthy: "bg-emerald-500/10 text-emerald-700", degraded: "bg-amber-500/10 text-amber-700", down: "bg-red-500/10 text-red-700" };
    const statusLabel = { healthy: tr("سليم"), degraded: tr("بحاجة إلى متابعة"), down: tr("عطل") };
    const formatWhen = (value) => value ? new Date(value).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : tr("لم يُنفذ فحص بعد");
    const checkDetail = (detail) => detail && typeof detail === "object" ? Object.entries(detail).map(([key, value]) => `${key}: ${value}`).join(" · ") : String(detail || "—");
    const indexnow = data?.indexnow || {};
    return <section className="space-y-4" data-testid="admin-monitoring-panel">
        <div className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)]">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div><h3 className="font-arabic font-black text-lg text-[var(--text)]">{tr("مراقبة المنصة والفهرسة")}</h3><p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{tr("API وMongo وRedis وrobots وsitemap وSchema صفحة الإعلان وتسليم IndexNow")}</p></div>
                <div className="flex items-center gap-2"><span className={`px-3 py-1 rounded-full text-xs font-arabic font-bold ${statusStyles[latest?.status] || "bg-slate-500/10 text-slate-600"}`}>{statusLabel[latest?.status] || tr("بانتظار الفحص")}</span><button onClick={run} disabled={running} className="px-3 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm disabled:opacity-50">{running ? tr("جاري الفحص...") : tr("فحص الآن")}</button></div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <FinanceCard label={tr("فحوص فاشلة")} value={latest?.failed_count || 0} />
                <FinanceCard label={tr("تحذيرات")} value={latest?.warning_count || 0} />
                <FinanceCard label={tr("P95 API (ms)")} value={data?.metrics?.latency_ms?.p95 || 0} />
                <FinanceCard label={tr("أخطاء API")} value={data?.metrics?.errors_total || 0} />
                <FinanceCard label={tr("IndexNow بانتظار الإرسال")} value={indexnow.pending || 0} />
                <FinanceCard label={tr("IndexNow فشل نهائيًا")} value={indexnow.failed || 0} />
            </div>
            <p className="mt-4 text-xs text-[var(--text-muted)] font-arabic-body">{tr("آخر فحص:")} {formatWhen(latest?.checked_at)} · {data?.email_alerts_configured ? tr("تنبيه البريد مفعّل") : tr("تنبيه البريد يحتاج إعداد Resend والبريد الإداري")}</p>
            {error && <p className="mt-3 text-xs text-red-600 font-arabic">{error}</p>}
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
            {(latest?.checks || []).map((check) => <div key={check.name} className={`rounded-xl border p-4 ${check.ok ? (check.warning ? "border-amber-400/40 bg-amber-50/30" : "border-emerald-400/30 bg-emerald-50/30") : "border-red-400/40 bg-red-50/30"}`}>
                <div className="flex items-center justify-between gap-2"><strong className="font-latin text-sm text-[var(--text)]">{check.name}</strong><span className="text-xs font-latin">{check.status_code || "—"}{check.latency_ms != null ? ` · ${check.latency_ms}ms` : ""}</span></div><p className="text-xs mt-1 font-arabic-body text-[var(--text-muted)]">{checkDetail(check.detail)}</p>
            </div>)}
        </div>
        <div className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)]"><h4 className="font-arabic font-black text-base text-[var(--text)] mb-3">{tr("آخر حالات المراقبة")}</h4><div className="space-y-2">{(data?.history || []).slice(0, 10).map((row) => <div key={row.id || row.checked_at} className="flex items-center justify-between gap-3 text-xs border-b border-[var(--border)] pb-2 last:border-0"><span className="font-latin">{formatWhen(row.checked_at)}</span><span className={`px-2 py-1 rounded-full font-arabic ${statusStyles[row.status] || "bg-slate-100"}`}>{statusLabel[row.status] || row.status}</span><span className="font-latin text-[var(--text-muted)]">{row.failed_count || 0} / {row.warning_count || 0}</span></div>) || <p className="text-sm text-[var(--text-muted)] font-arabic">{tr("لا توجد نتائج بعد")}</p>}</div></div>
    </section>;
}

function SEOPanel() {
    const [seo, setSeo] = useState(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        api.get("/admin/seo").then(({ data }) => setSeo(data)).catch(() => setSeo({
            site_title: "الحراج بلس | بيع و اشتري",
            site_description: "أكبر سوق رقمي للخليج العربي",
            meta_keywords: "حراج, بيع, شراء, السعودية, الخليج",
            og_image: "/logo-haraj.png",
            sitemap_url: "/sitemap.xml",
            robots_txt: "User-agent: *\nAllow: /",
        }));
    }, []);
    const save = async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.post("/admin/seo", seo);
            alert(tr("✅ تم حفظ إعدادات SEO"));
        } catch (_) { alert(tr("فشل الحفظ")); } finally { setBusy(false); }
    };
    if (!seo) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    return (
        <form onSubmit={save} className="bg-[var(--surface)] rounded-2xl p-5 border border-[var(--border)] space-y-3">
            <h3 className="font-arabic font-black text-lg text-[var(--text)] mb-2 flex items-center gap-2"><SearchIcon className="w-5 h-5 text-[var(--primary)]" /> {tr("إعدادات SEO ومحركات البحث")}</h3>
            <SEOField label={tr("عنوان الموقع (Title)")} value={seo.site_title} onChange={(v) => setSeo({ ...seo, site_title: v })} testid="seo-title" />
            <SEOField label={tr("الوصف (Meta Description)")} value={seo.site_description} onChange={(v) => setSeo({ ...seo, site_description: v })} testid="seo-description" textarea />
            <SEOField label={tr("الكلمات المفتاحية")} value={seo.meta_keywords} onChange={(v) => setSeo({ ...seo, meta_keywords: v })} testid="seo-keywords" />
            <SEOField label={tr("صورة OpenGraph")} value={seo.og_image} onChange={(v) => setSeo({ ...seo, og_image: v })} testid="seo-og" />
            <SEOField label="robots.txt" value={seo.robots_txt} onChange={(v) => setSeo({ ...seo, robots_txt: v })} testid="seo-robots" textarea />
            <div className="flex gap-2 pt-2">
                <button type="submit" disabled={busy} data-testid="seo-save-btn" className="bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] px-5 py-2 rounded-xl font-arabic font-bold text-sm">{busy ? tr("حفظ...") : tr("حفظ الإعدادات")}</button>
                <a href="/sitemap.xml" target="_blank" rel="noreferrer" className="bg-[var(--surface-elevated)] text-[var(--text)] px-4 py-2 rounded-xl font-arabic font-bold text-sm border border-[var(--border)]">{tr("عرض sitemap.xml")}</a>
            </div>
        </form>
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

function StatsPanel() {
    const [stats, setStats] = useState(null);
    useEffect(() => { api.get("/admin/stats").then(({ data }) => setStats(data)); }, []);
    if (!stats) return <div className="p-6 text-center font-arabic">{tr("تحميل...")}</div>;
    const items = [
        { label: "إجمالي المستخدمين", value: stats.users },
        { label: "مستخدمون جدد (24س)", value: stats.new_users_24h },
        { label: "إجمالي الإعلانات", value: stats.listings },
        { label: "إعلانات نشطة", value: stats.active_listings },
        { label: "بانتظار المراجعة", value: stats.pending_moderation, danger: true },
        { label: "بلاغات مفتوحة", value: stats.open_reports, danger: true },
        { label: "إجمالي المشاهدات", value: stats.total_views || 0 },
        { label: "إجمالي النقرات", value: stats.total_clicks || 0 },
    ];
    const daily = stats.daily_7d || [];
    const maxL = Math.max(1, ...daily.map((d) => d.listings || 0));
    const maxV = Math.max(1, ...daily.map((d) => d.views || 0));
    return (
        <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {items.map((it) => (
                    <div key={it.label} className={`bg-[var(--surface)] rounded-2xl p-4 border ${it.danger && it.value > 0 ? "border-[var(--danger)]" : "border-[var(--border)]"}`}>
                        <div className={`font-latin font-black text-2xl sm:text-3xl ${it.danger && it.value > 0 ? "text-[var(--danger)]" : "text-[var(--primary)]"}`}>{it.value}</div>
                        <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{it.label}</div>
                    </div>
                ))}
            </div>
            {daily.length > 0 && (
                <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]" data-testid="admin-daily-chart">
                    <div className="font-arabic font-bold mb-3 text-sm">{tr("آخر 7 أيام")}</div>
                    <div className="flex items-end gap-2 h-32">
                        {daily.map((d) => (
                            <div key={d.date} className="flex-1 flex flex-col items-center gap-1">
                                <div className="w-full flex flex-col-reverse h-full gap-0.5">
                                    <div className="bg-[var(--primary)] rounded-t" style={{ height: `${(d.listings / maxL) * 60}%` }} title={`${d.listings} إعلان`}></div>
                                    <div className="bg-[var(--accent)] rounded-t opacity-70" style={{ height: `${(d.views / maxV) * 40}%` }} title={`${d.views} مشاهدة`}></div>
                                </div>
                                <div className="text-[9px] text-[var(--text-muted)] font-latin">{d.date.slice(5)}</div>
                            </div>
                        ))}
                    </div>
                    <div className="flex gap-4 text-[11px] mt-2 font-arabic-body text-[var(--text-muted)]">
                        <span><span className="inline-block w-3 h-3 bg-[var(--primary)] rounded-sm me-1"></span>{tr("الإعلانات")}</span>
                        <span><span className="inline-block w-3 h-3 bg-[var(--accent)] opacity-70 rounded-sm me-1"></span>{tr("المشاهدات")}</span>
                    </div>
                </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(stats.top_categories || []).length > 0 && (
                    <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                        <div className="font-arabic font-bold mb-2 text-sm">{tr("أعلى التصنيفات")}</div>
                        {stats.top_categories.map((c) => (
                            <div key={c.category} className="flex justify-between text-xs py-1 border-b border-[var(--border)]/40">
                                <span className="font-arabic-body">{c.category}</span>
                                <span className="font-latin font-bold">{c.count}</span>
                            </div>
                        ))}
                    </div>
                )}
                {(stats.top_keywords || []).length > 0 && (
                    <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                        <div className="font-arabic font-bold mb-2 text-sm">{tr("أعلى الكلمات بحثاً")}</div>
                        {stats.top_keywords.map((k) => (
                            <div key={k.q} className="flex justify-between text-xs py-1 border-b border-[var(--border)]/40">
                                <span className="font-arabic-body">{k.q}</span>
                                <span className="font-latin font-bold">{k.count}</span>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

function ListingLifecyclePanel() {
    const [ageDays, setAgeDays] = useState(180);
    const [status, setStatus] = useState("");
    const [items, setItems] = useState([]);
    const [total, setTotal] = useState(0);
    const [selected, setSelected] = useState(new Set());
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const load = useCallback(async () => {
        setLoading(true);
        try { const { data } = await api.get("/admin/listings/lifecycle", { params: { age_days: ageDays, status, limit: 500 } }); setItems(data?.items || []); setTotal(data?.total || 0); setSelected(new Set()); } catch (_) { setItems([]); setTotal(0); } finally { setLoading(false); }
    }, [ageDays, status]);
    useEffect(() => { load(); }, [load]);
    const toggle = (id) => setSelected((old) => { const next = new Set(old); next.has(id) ? next.delete(id) : next.add(id); return next; });
    const remove = async () => {
        const explicit = Array.from(selected);
        const label = explicit.length ? `${explicit.length} ${tr("إعلان محدد")}` : `${tr("كل الإعلانات الأقدم من")} ${ageDays} ${tr("يومًا")}`;
        if (!window.confirm(`${tr("سيتم حذف")} ${label} ${tr("نهائيًا من قاعدة البيانات وجدولة حذف الصور والفيديوهات من Cloudinary. هل أنت متأكد؟")}`)) return;
        setBusy(true);
        try { const { data } = await api.post("/admin/listings/bulk-delete", explicit.length ? { ids: explicit } : { older_than_days: ageDays, status }); alert(`${tr("تم حذف")} ${data.deleted} ${tr("إعلان")}. ${tr("تمت جدولة")} ${data.media_queued} ${tr("وسيط")}.`); await load(); } catch (e) { alert(e.response?.data?.detail || tr("تعذر الحذف الجماعي")); } finally { setBusy(false); }
    };
    const preview = async () => { try { const { data } = await api.post("/admin/listings/bulk-delete", { older_than_days: ageDays, status, dry_run: true }); alert(`${tr("عدد الإعلانات المطابقة")}: ${data.matched}`); } catch (e) { alert(e.response?.data?.detail || tr("تعذر المعاينة")); } };
    return <div className="space-y-4" data-testid="listing-lifecycle-panel">
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4"><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("عمر الإعلانات وتنظيف التخزين")}</h2><p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{tr("الإعلان لا تنتهي صلاحيته تلقائيًا؛ هذه أدوات مراجعة وحذف يدوية تحت تحكم الإدارة.")}</p><div className="flex flex-wrap gap-2 mt-4"><select value={ageDays} onChange={(e) => setAgeDays(Number(e.target.value))} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm"><option value={30}>أقدم من شهر</option><option value={60}>أقدم من شهرين</option><option value={180}>أقدم من 6 أشهر</option><option value={365}>أقدم من سنة</option><option value={1825}>أقدم من 5 سنوات</option></select><select value={status} onChange={(e) => setStatus(e.target.value)} className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm"><option value="">كل الحالات</option><option value="active">نشط</option><option value="sold">مباع</option><option value="paused">موقوف</option></select><button onClick={preview} className="px-3 py-2 rounded-xl border border-[var(--border)] text-sm font-arabic">{tr("معاينة المطابق")}</button><button onClick={remove} disabled={busy || (!items.length && !selected.size)} className="px-3 py-2 rounded-xl bg-red-600 text-white text-sm font-arabic font-bold disabled:opacity-50">{busy ? tr("جاري الحذف...") : tr("حذف جماعي")}</button></div></div>
        <div className="flex items-center justify-between text-xs text-[var(--text-muted)] font-arabic-body"><span>{loading ? tr("جاري التحميل...") : `${total} ${tr("إعلان مطابق")}`}</span><button onClick={() => setSelected(new Set(items.map((x) => x.id)))} className="underline">{tr("تحديد الصفحة")}</button></div>
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden"><div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="border-b border-[var(--border)] text-[var(--text-muted)]"><th className="p-3 text-start">#</th><th className="p-3 text-start">{tr("الإعلان")}</th><th className="p-3 text-start">{tr("الحالة")}</th><th className="p-3 text-start">{tr("تاريخ الإنشاء")}</th><th className="p-3 text-start">{tr("الوسائط")}</th></tr></thead><tbody>{items.map((item) => <tr key={item.id} className="border-b border-[var(--border)]/50"><td className="p-3"><input type="checkbox" checked={selected.has(item.id)} onChange={() => toggle(item.id)} /></td><td className="p-3"><Link to={`/listing/${item.id}`} target="_blank" rel="noreferrer" className="font-bold hover:text-[var(--primary)]">{item.title || item.id}</Link></td><td className="p-3">{item.status || "—"}</td><td className="p-3 font-latin">{item.created_at ? new Date(item.created_at).toLocaleDateString() : "—"}</td><td className="p-3 font-latin">{(item.images?.length || 0) + (item.videos?.length || 0)}</td></tr>)}{!loading && items.length === 0 && <tr><td colSpan="5" className="p-8 text-center text-[var(--text-muted)]">{tr("لا توجد إعلانات مطابقة")}</td></tr>}</tbody></table></div></div>
    </div>;
}

// Data integrity tool — always previews first; mutations need confirmation and remain reversible.
function DataIntegrityPanel() {
    const [data, setData] = useState(null);
    const [loadError, setLoadError] = useState("");
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const [lastBatch, setLastBatch] = useState("");

    const load = () => {
        setLoadError("");
        return api.get("/admin/data-integrity")
            .then(({ data: next }) => setData(next && typeof next === "object" ? next : null))
            .catch(() => { setData(null); setLoadError(tr("تعذر قراءة سلامة البيانات من الخادم")); });
    };
    useEffect(() => { load(); }, []);

    const preview = async () => {
        setBusy(true); setNotice("");
        try {
            const { data: result } = await api.post("/admin/data-integrity/repair", { apply: false });
            const count = result?.plan?.issues_total ?? 0;
            setNotice(`${tr("تم إنشاء معاينة آمنة")} — ${count} ${tr("مخالفة قابلة للمراجعة")}`);
        } catch (_) { setNotice(tr("تعذر إنشاء معاينة الإصلاح")); }
        finally { setBusy(false); }
    };
    const apply = async () => {
        if (!confirm(tr("سيُحفظ سجل سابق لكل تعديل، وسيتم مسح المدينة المخالفة أو تصحيح العملة فقط. متابعة؟"))) return;
        setBusy(true); setNotice("");
        try {
            const { data: result } = await api.post("/admin/data-integrity/repair", { apply: true, confirm: "REPAIR_COUNTRY_INTEGRITY", repair_currency: true, clear_invalid_city: true });
            setLastBatch(result.batch_id || "");
            setNotice(`${tr("تم الإصلاح")}: ${result.changed || 0} — ${tr("يمكن التراجع عن هذه الدفعة")}`);
            await load();
        } catch (e) { setNotice(e?.response?.data?.detail || tr("فشل الإصلاح")); }
        finally { setBusy(false); }
    };
    const rollback = async () => {
        if (!lastBatch || !confirm(tr("سيتم استرجاع القيم السابقة لدفعة الإصلاح الأخيرة. متابعة؟"))) return;
        setBusy(true); setNotice("");
        try {
            const { data: result } = await api.post("/admin/data-integrity/rollback", { batch_id: lastBatch });
            setNotice(`${tr("تم التراجع")}: ${result.restored || 0}`);
            setLastBatch("");
            await load();
        } catch (e) { setNotice(e?.response?.data?.detail || tr("فشل التراجع")); }
        finally { setBusy(false); }
    };

    if (!data) return <div className="p-6 text-center font-arabic">{loadError || tr("جاري التحميل...")}</div>;
    const issuesTotal = Number(data.issues_total || 0) + Number(data.listings_without_country || 0) + Number(data.users_without_country || 0);
    const clean = issuesTotal === 0;
    return <div className="space-y-4" data-testid="data-integrity-panel">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <IntegrityMetric testId="di-listings-count" value={data.listings_without_country} label={tr("إعلانات بدون دولة")} danger={data.listings_without_country > 0} />
            <IntegrityMetric testId="di-users-count" value={data.users_without_country} label={tr("مستخدمون بدون دولة")} danger={data.users_without_country > 0} />
            <IntegrityMetric testId="di-city-mismatch" value={data.summary?.city_country_mismatch} label={tr("مدينة لا تطابق الدولة")} danger={data.summary?.city_country_mismatch > 0} />
            <IntegrityMetric testId="di-currency-mismatch" value={data.summary?.currency_country_mismatch} label={tr("عملة لا تطابق الدولة")} danger={data.summary?.currency_country_mismatch > 0} />
        </div>
        {clean ? <div className="bg-[var(--success)]/10 border border-[var(--success)]/40 rounded-2xl p-5 text-center font-arabic-body text-[var(--success)] font-bold" data-testid="di-clean">{tr("البيانات سليمة وفق فحص الدولة والمدينة والعملة")}</div> : <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] space-y-3"><p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("لا ينقل الإصلاح الإعلان بين الدول بالاستنتاج. يصحح العملة المحلية الواضحة فقط ويمسح المدينة المخالفة مع وضعها للمراجعة، بعد حفظ preimage قابل للتراجع.")}</p><div className="flex flex-wrap gap-2"><button onClick={preview} disabled={busy} data-testid="di-preview-btn" className="border border-[var(--border)] px-4 py-2 rounded-xl font-arabic font-bold text-sm disabled:opacity-60">{busy ? tr("جاري الفحص...") : tr("معاينة آمنة")}</button><button onClick={apply} disabled={busy} data-testid="di-apply-btn" className="bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] px-4 py-2 rounded-xl font-arabic font-bold text-sm disabled:opacity-60">{tr("تطبيق مع حفظ نسخة سابقة")}</button>{lastBatch && <button onClick={rollback} disabled={busy} data-testid="di-rollback-btn" className="bg-red-600 text-white px-4 py-2 rounded-xl font-arabic font-bold text-sm disabled:opacity-60">{tr("التراجع عن آخر دفعة")}</button>}</div>{notice && <p role="status" className="text-xs font-arabic-body text-[var(--text-muted)]">{notice}</p>}</div>}
        {data.sample_issues?.length > 0 && <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]"><div className="font-arabic font-bold mb-2 text-sm">{tr("عينة من المخالفات")}</div>{data.sample_issues.map((item) => <div key={item.id} className="text-xs py-2 border-b border-[var(--border)]/40 flex justify-between gap-2"><Link to={`/listing/${item.id}`} target="_blank" rel="noreferrer" className="font-arabic-body text-[var(--text)] hover:text-[var(--primary)] truncate">{item.title || item.id}</Link><span className="font-latin text-[var(--text-muted)] text-[10px]">{(item.issue_types || []).join(" • ")}</span></div>)}</div>}
    </div>;
}

function IntegrityMetric({ testId, value, label, danger }) {
    return <div className={`rounded-2xl p-4 border ${danger ? "border-[var(--danger)] bg-red-500/5" : "border-[var(--border)] bg-[var(--surface)]"}`}><div className="font-latin font-black text-3xl text-[var(--text)]" data-testid={testId}>{Number(value || 0)}</div><div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{label}</div></div>;
}


function ReportsPanel() {
    const [reports, setReports] = useState([]);
    const [expanded, setExpanded] = useState(null);
    const reload = () => api.get("/admin/reports").then(({ data }) => setReports(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []))).catch(() => setReports([]));
    useEffect(() => { reload(); }, []);
    return (
        <div className="space-y-2">
            {reports.length === 0 && <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)] text-[var(--text-muted)] font-arabic-body">{tr("لا توجد بلاغات")}</div>}
            {reports.map((r) => {
                const isOpen = expanded === r.id;
                return (
                    <div key={r.id} className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                        <div className="p-4 flex items-center gap-3">
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <span className={`text-[10px] font-arabic font-bold px-2 py-0.5 rounded-full ${r.target_type === "listing" ? "bg-[var(--primary)]/15 text-[var(--primary)]" : "bg-[var(--accent)]/15 text-[var(--accent)]"}`}>
                                        {r.target_type === "listing" ? "إعلان" : r.target_type === "user" ? "مستخدم" : r.target_type}
                                    </span>
                                    <span className="font-arabic font-bold text-sm text-[var(--text)]">#{r.target_id?.slice(0, 8)}</span>
                                    <span className="text-[10px] text-[var(--text-muted)] font-arabic-body">{r.created_at ? new Date(r.created_at).toLocaleString("ar") : ""}</span>
                                </div>
                                <div className="text-xs text-[var(--text)] font-arabic-body mt-1 line-clamp-1">السبب: {r.reason || "—"}</div>
                            </div>
                            <span className={`text-xs font-bold ${r.status === "open" ? "text-[var(--warning)]" : "text-[var(--success)]"}`}>{r.status === "open" ? "مفتوح" : "مغلق"}</span>
                            <button onClick={() => setExpanded(isOpen ? null : r.id)} className="bg-[var(--surface-elevated)] text-[var(--text)] px-3 py-1.5 rounded-full text-xs font-bold">{isOpen ? "إخفاء" : "تفاصيل"}</button>
                            {r.status === "open" && <button onClick={async () => { await api.post(`/admin/reports/${r.id}/close`); reload(); }} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 rounded-full text-xs font-bold">{tr("إغلاق")}</button>}
                        </div>
                        {isOpen && (
                            <div className="px-4 pb-4 pt-0 border-t border-[var(--border)] space-y-2 text-xs font-arabic-body bg-[var(--surface-elevated)]">
                                <div><b>{tr("السبب الكامل:")}</b> {r.reason || "—"}</div>
                                {r.message && <div><b>{tr("تفاصيل من المُبلِّغ:")}</b> {r.message}</div>}
                                <div><b>{tr("المُبلِّغ ID:")}</b> {r.reporter_id?.slice(0, 12)}…</div>
                                <div><b>{tr("الهدف ID:")}</b> {r.target_id}</div>
                                {r.target_type === "listing" && (
                                    <Link to={`/listing/${r.target_id}`} target="_blank" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 rounded-full text-xs font-bold mt-1">
                                        🔗 فتح الإعلان
                                    </Link>
                                )}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}


function BannedWordsPanel() {
    const [items, setItems] = useState([]);
    const [active, setActive] = useState([]);
    const [filter, setFilter] = useState("");
    const [newWord, setNewWord] = useState("");
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);

    const load = async () => {
        setLoading(true);
        try {
            const { data } = await api.get("/admin/banned-words");
            setItems(data.items || []);
            setActive(data.active || []);
        } catch (_) {
            setItems([]); setActive([]);
        } finally { setLoading(false); }
    };
    useEffect(() => { load(); }, []);

    const add = async (e) => {
        e?.preventDefault();
        const w = newWord.trim();
        if (!w) return;
        setBusy(true);
        try {
            await api.post("/admin/banned-words", { word: w });
            setNewWord("");
            await load();
        } catch (err) {
            alert(err?.response?.data?.detail || tr("تعذرت الإضافة"));
        } finally { setBusy(false); }
    };

    const remove = async (word) => {
        if (!window.confirm(`${tr("حذف الكلمة")}: ${word}؟`)) return;
        setBusy(true);
        try {
            await api.delete(`/admin/banned-words/${encodeURIComponent(word)}`);
            await load();
        } catch (_) { /* swallow */ }
        finally { setBusy(false); }
    };

    const filtered = items.filter((it) => {
        if (!filter) return true;
        return (it.word || "").toLowerCase().includes(filter.toLowerCase());
    });

    return (
        <div className="space-y-3" data-testid="banned-words-panel">
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <div className="flex items-center justify-between mb-3">
                    <div>
                        <h3 className="font-arabic font-black text-lg text-[var(--text)] flex items-center gap-2">
                            <Flag className="w-4 h-4 text-red-500" /> {tr("الكلمات المحظورة")}
                        </h3>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">
                            {tr("أي إعلان يحتوي هذه الكلمات يُحفَظ كـ «بانتظار المراجعة» تلقائياً")}
                        </p>
                    </div>
                    <div className="bg-[var(--primary)]/10 text-[var(--primary)] rounded-full px-3 py-1 text-xs font-bold font-latin">{active.length} {tr("نشطة")}</div>
                </div>
                <form onSubmit={add} className="flex gap-2 mb-3">
                    <input data-testid="bw-new" placeholder={tr("أضف كلمة محظورة جديدة...")} value={newWord} onChange={(e) => setNewWord(e.target.value)} maxLength={60} className="flex-1 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body" />
                    <button type="submit" disabled={busy || !newWord.trim()} data-testid="bw-add-btn" className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-xl text-sm font-arabic font-bold disabled:opacity-50">{tr("إضافة")}</button>
                </form>
                <input data-testid="bw-filter" placeholder={tr("بحث في القائمة...")} value={filter} onChange={(e) => setFilter(e.target.value)} className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body" />
            </div>

            {loading ? (
                <div className="text-center font-arabic text-[var(--text-muted)] p-6">{tr("جاري التحميل...")}</div>
            ) : (
                <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                    <div className="grid grid-cols-12 gap-2 px-3 py-2 text-[11px] font-arabic font-bold text-[var(--text-muted)] border-b border-[var(--border)] bg-[var(--surface-elevated)]">
                        <div className="col-span-7">{tr("الكلمة")}</div>
                        <div className="col-span-3">{tr("المصدر")}</div>
                        <div className="col-span-2 text-center">{tr("إجراء")}</div>
                    </div>
                    {filtered.length === 0 ? (
                        <div className="p-6 text-center text-sm text-[var(--text-muted)] font-arabic-body">{tr("لا توجد نتائج")}</div>
                    ) : filtered.map((it) => (
                        <div key={it.word} data-testid={`bw-row-${it.word}`} className="grid grid-cols-12 gap-2 px-3 py-2 text-xs border-b border-[var(--border)]/40 items-center">
                            <div className="col-span-7 font-arabic font-bold text-[var(--text)]">{it.word}</div>
                            <div className="col-span-3">
                                <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${it.source === "admin" ? "bg-[var(--primary)]/15 text-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>
                                    {it.source === "admin" ? tr("أدمن") : tr("افتراضية")}
                                </span>
                            </div>
                            <div className="col-span-2 text-center">
                                <button data-testid={`bw-del-${it.word}`} onClick={() => remove(it.word)} disabled={busy} className="text-red-500 hover:bg-red-500/10 p-1.5 rounded-full disabled:opacity-50"><Trash2 className="w-3.5 h-3.5" /></button>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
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
