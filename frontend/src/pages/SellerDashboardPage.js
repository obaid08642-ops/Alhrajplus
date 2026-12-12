import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
    Coins, Eye, Flag, Gauge, Heart, LayoutDashboard, MessageCircle,
    RefreshCw, Tag,
} from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr } from "@/contexts/I18nContext";
import {
    AppealBlock, ReconfirmPrompt, useDateFmt,
} from "@/components/seller/SellerOpsBits";
import { DASHBOARD_BUCKET_LABELS, labelKey } from "@/lib/sellerOps";
import SellerFeaturePanels from "@/components/SellerFeaturePanels";

// Batch 3 slice B: seller dashboard (GET /seller/dashboard) — stats,
// quality average and the three action lists (expiring, reconfirm-due,
// rejected + appeal). Country-isolated: every read carries the active
// country and the server refuses a foreign one.

function Stat({ icon: Icon, label, value, sub, to }) {
    const body = (
        <>
            <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="text-[11px] font-arabic-body truncate">{label}</span>
            </div>
            <div className="font-latin font-black text-xl text-[var(--text)] mt-1">{value}</div>
            {sub ? <div className="text-[11px] font-arabic-body text-[var(--text-muted)] mt-0.5">{sub}</div> : null}
        </>
    );
    const cls = "rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 block";
    return to ? <Link to={to} className={`${cls} hover:border-[var(--primary)] transition-colors`}>{body}</Link>
        : <div className={cls}>{body}</div>;
}

function Section({ title, testId, children }) {
    return (
        <section data-testid={testId} className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-3">
            <h2 className="font-arabic font-black text-base text-[var(--text)]">{title}</h2>
            {children}
        </section>
    );
}

const num = (v) => Number(v || 0).toLocaleString();

