import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
    ArrowLeftRight, CalendarClock, Camera, Film, HandCoins,
    Lock, Package, Palmtree, Pin, Radio, ShieldCheck, Timer,
    Users,
} from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import {
    CASH_DIFFERENCE_LABELS, MODE_LABELS, bundleTotals, isReserved,
    labelOf, modeOf,
} from "@/lib/adjacent";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Final sweep Phase A web bits: mode badges/blocks for cards and
// detail, reserve/rental/bundle/deal actions, and the live auction
// room panel. No payments anywhere: every action records an
// agreement for the offline deal; copy says so wherever money shows.

const fmtDate = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
};

export function ModeBadge({ listing }) {
    const mode = modeOf(listing);
    if (mode === "standard" && !isReserved(listing)
        && !listing?.short_video?.enabled) return null;
    return (
        <span className="flex flex-wrap gap-1">
            {mode !== "standard" && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] px-2 py-0.5 text-[10px] font-black font-arabic">
                    {mode === "barter"
                        ? <ArrowLeftRight className="w-3 h-3" />
                        : <CalendarClock className="w-3 h-3" />}
                    {tr(MODE_LABELS[mode])}
                </span>
            )}
            {isReserved(listing) && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-0.5 text-[10px] font-black font-arabic">
                    <Lock className="w-3 h-3" /> {tr("محجوز")}
                </span>
            )}
            {listing?.short_video?.enabled && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] px-2 py-0.5 text-[10px] font-black font-arabic">
                    <Film className="w-3 h-3" /> {tr("فيديو قصير")}
                </span>
            )}
            {listing?.live_room?.status === "live" && (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-600 text-white px-2 py-0.5 text-[10px] font-black font-arabic">
                    <Radio className="w-3 h-3" /> {tr("غرفة مزاد مباشرة")}
                </span>
            )}
        </span>
    );
}

function Block({ icon, title, children }) {
    return (
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
            <h3 className="flex items-center gap-2 font-black text-sm text-[var(--text)] mb-2">
                {icon} {title}
            </h3>
            {children}
        </section>
    );
}

