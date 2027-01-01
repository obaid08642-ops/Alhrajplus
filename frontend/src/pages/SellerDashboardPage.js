import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
    Eye, Flag, Gauge, Heart, LayoutDashboard, MessageCircle,
    MessagesSquare, RefreshCw, Star, Tag, Users,
} from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import SessionUnknownCard from "@/components/account/SessionUnknownCard";
import { tr } from "@/contexts/I18nContext";
import {
    AppealBlock, ReconfirmPrompt, useDateFmt,
} from "@/components/seller/SellerOpsBits";
import {
    ATTENTION_REASON_LABELS, DASHBOARD_BUCKET_LABELS,
    PROFILE_ITEM_LABELS, labelKey,
} from "@/lib/sellerOps";
import SellerFeaturePanels from "@/components/SellerFeaturePanels";
import SellerS20Panels from "@/components/SellerS20Panels";
import AnimatedNumber from "@/components/ui/AnimatedNumber";
// Journey merge: the former /seller-tools page is a section of this
// dashboard (one seller surface instead of dashboard + tools + menu
// rows for both). Lazy so its chunk loads only with the dashboard.
const SellerToolsSection = lazy(() => import("@/pages/ReauditGapsPage"));

// Batch 3 slice B: seller dashboard (GET /seller/dashboard) — stats,
// quality average and the three action lists (expiring, reconfirm-due,
// rejected + appeal). Country-isolated: every read carries the active
// country and the server refuses a foreign one.

function Stat({ icon: Icon, label, value, numericValue, sub, to }) {
    const body = (
        <>
            <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
                <Icon className="w-4 h-4 shrink-0" />
                <span className="text-[12px] font-arabic-body truncate">{label}</span>
            </div>
            <div className="font-latin font-black text-xl text-[var(--text)] mt-1">{Number.isFinite(numericValue)
                ? <AnimatedNumber value={numericValue} eager animateFrom={0} />
                : value}</div>
            {sub ? <div className="text-[12px] font-arabic-body text-[var(--text-muted)] mt-0.5">{sub}</div> : null}
        </>
    );
    const cls = "shaary-card-enter rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 block min-h-[44px]";
    return to ? <Link to={to} className={`${cls} hover:border-[var(--primary)] transition-colors`}>{body}</Link>
        : <div className={cls}>{body}</div>;
}

function Section({ title, testId, children }) {
    return (
        <section id={testId} data-testid={testId} className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-3">
            <h2 className="font-arabic font-black text-base text-[var(--text)]">{title}</h2>
            {children}
        </section>
    );
}


const BAD_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const field = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };
const cleanText = (v, max) => {
    const s = typeof v === "string" ? v
        : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    return s.replace(BAD_CHARS, "").slice(0, max);
};
const safeId = (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
    if (typeof v !== "string") return null;
    const s = v.trim();
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(s)
        && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null;
};
const strictCount = (v, fallback = 0) => {
    const n = typeof v === "number" ? v
        : typeof v === "string" && /^\d{1,15}$/.test(v.trim()) ? Number(v.trim()) : NaN;
    return Number.isFinite(n) && n >= 0 ? Math.min(1000000000, Math.floor(n)) : fallback;
};
const safeCountry = (v) => (typeof v === "string" && /^[A-Za-z]{2}$/.test(v.trim())
    ? v.trim().toUpperCase() : "");
const errorText = (e, fallback) => {
    const detail = field(field(field(e, "response"), "data"), "detail");
    let msg = "";
    try { msg = cleanText(formatApiError(detail), 500).trim(); } catch (_) { msg = ""; }
    return msg || cleanText(detail, 500).trim() || fallback;
};
const shallowClean = (row) => {
    let copy;
    try { copy = { ...row }; } catch (_) { return null; }
    for (const k of Object.keys(copy)) {
        const v = copy[k];
        if (typeof v === "string") copy[k] = cleanText(v, 5000);
        else if (Array.isArray(v)) { try { copy[k] = v.slice(0, 50); } catch (_) { copy[k] = []; } }
    }
    return copy;
};
const cleanRows = (items, cleanOne, max) => {
    if (!Array.isArray(items)) return [];
    const out = []; const seen = new Set();
    let list; try { list = items.slice(0, max * 2); } catch (_) { return []; }
    for (const item of list) {
        if (out.length >= max) break;
        let row = null;
        try { row = cleanOne(item); } catch (_) { row = null; }
        if (!row || seen.has(String(row.id))) continue;
        seen.add(String(row.id)); out.push(row);
    }
    return out;
};
const validDateText = (v) => {
    const s = cleanText(v, 64).trim();
    if (!s) return "";
    const d = new Date(s);
    return Number.isFinite(d.getTime()) ? s : "";
};

