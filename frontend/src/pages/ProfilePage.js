import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { useFeatureFlag } from "@/contexts/FeatureFlagsContext";
import { Heart, ListIcon, LogOut, Star, Edit3, Trash2, Gift, Copy, Award, Settings, Info, FileText, Mail, Shield, ChevronLeft, Wallet, Coins, Globe, Smartphone, Apple, Download as DownloadIcon, Tag, Bell, Package, CheckCircle2, CalendarDays, PhoneOff, Bookmark, Users, Sparkles, Car, EyeOff, LayoutDashboard, Flag, CalendarClock } from "lucide-react";
import { detectPlatform, storeUrlFor, STORE_URLS } from "@/lib/platform";
import { adminMfaEnrollmentRequired, canAccessAdmin } from "@/lib/accessControl";
import { fill } from "@/lib/coinsEconomy";
import ListingCard from "@/components/listings/ListingCard";
import LocationPicker from "@/components/LocationPicker";
import {
    selectionToIds, selectionNames, selectionPathLabel,
    fetchSelectionById, resolveLegacySelection,
} from "@/lib/locationSelection";
import { toast } from "sonner";
const FeatureBoostDialog = lazy(() => import("@/components/FeatureBoostDialog"));
const KycPanel = lazy(() => import("@/components/account/KycPanel"));
import { PriceAlertsPanel, ReferralLeaderboard, VoiceCallHistoryPanel, StorefrontSettingsForm, ResendVerificationButton, AiAssistantHistoryPanel } from "@/components/account/AccountPanels";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Bold country card — primary entry point for changing country (per UX spec).
function CountryCard() {
    const { country, setCountry } = useCountry();
    const [open, setOpen] = useState(false);
    const COUNTRIES = [
        { code: "SA", flag: "🇸🇦", name_ar: "السعودية" },
        { code: "AE", flag: "🇦🇪", name_ar: "الإمارات" },
        { code: "KW", flag: "🇰🇼", name_ar: "الكويت" },
        { code: "QA", flag: "🇶🇦", name_ar: "قطر" },
        { code: "BH", flag: "🇧🇭", name_ar: "البحرين" },
        { code: "OM", flag: "🇴🇲", name_ar: "عُمان" },
        { code: "EG", flag: "🇪🇬", name_ar: "مصر" },
    ];
    const current = COUNTRIES.find((c) => c.code === country) || COUNTRIES[0];
    return (
        <div className="bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-emerald-900/20 dark:to-teal-900/20 rounded-3xl p-5 border-2 border-emerald-300/40 mb-6">
            <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-white/80 dark:bg-black/30 flex items-center justify-center text-2xl shadow-sm">{current.flag}</div>
                <div className="flex-1 min-w-0">
                    <div className="font-arabic font-black text-base text-[var(--text)] flex items-center gap-1.5">
                        <Globe className="w-4 h-4 text-emerald-600" /> {tr("الدولة الحالية")}
                    </div>
                    <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{tr("كل الإعلانات والستوريز والمزادات ستظهر لهذه الدولة فقط")}</div>
                </div>
                <button data-testid="profile-change-country-btn" onClick={() => setOpen((o) => !o)} className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-full font-arabic font-black text-sm">
                    {current.name_ar}
                </button>
            </div>
            {open && (
                <div className="mt-3 grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {COUNTRIES.map((c) => (
                        <button
                            key={c.code}
                            data-testid={`profile-country-pick-${c.code}`}
                            onClick={() => { setCountry(c.code); setOpen(false); }}
                            className={`rounded-xl py-2 px-2 flex flex-col items-center gap-1 border-2 transition-all ${country === c.code ? "border-emerald-500 bg-emerald-100 dark:bg-emerald-900/30" : "border-[var(--border)] bg-[var(--surface)] hover:border-emerald-400"}`}
                        >
                            <span className="text-2xl">{c.flag}</span>
                            <span className="text-[11px] font-arabic font-bold text-[var(--text)]">{c.name_ar}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

// Profile city by canonical ID: preselects from stored ids (legacy name
// resolves via alias search), saves city_id/location_id to /users/me.
// Country switch clears it server-side; the picker resets with the card key.
function ProfileLocationCard() {
    const { user, updateUser } = useAuth();
    const { country } = useCountry();
    const { lang } = useI18n();
    const [selection, setSelection] = useState({});
    const [busy, setBusy] = useState(false);
    const cc = [country, user?.country_code].map((v) => (typeof v === "string" ? v.trim().toUpperCase() : "")).find((v) => /^[A-Z]{2}$/.test(v)) || "";

    useEffect(() => {
        let cancelled = false;
        setSelection({});
        if (!user || !cc || (user.country_code && user.country_code.toUpperCase() !== cc)) return undefined;
        const storedId = user.location_id || user.city_id;
        const preselect = storedId
            ? fetchSelectionById(storedId, cc, lang)
            : user.city
                ? resolveLegacySelection(cc, user.city, "", lang)
                : Promise.resolve({});
        preselect.then((sel) => { if (!cancelled && sel) setSelection(sel); }).catch(() => {});
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cc, user?.id]);

    const save = async () => {
        setBusy(true);
        try {
            const ids = selectionToIds(selection);
            const { data } = await api.put("/users/me", {
                city_id: ids.city_id,
                location_id: ids.location_id,
                city: selectionNames(selection).city || "",
            });
            updateUser?.(data);
            toast.success(tr("تم حفظ مدينتك"));
        } catch (_) { toast.error(tr("تعذر حفظ المدينة")); }
        finally { setBusy(false); }
    };
    const clear = async () => {
        setBusy(true);
        try {
            const { data } = await api.put("/users/me", { city: "" });
            updateUser?.(data);
            setSelection({});
        } catch (_) { toast.error(tr("تعذر حفظ المدينة")); }
        finally { setBusy(false); }
    };

    if (!user || !cc) return null;
    return (
        <div className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)] mb-6" data-testid="profile-location-card">
            <div className="font-arabic font-black text-base text-[var(--text)] mb-1">{tr("مدينتك")}</div>
            <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-3">
                {tr("تُستخدم لاقتراح موقع إعلاناتك الجديدة وعرض القريب منك.")}
                {Object.keys(selection).length > 0 && <> {selectionPathLabel(selection, lang)}</>}
            </p>
            <LocationPicker country={cc} value={selection} onChange={setSelection} />
            <div className="flex gap-2 mt-3">
                <button type="button" data-testid="profile-location-save" onClick={save} disabled={busy || !selection.adm2} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-sm font-arabic font-bold disabled:opacity-50">
                    {busy ? "..." : tr("حفظ المدينة")}
                </button>
                {(user.city || Object.keys(selection).length > 0) && (
                    <button type="button" data-testid="profile-location-clear" onClick={clear} disabled={busy} className="rounded-full px-4 py-2 text-sm font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)] disabled:opacity-50">
                        {tr("مسح")}
                    </button>
                )}
            </div>
        </div>
    );
}

export default function ProfilePage() {
    const { user, loading, logout, updateUser } = useAuth();
    const { t, tr } = useI18n();
    const nav = useNavigate();
    const [tab, setTab] = useState("listings");
    const [myListings, setMyListings] = useState([]);
    const [favorites, setFavorites] = useState([]);
    const [referral, setReferral] = useState(null);
    const [coins, setCoins] = useState(null);
    const [stats, setStats] = useState(null);
    const [verification, setVerification] = useState(null);
    const [offers, setOffers] = useState([]);
    const [offerBusy, setOfferBusy] = useState("");
    const [boostProducts, setBoostProducts] = useState([]);
    const [boostListing, setBoostListing] = useState(null);
    const [boostMessage, setBoostMessage] = useState("");
    const isAdmin = canAccessAdmin(user);
    const adminMfaRequired = adminMfaEnrollmentRequired(user);

    useEffect(() => {
        if (!loading && !user) nav("/login");
    }, [loading, user, nav]);

    useEffect(() => {
        if (!user) return;
        api.get("/listings/me/mine").then(({ data }) => setMyListings(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []))).catch(() => setMyListings([]));
        api.get("/favorites").then(({ data }) => setFavorites(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []))).catch(() => setFavorites([]));
        api.get("/referral/me").then(({ data }) => setReferral(data));
        api.get("/coins/me").then(({ data }) => setCoins(data)).catch(() => setCoins(null));
        api.get("/economy/config").then(({ data }) => { setBoostProducts(Array.isArray(data?.boost_products) ? data.boost_products : []); }).catch(() => setBoostProducts([]));
        api.get("/auth/me/stats").then(({ data }) => setStats(data)).catch(() => {});
        api.get("/users/me/verification").then(({ data }) => setVerification(data)).catch(() => setVerification(null));
        api.get("/offers/mine").then(({ data }) => setOffers(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []))).catch(() => setOffers([]));
    }, [user]);

    // Feature flow: quote dialog discloses the final price (incl. any
    // scarcity markup) and confirms with expected_cost before charging.
    const handleBoostDone = async () => {
        try {
            const [listingResponse, coinsResponse] = await Promise.all([api.get("/listings/me/mine"), api.get("/coins/me")]);
            setMyListings(Array.isArray(listingResponse.data) ? listingResponse.data : (Array.isArray(listingResponse.data?.items) ? listingResponse.data.items : []));
            setCoins(coinsResponse.data || null);
        } catch (_) {}
        setBoostMessage(tr("تم ترويج الإعلان بنجاح"));
    };

    const unboostListing = async (l) => {
        if (!await confirmDialog(tr("إلغاء الترويج"))) return;
        try {
            await api.delete(`/listings/${l.id}/boost`);
            setMyListings((rows) => rows.map((x) => x.id === l.id ? { ...x, is_boosted: false } : x));
            setBoostMessage(tr("تم إلغاء الترويج"));
        } catch (_) { setBoostMessage(tr("تعذر تنفيذ الإجراء")); }
    };

    const togglePhoneVisibility = async () => {
        try {
            const next = !(user.show_phone ?? true);
            await api.put("/auth/me", { show_phone: next });
            updateUser?.({ show_phone: next });
        } catch (_) {}
    };

    const decideOffer = async (offer, action) => {
        let counter_amount;
        if (action === "counter") {
            counter_amount = Number(await promptDialog(tr("أدخل قيمة العرض المضاد"), String(offer.amount || "")));
            if (!Number.isFinite(counter_amount) || counter_amount <= 0) return;
        }
        setOfferBusy(offer.id);
        try {
            await api.patch(`/listing-offers/${offer.id}`, { action, counter_amount });
            setOffers((items) => items.map((item) => item.id === offer.id ? { ...item, status: action === "accept" ? "accepted" : action === "reject" ? "rejected" : "countered", amount: counter_amount || item.amount } : item));
        } catch (e) { toast.error(e.response?.data?.detail || tr("تعذر تحديث العرض")); }
        finally { setOfferBusy(""); }
    };

    const removeListing = async (id) => {
        if (!await confirmDialog(tr("متأكد من حذف الإعلان؟"))) return;
        await api.delete(`/listings/${id}`);
        setMyListings((l) => l.filter((x) => x.id !== id));
    };

    if (loading || !user) return <div className="p-10 text-center font-arabic">{t("loading")}</div>;

    return (
        <div className="max-w-5xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <div className="bg-[var(--surface)] rounded-3xl p-5 sm:p-8 border border-[var(--border)] mb-6">
                <div className="flex items-center gap-4">
                    <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center font-black text-2xl sm:text-3xl font-arabic">
                        {user.name?.[0]}
                    </div>
                    <div className="flex-1">
                        <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] flex items-center gap-2">
                            {user.name}
                            {user.verified && <Star className="w-5 h-5 fill-[var(--primary)] text-[var(--primary)]" />}
                        </h1>
                        <p className="text-sm text-[var(--text-muted)] font-arabic-body">{user.email}</p>
                        <PhoneEditor user={user} onUpdated={updateUser} />
                        {stats && (
                            <div className="flex flex-wrap gap-3 mt-2 text-[11px] font-latin" data-testid="profile-stats">
                                <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><Package className="w-3.5 h-3.5" /> {stats.total_listings} {tr("إعلان")}</span>
                                <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> {stats.active_listings} {tr("نشط")}</span>
                                <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><Heart className="w-3.5 h-3.5" /> {stats.favorites_count}</span>
                                {stats.joined_at && (
                                    <span className="text-[var(--text-muted)] inline-flex items-center gap-1"><CalendarDays className="w-3.5 h-3.5" /> {tr("انضم في")} {new Date(stats.joined_at).toLocaleDateString()}</span>
                                )}
                            </div>
                        )}
                        <button onClick={togglePhoneVisibility} className="mt-2 text-[11px] font-arabic-body text-[var(--primary)] hover:underline" data-testid="toggle-phone-visibility">
                            <span className="inline-flex items-center gap-1">{user.show_phone === false ? <><PhoneOff className="w-3.5 h-3.5" /> {tr("الجوال مخفي - إظهار")}</> : <><Smartphone className="w-3.5 h-3.5" /> {tr("الجوال ظاهر - إخفاء")}</>}</span>
                        </button>
                    </div>
                    <button data-testid="profile-logout" onClick={async () => { await logout(); nav("/"); }} className="hidden sm:flex items-center gap-2 px-4 py-2 rounded-full bg-red-50 dark:bg-red-900/20 text-red-600 font-bold text-sm font-arabic">
                        <LogOut className="w-4 h-4" /> {t("logout")}
                    </button>
                </div>
                <div className="mt-5 grid grid-cols-3 gap-3 text-center">
                    <Stat label={tr("إعلاناتي")} value={myListings.length} />
                    <Stat label={tr("المفضلة")} value={favorites.length} />
                    {user.seller_trust?.score != null && <Stat label={tr("درجة الموثوقية")} value={user.seller_trust.score} />}
                </div>
            </div>

            {verification && (
                <div data-testid="profile-verification-card" className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)] mb-6 flex items-center gap-3">
                    <Shield className="w-6 h-6 text-[var(--primary)]" />
                    <div className="flex-1">
                        <h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("مستوى التوثيق")}</h3>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {verification.tier === "identity" ? tr("هوية موثّقة") : verification.tier === "contact" ? tr("جوال موثّق") : tr("غير موثّق")}
                            {verification.identity_expired ? ` · ${tr("انتهى توثيق الهوية")}` : verification.identity_expires_at ? ` · ${tr("توثيق الهوية سارٍ حتى")} ${new Date(verification.identity_expires_at).toLocaleDateString()}` : ""}
                        </p>
                    </div>
                </div>
            )}

            <Suspense fallback={null}><KycPanel /></Suspense>

            {/* Referral Card */}
            {referral && (
                <div className="bg-gradient-to-br from-[var(--primary)]/10 to-[var(--accent)]/10 rounded-3xl p-5 border border-[var(--primary)]/30 mb-6">
                    <div className="flex items-center gap-2 mb-3">
                        <Gift className="w-5 h-5 text-[var(--primary)]" />
                        <h3 className="font-arabic font-black text-base text-[var(--text)]">{t("referral_program")}</h3>
                        {referral.badge && <span className="ms-auto text-xs font-bold text-[var(--accent)] font-arabic">{referral.badge}</span>}
                    </div>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-3">{tr("ادعُ أصدقاءك واحصل على شارات موثّقة مجاناً")}</p>
                    <div className="flex items-center gap-2">
                        <div className="flex-1 bg-[var(--surface)] rounded-xl px-3 py-2 border border-[var(--border)] flex items-center justify-between">
                            <span className="font-mono font-black text-sm text-[var(--primary)]">{referral.code}</span>
                            <span className="text-xs text-[var(--text-muted)] font-arabic-body">{referral.invited_count} مدعو</span>
                        </div>
                        <button data-testid="copy-referral-btn" onClick={async () => {
                            const link = `${window.location.origin}/register?ref=${referral.code}`;
                            try {
                                if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
                                await navigator.clipboard.writeText(link);
                                toast.success(tr("تم نسخ رابط الدعوة ✅"));
                            } catch (_) { toast.error(tr("تعذر تنفيذ الإجراء")); }
                        }} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 py-2 font-arabic font-bold text-xs flex items-center gap-1">
                            <Copy className="w-3.5 h-3.5" /> {t("copy_link")}
                        </button>
                    </div>
                    {referral.next_milestone && (
                        <div className="mt-3 text-[10px] text-[var(--text-muted)] font-arabic-body">
                            بقي {referral.next_milestone - referral.invited_count} أصدقاء للوصول للمستوى التالي
                        </div>
                    )}
                </div>
            )}

            {coins && (
                <div data-testid="profile-coins-card" className="bg-gradient-to-br from-amber-50 to-yellow-50 dark:from-amber-900/20 dark:to-yellow-900/20 rounded-3xl p-5 border-2 border-amber-300/40 mb-6">
                    <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-2xl bg-amber-400/20 flex items-center justify-center"><Coins className="w-6 h-6 text-amber-600" /></div>
                        <div className="flex-1"><h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("Coins")}</h3><p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("تستخدم Coins لترويج إعلاناتك")}</p></div>
                        <strong className="font-latin text-xl text-amber-700 dark:text-amber-300">{Number(coins.balance || 0).toLocaleString()}</strong>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-arabic-body text-[var(--text-muted)]">
                        <span className="font-bold text-amber-700 dark:text-amber-300">{fill(tr("المستوى {level} من 4"), { level: coins.level || 1 })}</span>
                        {Number(coins.pending_coins) > 0 && <span>{fill(tr("Coins قيد الانتظار: {n}"), { n: Number(coins.pending_coins).toLocaleString() })}</span>}
                        {Number(coins.expiring_soon_amount) > 0 && <span className="text-amber-700 dark:text-amber-300 font-bold">{fill(tr("{amount} Coins تنتهي صلاحيتها قريباً"), { amount: Number(coins.expiring_soon_amount).toLocaleString() })}</span>}
                        <Link to="/wallet" data-testid="profile-wallet-link" className="ms-auto font-arabic font-bold text-[var(--primary)]">{tr("عرض المحفظة وكيف تكسب Coins")}</Link>
                    </div>
                </div>
            )}

            {/* Country switcher — bold card. The ONLY place to change country
                besides initial signup. Per UX spec, removed from topbar + post screen. */}
            <CountryCard />
            <ProfileLocationCard />

            {/* Premium locked notice */}
            <div className="bg-[var(--surface)] rounded-2xl p-3 border border-dashed border-[var(--border)] mb-4 text-center text-xs text-[var(--text-muted)] font-arabic-body">
                {t("premium_locked")}
            </div>

            {/* Quick menu — Settings / About / Terms / Contact / Logout */}
            <div className="bg-[var(--surface)] rounded-3xl border border-[var(--border)] mb-6 overflow-hidden">
                <Link to="/favorites" data-testid="menu-favorites" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Heart className="w-5 h-5 text-red-500" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("المفضلة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/price-alerts" data-testid="menu-price-alerts" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Bell className="w-5 h-5 text-amber-600" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("تنبيهات الأسعار")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/watchlist" data-testid="menu-watchlist" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Bell className="w-5 h-5 text-amber-600" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("قائمة المتابعة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/seller-dashboard" data-testid="menu-seller-dashboard" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><LayoutDashboard className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("لوحة البائع")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/my-reports" data-testid="menu-my-reports" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Flag className="w-5 h-5 text-[var(--warning)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("بلاغاتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/viewings" data-testid="menu-viewings" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><CalendarClock className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مواعيد المعاينة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/adjacent" data-testid="menu-adjacent" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><CalendarClock className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الحزم والحجز والإيجار والمقايضة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/trust" data-testid="menu-trust" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><CalendarClock className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مركز الثقة — التقييم الأعمى والجدية والتوثيق")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/offers" data-testid="menu-offers" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Tag className="w-5 h-5 text-[var(--accent)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("العروض والمفاوضات")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/following" data-testid="menu-following" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Users className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("متابعاتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/saved-searches" data-testid="menu-saved-searches" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Bookmark className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الأبحاث المحفوظة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/hidden-listings" data-testid="menu-hidden-listings" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><EyeOff className="w-5 h-5 text-[var(--text-muted)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الإعلانات المخفية")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/my-cars" data-testid="menu-my-cars" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Car className="w-5 h-5 text-sky-500" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("ملف سيارتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/seller-tools" data-testid="menu-seller-tools" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Settings className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("أدوات البائع والبحث")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/buy-requests" data-testid="menu-buy-requests" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Tag className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("طلبات الشراء")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/my-applications" data-testid="menu-my-applications" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><FileText className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("تقديماتي")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/guides" data-testid="menu-guides" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Info className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("أدلة الشراء الآمن")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/verify-seller" data-testid="menu-verify-seller" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Shield className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("التحقق من البائع")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/compare" data-testid="menu-compare" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Info className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مقارنة منصات الإعلانات المبوبة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/support" data-testid="menu-support" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors"><Mail className="w-5 h-5 text-[var(--primary)]" /><span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الدعم والمساعدة")}</span><ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" /></Link>
                <Link to="/wallet" data-testid="menu-wallet" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Coins className="w-5 h-5 text-[var(--accent)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("محفظتي")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/notifications" data-testid="menu-notifications" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Bell className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الإشعارات")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/settings" data-testid="menu-settings" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Settings className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الإعدادات")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                {isAdmin && (
                    <Link to="/admin" data-testid="menu-admin-dashboard" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] bg-[var(--accent)]/10 hover:bg-[var(--accent)]/20 transition-colors">
                        <Shield className="w-5 h-5 text-[var(--accent)]" />
                        <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{t("admin_panel")}</span>
                        <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                    </Link>
                )}
                {adminMfaRequired && (
                    <Link to="/settings?security=mfa" data-testid="menu-admin-mfa-required" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] bg-amber-500/10 hover:bg-amber-500/20 transition-colors">
                        <Shield className="w-5 h-5 text-amber-600" />
                        <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("فعّل التحقق بخطوتين للدخول إلى لوحة الإدارة")}</span>
                        <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                    </Link>
                )}
                <Link to="/about" data-testid="menu-about" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Info className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("عن التطبيق")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/safety" data-testid="menu-safety" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Shield className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("مركز السلامة")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/terms" data-testid="menu-terms" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <FileText className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("الشروط والأحكام")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/privacy" data-testid="menu-privacy" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Shield className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("سياسة الخصوصية")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <Link to="/contact" data-testid="menu-contact" className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)] hover:bg-[var(--surface-elevated)] transition-colors">
                    <Mail className="w-5 h-5 text-[var(--primary)]" />
                    <span className="flex-1 font-arabic font-bold text-sm text-[var(--text)]">{tr("تواصل معنا / الإعلان")}</span>
                    <ChevronLeft className="w-4 h-4 text-[var(--text-muted)]" />
                </Link>
                <button data-testid="menu-logout" onClick={async () => { await logout(); nav("/"); }} className="w-full flex items-center gap-3 px-4 py-3.5 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors text-red-600">
                    <LogOut className="w-5 h-5" />
                    <span className="flex-1 font-arabic font-bold text-sm text-start">{tr("تسجيل الخروج")}</span>
                </button>
            </div>

            <ResendVerificationButton />
            <PriceAlertsPanel />
            <ReferralLeaderboard />
            <VoiceCallHistoryPanel />
            <StorefrontSettingsForm />
            <AiAssistantHistoryPanel />

            {/* Download App card — adaptive: highlights the user's platform store */}
            <DownloadAppCard />

            <div className="flex gap-2 mb-4">
                <button data-testid="tab-listings" onClick={() => setTab("listings")} className={`flex-1 sm:flex-none px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center justify-center gap-2 ${tab === "listings" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"}`}>
                    <ListIcon className="w-4 h-4" /> {t("my_listings")}
                </button>
                <button data-testid="tab-favorites" onClick={() => setTab("favorites")} className={`flex-1 sm:flex-none px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center justify-center gap-2 ${tab === "favorites" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"}`}>
                    <Heart className="w-4 h-4" /> {t("favorites")}
                </button>
                <button data-testid="tab-offers" onClick={() => setTab("offers")} className={`flex-1 sm:flex-none px-5 py-2.5 rounded-full font-arabic font-bold text-sm flex items-center justify-center gap-2 ${tab === "offers" ? "bg-[var(--accent)] text-[var(--secondary)]" : "bg-[var(--surface)] text-[var(--text)] border border-[var(--border)]"}`}>
                    <Tag className="w-4 h-4" /> {tr("العروض")}
                </button>
            </div>

            {boostListing && <Suspense fallback={null}><FeatureBoostDialog listingId={boostListing.id} products={boostProducts} onClose={() => setBoostListing(null)} onDone={handleBoostDone} /></Suspense>}
            {boostMessage && <div role="status" className="mb-3 p-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-xs font-arabic-body text-[var(--text-muted)]">{boostMessage}</div>}
            {tab === "listings" ? (
                myListings.length === 0 ? (
                    <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)]">
                        <p className="text-[var(--text-muted)] font-arabic-body mb-3">{tr("لم تنشر أي إعلان بعد")}</p>
                        <Link to="/post" data-testid="profile-post-cta" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 rounded-full font-arabic font-bold text-sm">{t("cta_post")}</Link>
                    </div>
                ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        {myListings.map((l) => (
                            <div key={l.id} className="relative group">
                                <ListingCard listing={l} compact />
                                <div className="mt-1 px-1 flex items-center justify-between gap-2 text-[10px] font-arabic-body text-[var(--text-muted)]" data-testid={`my-listing-meta-${l.id}`}>
                                    <span className="truncate">{l.subcategory_label || l.category_label || tr("إعلان")}</span>
                                    <span className={`shrink-0 rounded-full px-1.5 py-0.5 font-bold ${l.status === "active" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : l.status === "sold" ? "bg-sky-500/10 text-sky-700 dark:text-sky-300" : "bg-amber-500/10 text-amber-700 dark:text-amber-300"}`}>{l.status_label || tr("قيد المراجعة")}</span>
                                </div>
                                <div className="absolute inset-x-2 bottom-6 z-10 flex gap-1.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                                    {l.is_boosted ? <button data-testid={`unboost-listing-${l.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); unboostListing(l); }} className="flex-1 bg-amber-500 text-white px-2 py-1.5 rounded-lg text-[10px] font-arabic font-bold text-center inline-flex items-center justify-center gap-1"><Star className="w-3 h-3 fill-current" />{tr("مُروَّج")} · {tr("إلغاء الترويج")}</button> : <button data-testid={`boost-listing-${l.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setBoostListing(l); }} className="flex-1 bg-[var(--primary)] text-[var(--primary-fg)] px-2 py-1.5 rounded-lg text-[10px] font-arabic font-bold inline-flex items-center justify-center gap-1"><Sparkles className="w-3 h-3" />{tr("رَوِّج")}</button>}
                                </div>
                                <button data-testid={`del-listing-${l.id}`} onClick={() => removeListing(l.id)} className="absolute top-2 left-2 z-20 w-8 h-8 bg-red-500 text-white rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        ))}
                    </div>
                )
            ) : tab === "favorites" ? (
                favorites.length === 0 ? (
                    <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)]">
                        <p className="text-[var(--text-muted)] font-arabic-body">{tr("لا توجد إعلانات في المفضلة")}</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        {favorites.map((l) => <ListingCard key={l.id} listing={l} compact />)}
                    </div>
                )
            ) : (
                offers.length === 0 ? (
                    <div className="bg-[var(--surface)] rounded-2xl p-8 text-center border border-[var(--border)]">
                        <Tag className="w-8 h-8 mx-auto mb-2 text-[var(--text-muted)]" />
                        <p className="text-[var(--text-muted)] font-arabic-body">{tr("لا توجد عروض أسعار بعد")}</p>
                    </div>
                ) : (
                    <div className="space-y-3">
                        {offers.map((offer) => (
                            <Link key={offer.id} to={`/listing/${offer.listing_id}`} className="flex items-center gap-3 bg-[var(--surface)] rounded-2xl p-3 border border-[var(--border)] hover:border-[var(--primary)] transition-colors">
                                {offer.listing?.images?.[0] ? <img src={offer.listing.images[0]} alt={offer.listing?.title || ""} loading="lazy" decoding="async" width={64} height={64} className="w-16 h-16 rounded-xl object-cover" /> : <div className="w-16 h-16 rounded-xl bg-[var(--surface-elevated)] flex items-center justify-center"><Tag className="w-5 h-5 text-[var(--primary)]" /></div>}
                                <div className="flex-1 min-w-0">
                                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{offer.listing?.title || tr("إعلان غير متاح")}</div>
                                    <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">{offer.is_seller ? tr("عرض وارد") : tr("عرضي")} · {Number(offer.amount).toLocaleString()} {offer.currency || ""}</div>
                                    {offer.expires_at && !["accepted", "rejected", "expired"].includes(offer.status) && <div className="text-[10px] text-amber-600 font-arabic-body">{tr("ينتهي")}: {new Date(offer.expires_at).toLocaleString()}</div>}
                                </div>
                                <div className="flex flex-col items-end gap-1.5">
                                    <span className={`text-[10px] font-arabic font-bold rounded-full px-2 py-1 ${offer.status === "accepted" ? "bg-emerald-100 text-emerald-700" : offer.status === "rejected" || offer.status === "expired" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>{offer.status === "accepted" ? tr("مقبول") : offer.status === "rejected" ? tr("مرفوض") : offer.status === "expired" ? tr("منتهي") : offer.status === "countered" ? tr("عرض مضاد") : tr("قيد المراجعة")}</span>
                                    {offer.is_seller && offer.status === "pending" && (
                                        <div className="flex gap-1">
                                            <button type="button" data-testid={`accept-offer-${offer.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); decideOffer(offer, "accept"); }} disabled={offerBusy === offer.id} className="text-[10px] bg-emerald-600 text-white rounded-lg px-2 py-1 font-arabic font-bold disabled:opacity-50">{tr("قبول")}</button>
                                            <button type="button" data-testid={`counter-offer-${offer.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); decideOffer(offer, "counter"); }} disabled={offerBusy === offer.id} className="text-[10px] bg-amber-100 text-amber-700 rounded-lg px-2 py-1 font-arabic font-bold disabled:opacity-50">{tr("عرض مضاد")}</button>
                                            <button type="button" data-testid={`reject-offer-${offer.id}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); decideOffer(offer, "reject"); }} disabled={offerBusy === offer.id} className="text-[10px] bg-red-100 text-red-700 rounded-lg px-2 py-1 font-arabic font-bold disabled:opacity-50">{tr("رفض")}</button>
                                        </div>
                                    )}
                                </div>
                            </Link>
                        ))}
                    </div>
                )
            )}
        </div>
    );
}

