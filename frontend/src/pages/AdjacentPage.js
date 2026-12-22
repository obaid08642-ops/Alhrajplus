import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Camera, Palmtree } from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr } from "@/contexts/I18nContext";
import ListingCard from "@/components/listings/ListingCard";
import { Novel2Hub } from "@/components/Novel2Bits";
import { Novel3Hub } from "@/components/Novel3Bits";
import {
    BUNDLE_STATUS_LABELS, DEAL_STATUS_LABELS, MATCH_REASON_LABELS,
    RENTAL_STATUS_LABELS, RESERVATION_STATUS_LABELS, labelOf,
} from "@/lib/adjacent";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Final sweep Phase A hub: bundle offers, reservations, rental
// requests (photo verification), sold-price confirmations + gated
// history, vacation mode, and barter browse/matches. No payments:
// every tab records agreements for offline deals only.

const TABS = [
    ["bundles", "عروض الحزم"], // i18n-data: tr() key
    ["reservations", "الحجوزات"], // i18n-data: tr() key
    ["rentals", "طلبات الإيجار"], // i18n-data: tr() key
    ["deals", "تأكيدات الأسعار"], // i18n-data: tr() key
    ["vacation", "وضع الإجازة"], // i18n-data: tr() key
    ["barter", "المقايضة"], // i18n-data: tr() key
    ["dealtools", "أدوات الصفقة الآمنة"], // i18n-data: tr() key
    ["novel3", "أدوات الجدية والثقة"], // i18n-data: tr() key
];

const btn = "rounded-xl border border-[var(--border)] px-3 py-2 text-sm font-black text-[var(--text)] min-h-11 disabled:opacity-60";
const btnPrimary = "rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-2 text-sm font-black min-h-11 disabled:opacity-60";
const inputCls = "w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]";

function Card({ title, status, children, actions }) {
    return (
        <article className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
            <div className="flex flex-wrap items-center gap-2 mb-2">
                <h3 className="flex-1 min-w-0 font-black text-sm text-[var(--text)] line-clamp-1">
                    {title}</h3>
                {status && (
                    <span className="rounded-full bg-[var(--primary)]/10 text-[var(--primary)] px-2 py-0.5 text-[11px] font-black">
                        {status}</span>
                )}
            </div>
            <div className="text-sm text-[var(--text-muted)] space-y-1">
                {children}</div>
            {actions && (
                <div className="flex flex-wrap gap-2 mt-3">{actions}</div>
            )}
        </article>
    );
}