const num = (v) => strictCount(v).toLocaleString();
const countFields = (o, keys) => {
    const out = {};
    for (const k of keys) out[k] = strictCount(field(o, k));
    return out;
};
const cleanListingRow = (r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    const id = safeId(field(r, "id"));
    if (id == null) return null;
    const copy = shallowClean(r);
    if (!copy) return null;
    const daysRaw = field(r, "days_left");
    const days = typeof daysRaw === "string" && /^\d{1,6}$/.test(daysRaw.trim())
        ? Number(daysRaw.trim()) : daysRaw;
    return { ...copy, id,
        title: cleanText(field(r, "title"), 300),
        status: cleanText(field(r, "status"), 64),
        days_left: typeof days === "number" && Number.isFinite(days) && days >= 0
            ? Math.min(36500, Math.floor(days)) : null,
        expires_at: validDateText(field(r, "expires_at")) };
};
const cleanDashboard = (d) => {
    if (!d || typeof d !== "object" || Array.isArray(d)) return null;
    const listingsRaw = field(d, "listings");
    const qualityRaw = field(listingsRaw, "quality");
    const avgRaw = field(qualityRaw, "average");
    const avg = typeof avgRaw === "string" && /^\d{1,3}(\.\d{1,2})?$/.test(avgRaw.trim())
        ? Number(avgRaw.trim()) : avgRaw;
    const listsRaw = field(d, "action_lists");
    return {
        listings: { ...countFields(listingsRaw,
            ["total", "active", "pending", "paused", "sold", "expired", "rejected", "other",
             "views_active", "views_total", "favorites_active", "expiring_soon_count"]),
            quality: {
                average: typeof avg === "number" && Number.isFinite(avg) && avg >= 0 && avg <= 100
                    ? Math.round(avg * 10) / 10 : null,
                scored: strictCount(field(qualityRaw, "scored")),
                unscored: strictCount(field(qualityRaw, "unscored")) } },
        offers: countFields(field(d, "offers"), ["actionable", "pending"]),
        chats: countFields(field(d, "chats"), ["unread", "conversations"]),
        reports_on_my_listings: countFields(field(d, "reports_on_my_listings"),
            ["open", "action_taken", "no_violation"]),
        appeals: countFields(field(d, "appeals"), ["pending"]),
        awaiting_reply: countFields(field(d, "awaiting_reply"),
            ["questions", "comments", "total"]),
        rating: (() => { const r = field(d, "rating");
            const a = field(r, "average");
            const n = typeof a === "string" && /^\d(\.\d{1,2})?$/.test(a.trim())
                ? Number(a.trim()) : a;
            return { average: typeof n === "number" && Number.isFinite(n)
                        && n >= 1 && n <= 5 ? Math.round(n * 10) / 10 : null,
                     count: strictCount(field(r, "count")) }; })(),
        followers: strictCount(field(d, "followers")),
        profile_completeness: (() => { const pc = field(d, "profile_completeness");
            const score = field(pc, "score");
            return { score: typeof score === "number" && Number.isFinite(score)
                        && score >= 0 && score <= 100 ? Math.round(score) : null,
                missing: (Array.isArray(field(pc, "missing")) ? field(pc, "missing") : [])
                    .filter((k) => labelKey(PROFILE_ITEM_LABELS, k)).slice(0, 10) }; })(),
        action_lists: {
            expiring_soon: cleanRows(field(listsRaw, "expiring_soon"), cleanListingRow, 50),
            awaiting_reply: cleanRows(field(listsRaw, "awaiting_reply"), (r) => {
                if (!r || typeof r !== "object" || Array.isArray(r)) return null;
                const id = safeId(field(r, "id"));
                const listingId = safeId(field(r, "listing_id"));
                const kind = field(r, "kind");
                if (id == null || listingId == null
                    || (kind !== "question" && kind !== "comment")) return null;
                return { id, listing_id: listingId, kind,
                    title: cleanText(field(r, "title"), 300),
                    body: cleanText(field(r, "body"), 500) };
            }, 50),
            needs_attention: cleanRows(field(listsRaw, "needs_attention"), (r) => {
                if (!r || typeof r !== "object" || Array.isArray(r)) return null;
                const id = safeId(field(r, "id")); if (id == null) return null;
                return { id, title: cleanText(field(r, "title"), 300),
                    reasons: (Array.isArray(field(r, "reasons")) ? field(r, "reasons") : [])
                        .filter((k) => labelKey(ATTENTION_REASON_LABELS, k)).slice(0, 5) };
            }, 50),
            rejected: cleanRows(field(listsRaw, "rejected"), cleanListingRow, 50) } };
};