function Stat({ label, value }) {
    return (
        <div className="bg-[var(--surface-elevated)] rounded-2xl p-3 border border-[var(--border)]">
            <div className="font-latin font-black text-xl text-[var(--primary)]">{value}</div>
            <div className="text-xs text-[var(--text-muted)] font-arabic-body">{label}</div>
        </div>
    );
}

function PhoneEditor({ user, onUpdated }) {
    const [editing, setEditing] = useState(false);
    const [phone, setPhone] = useState(user.phone || "");
    const [code, setCode] = useState("");
    const [stage, setStage] = useState("entry");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const display = user.phone_full || user.phone;
    const verified = Boolean(user.phone_verified);

    const start = async () => {
        const clean = phone.trim().replace(/[^\d+]/g, "");
        if (clean.replace(/\D/g, "").length < 6) return setError(tr("أدخل رقم هاتف صالحًا"));
        setBusy(true); setError("");
        try {
            await api.post("/auth/phone-verification/start", { phone: clean, country_code: user.country_code });
            setStage("confirm");
        } catch (e) { setError(e.response?.data?.detail || tr("تعذر إرسال رمز التحقق")); }
        finally { setBusy(false); }
    };
    const confirm = async () => {
        if (!/^\d{4,10}$/.test(code.trim())) return setError(tr("أدخل رمز التحقق الصحيح"));
        setBusy(true); setError("");
        try {
            const { data } = await api.post("/auth/phone-verification/confirm", { phone, code: code.trim(), country_code: user.country_code });
            onUpdated?.(data.user || { phone, phone_verified: true });
            setEditing(false); setStage("entry"); setCode("");
        } catch (e) { setError(e.response?.data?.detail || tr("تعذر تأكيد رمز التحقق")); }
        finally { setBusy(false); }
    };

    if (editing) return (
        <div className="mt-2 max-w-sm space-y-2">
            <div className="flex items-center gap-2">
                <span className="text-sm font-bold font-latin shrink-0 text-[var(--text-muted)]">{user.country_code === "EG" ? "+20" : user.country_code === "AE" ? "+971" : user.country_code === "KW" ? "+965" : user.country_code === "QA" ? "+974" : user.country_code === "BH" ? "+973" : user.country_code === "OM" ? "+968" : user.country_code === "SA" ? "+966" : ""}</span>
                <input aria-label={tr("رقم الجوال")} data-testid="profile-phone-input" type="tel" inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+]/g, ""))} placeholder="5xxxxxxxx" disabled={stage === "confirm" || busy} className="flex-1 bg-[var(--surface-elevated)] rounded-lg px-3 py-1.5 text-sm border border-[var(--primary)] outline-none font-latin tracking-wider disabled:opacity-60" autoFocus />
                {stage === "entry" && <button data-testid="profile-phone-start" onClick={start} disabled={busy} className="bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-1.5 rounded-lg text-xs font-arabic font-bold disabled:opacity-50">{busy ? "..." : tr("إرسال الرمز")}</button>}
            </div>
            {stage === "confirm" && <div className="flex items-center gap-2"><input aria-label={tr("رمز التحقق")} data-testid="profile-phone-code" type="text" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder={tr("رمز التحقق")} className="flex-1 bg-[var(--surface-elevated)] rounded-lg px-3 py-1.5 text-sm border border-[var(--primary)] outline-none font-latin tracking-wider" /><button data-testid="profile-phone-confirm" onClick={confirm} disabled={busy} className="bg-emerald-600 text-white px-3 py-1.5 rounded-lg text-xs font-arabic font-bold disabled:opacity-50">{busy ? "..." : tr("تأكيد")}</button></div>}
            {error && <p className="text-[11px] font-arabic-body text-red-600">{error}</p>}
            <button onClick={() => { setEditing(false); setPhone(user.phone || ""); setStage("entry"); setCode(""); setError(""); }} className="text-[var(--text-muted)] text-xs font-arabic">{tr("إلغاء")}</button>
        </div>
    );
    return <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1 flex items-center gap-2 flex-wrap">
        {display ? <><span className="font-latin tracking-wider">{display}</span><span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${verified ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>{verified ? tr("موثّق") : tr("غير موثّق")}</span>{user.city && <span> • {user.city}</span>}</> : <span className="text-amber-700 dark:text-amber-400">{tr("لم يتم إضافة رقم جوال")}</span>}
        <button data-testid="profile-phone-edit" onClick={() => setEditing(true)} className="inline-flex items-center gap-1 text-[var(--primary)] hover:underline text-[10px] font-arabic font-bold"><Edit3 className="w-3 h-3" /> {verified ? tr("تعديل الرقم") : tr("إضافة وتوثيق الجوال")}</button>
    </p>;
}