export function AdjacentDetailBlocks({ listing }) {
    const mode = modeOf(listing);
    const barter = listing?.barter;
    const terms = listing?.rental_terms;
    const vacation = listing?.seller_vacation;
    const sold = listing?.confirmed_sold_price;
    return (
        <div className="space-y-3">
            {vacation && (
                <Block icon={<Palmtree className="w-4 h-4 text-[var(--primary)]" />}
                    title={tr("البائع في إجازة")}>
                    <p className="text-sm text-[var(--text-muted)]">
                        {vacation.message || tr("إعلانات البائع موقوفة مؤقتًا حتى عودته")}
                        {vacation.ends_at
                            ? ` — ${tr("العودة المتوقعة")}: ${fmtDate(vacation.ends_at)}`
                            : ""}
                    </p>
                </Block>
            )}
            {isReserved(listing) && (
                <Block icon={<Lock className="w-4 h-4 text-amber-600" />}
                    title={tr("هذا الإعلان محجوز")}>
                    <p className="text-sm text-[var(--text-muted)]">
                        {tr("حجزه البائع لمشترٍ حتى")}
                        {" "}{fmtDate(listing.reservation.expires_at)}
                        {" — "}{tr("إن لم تتم الصفقة يعود متاحًا تلقائيًا")}
                    </p>
                </Block>
            )}
            {mode === "barter" && barter && (
                <Block icon={<ArrowLeftRight className="w-4 h-4 text-[var(--primary)]" />}
                    title={tr("مقايضة — عندي / أريد بدلًا")}>
                    <dl className="text-sm space-y-1.5">
                        <div className="flex gap-2">
                            <dt className="font-black text-[var(--text)]">{tr("عندي")}:</dt>
                            <dd className="text-[var(--text-muted)]">{barter.have_text}</dd>
                        </div>
                        <div className="flex gap-2">
                            <dt className="font-black text-[var(--text)]">{tr("أريد بدلًا")}:</dt>
                            <dd className="text-[var(--text-muted)]">{barter.want_text}</dd>
                        </div>
                        <div className="flex gap-2">
                            <dt className="font-black text-[var(--text)]">{tr("الفرق النقدي")}:</dt>
                            <dd className="text-[var(--text-muted)]">
                                {tr(labelOf(CASH_DIFFERENCE_LABELS,
                                    barter.cash_difference) || "")}
                            </dd>
                        </div>
                    </dl>
                    <Link to="/adjacent?tab=barter"
                        className="inline-block mt-2 text-sm font-black text-[var(--primary)]">
                        {tr("تصفح إعلانات المقايضة والمطابقات")}
                    </Link>
                </Block>
            )}
            {mode === "rental" && terms && (
                <Block icon={<CalendarClock className="w-4 h-4 text-[var(--primary)]" />}
                    title={tr("إيجار باليوم")}>
                    <ul className="text-sm text-[var(--text-muted)] space-y-1.5">
                        <li>{tr("سعر اليوم")}: <b className="text-[var(--text)]">
                            {Number(terms.price_per_day).toLocaleString()}
                            {" "}{listing.currency || listing.currency_code || ""}</b></li>
                        <li>{tr("المدة")}: {terms.min_days}–{terms.max_days} {tr("يوم")}</li>
                        {terms.deposit_amount != null && (
                            <li>{tr("تأمين مُعلن من المالك (يُسلَّم خارج المنصة، لا تحتفظ به المنصة)")}:
                                {" "}{Number(terms.deposit_amount).toLocaleString()}</li>
                        )}
                        <li className="flex items-center gap-1">
                            <Camera className="w-3.5 h-3.5" />
                            {tr("توثيق بالصور عند التسليم والإرجاع يؤكده الطرفان")}
                        </li>
                        {terms.id_check_at_handover_declared && (
                            <li className="flex items-center gap-1">
                                <ShieldCheck className="w-3.5 h-3.5" />
                                {tr("المالك يتحقق من الهوية شخصيًا عند التسليم")}
                            </li>
                        )}
                    </ul>
                </Block>
            )}
            {sold && (
                <Block icon={<HandCoins className="w-4 h-4 text-emerald-600" />}
                    title={tr("سعر بيع مؤكد من الطرفين")}>
                    <p className="text-sm text-[var(--text-muted)]">
                        <b className="text-[var(--text)]">
                            {Number(sold.price).toLocaleString()}
                            {" "}{sold.currency_code || ""}</b>
                        {" — "}{tr("أكّد البائع والمشتري نفس السعر ووافقا على عرضه")}
                    </p>
                </Block>
            )}
        </div>
    );
}

function Modal({ title, onClose, children }) {
    return (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-3"
            role="dialog" aria-modal="true" aria-label={title}>
            <div className="w-full max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--surface)] rounded-3xl border border-[var(--border)] shadow-2xl p-5 font-arabic">
                <div className="flex items-center justify-between mb-3">
                    <h3 className="font-black text-[var(--text)]">{title}</h3>
                    <button type="button" onClick={onClose}
                        className="text-[var(--text-muted)] text-xl min-w-11 min-h-11"
                        aria-label={tr("إغلاق")}>×</button>
                </div>
                {children}
            </div>
        </div>
    );
}

const inputCls = "w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-3";
const primaryBtn = "w-full bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 font-black disabled:opacity-60 min-h-11";