export default function SellerDashboardPage() {
    // /seller-tools redirects here with #seller-tools: land on the
    // section, not the dashboard top (ScrollToTop skips hash intent).
    useEffect(() => {
        if (typeof window === "undefined" || window.location.hash !== "#seller-tools") return undefined;
        const t = setTimeout(() => {
            document.getElementById("seller-tools")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 350);
        return () => clearTimeout(t);
    }, []);
    const { user, loading, sessionState } = useAuth();
    const nav = useNavigate();
    const fmt = useDateFmt();
    const [data, setData] = useState(null);
    const [due, setDue] = useState([]);
    const [dueTotal, setDueTotal] = useState(0);
    const [busy, setBusy] = useState(true);
    const [listLimit, setListLimit] = useState(5);
    const [dueBusy, setDueBusy] = useState(false);
    const [error, setError] = useState("");
    const seqRef = useRef(0);
    // Seller tools are account-scoped: display/deps use the account
    // country, never the browsing market.
    const cc = safeCountry(user?.country_code);

    useEffect(() => {
        if (!loading && !user && sessionState === "guest") nav(`/login?returnTo=${encodeURIComponent("/seller-dashboard")}`, { replace: true });
    }, [loading, user, sessionState, nav]);

    const load = useCallback(async () => {
        if (!user) return;
        const seq = ++seqRef.current;
        setBusy(true); setError("");
        try {
            const params = cc ? { country_code: cc } : {};
            const [dash, dueRes] = await Promise.all([
                api.get("/seller/dashboard",
                    { params: { ...params, list_limit: listLimit } }),
                api.get("/listings/reconfirm-due",
                    { params: { ...params, limit: 50, offset: 0 } })
                    .catch(() => ({ data: { items: [] } })),
            ]);
            if (seqRef.current !== seq) return; // stale country
            const dueRows = cleanRows(field(field(dueRes, "data"), "items"),
                cleanListingRow, 50);
            setData(cleanDashboard(field(dash, "data")));
            setDue(dueRows);
            setDueTotal(strictCount(field(field(dueRes, "data"), "total"), dueRows.length));
        } catch (e) {
            if (seqRef.current === seq) {
                setError(errorText(e, tr("تعذر تحميل البيانات")));
            }
        } finally { if (seqRef.current === seq) setBusy(false); }
    }, [user, cc, listLimit]);
    useEffect(() => { load(); }, [load]);

    const loadMoreDue = async () => {
        if (dueBusy || due.length >= dueTotal) return;
        setDueBusy(true);
        try {
            const params = cc ? { country_code: cc } : {};
            const { data: res } = await api.get("/listings/reconfirm-due",
                { params: { ...params, limit: 50, offset: due.length } });
            const rows = cleanRows(field(res, "items"), cleanListingRow, 50);
            setDue((prev) => [...prev,
                ...rows.filter((r) => !prev.some((x) => x.id === r.id))]);
            setDueTotal(strictCount(field(res, "total"), dueTotal));
        } catch (_) { /* button stays for retry */ }
        finally { setDueBusy(false); }
    };
    const moreLists = listLimit < 50 &&
        ((data?.listings?.expiring_soon_count || 0) > listLimit ||
         (data?.awaiting_reply?.total || 0) > listLimit ||
         (data?.listings?.rejected || 0) > listLimit);
    const listings = data?.listings || {};
    const quality = listings.quality || {};
    const offers = data?.offers || {};
    const chats = data?.chats || {};
    const reports = data?.reports_on_my_listings || {};
    const awaiting = data?.awaiting_reply || {};
    const rating = data?.rating || {};
    const lists = data?.action_lists || {};
    const buckets = ["active", "pending", "paused", "sold", "expired", "rejected", "other"]
        .filter((b) => Number(listings[b] || 0) > 0 || b === "active");

    if (!user && sessionState === "unknown") return <SessionUnknownCard />;

    return (
        <main className="max-w-6xl mx-auto px-3 sm:px-6 py-5 pb-6" data-testid="seller-dashboard">
            <div className="flex items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary-text)] flex items-center justify-center shrink-0">
                        <LayoutDashboard className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                        <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] truncate">{tr("لوحة البائع")}</h1>
                        <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("البيانات مرتبطة بالدولة المختارة")}: {cc}</p>
                    </div>
                </div>
                <button type="button" onClick={load} disabled={busy} aria-label={tr("تحديث")}
                    className="p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] disabled:opacity-50">
                    <RefreshCw className={`w-4 h-4 ${busy ? "animate-spin" : ""}`} />
                </button>
            </div>

            <nav data-testid="seller-hub-tabs" className="flex gap-2 mb-5" aria-label={tr("لوحة البائع وأدواته")}>
                <Link to="/seller-dashboard" data-testid="seller-dashboard-tab" aria-current="page" className="rounded-full px-4 py-2 text-sm font-arabic font-bold border bg-[var(--primary)] text-[var(--primary-fg)] border-transparent">{tr("لوحة البائع")}</Link>
                <Link to="/seller-tools" data-testid="seller-tools-tab" aria-current={undefined} className="rounded-full px-4 py-2 text-sm font-arabic font-bold border bg-[var(--surface)] border-[var(--border)] text-[var(--text)]">{tr("أدوات البائع والبحث")}</Link>
            </nav>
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
                        <Stat icon={LayoutDashboard} label={tr("إعلاناتي")} value={num(listings.total)} numericValue={strictCount(listings.total)}
                            sub={buckets.map((b) => { let k = ""; try { k = cleanText(labelKey(DASHBOARD_BUCKET_LABELS, b), 200); } catch (_) { k = ""; } return `${k ? tr(k) : ""} ${num(listings[b])}`; }).join(" · ")}
                            to="/my-listings" />
                        <Stat icon={Eye} label={tr("المشاهدات")} value={num(listings.views_active)} numericValue={strictCount(listings.views_active)}
                            sub={`${tr("إجمالي المشاهدات")}: ${num(listings.views_total)}`} />
                        <Stat icon={Heart} label={tr("المفضلة")} value={num(listings.favorites_active)} numericValue={strictCount(listings.favorites_active)}
                            sub={tr("على إعلاناتك النشطة")} />
                        <Stat icon={Gauge} label={tr("جودة الإعلان")}
                            value={quality.average != null ? `${quality.average}/100` : "—"}
                            sub={quality.scored
                                ? `${tr("متوسط")} ${num(quality.scored)} ${tr("إعلان")}${quality.unscored ? ` · ${num(quality.unscored)} ${tr("بلا درجة بعد")}` : ""}`
                                : tr("لا درجات بعد — انشر إعلانًا لتظهر درجته")} />
                        <Stat icon={Tag} label={tr("العروض")} value={num(offers.actionable)} numericValue={strictCount(offers.actionable)}
                            sub={`${tr("بانتظار ردك")} · ${tr("قيد المراجعة")} ${num(offers.pending)}`}
                            to="/offers" />
                        <Stat icon={MessageCircle} label={tr("المحادثات")} value={num(chats.unread)} numericValue={strictCount(chats.unread)}
                            sub={`${tr("رسائل غير مقروءة")} · ${num(chats.conversations)} ${tr("محادثة")}`}
                            to="/chat" />
                        <Stat icon={Flag} label={tr("بلاغات على إعلاناتي")} value={num(reports.open)} numericValue={strictCount(reports.open)}
                            sub={`${tr("مفتوحة")} · ${tr("تم اتخاذ إجراء")} ${num(reports.action_taken)} · ${tr("لا مخالفة")} ${num(reports.no_violation)}`} />
                        <Stat icon={MessagesSquare} label={tr("ردود منتظرة")} value={num(awaiting.total)} numericValue={strictCount(awaiting.total)}
                            sub={`${tr("أسئلة بلا رد")} ${num(awaiting.questions)} · ${tr("تعليقات بلا رد")} ${num(awaiting.comments)}`}
                            to="/seller-dashboard#dashboard-awaiting" />
                        <Stat icon={Star} label={tr("تقييمي")}
                            value={rating.average != null ? `${rating.average}/5` : "—"}
                            sub={rating.count ? `${num(rating.count)} ${tr("تقييم")}` : tr("لا تقييمات بعد")}
                            to={user?.id ? `/seller/${encodeURIComponent(user.id)}` : undefined} />
                        <Stat icon={Users} label={tr("المتابعون")} value={num(data.followers)} numericValue={strictCount(data.followers)}
                            sub={tr("البيانات مرتبطة بالدولة المختارة")}
                            to={user?.id ? `/seller/${encodeURIComponent(user.id)}` : undefined} />
                    </div>

                    {(lists.awaiting_reply || []).length > 0 && (
                        <Section title={`${tr("ردود منتظرة")} (${num(awaiting.total)})`} testId="dashboard-awaiting">
                            <ul className="space-y-2">
                                {lists.awaiting_reply.map((item) => (
                                    <li key={`${item.kind}-${item.id}`} className="flex flex-wrap items-center gap-2 text-sm">
                                        <span className="text-[12px] font-arabic font-bold px-2 py-0.5 rounded-full bg-[var(--primary)]/12 text-[var(--primary-text)] shrink-0">
                                            {item.kind === "question" ? tr("أسئلة بلا رد") : tr("تعليقات بلا رد")}
                                        </span>
                                        <span className="font-arabic-body text-[var(--text)] truncate flex-1 min-w-0">
                                            {item.body || item.title}
                                        </span>
                                        <Link to={`/listing/${encodeURIComponent(item.listing_id)}`} className="text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline shrink-0">
                                            {tr("افتح الإعلان للرد")}
                                        </Link>
                                    </li>
                                ))}
                            </ul>
                        </Section>
                    )}

                    {due.length > 0 && (
                        <Section title={`${tr("تأكيد التوفر")} (${num(Math.max(dueTotal, due.length))})`} testId="dashboard-reconfirm">
                            <div className="space-y-3">
                                {due.map((item) => (
                                    <div key={item.id} className="space-y-2">
                                        <Link to={`/listing/${encodeURIComponent(item.id)}`} className="font-arabic font-bold text-sm text-[var(--text)] hover:text-[var(--primary-text)] block truncate">
                                            {item.title || tr("إعلان")}
                                        </Link>
                                        <ReconfirmPrompt item={item}
                                            onDone={(id) => { setDue((rows) => rows.filter((r) => r.id !== id)); setDueTotal((n) => Math.max(0, n - 1)); }} />
                                    </div>
                                ))}
                                {due.length < dueTotal && (
                                    <button type="button" data-testid="dashboard-reconfirm-more"
                                        onClick={loadMoreDue} disabled={dueBusy}
                                        className="min-h-[44px] px-5 rounded-xl border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)] disabled:opacity-50">
                                        {dueBusy ? tr("جاري التحميل...") : tr("عرض المزيد")}
                                        {" "}({num(due.length)} / {num(dueTotal)})
                                    </button>
                                )}
                            </div>
                        </Section>
                    )}

                    {(lists.expiring_soon || []).length > 0 && (
                        <Section title={`${tr("تنتهي قريبًا")} (${num(listings.expiring_soon_count)})`} testId="dashboard-expiring">
                            <ul className="space-y-2">
                                {lists.expiring_soon.map((item) => (
                                    <li key={item.id} className="flex flex-wrap items-center gap-2 text-sm">
                                        <Link to={`/listing/${encodeURIComponent(item.id)}`} className="font-arabic font-bold text-[var(--text)] hover:text-[var(--primary-text)] truncate flex-1 min-w-0">
                                            {item.title || tr("إعلان")}
                                        </Link>
                                        <span className="text-xs font-arabic-body text-[var(--warning)] font-bold">
                                            {item.days_left != null ? `${tr("ينتهي خلال")} ${item.days_left} ${tr("يوم")}` : (item.expires_at ? fmt(item.expires_at) : "")}
                                        </span>
                                        <Link to="/my-listings" className="text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline">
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

                    {(lists.needs_attention || []).length > 0 && (
                        <Section title={tr("إعلانات تحتاج انتباهك")} testId="dashboard-needs-attention">
                            <ul className="space-y-2">
                                {lists.needs_attention.map((item) => (
                                    <li key={item.id} className="flex flex-wrap items-center gap-2 text-sm">
                                        <Link to={`/listing/${encodeURIComponent(item.id)}`} className="font-arabic font-bold text-[var(--text)] hover:text-[var(--primary-text)] truncate flex-1 min-w-0">
                                            {item.title || tr("إعلان")}
                                        </Link>
                                        <span className="text-xs font-arabic-body text-[var(--text-muted)]">
                                            {(item.reasons || []).map((k) => tr(labelKey(ATTENTION_REASON_LABELS, k))).join(" · ")}
                                        </span>
                                        <Link to={`/post?edit=${encodeURIComponent(item.id)}`} className="text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline shrink-0">
                                            {tr("عدّل الإعلان")}
                                        </Link>
                                    </li>
                                ))}
                            </ul>
                        </Section>
                    )}

                    {data.profile_completeness?.score != null && data.profile_completeness.score < 100 && (
                        <Section title={`${tr("اكتمال ملف البائع")} ${data.profile_completeness.score}/100`} testId="dashboard-profile-completeness">
                            <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                                {tr("أكمل هذه العناصر")}: {(data.profile_completeness.missing || []).map((k) => tr(labelKey(PROFILE_ITEM_LABELS, k))).join(" · ")}
                            </p>
                            <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-1">
                                {tr("اكتمال الملف إرشادي من بيانات حسابك فقط؛ ليس توثيقًا ولا درجة ثقة.")}
                            </p>
                            <Link to="/profile" className="inline-block mt-2 text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline">
                                {tr("اكتمال ملف البائع")}
                            </Link>
                        </Section>
                    )}

                    {moreLists && (
                        <div className="text-center">
                            <button type="button" data-testid="dashboard-lists-more"
                                onClick={() => setListLimit((n) => Math.min(50, n + 15))}
                                disabled={busy}
                                className="min-h-[44px] px-6 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm disabled:opacity-50">
                                {busy ? tr("جاري التحميل...") : tr("عرض المزيد")}
                            </button>
                        </div>
                    )}
                    <SellerS20Panels />
                    <SellerFeaturePanels country={cc} userId={safeId(field(user, "id"))} />

                    {due.length === 0 && !(lists.needs_attention || []).length && !(lists.expiring_soon || []).length
                        && !(lists.rejected || []).length
                        && !(lists.awaiting_reply || []).length && (
                        <div className="rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-8 text-center">
                            <p className="font-arabic font-bold text-[var(--text)]">{tr("لا إجراءات مطلوبة الآن — إعلاناتك بحالة جيدة.")}</p>
                            <Link to="/post" className="inline-flex mt-4 px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                                {tr("انشر إعلانًا جديدًا")}
                            </Link>
                        </div>
                    )}
                </div>
            )}
            <section id="seller-tools" data-testid="seller-tools-section" className="mt-5 scroll-mt-24">
                <Suspense fallback={null}><SellerToolsSection embedded /></Suspense>
            </section>
        </main>
    );
}