function PwaInstallButton() {
    const pwaInstallEnabled = useFeatureFlag("pwa_install");
    const [installPrompt, setInstallPrompt] = useState(() => typeof window === "undefined" ? null : window.__harajPwaInstallPrompt || null);
    const [standalone, setStandalone] = useState(() => typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true));

    useEffect(() => {
        const syncInstallability = () => setInstallPrompt(window.__harajPwaInstallPrompt || null);
        const installed = () => { setInstallPrompt(null); setStandalone(true); };
        window.addEventListener("harajpwa:installable", syncInstallability);
        window.addEventListener("harajpwa:installed", installed);
        return () => {
            window.removeEventListener("harajpwa:installable", syncInstallability);
            window.removeEventListener("harajpwa:installed", installed);
        };
    }, []);

    const install = async () => {
        if (!installPrompt) return;
        installPrompt.prompt();
        await installPrompt.userChoice.catch(() => null);
        setInstallPrompt(null);
    };

    if (!pwaInstallEnabled || standalone) return null;
    if (installPrompt) return <button type="button" data-testid="pwa-install-button" onClick={install} className="w-full flex items-center justify-center gap-2 py-3 rounded-2xl border border-[var(--primary)] text-[var(--primary)] bg-[var(--primary)]/5 font-arabic font-bold text-sm mb-3 hover:bg-[var(--primary)]/10"><DownloadIcon className="w-4 h-4" />{tr("تثبيت نسخة الويب على جهازك")}</button>;
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent || "");
    return isIOS ? <p className="mb-3 text-[11px] text-[var(--text-muted)] font-arabic-body">{tr("للتثبيت على iPhone أو iPad، افتح زر المشاركة في Safari ثم اختر «إضافة إلى الشاشة الرئيسية». ")}</p> : null;
}