export default function SellerDashboardPage() {
    const { user, loading } = useAuth();
    const { country } = useCountry();
    const nav = useNavigate();
    const fmt = useDateFmt();
    const [data, setData] = useState(null);
    const [due, setDue] = useState([]);
    const [dueTotal, setDueTotal] = useState(0);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!loading && !user) nav("/login");
    }, [loading, user, nav]);

    const load = useCallback(async () => {
        if (!user) return;
        setBusy(true); setError("");
        try {
            const [dash, dueRes] = await Promise.all([
                api.get("/seller/dashboard", { params: { country_code: country } }),
                api.get("/listings/reconfirm-due", { params: { country_code: country } })
                    .catch(() => ({ data: { items: [] } })),
            ]);
            setData(dash.data || null);
            setDue(Array.isArray(dueRes.data?.items) ? dueRes.data.items : []);
            setDueTotal(Number(dueRes.data?.total
                ?? (Array.isArray(dueRes.data?.items) ? dueRes.data.items.length : 0)));
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || tr("تعذر تحميل البيانات"));
        } finally { setBusy(false); }
    }, [user, country]);
    useEffect(() => { load(); }, [load]);

    const listings = data?.listings || {};
    const quality = listings.quality || {};
    const offers = data?.offers || {};
    const chats = data?.chats || {};
    const coins = data?.coins || {};
    const reports = data?.reports_on_my_listings || {};
    const lists = data?.action_lists || {};
    const buckets = ["active", "pending", "paused", "sold", "expired", "rejected", "other"]
        .filter((b) => Number(listings[b] || 0) > 0 || b === "active");

    return (
        <main className="max-w-6xl mx-auto px-3 sm:px-6 py-5 pb-28" data-testid="seller-dashboard">
            <div className="flex items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0">
                        <LayoutDashboard className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                        <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] truncate">{tr("لوحة البائع")}</h1>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("البيانات مرتبطة بالدولة المختارة")}: {country}</p>
                    </div>
                </div>
                <button type="button" onClick={load} disabled={busy} aria-label={tr("تحديث")}
                    className="p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] disabled:opacity-50">
                    <RefreshCw className={`w-4 h-4 ${busy ? "animate-spin" : ""}`} />
                </button>
            </div>

            {error && (
                <div className="mb-4 rounded-2xl border border-[var(--danger)]/40 bg-[var(--danger)]/5 text-[var(--danger)] p-4 text-sm font-arabic-body flex justify-between gap-3" role="alert">
                    <span>{error}</span>
                    <button type="button" onClick={load} className="underline font-bold shrink-0">{tr("إعادة المحاولة")}</button>
                </div>
            )}
            {busy && !data ? (
                <div className="py-20 text-center text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div>
            ) : data && (
                <div className="space-y-5">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        <Stat icon={LayoutDashboard} label={tr("إعلاناتي")} value={num(listings.total)}
                            sub={buckets.map((b) => `${tr(labelKey(DASHBOARD_BUCKET_LABELS, b))} ${num(listings[b])}`).join(" · ")}
                            to="/my-listings" />
                        <Stat icon={Eye} label={tr("المشاهدات")} value={num(listings.views_active)}
                            sub={`${tr("إجمالي المشاهدات")}: ${num(listings.views_total)}`} />
                        <Stat icon={Heart} label={tr("المفضلة")} value={num(listings.favorites_active)}
                            sub={tr("على إعلاناتك النشطة")} />
                        <Stat icon={Gauge} label={tr("جودة الإعلان")}
                            value={quality.average != null ? `${quality.average}/100` : "—"}
                            sub={quality.scored
                                ? `${tr("متوسط")} ${num(quality.scored)} ${tr("إعلان")}${quality.unscored ? ` · ${num(quality.unscored)} ${tr("بلا درجة بعد")}` : ""}`
                                : tr("لا درجات بعد — انشر إعلانًا لتظهر درجته")} />
                        <Stat icon={Tag} label={tr("العروض")} value={num(offers.actionable)}
                            sub={`${tr("بانتظار ردك")} · ${tr("قيد المراجعة")} ${num(offers.pending)}`}
                            to="/offers" />
                        <Stat icon={MessageCircle} label={tr("المحادثات")} value={num(chats.unread)}
                            sub={`${tr("رسائل غير مقروءة")} · ${num(chats.conversations)} ${tr("محادثة")}`}
                            to="/chat" />
                        <Stat icon={Coins} label={tr("النقاط")} value={num(coins.balance)}
                            sub={`${tr("المستوى")} ${num(coins.level)} · ${tr("مُروَّج الآن")} ${num(coins.featured_active)}/${num(coins.featured_limit)}`}
                            to="/wallet" />
                        <Stat icon={Flag} label={tr("بلاغات على إعلاناتي")} value={num(reports.open)}
                            sub={`${tr("مفتوحة")} · ${tr("تم اتخاذ إجراء")} ${num(reports.action_taken)} · ${tr("لا مخالفة")} ${num(reports.no_violation)}`} />
                    </div>

                    {due.length > 0 && (
                        <Section title={`${tr("تأكيد التوفر")} (${num(Math.max(dueTotal, due.length))})`} testId="dashboard-reconfirm">
                            <div className="space-y-3">
                                {due.map((item) => (
                                    <div key={item.id} className="space-y-2">
                                        <Link to={`/listing/${item.id}`} className="font-arabic font-bold text-sm text-[var(--text)] hover:text-[var(--primary)] block truncate">
                                            {item.title || tr("إعلان")}
                                        </Link>
                                        <ReconfirmPrompt item={item}
                                            onDone={(id) => { setDue((rows) => rows.filter((r) => r.id !== id)); setDueTotal((n) => Math.max(0, n - 1)); }} />
                                    </div>
                                ))}
                            </div>
                        </Section>
                    )}

                    {(lists.expiring_soon || []).length > 0 && (
                        <Section title={`${tr("تنتهي قريبًا")} (${num(listings.expiring_soon_count)})`} testId="dashboard-expiring">
                            <ul className="space-y-2">
                                {lists.expiring_soon.map((item) => (
                                    <li key={item.id} className="flex flex-wrap items-center gap-2 text-sm">
                                        <Link to={`/listing/${item.id}`} className="font-arabic font-bold text-[var(--text)] hover:text-[var(--primary)] truncate flex-1 min-w-0">
                                            {item.title || tr("إعلان")}
                                        </Link>
                                        <span className="text-xs font-arabic-body text-[var(--warning)] font-bold">
                                            {item.days_left != null ? `${tr("ينتهي خلال")} ${item.days_left} ${tr("يوم")}` : fmt(item.expires_at)}
                                        </span>
                                        <Link to="/my-listings" className="text-xs font-arabic font-bold text-[var(--primary)] hover:underline">
                                            {tr("تجديد الإعلان")}
                                        </Link>
                                    </li>
                                ))}
                            </ul>
                        </Section>
                    )}

                    {(lists.rejected || []).length > 0 && (
                        <Section title={`${tr("إعلانات مرفوضة")}${data.appeals?.pending ? ` · ${tr("استئنافات قيد المراجعة")}: ${num(data.appeals.pending)}` : ""}`}
                            testId="dashboard-rejected">
                            <div className="space-y-3">
                                {lists.rejected.map((item) => (
                                    <div key={item.id} className="space-y-2">
                                        <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{item.title || tr("إعلان")}</div>
                                        <AppealBlock listing={{ ...item, status: "rejected" }} onDone={load} />
                                    </div>
                                ))}
                            </div>
                        </Section>
                    )}

                    <SellerFeaturePanels country={country} userId={user?.id} />

                    {due.length === 0 && !(lists.expiring_soon || []).length
                        && !(lists.rejected || []).length && (
                        <div className="rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-8 text-center">
                            <p className="font-arabic font-bold text-[var(--text)]">{tr("لا إجراءات مطلوبة الآن — إعلاناتك بحالة جيدة.")}</p>
                            <Link to="/post" className="inline-flex mt-4 px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                                {tr("انشر إعلانًا جديدًا")}
                            </Link>
                        </div>
                    )}
                </div>
            )}
        </main>
    );
}