export function ReserveAction({ listing, user, onLogin }) {
    const [open, setOpen] = useState(false);
    const [hours, setHours] = useState(24);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    if (modeOf(listing) === "rental"
        || listing.listing_format === "auction"
        || listing.status !== "active" || isReserved(listing)) {
        return null;
    }
    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.post(`/listings/${listing.id}/reserve-request`,
                { hold_hours: Number(hours), message });
            toast.success(tr("أُرسل طلب الحجز إلى البائع"));
            setOpen(false);
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر إرسال طلب الحجز"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <button type="button" data-testid="reserve-btn"
                onClick={() => (user ? setOpen(true) : onLogin?.())}
                className="w-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic min-h-11">
                <Lock className="w-4 h-4" /> {tr("اطلب حجز الإعلان")}
            </button>
            {open && (
                <Modal title={tr("طلب حجز الإعلان")}
                    onClose={() => setOpen(false)}>
                    <p className="text-sm text-[var(--text-muted)] mb-3">
                        {tr("إن قبل البائع يُحجز الإعلان لك حتى انتهاء المدة ثم يعود متاحًا تلقائيًا. لا دفع عبر المنصة.")}
                    </p>
                    <form onSubmit={submit}>
                        <label className="text-sm font-bold text-[var(--text)]">
                            {tr("مدة الحجز بالساعات")}
                            <input required type="number" min="1" max="168"
                                value={hours}
                                onChange={(e) => setHours(e.target.value)}
                                className={inputCls} />
                        </label>
                        <textarea aria-label={tr("رسالة للبائع (اختياري)")} rows={3} value={message} maxLength={500}
                            onChange={(e) => setMessage(e.target.value)}
                            className={inputCls}
                            placeholder={tr("رسالة للبائع (اختياري)")} />
                        <button disabled={busy} className={primaryBtn}>
                            {busy ? tr("جارٍ الإرسال...") : tr("إرسال طلب الحجز")}
                        </button>
                    </form>
                </Modal>
            )}
        </>
    );
}

export function RentalAction({ listing, user, onLogin }) {
    const [open, setOpen] = useState(false);
    const [start, setStart] = useState("");
    const [end, setEnd] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    if (modeOf(listing) !== "rental" || listing.status !== "active") {
        return null;
    }
    const terms = listing.rental_terms || {};
    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.post(`/listings/${listing.id}/rental-requests`,
                { start_date: start, end_date: end, message });
            toast.success(tr("أُرسل طلب الإيجار إلى المالك"));
            setOpen(false);
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر إرسال طلب الإيجار"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <button type="button" data-testid="rental-btn"
                onClick={() => (user ? setOpen(true) : onLogin?.())}
                className="w-full bg-[var(--accent)] hover:opacity-90 text-[var(--secondary)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic min-h-11">
                <CalendarClock className="w-4 h-4" />
                {tr("اطلب الإيجار بالتواريخ")}
            </button>
            {open && (
                <Modal title={tr("طلب إيجار")} onClose={() => setOpen(false)}>
                    <p className="text-sm text-[var(--text-muted)] mb-3">
                        {tr("سعر اليوم")}: {Number(terms.price_per_day || 0).toLocaleString()}
                        {" · "}{terms.min_days}–{terms.max_days} {tr("يوم")}
                        {" — "}{tr("المبلغ تقديري والدفع والتأمين خارج المنصة بين الطرفين.")}
                    </p>
                    <form onSubmit={submit}>
                        <label className="text-sm font-bold text-[var(--text)]">
                            {tr("تاريخ البدء")}
                            <input required type="date" value={start}
                                onChange={(e) => setStart(e.target.value)}
                                className={inputCls} />
                        </label>
                        <label className="text-sm font-bold text-[var(--text)]">
                            {tr("تاريخ الانتهاء")}
                            <input required type="date" value={end}
                                onChange={(e) => setEnd(e.target.value)}
                                className={inputCls} />
                        </label>
                        <textarea aria-label={tr("رسالة للمالك (اختياري)")} rows={3} value={message} maxLength={500}
                            onChange={(e) => setMessage(e.target.value)}
                            className={inputCls}
                            placeholder={tr("رسالة للمالك (اختياري)")} />
                        <button disabled={busy} className={primaryBtn}>
                            {busy ? tr("جارٍ الإرسال...") : tr("إرسال طلب الإيجار")}
                        </button>
                    </form>
                </Modal>
            )}
        </>
    );
}