/**
 * DownloadAppCard
 * - Always visible on Profile (web & PWA).
 * - Auto-detects user's platform and highlights matching store with a big
 *   primary CTA. Other platforms are shown as smaller secondary icons.
 * - On desktop, all three icons render equally — the user picks the device.
 * - Each button opens the store URL from `STORE_URLS` (env-configured).
 *   If the URL is empty, the button is greyed and shows "قريباً".
 */
function DownloadAppCard() {
    const platform = detectPlatform();
    const isMobile = platform === "ios" || platform === "android" || platform === "huawei";
    const stores = [
        { key: "appstore", label: "App Store", sub: "iOS", url: STORE_URLS.appstore, Icon: Apple, match: platform === "ios" },
        { key: "playstore", label: "Google Play", sub: "Android", url: STORE_URLS.playstore, Icon: Smartphone, match: platform === "android" },
        { key: "appgallery", label: "AppGallery", sub: "Huawei", url: STORE_URLS.appgallery, Icon: Globe, match: platform === "huawei" },
    ];
    const primary = isMobile ? stores.find(s => s.match) : null;
    const others = isMobile && primary ? stores.filter(s => s.key !== primary.key) : stores;

    const open = (s) => {
        if (!s.url) return;
        window.location.assign(s.url);
    };

    return (
        <div data-testid="profile-download-card" className="bg-gradient-to-br from-[var(--primary)]/10 via-[var(--surface)] to-[var(--accent)]/10 rounded-3xl border border-[var(--primary)]/30 p-5 mb-6">
            <div className="flex items-center gap-2 mb-3">
                <DownloadIcon className="w-5 h-5 text-[var(--primary)]" />
                <h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("حمّل التطبيق")}</h3>
            </div>
            <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-4">{tr("تجربة أسرع، إشعارات فورية، ومميزات حصرية على الجوال.")}</p>
            <PwaInstallButton />

            {primary && (
                <button
                    data-testid={`download-primary-${primary.key}`}
                    onClick={() => open(primary)}
                    disabled={!primary.url}
                    className={`w-full flex items-center justify-center gap-3 py-3.5 rounded-2xl font-arabic font-black text-sm mb-3 transition-all ${primary.url ? "bg-[var(--primary)] text-[var(--primary-fg)] hover:scale-[1.02] active:scale-95 shadow-lg shadow-[var(--primary)]/30" : "bg-[var(--surface-elevated)] text-[var(--text-muted)] cursor-not-allowed"}`}
                >
                    <primary.Icon className="w-5 h-5" />
                    {primary.url ? `${tr("نزّل من")} ${primary.label}` : `${primary.label} — ${tr("قريباً")}`}
                </button>
            )}

            <div className={`grid ${primary ? "grid-cols-2" : "grid-cols-3"} gap-2`}>
                {others.map(s => (
                    <button
                        key={s.key}
                        data-testid={`download-store-${s.key}`}
                        onClick={() => open(s)}
                        disabled={!s.url}
                        className={`flex flex-col items-center gap-1 px-3 py-3 rounded-2xl border transition-all ${s.url ? "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--primary)] hover:bg-[var(--primary)]/5" : "border-[var(--border)] bg-[var(--surface-elevated)] opacity-60 cursor-not-allowed"}`}
                    >
                        <s.Icon className="w-5 h-5 text-[var(--text)]" />
                        <span className="text-[11px] font-arabic font-bold text-[var(--text)]">{s.label}</span>
                        <span className="text-[10px] text-[var(--text-muted)]">{s.url ? s.sub : tr("قريباً")}</span>
                    </button>
                ))}
            </div>
        </div>
    );
}