export default function AdjacentPage() {
    const { user, loading } = useAuth();
    const { country: activeCountry } = useCountry();
    const nav = useNavigate();
    const [params, setParams] = useSearchParams();
    const tab = TABS.some(([k]) => k === params.get("tab"))
        ? params.get("tab") : "bundles";
    const [items, setItems] = useState(null);
    const [busyId, setBusyId] = useState("");
    const [vacation, setVacation] = useState(null);
    const [vacEnds, setVacEnds] = useState("");
    const [vacMessage, setVacMessage] = useState("");
    const [vacPauseNotifs, setVacPauseNotifs] = useState(true);
    const [barterItems, setBarterItems] = useState(null);
    const [matchItems, setMatchItems] = useState(null);
    const [categories, setCategories] = useState([]);
    const [haveCat, setHaveCat] = useState("");
    const [wantCat, setWantCat] = useState("");
    const [historyCat, setHistoryCat] = useState("");
    const [history, setHistory] = useState(null);
    const [photoUrls, setPhotoUrls] = useState({});
    const seqRef = useRef(0);

    useEffect(() => {
        if (!loading && !user) nav("/login");
    }, [loading, user, nav]);

    const endpoint = {
        bundles: "/bundle-offers/mine",
        reservations: "/reservations/mine",
        rentals: "/rental-requests/mine",
        deals: "/deal-confirmations/mine",
    }[tab];

    const load = useCallback(() => {
        if (!user) return;
        const seq = ++seqRef.current;
        if (endpoint) {
            setItems(null);
            api.get(endpoint).then(({ data }) => {
                if (seqRef.current === seq) {
                    setItems(data?.items || []);
                }
            }).catch(() => {
                if (seqRef.current === seq) setItems([]);
            });
        }
        if (tab === "vacation") {
            api.get("/users/me/vacation").then(({ data }) => {
                if (seqRef.current !== seq) return;
                setVacation(data);
                setVacMessage(data?.message || "");
                setVacPauseNotifs(data?.pause_notifications !== false);
            }).catch(() => setVacation(null));
        }
        if (tab === "barter" || tab === "deals") {
            api.get("/meta/categories").then(({ data }) => {
                const rows = Array.isArray(data) ? data
                    : (data?.items || []);
                setCategories(rows.filter((c) => c.key !== "all"));
            }).catch(() => setCategories([]));
        }
        if (tab === "barter") {
            api.get("/barter/listings", {
                params: { limit: 20, country_code: activeCountry || undefined },
            }).then(({ data }) => {
                if (seqRef.current === seq) {
                    setBarterItems(data?.items || []);
                }
            }).catch(() => setBarterItems([]));
        }
    }, [user, tab, endpoint, activeCountry]);

    useEffect(() => { load(); }, [load]);

    const act = async (id, run) => {
        setBusyId(id);
        try {
            await run();
            toast.success(tr("تم التحديث"));
            load();
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر التحديث"));
        } finally { setBusyId(""); }
    };

    const saveVacation = async (e) => {
        e.preventDefault();
        setBusyId("vacation");
        try {
            const { data } = await api.put("/users/me/vacation", {
                ends_at: new Date(vacEnds).toISOString(),
                message: vacMessage,
                pause_notifications: vacPauseNotifs,
            });
            setVacation(data);
            toast.success(tr("فُعّل وضع الإجازة"));
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر تفعيل وضع الإجازة"));
        } finally { setBusyId(""); }
    };

    const endVacation = async () => {
        setBusyId("vacation");
        try {
            const { data } = await api.delete("/users/me/vacation");
            setVacation(data);
            toast.success(tr("انتهى وضع الإجازة وعادت إعلاناتك"));
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر إنهاء وضع الإجازة"));
        } finally { setBusyId(""); }
    };

    const loadMatches = async (e) => {
        e.preventDefault();
        try {
            const { data } = await api.get("/barter/matches", {
                params: { have_category: haveCat,
                          want_category: wantCat,
                          country_code: activeCountry || undefined },
            });
            setMatchItems(data?.items || []);
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر جلب المطابقات"));
            setMatchItems([]);
        }
    };

    const loadHistory = async (e) => {
        e.preventDefault();
        try {
            const { data } = await api.get("/sold-prices/history", {
                params: { category: historyCat, country_code: activeCountry || undefined },
            });
            setHistory(data);
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر جلب سجل الأسعار"));
            setHistory(null);
        }
    };

    const photoStep = (item, step) => {
        const urls = String(photoUrls[item.id] || "")
            .split(/\s+/).map((u) => u.trim()).filter(Boolean);
        act(item.id, () => api.post(
            step === "handover"
                ? `/rental-requests/${item.id}/handover`
                : `/rental-requests/${item.id}/return`,
            { photo_urls: urls }));
    };

    return (
        <main className="max-w-3xl mx-auto px-3 sm:px-6 py-5 pb-24 font-arabic">
            <h1 className="text-xl font-black text-[var(--text)] mb-1">
                {tr("الحزم والحجز والإيجار والمقايضة")}
            </h1>
            <p className="text-sm text-[var(--text-muted)] mb-4">
                {tr("اتفاقات تُسجَّل هنا والدفع دائمًا خارج المنصة بين الطرفين — لا مدفوعات ولا حجز أموال.")}
            </p>
            <div className="flex gap-2 overflow-x-auto pb-2 mb-4"
                role="tablist">
                {TABS.map(([key, label]) => (
                    <button key={key} type="button" role="tab"
                        aria-selected={tab === key}
                        onClick={() => setParams({ tab: key })}
                        className={`shrink-0 rounded-full px-4 py-2 text-sm font-black min-h-11 ${tab === key ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border border-[var(--border)] text-[var(--text)]"}`}>
                        {tr(label)}
                    </button>
                ))}
            </div>

            {tab === "dealtools" && (
                <Novel2Hub user={user} countryCode={activeCountry}
                    initialListingId={params.get("listing") || ""} />
            )}
            {tab === "novel3" && (
                <Novel3Hub user={user} countryCode={activeCountry} />
            )}

            {endpoint && (items === null ? (
                <p className="text-sm text-[var(--text-muted)]">
                    {tr("جارٍ التحميل...")}</p>
            ) : items.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">
                    {tr("لا عناصر هنا بعد")}</p>
            ) : (
                <div className="space-y-3">
                    {tab === "bundles" && items.map((item) => (
                        <Card key={item.id}
                            title={(item.items || []).map(
                                (i) => i.title).join(" + ")}
                            status={tr(labelOf(
                                BUNDLE_STATUS_LABELS, item.status) || "")}
                            actions={<>
                                {item.status === "pending"
                                    && item.role === "seller" && (<>
                                    <button className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "accept" }))}>
                                        {tr("قبول الحزمة")}</button>
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={async () => {
                                            const pct = await promptDialog(
                                                tr("نسبة الخصم المضادة ٪"), "5");
                                            if (pct) act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "counter",
                                                  counter_discount_percent: Number(pct) }));
                                        }}>
                                        {tr("عرض مضاد")}</button>
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {item.status === "countered"
                                    && item.role === "buyer" && (<>
                                    <button className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "accept" }))}>
                                        {tr("قبول العرض المضاد")}</button>
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {["pending", "countered"].includes(item.status)
                                    && item.role === "buyer" && (
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/bundle-offers/${item.id}/respond`, { action: "cancel" }))}>
                                        {tr("إلغاء العرض")}</button>
                                )}
                            </>}>
                            <p>{tr("المجموع قبل الخصم")}: {Number(item.subtotal).toLocaleString()}
                                {" · "}{tr("الخصم")}: {item.counter_discount_percent ?? item.discount_percent}٪
                                {" · "}{tr("الإجمالي المتفق عليه")}: <b className="text-[var(--text)]">
                                    {Number(item.total).toLocaleString()} {item.currency_code || ""}</b></p>
                            {item.message && <p>{item.message}</p>}
                        </Card>
                    ))}
                    {tab === "reservations" && items.map((item) => (
                        <Card key={item.id} title={item.listing_title}
                            status={tr(labelOf(
                                RESERVATION_STATUS_LABELS,
                                item.status) || "")}
                            actions={<>
                                <Link className={btn}
                                    to={`/listing/${item.listing_id}`}>
                                    {tr("عرض الإعلان")}</Link>
                                {item.status === "requested"
                                    && item.role === "seller" && (<>
                                    <button className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "accept" }))}>
                                        {tr("قبول الحجز")}</button>
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {item.status === "reserved"
                                    && item.role === "seller" && (<>
                                    <button className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "complete" }))}>
                                        {tr("اكتملت الصفقة")}</button>
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "release" }))}>
                                        {tr("تحرير الحجز")}</button>
                                </>)}
                                {["requested", "reserved"].includes(item.status)
                                    && item.role === "buyer" && (
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/reservations/${item.id}/respond`, { action: "cancel" }))}>
                                        {tr("إلغاء الحجز")}</button>
                                )}
                            </>}>
                            <p>{tr("مدة الحجز")}: {item.hold_hours} {tr("ساعة")}
                                {item.expires_at
                                    ? ` · ${tr("ينتهي")}: ${new Date(item.expires_at).toLocaleString()}`
                                    : ""}</p>
                            {item.message && <p>{item.message}</p>}
                        </Card>
                    ))}
                    {tab === "rentals" && items.map((item) => (
                        <Card key={item.id} title={item.listing_title}
                            status={tr(labelOf(
                                RENTAL_STATUS_LABELS, item.status) || "")}
                            actions={<>
                                <Link className={btn}
                                    to={`/listing/${item.listing_id}`}>
                                    {tr("عرض الإعلان")}</Link>
                                {item.status === "requested"
                                    && item.role === "owner" && (<>
                                    <button className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/rental-requests/${item.id}/respond`, { action: "accept" }))}>
                                        {tr("قبول الإيجار")}</button>
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/rental-requests/${item.id}/respond`, { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {["requested", "accepted"].includes(item.status)
                                    && (item.role === "renter"
                                        || item.status === "accepted") && (
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/rental-requests/${item.id}/respond`, { action: "cancel" }))}>
                                        {tr("إلغاء")}</button>
                                )}
                            </>}>
                            <p>{item.start_date} ← {item.end_date}
                                {" · "}{item.days} {tr("يوم")}
                                {" · "}{tr("الإجمالي التقديري")}: <b className="text-[var(--text)]">
                                    {Number(item.total_estimate).toLocaleString()} {item.currency_code || ""}</b></p>
                            <p>{tr("التسليم بالصور")}: {item.handover?.mine_confirmed ? tr("أكّدت") : tr("لم تؤكد بعد")}
                                {" / "}{item.handover?.other_confirmed ? tr("أكّد الطرف الآخر") : tr("بانتظار الطرف الآخر")}
                                {" · "}{tr("الإرجاع بالصور")}: {item.return?.mine_confirmed ? tr("أكّدت") : tr("لم تؤكد بعد")}
                                {" / "}{item.return?.other_confirmed ? tr("أكّد الطرف الآخر") : tr("بانتظار الطرف الآخر")}</p>
                            {["accepted", "handover_pending", "active",
                              "return_pending"].includes(item.status) && (
                                <div className="pt-2">
                                    <label className="flex items-center gap-1 text-sm font-bold text-[var(--text)] mb-1">
                                        <Camera className="w-4 h-4" />
                                        {tr("روابط صور الحالة (رابط في كل سطر)")}
                                    </label>
                                    <textarea aria-label={tr("روابط صور الحالة (رابط في كل سطر)")} rows={2}
                                        value={photoUrls[item.id] || ""}
                                        onChange={(e) => setPhotoUrls(
                                            (prev) => ({
                                                ...prev,
                                                [item.id]: e.target.value }))}
                                        className={inputCls} dir="ltr"
                                        placeholder="https://…" />
                                    <div className="flex gap-2 mt-2">
                                        {["accepted", "handover_pending"]
                                            .includes(item.status)
                                            && !item.handover?.mine_confirmed && (
                                            <button className={btnPrimary}
                                                disabled={busyId === item.id}
                                                onClick={() => photoStep(item, "handover")}>
                                                {tr("تأكيد التسليم بالصور")}</button>
                                        )}
                                        {["active", "return_pending"]
                                            .includes(item.status)
                                            && !item.return?.mine_confirmed && (
                                            <button className={btnPrimary}
                                                disabled={busyId === item.id}
                                                onClick={() => photoStep(item, "return")}>
                                                {tr("تأكيد الإرجاع بالصور")}</button>
                                        )}
                                    </div>
                                </div>
                            )}
                        </Card>
                    ))}
                    {tab === "deals" && items.map((item) => (
                        <Card key={item.id} title={item.listing_title}
                            status={tr(labelOf(
                                DEAL_STATUS_LABELS, item.status) || "")}
                            actions={<>
                                <Link className={btn}
                                    to={`/listing/${item.listing_id}`}>
                                    {tr("عرض الإعلان")}</Link>
                                {item.status === "pending"
                                    && item.initiator_id !== user?.id && (<>
                                    <button className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/deal-confirmations/${item.id}/respond`, { action: "confirm",
                                              final_price: item.final_price,
                                              consent_public: true }))}>
                                        {tr("تأكيد نفس السعر")}</button>
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/deal-confirmations/${item.id}/respond`, { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {item.status === "pending"
                                    && item.initiator_id === user?.id && (
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(`/deal-confirmations/${item.id}/respond`, { action: "cancel" }))}>
                                        {tr("إلغاء التأكيد")}</button>
                                )}
                            </>}>
                            <p>{tr("السعر النهائي")}: <b className="text-[var(--text)]">
                                {Number(item.final_price).toLocaleString()} {item.currency_code || ""}</b>
                                {item.public_display
                                    ? ` · ${tr("معروض علنًا بموافقة الطرفين")}` : ""}</p>
                        </Card>
                    ))}
                </div>
            ))}

            {tab === "deals" && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 mt-4 font-arabic">
                    <h2 className="font-black text-[var(--text)] mb-1">
                        {tr("سجل أسعار البيع المؤكدة")}</h2>
                    <p className="text-sm text-[var(--text-muted)] mb-3">
                        {tr("يظهر الوسيط فقط عند توفر صفقات مؤكدة من الطرفين بما يكفي في دولتك — دون أسماء أو أسعار فردية.")}
                    </p>
                    <form onSubmit={loadHistory} className="flex gap-2">
                        <select required value={historyCat}
                            onChange={(e) => setHistoryCat(e.target.value)}
                            className={inputCls}
                            aria-label={tr("الفئة")}>
                            <option value="">{tr("اختر الفئة")}</option>
                            {categories.map((c) => (
                                <option key={c.key} value={c.key}>
                                    {c.name_ar || c.name_en || c.key}</option>
                            ))}
                        </select>
                        <button className={btnPrimary}>{tr("عرض")}</button>
                    </form>
                    {history && (history.available ? (
                        <p className="text-sm text-[var(--text-muted)] mt-3">
                            {tr("الوسيط")}: <b className="text-[var(--text)]">
                                {Number(history.aggregate.median).toLocaleString()}</b>
                            {" · "}{tr("النطاق الأوسط")}: {Number(history.aggregate.p25).toLocaleString()}
                            –{Number(history.aggregate.p75).toLocaleString()}
                            {" · "}{history.aggregate.samples} {tr("صفقة مؤكدة")}
                        </p>
                    ) : (
                        <p className="text-sm text-[var(--text-muted)] mt-3">
                            {tr("لا توجد صفقات مؤكدة كافية بعد لعرض سجل موثوق لهذه الفئة في دولتك.")}
                        </p>
                    ))}
                </section>
            )}

            {tab === "vacation" && (
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                    <h2 className="flex items-center gap-2 font-black text-[var(--text)] mb-1">
                        <Palmtree className="w-5 h-5 text-[var(--primary)]" />
                        {tr("وضع الإجازة")}
                    </h2>
                    <p className="text-sm text-[var(--text-muted)] mb-3">
                        {tr("يوقف إعلاناتك النشطة في دولتك الحالية (عدا المزادات المباشرة) ويصمت الإشعارات غير الأساسية حتى موعد عودتك، ثم تعود تلقائيًا.")}
                    </p>
                    {vacation?.active ? (
                        <div className="space-y-3">
                            <p className="text-sm text-[var(--text)]">
                                {tr("مفعّل حتى")}: {new Date(vacation.ends_at).toLocaleString()}
                                {" · "}{tr("إعلانات موقوفة")}: {vacation.paused_listings}
                            </p>
                            {vacation.message && (
                                <p className="text-sm text-[var(--text-muted)]">
                                    {vacation.message}</p>
                            )}
                            <button className={btnPrimary}
                                disabled={busyId === "vacation"}
                                onClick={endVacation}>
                                {tr("إنهاء الإجازة الآن واستئناف الإعلانات")}
                            </button>
                        </div>
                    ) : (
                        <form onSubmit={saveVacation} className="space-y-3">
                            <label className="block text-sm font-bold text-[var(--text)]">
                                {tr("موعد العودة")}
                                <input required type="datetime-local"
                                    value={vacEnds}
                                    onChange={(e) => setVacEnds(e.target.value)}
                                    className={inputCls} />
                            </label>
                            <label className="block text-sm font-bold text-[var(--text)]">
                                {tr("رسالة للزوار (اختياري)")}
                                <input aria-label={tr("في إجازة — أرد عند العودة")} value={vacMessage} maxLength={200}
                                    onChange={(e) => setVacMessage(e.target.value)}
                                    className={inputCls}
                                    placeholder={tr("في إجازة — أرد عند العودة")} />
                            </label>
                            <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                                <input type="checkbox"
                                    checked={vacPauseNotifs}
                                    onChange={(e) => setVacPauseNotifs(e.target.checked)}
                                    className="w-5 h-5" />
                                {tr("إيقاف الإشعارات غير الأساسية أثناء الإجازة")}
                            </label>
                            <button className={btnPrimary}
                                disabled={busyId === "vacation"}>
                                {tr("تفعيل وضع الإجازة")}
                            </button>
                        </form>
                    )}
                </section>
            )}

            {tab === "barter" && (
                <div className="space-y-4">
                    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                        <h2 className="font-black text-[var(--text)] mb-1">
                            {tr("مطابقات المقايضة")}</h2>
                        <p className="text-sm text-[var(--text-muted)] mb-3">
                            {tr("من عنده ما تريد ويريد ما عندك — في دولتك فقط.")}
                        </p>
                        <form onSubmit={loadMatches}
                            className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <select required value={haveCat}
                                onChange={(e) => setHaveCat(e.target.value)}
                                className={inputCls}
                                aria-label={tr("عندي")}>
                                <option value="">{tr("عندي — الفئة")}</option>
                                {categories.map((c) => (
                                    <option key={c.key} value={c.key}>
                                        {c.name_ar || c.name_en || c.key}</option>
                                ))}
                            </select>
                            <select required value={wantCat}
                                onChange={(e) => setWantCat(e.target.value)}
                                className={inputCls}
                                aria-label={tr("أريد بدلًا")}>
                                <option value="">{tr("أريد بدلًا — الفئة")}</option>
                                {categories.map((c) => (
                                    <option key={c.key} value={c.key}>
                                        {c.name_ar || c.name_en || c.key}</option>
                                ))}
                            </select>
                            <button className={btnPrimary}>
                                {tr("ابحث عن مطابقات")}</button>
                        </form>
                        {matchItems && (matchItems.length === 0 ? (
                            <p className="text-sm text-[var(--text-muted)] mt-3">
                                {tr("لا مطابقات بعد — انشر إعلان مقايضة ليجدك الآخرون.")}
                            </p>
                        ) : (
                            <div className="grid grid-cols-2 gap-3 mt-3">
                                {matchItems.map((item) => (
                                    <div key={item.id}>
                                        <ListingCard listing={item} />
                                        <p className="text-[11px] text-[var(--text-muted)] mt-1">
                                            {(item.match_reasons || [])
                                                .map((r) => tr(labelOf(
                                                    MATCH_REASON_LABELS, r) || ""))
                                                .filter(Boolean).join(" · ")}
                                        </p>
                                    </div>
                                ))}
                            </div>
                        ))}
                    </section>
                    <section>
                        <h2 className="font-black text-[var(--text)] mb-2 font-arabic">
                            {tr("أحدث إعلانات المقايضة")}</h2>
                        {barterItems === null ? (
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("جارٍ التحميل...")}</p>
                        ) : barterItems.length === 0 ? (
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("لا إعلانات مقايضة بعد في دولتك")}</p>
                        ) : (
                            <div className="grid grid-cols-2 gap-3">
                                {barterItems.map((item) => (
                                    <ListingCard key={item.id}
                                        listing={item} />
                                ))}
                            </div>
                        )}
                    </section>
                </div>
            )}
        </main>
    );
}