export function BundleAction({ listing, user, onLogin }) {
    const [open, setOpen] = useState(false);
    const [items, setItems] = useState(null);
    const [selected, setSelected] = useState(() => new Set());
    const [discount, setDiscount] = useState(10);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const sellerId = listing.user_id || listing.seller?.id;
    if (modeOf(listing) !== "standard"
        || listing.listing_format === "auction"
        || listing.status !== "active" || !sellerId) return null;
    const load = async () => {
        setOpen(true);
        setSelected(new Set([listing.id]));
        try {
            const { data } = await api.get(`/sellers/${sellerId}/listings`,
                { params: { limit: 50 } });
            const rows = (data?.items || data || []).filter(
                (i) => (i.listing_mode || "standard") === "standard"
                    && i.status === "active" && Number(i.price) > 1);
            setItems(rows);
        } catch (_) { setItems([]); }
    };
    const chosen = (items || []).filter((i) => selected.has(i.id));
    const totals = bundleTotals(chosen.map((i) => i.price), discount);
    const toggle = (id) => setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.post("/bundle-offers", {
                listing_ids: [...selected],
                discount_percent: Number(discount), message,
                client_bundle_id: globalThis.crypto?.randomUUID?.()
                    || `web-bundle-${Date.now()}`,
            });
            toast.success(tr("أُرسل عرض الحزمة إلى البائع"));
            setOpen(false);
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر إرسال عرض الحزمة"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <button type="button" data-testid="bundle-btn"
                onClick={() => (user ? load() : onLogin?.())}
                className="w-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic min-h-11">
                <Package className="w-4 h-4" />
                {tr("اعرض شراء حزمة بخصم")}
            </button>
            {open && (
                <Modal title={tr("عرض حزمة بخصم")}
                    onClose={() => setOpen(false)}>
                    <p className="text-sm text-[var(--text-muted)] mb-3">
                        {tr("اختر من إعلانين إلى عشرة من إعلانات هذا البائع واقترح نسبة خصم. الدفع خارج المنصة بين الطرفين.")}
                    </p>
                    {items === null ? (
                        <p className="text-sm text-[var(--text-muted)]">
                            {tr("جارٍ التحميل...")}</p>
                    ) : (
                        <form onSubmit={submit}>
                            <div className="space-y-2 mb-3 max-h-56 overflow-y-auto">
                                {items.map((item) => (
                                    <label key={item.id}
                                        className="flex items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-2 text-sm">
                                        <input type="checkbox"
                                            checked={selected.has(item.id)}
                                            onChange={() => toggle(item.id)}
                                            className="w-5 h-5" />
                                        <span className="flex-1 text-[var(--text)] line-clamp-1">
                                            {item.title}</span>
                                        <b className="text-[var(--text)]">
                                            {Number(item.price).toLocaleString()}</b>
                                    </label>
                                ))}
                            </div>
                            <label className="text-sm font-bold text-[var(--text)]">
                                {tr("نسبة الخصم المقترحة ٪")}
                                <input required type="number" min="1" max="90"
                                    value={discount}
                                    onChange={(e) => setDiscount(e.target.value)}
                                    className={inputCls} />
                            </label>
                            {totals && (
                                <p className="text-sm text-[var(--text-muted)] mb-3">
                                    {tr("المجموع قبل الخصم")}: {totals.subtotal.toLocaleString()}
                                    {" · "}{tr("بعد الخصم")}: <b className="text-[var(--text)]">
                                        {totals.total.toLocaleString()}</b>
                                </p>
                            )}
                            <textarea aria-label={tr("رسالة للبائع (اختياري)")} rows={2} value={message} maxLength={500}
                                onChange={(e) => setMessage(e.target.value)}
                                className={inputCls}
                                placeholder={tr("رسالة للبائع (اختياري)")} />
                            <button disabled={busy || !totals}
                                className={primaryBtn}>
                                {busy ? tr("جارٍ الإرسال...") : tr("إرسال عرض الحزمة")}
                            </button>
                        </form>
                    )}
                </Modal>
            )}
        </>
    );
}

export function DealConfirmAction({ listing, user, isOwner, onLogin }) {
    const [open, setOpen] = useState(false);
    const [counterparty, setCounterparty] = useState("");
    const [price, setPrice] = useState("");
    const [consent, setConsent] = useState(false);
    const [busy, setBusy] = useState(false);
    if (modeOf(listing) !== "standard"
        || !["active", "paused", "sold"].includes(listing.status)
        || listing.confirmed_sold_price) return null;
    const sellerId = listing.user_id || listing.seller?.id;
    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
            await api.post(`/listings/${listing.id}/deal-confirmation`, {
                counterparty_id: isOwner ? counterparty.trim() : sellerId,
                final_price: Number(price), consent_public: consent,
            });
            toast.success(tr("أُرسل تأكيد السعر إلى الطرف الآخر"));
            setOpen(false);
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر إرسال تأكيد السعر"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <button type="button" data-testid="deal-confirm-btn"
                onClick={() => (user ? setOpen(true) : onLogin?.())}
                className="w-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic min-h-11">
                <HandCoins className="w-4 h-4" />
                {tr("تأكيد سعر البيع النهائي")}
            </button>
            {open && (
                <Modal title={tr("تأكيد سعر البيع النهائي")}
                    onClose={() => setOpen(false)}>
                    <p className="text-sm text-[var(--text-muted)] mb-3">
                        {tr("لا يُحتسب السعر إلا إذا أكّد الطرف الآخر نفس الرقم. العرض العام يحتاج موافقتكما معًا.")}
                    </p>
                    <form onSubmit={submit}>
                        {isOwner && (
                            <label className="text-sm font-bold text-[var(--text)]">
                                {tr("معرّف المشتري")}
                                <input required value={counterparty}
                                    onChange={(e) => setCounterparty(e.target.value)}
                                    className={inputCls} dir="ltr" />
                            </label>
                        )}
                        <label className="text-sm font-bold text-[var(--text)]">
                            {tr("السعر النهائي المتفق عليه")}
                            <input required type="number" min="2" step="0.01"
                                value={price}
                                onChange={(e) => setPrice(e.target.value)}
                                className={inputCls} />
                        </label>
                        <label className="flex items-center gap-2 text-sm text-[var(--text)] mb-3">
                            <input type="checkbox" checked={consent}
                                onChange={(e) => setConsent(e.target.checked)}
                                className="w-5 h-5" />
                            {tr("أوافق على عرض السعر المؤكد علنًا")}
                        </label>
                        <button disabled={busy} className={primaryBtn}>
                            {busy ? tr("جارٍ الإرسال...") : tr("إرسال التأكيد")}
                        </button>
                    </form>
                </Modal>
            )}
        </>
    );
}

// Live auction room: session state + presence + room chat over the
// existing auction WebSocket (REST here, WS fan-out server-side).
// Camera streaming is infrastructure still owed; the panel labels
// that honestly instead of faking a stream.
export function AuctionRoomPanel({ listing, user, isOwner, onLogin }) {
    const [room, setRoom] = useState(listing.live_room || null);
    const [messages, setMessages] = useState([]);
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    const seqRef = useRef(0);

    const load = useCallback(async () => {
        const seq = ++seqRef.current;
        try {
            const { data } = await api.get(
                `/auctions/${listing.id}/room`);
            if (seqRef.current !== seq) return;
            setRoom(data.room);
            setMessages(data.messages || []);
        } catch (_) { /* room is additive; auction panel stands */ }
    }, [listing.id]);

    useEffect(() => {
        load();
        const timer = window.setInterval(load, 15000);
        return () => window.clearInterval(timer);
    }, [load]);

    useEffect(() => {
        if (!user) return undefined;
        const beat = () => api.post(
            `/auctions/${listing.id}/room/presence`)
            .then(({ data }) => setRoom((prev) => (prev
                ? { ...prev, presence_count: data.presence_count }
                : prev)))
            .catch(() => {});
        beat();
        const timer = window.setInterval(beat, 30000);
        return () => window.clearInterval(timer);
    }, [listing.id, user]);

    const act = async (body) => {
        setBusy(true);
        try {
            const { data } = await api.post(
                `/auctions/${listing.id}/room/live`, body);
            setRoom(data.room);
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر تحديث الغرفة"));
        } finally { setBusy(false); }
    };

    const send = async (e) => {
        e.preventDefault();
        if (!user) { onLogin?.(); return; }
        setBusy(true);
        try {
            const { data } = await api.post(
                `/auctions/${listing.id}/room/messages`, { text });
            setMessages((prev) => [...prev, data]);
            setText("");
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر إرسال الرسالة"));
        } finally { setBusy(false); }
    };

    if (!room) return null;
    const live = room.status === "live";
    return (
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic"
            data-testid="auction-room">
            <div className="flex flex-wrap items-center gap-2 mb-2">
                <h3 className="flex items-center gap-2 font-black text-sm text-[var(--text)]">
                    <Radio className={`w-4 h-4 ${live ? "text-red-600" : "text-[var(--text-muted)]"}`} />
                    {tr("غرفة المزاد المباشرة")}
                </h3>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${live ? "bg-red-600 text-white" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>
                    {live ? tr("مباشر الآن") : tr("لا جلسة مباشرة")}
                </span>
                <span className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)]">
                    <Users className="w-3.5 h-3.5" />
                    {room.presence_count || 0} {tr("حاضر")}
                </span>
                {room.slow_mode_seconds > 0 && (
                    <span className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)]">
                        <Timer className="w-3.5 h-3.5" />
                        {tr("الوضع البطيء")}: {room.slow_mode_seconds} {tr("ثانية")}
                    </span>
                )}
            </div>
            {room.title && live && (
                <p className="text-sm font-bold text-[var(--text)] mb-1">
                    {room.title}</p>
            )}
            {room.pinned_message && (
                <p className="flex items-start gap-1.5 rounded-xl bg-[var(--surface-elevated)] px-3 py-2 text-sm text-[var(--text)] mb-2">
                    <Pin className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    {room.pinned_message}
                </p>
            )}
            <p className="text-xs text-[var(--text-muted)] mb-3">
                {tr("الحضور والدردشة والمزايدة مباشرة؛ بث الكاميرا قيد التجهيز ولم يُفعَّل بعد.")}
            </p>
            <div className="space-y-1.5 max-h-44 overflow-y-auto mb-3"
                aria-live="polite">
                {messages.length === 0 ? (
                    <p className="text-sm text-[var(--text-muted)]">
                        {tr("لا رسائل في الغرفة بعد")}</p>
                ) : messages.map((m) => (
                    <p key={m.id} className="text-sm text-[var(--text)]">
                        <b>{m.author_name}</b>
                        {m.is_seller ? ` (${tr("البائع")})` : ""}
                        {": "}{m.text}
                    </p>
                ))}
            </div>
            {listing.status === "active" && (
                <form onSubmit={send} className="flex gap-2">
                    <input aria-label={tr("رسالة في الغرفة (دون بيانات تواصل)")} value={text} maxLength={300}
                        onChange={(e) => setText(e.target.value)}
                        className="flex-1 min-w-0 bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]"
                        placeholder={tr("رسالة في الغرفة (دون بيانات تواصل)")} />
                    <button disabled={busy || !text.trim()}
                        className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 font-black disabled:opacity-60 min-h-11">
                        {tr("إرسال")}
                    </button>
                </form>
            )}
            {isOwner && listing.status === "active" && (
                <div className="flex flex-wrap gap-2 mt-3">
                    {!live ? (
                        <button type="button" disabled={busy}
                            onClick={() => act({ action: "start" })}
                            className="rounded-xl bg-red-600 text-white px-4 py-2.5 font-black text-sm min-h-11">
                            {tr("بدء الجلسة المباشرة")}
                        </button>
                    ) : (
                        <button type="button" disabled={busy}
                            onClick={() => act({ action: "end" })}
                            className="rounded-xl border border-[var(--border)] px-4 py-2.5 font-black text-sm text-[var(--text)] min-h-11">
                            {tr("إنهاء الجلسة")}
                        </button>
                    )}
                    <button type="button" disabled={busy}
                        onClick={async () => {
                            const pinned = await promptDialog(
                                tr("الرسالة المثبتة (فارغة للإزالة)"),
                                room.pinned_message || "");
                            if (pinned !== null) {
                                act({ action: "pin",
                                      pinned_message: pinned });
                            }
                        }}
                        className="rounded-xl border border-[var(--border)] px-4 py-2.5 font-black text-sm text-[var(--text)] min-h-11">
                        {tr("تثبيت رسالة")}
                    </button>
                    <button type="button" disabled={busy}
                        onClick={() => act({
                            action: "slow_mode",
                            slow_mode_seconds:
                                room.slow_mode_seconds ? 0 : 30 })}
                        className="rounded-xl border border-[var(--border)] px-4 py-2.5 font-black text-sm text-[var(--text)] min-h-11">
                        {room.slow_mode_seconds
                            ? tr("إيقاف الوضع البطيء")
                            : tr("تفعيل الوضع البطيء")}
                    </button>
                </div>
            )}
        </section>
    );
}
