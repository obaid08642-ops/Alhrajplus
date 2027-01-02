import { useCallback, useEffect, useRef, useState } from "react";
import useFocusTrap from "@/hooks/useFocusTrap";
import { Link } from "react-router-dom";
import {
    ArrowLeftRight, CalendarClock, Camera, Handshake,
    Lock, Package, Palmtree, Pin, Radio, ShieldCheck, Timer,
    Users,
} from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import {
    CASH_DIFFERENCE_LABELS, bundleTotals, isReserved,
    labelOf, modeOf,
} from "@/lib/adjacent";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Final sweep Phase A web bits: mode badges/blocks for cards and
// detail, reserve/rental/bundle/deal actions, and the live auction
// room panel. No payments anywhere: every action records an
// agreement for the offline deal; copy says so wherever money shows.

// Malformed-payload guards: listing sub-blocks, bundle rows and the
// auction room are not trusted shapes; object text fields crash React
// render, NaN/Infinity must not render as prices, and ids must be
// encoded before they reach request paths.
const isRecord=(v)=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,cap)=>{const t=typeof v==="string"?v:(typeof v==="number"&&Number.isFinite(v)?String(v):"");return t.slice(0,cap);};
const safeId=(v)=>safeText(v,128).trim();
const clampNum=(v,lo,hi)=>{const n=typeof v==="string"&&v.trim()?Number(v):v;
    return typeof n==="number"&&Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):null;};
const clampInt=(v,lo,hi,fb)=>{const n=clampNum(v,lo,hi);return n===null?fb:Math.floor(n);};
const fmtMoney=(v)=>{const n=clampNum(v,0,1000000000000);
    return (n===null?0:Math.round(n)).toLocaleString();};
const errText=(err,fb)=>{let t="";try{t=formatApiError(err?.response?.data?.detail);}catch(_){t="";}
    return typeof t==="string"&&t.trim()?t.slice(0,300):fb;};
const normBundleItems=(data)=>{
    const rows=Array.isArray(data?.items)?data.items:(Array.isArray(data)?data:[]);
    const out=[];const seen=new Set();
    for(const i of rows.slice(0,200)){
        if(!isRecord(i))continue;
        const id=safeId(i.id);if(!id||seen.has(id))continue;
        if((safeText(i.listing_mode,32)||"standard")!=="standard")continue;
        if(i.status!=="active")continue;
        const price=clampNum(i.price,0,1000000000000);
        if(price===null||price<=1)continue;
        seen.add(id);
        out.push({id,title:safeText(i.title,200),price});
        if(out.length>=50)break;
    }
    return out;};
const normRoom=(room)=>{
    if(!isRecord(room))return null;
    return {...room,
        status:safeText(room.status,32),
        title:safeText(room.title,200),
        pinned_message:safeText(room.pinned_message,500),
        presence_count:clampInt(room.presence_count,0,1000000000,0),
        slow_mode_seconds:clampInt(room.slow_mode_seconds,0,3600,0)};};
const normMessage=(m)=>{
    if(!isRecord(m))return null;
    const id=safeId(m.id);if(!id)return null;
    return {id,author_name:safeText(m.author_name,80),
        is_seller:m.is_seller===true,text:safeText(m.text,1000)};};
const normMessages=(rows)=>{
    if(!Array.isArray(rows))return[];
    const out=[];const seen=new Set();
    for(const m of rows.slice(0,400)){
        const n=normMessage(m);
        if(!n||seen.has(n.id))continue;
        seen.add(n.id);out.push(n);
        if(out.length>=200)break;
    }
    return out;};

const fmtDate = (iso) => {
    if (typeof iso !== "string" && typeof iso !== "number") return "";
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
};

export { ModeBadge } from "@/components/listings/ModeBadge";

function Block({ icon, title, children }) {
    return (
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
            <h3 className="flex items-center gap-2 font-bold text-sm text-[var(--text)] mb-2">
                {icon} {title}
            </h3>
            {children}
        </section>
    );
}

export function AdjacentDetailBlocks({ listing }) {
    const mode = modeOf(listing);
    const barter = isRecord(listing?.barter) ? listing.barter : null;
    const terms = isRecord(listing?.rental_terms)
        ? listing.rental_terms : null;
    const vacation = isRecord(listing?.seller_vacation)
        ? listing.seller_vacation : null;
    const sold = isRecord(listing?.confirmed_sold_price)
        ? listing.confirmed_sold_price : null;
    const deposit = terms ? clampNum(terms.deposit_amount,
        0, 1000000000000) : null;
    return (
        <div className="space-y-3">
            {vacation && (
                <Block icon={<Palmtree className="w-4 h-4 text-[var(--primary-text)]" />}
                    title={tr("البائع في إجازة")}>
                    <p className="text-sm text-[var(--text-muted)]">
                        {safeText(vacation.message, 500) || tr("إعلانات البائع موقوفة مؤقتًا حتى عودته")}
                        {vacation.ends_at
                            ? ` — ${tr("العودة المتوقعة")}: ${fmtDate(vacation.ends_at)}`
                            : ""}
                    </p>
                </Block>
            )}
            {isReserved(listing) && (
                <Block icon={<Lock className="w-4 h-4 text-[var(--warning)]" />}
                    title={tr("هذا الإعلان محجوز")}>
                    <p className="text-sm text-[var(--text-muted)]">
                        {tr("حجزه البائع لمشترٍ حتى")}
                        {" "}{fmtDate(listing.reservation?.expires_at)}
                        {" — "}{tr("إن لم تتم الصفقة يعود متاحًا تلقائيًا")}
                    </p>
                </Block>
            )}
            {mode === "barter" && barter && (
                <Block icon={<ArrowLeftRight className="w-4 h-4 text-[var(--primary-text)]" />}
                    title={tr("مقايضة — عندي / أريد بدلًا")}>
                    <dl className="text-sm space-y-1.5">
                        <div className="flex gap-2">
                            <dt className="font-black text-[var(--text)]">{tr("عندي")}:</dt>
                            <dd className="text-[var(--text-muted)]">{safeText(barter.have_text, 500)}</dd>
                        </div>
                        <div className="flex gap-2">
                            <dt className="font-black text-[var(--text)]">{tr("أريد بدلًا")}:</dt>
                            <dd className="text-[var(--text-muted)]">{safeText(barter.want_text, 500)}</dd>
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
                        className="inline-block mt-2 text-sm font-bold text-[var(--primary-text)]">
                        {tr("تصفح إعلانات المقايضة والمطابقات")}
                    </Link>
                </Block>
            )}
            {mode === "rental" && terms && (
                <Block icon={<CalendarClock className="w-4 h-4 text-[var(--primary-text)]" />}
                    title={tr("إيجار باليوم")}>
                    <ul className="text-sm text-[var(--text-muted)] space-y-1.5">
                        <li>{tr("سعر اليوم")}: <b className="text-[var(--text)]">
                            {fmtMoney(terms.price_per_day)}
                            {" "}{safeText(listing.currency, 12) || safeText(listing.currency_code, 12)}</b></li>
                        <li>{tr("المدة")}: {clampInt(terms.min_days, 0, 3650, 0)}–{clampInt(terms.max_days, 0, 3650, 0)} {tr("يوم")}</li>
                        {deposit !== null && (
                            <li>{tr("تأمين مُعلن من المالك (يُسلَّم خارج المنصة، لا تحتفظ به المنصة)")}:
                                {" "}{fmtMoney(deposit)}</li>
                        )}
                        <li className="flex items-center gap-1">
                            <Camera className="w-4 h-4" />
                            {tr("توثيق بالصور عند التسليم والإرجاع يؤكده الطرفان")}
                        </li>
                        {terms.id_check_at_handover_declared === true && (
                            <li className="flex items-center gap-1">
                                <ShieldCheck className="w-4 h-4" />
                                {tr("المالك يتحقق من الهوية شخصيًا عند التسليم")}
                            </li>
                        )}
                    </ul>
                </Block>
            )}
            {sold && (
                <Block icon={<Handshake className="w-4 h-4 text-[var(--success)]" />}
                    title={tr("سعر بيع مؤكد من الطرفين")}>
                    <p className="text-sm text-[var(--text-muted)]">
                        <b className="text-[var(--text)]">
                            {fmtMoney(sold.price)}
                            {" "}{safeText(sold.currency_code, 12)}</b>
                        {" — "}{tr("أكّد البائع والمشتري نفس السعر ووافقا على عرضه")}
                    </p>
                </Block>
            )}
        </div>
    );
}

function Modal({ title, onClose, children }) {
    const trapRef = useFocusTrap(onClose);
    return (
        <div role="presentation" className="fixed inset-0 z-[80] bg-[var(--media-overlay)] flex items-end sm:items-center justify-center p-3"
            onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            <div role="dialog" aria-modal="true" aria-label={title} ref={trapRef} className="shaary-sheet-enter w-full max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--surface)] rounded-t-3xl sm:rounded-3xl border border-[var(--border)] shadow-2xl p-5 font-arabic">
                <div className="flex items-center justify-between mb-3">
                    <h3 className="font-black text-[var(--text)]">{title}</h3>
                    <button type="button" onClick={onClose}
                        className="text-[var(--text-muted)] text-xl min-w-12 min-h-12"
                        aria-label={tr("إغلاق")}>×</button>
                </div>
                {children}
            </div>
        </div>
    );
}

const inputCls = "w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-3 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] mb-3";
const primaryBtn = "w-full bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl py-3 font-black disabled:opacity-60 min-h-12";

export function ReserveAction({ listing, user, onLogin }) {
    const [open, setOpen] = useState(false);
    const [hours, setHours] = useState(24);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    if (!isRecord(listing) || !safeId(listing.id)
        || modeOf(listing) === "rental"
        || listing.listing_format === "auction"
        || listing.status !== "active" || isReserved(listing)) {
        return null;
    }
    const submit = async (e) => {
        e.preventDefault();
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post(
                `/listings/${encodeURIComponent(safeId(listing.id))}/reserve-request`,
                { hold_hours: clampInt(hours, 1, 168, 24),
                  message: safeText(message, 500) });
            toast.success(tr("أُرسل طلب الحجز إلى البائع"));
            setOpen(false);
        } catch (err) {
            toast.error(errText(err, tr("تعذر إرسال طلب الحجز")));
        } finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <>
            <button type="button" data-testid="reserve-btn"
                onClick={() => (user ? setOpen(true) : onLogin?.())}
                className="w-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic min-h-12">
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
                            <input required type="number" inputMode="numeric" min="1" max="168"
                                value={hours}
                                onChange={(e) => setHours(e.target.value)}
                                className={inputCls} />
                        </label>
                        <textarea aria-label={tr("رسالة للبائع (اختياري)")} rows={3} value={message} maxLength={500}
                            onChange={(e) => setMessage(e.target.value)}
                            className={inputCls}
                            placeholder={tr("رسالة للبائع (اختياري)")} />
                        <button type="submit" disabled={busy} className={primaryBtn}>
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
    const busyRef = useRef(false);
    if (!isRecord(listing) || !safeId(listing.id)
        || modeOf(listing) !== "rental" || listing.status !== "active") {
        return null;
    }
    const terms = isRecord(listing.rental_terms)
        ? listing.rental_terms : {};
    const submit = async (e) => {
        e.preventDefault();
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post(
                `/listings/${encodeURIComponent(safeId(listing.id))}/rental-requests`,
                { start_date: safeText(start, 32),
                  end_date: safeText(end, 32),
                  message: safeText(message, 500) });
            toast.success(tr("أُرسل طلب الإيجار إلى المالك"));
            setOpen(false);
        } catch (err) {
            toast.error(errText(err, tr("تعذر إرسال طلب الإيجار")));
        } finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <>
            <button type="button" data-testid="rental-btn"
                onClick={() => (user ? setOpen(true) : onLogin?.())}
                className="w-full bg-[var(--accent)] hover:opacity-90 text-[var(--secondary)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic min-h-12">
                <CalendarClock className="w-4 h-4" />
                {tr("اطلب الإيجار بالتواريخ")}
            </button>
            {open && (
                <Modal title={tr("طلب إيجار")} onClose={() => setOpen(false)}>
                    <p className="text-sm text-[var(--text-muted)] mb-3">
                        {tr("سعر اليوم")}: {fmtMoney(terms.price_per_day)}
                        {" · "}{clampInt(terms.min_days, 0, 3650, 0)}–{clampInt(terms.max_days, 0, 3650, 0)} {tr("يوم")}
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
                        <button type="submit" disabled={busy} className={primaryBtn}>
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
    const busyRef = useRef(false);
    const loadRef = useRef(0);
    const sellerId = isRecord(listing)
        ? safeId(listing.user_id || listing.seller?.id) : "";
    if (!isRecord(listing) || !safeId(listing.id)
        || modeOf(listing) !== "standard"
        || listing.listing_format === "auction"
        || listing.status !== "active" || !sellerId) return null;
    const load = async () => {
        const seq = ++loadRef.current;
        setOpen(true);
        setItems(null);
        setSelected(new Set([safeId(listing.id)]));
        try {
            const { data } = await api.get(
                `/sellers/${encodeURIComponent(sellerId)}/listings`,
                { params: { limit: 50 } });
            if (loadRef.current !== seq) return;
            setItems(normBundleItems(data));
        } catch (_) {
            if (loadRef.current === seq) setItems([]);
        }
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
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post("/bundle-offers", {
                listing_ids: [...selected].map(safeId)
                    .filter(Boolean).slice(0, 10),
                discount_percent: clampInt(discount, 1, 90, 10),
                message: safeText(message, 500),
                client_bundle_id: globalThis.crypto?.randomUUID?.()
                    || `web-bundle-${Date.now()}`,
            });
            toast.success(tr("أُرسل عرض الحزمة إلى البائع"));
            setOpen(false);
        } catch (err) {
            toast.error(errText(err, tr("تعذر إرسال عرض الحزمة")));
        } finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <>
            <button type="button" data-testid="bundle-btn"
                onClick={() => (user ? load() : onLogin?.())}
                className="w-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic min-h-12">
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
                                        className="flex items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-2 text-sm min-h-12">
                                        <input type="checkbox"
                                            checked={selected.has(item.id)}
                                            onChange={() => toggle(item.id)}
                                            className="w-5 h-5" />
                                        <span className="flex-1 text-[var(--text)] line-clamp-1">
                                            {item.title}</span>
                                        <b className="text-[var(--text)]">
                                            {fmtMoney(item.price)}</b>
                                    </label>
                                ))}
                            </div>
                            <label className="text-sm font-bold text-[var(--text)]">
                                {tr("نسبة الخصم المقترحة ٪")}
                                <input required type="number" inputMode="numeric" min="1" max="90"
                                    value={discount}
                                    onChange={(e) => setDiscount(e.target.value)}
                                    className={inputCls} />
                            </label>
                            {totals && (
                                <p className="text-sm text-[var(--text-muted)] mb-3">
                                    {tr("المجموع قبل الخصم")}: {fmtMoney(totals.subtotal)}
                                    {" · "}{tr("بعد الخصم")}: <b className="text-[var(--text)]">
                                        {fmtMoney(totals.total)}</b>
                                </p>
                            )}
                            <textarea aria-label={tr("رسالة للبائع (اختياري)")} rows={2} value={message} maxLength={500}
                                onChange={(e) => setMessage(e.target.value)}
                                className={inputCls}
                                placeholder={tr("رسالة للبائع (اختياري)")} />
                            <button type="submit" disabled={busy || !totals}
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
    const busyRef = useRef(false);
    if (!isRecord(listing) || !safeId(listing.id)
        || modeOf(listing) !== "standard"
        || !["active", "paused", "sold"].includes(listing.status)
        || listing.confirmed_sold_price) return null;
    const sellerId = safeId(listing.user_id || listing.seller?.id);
    const submit = async (e) => {
        e.preventDefault();
        if (busyRef.current) return;
        const finalPrice = clampNum(price, 2, 1000000000000);
        if (finalPrice === null) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post(
                `/listings/${encodeURIComponent(safeId(listing.id))}/deal-confirmation`, {
                counterparty_id: isOwner
                    ? safeId(counterparty) : sellerId,
                final_price: finalPrice, consent_public: consent === true,
            });
            toast.success(tr("أُرسل تأكيد السعر إلى الطرف الآخر"));
            setOpen(false);
        } catch (err) {
            toast.error(errText(err, tr("تعذر إرسال تأكيد السعر")));
        } finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <>
            <button type="button" data-testid="deal-confirm-btn"
                onClick={() => (user ? setOpen(true) : onLogin?.())}
                className="w-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] rounded-xl py-3 px-4 font-bold text-sm flex items-center justify-center gap-2 font-arabic min-h-12">
                <Handshake className="w-4 h-4" />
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
                            <input required type="number" inputMode="decimal" min="2" step="0.01"
                                value={price}
                                onChange={(e) => setPrice(e.target.value)}
                                className={inputCls} />
                        </label>
                        <label className="flex items-center gap-2 text-sm text-[var(--text)] mb-3 min-h-12">
                            <input type="checkbox" checked={consent}
                                onChange={(e) => setConsent(e.target.checked)}
                                className="w-5 h-5" />
                            {tr("أوافق على عرض السعر المؤكد علنًا")}
                        </label>
                        <button type="submit" disabled={busy} className={primaryBtn}>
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
    const [room, setRoom] = useState(
        () => normRoom(listing?.live_room));
    const [messages, setMessages] = useState([]);
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    const seqRef = useRef(0);
    const busyRef = useRef(false);
    const listingId = safeId(listing?.id);

    const load = useCallback(async () => {
        if (!listingId) return;
        // Hidden tab: no room poll (ChatPage already guards its
        // polls this way; this 15s lane kept spending requests and
        // the presence beat below kept a hidden tab "present").
        if (typeof document !== "undefined" && document.hidden) return;
        const seq = ++seqRef.current;
        try {
            const { data } = await api.get(
                `/auctions/${encodeURIComponent(listingId)}/room`,
                { retry: false });
            if (seqRef.current !== seq) return;
            setRoom(normRoom(data?.room));
            setMessages(normMessages(data?.messages));
        } catch (_) { /* room is additive; auction panel stands */ }
    }, [listingId]);

    useEffect(() => {
        setRoom(normRoom(listing?.live_room));
        setMessages([]);
        load();
        // 30s room poll (was 15s): room chat is additive to the
        // auction socket; 120 req/h instead of 240.
        const timer = window.setInterval(load, 30000);
        const onVisible = () => { if (!document.hidden) load(); };
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [load]);

    useEffect(() => {
        if (!user || !listingId) return undefined;
        const beat = () => {
            if (typeof document !== "undefined" && document.hidden) return;
            api.post(
            `/auctions/${encodeURIComponent(listingId)}/room/presence`)
            .then(({ data }) => setRoom((prev) => (prev
                ? { ...prev, presence_count: clampInt(
                    data?.presence_count, 0, 1000000000,
                    prev.presence_count) }
                : prev)))
            .catch(() => {});
        };
        beat();
        const timer = window.setInterval(beat, 45000);
        const onVisible = () => { if (!document.hidden) beat(); };
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [listingId, user]);

    const act = async (body) => {
        if (busyRef.current || !listingId) return;
        busyRef.current = true;
        setBusy(true);
        try {
            const { data } = await api.post(
                `/auctions/${encodeURIComponent(listingId)}/room/live`,
                body);
            setRoom(normRoom(data?.room));
        } catch (err) {
            toast.error(errText(err, tr("تعذر تحديث الغرفة")));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const send = async (e) => {
        e.preventDefault();
        if (!user) { onLogin?.(); return; }
        if (busyRef.current || !listingId) return;
        busyRef.current = true;
        setBusy(true);
        try {
            const { data } = await api.post(
                `/auctions/${encodeURIComponent(listingId)}/room/messages`,
                { text: safeText(text, 300) });
            const msg = normMessage(data);
            if (msg) {
                setMessages((prev) => normMessages([...prev, msg]));
            }
            setText("");
        } catch (err) {
            toast.error(errText(err, tr("تعذر إرسال الرسالة")));
        } finally { busyRef.current = false; setBusy(false); }
    };

    if (!room) return null;
    const live = room.status === "live";
    return (
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic"
            data-testid="auction-room">
            <div className="flex flex-wrap items-center gap-2 mb-2">
                <h3 className="flex items-center gap-2 font-bold text-sm text-[var(--text)]">
                    <Radio className={`w-4 h-4 ${live ? "text-[var(--danger)]" : "text-[var(--text-muted)]"}`} />
                    {tr("غرفة المزاد المباشرة")}
                </h3>
                <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${live ? "bg-[var(--danger)] text-[var(--on-danger)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>
                    {live ? tr("مباشر الآن") : tr("لا جلسة مباشرة")}
                </span>
                <span className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)]">
                    <Users className="w-4 h-4" />
                    {room.presence_count || 0} {tr("حاضر")}
                </span>
                {room.slow_mode_seconds > 0 && (
                    <span className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)]">
                        <Timer className="w-4 h-4" />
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
                    <Pin className="w-4 h-4 mt-0.5 shrink-0" />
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
                    <button type="submit" disabled={busy || !text.trim()}
                        className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 font-black disabled:opacity-60 min-h-12">
                        {tr("إرسال")}
                    </button>
                </form>
            )}
            {isOwner && listing.status === "active" && (
                <div className="flex flex-wrap gap-2 mt-3">
                    {!live ? (
                        <button type="button" disabled={busy}
                            onClick={() => act({ action: "start" })}
                            className="rounded-xl bg-[var(--danger)] text-[var(--on-danger)] px-4 py-2.5 font-bold text-sm min-h-12">
                            {tr("بدء الجلسة المباشرة")}
                        </button>
                    ) : (
                        <button type="button" disabled={busy}
                            onClick={() => act({ action: "end" })}
                            className="rounded-xl border border-[var(--border)] px-4 py-2.5 font-bold text-sm text-[var(--text)] min-h-12">
                            {tr("إنهاء الجلسة")}
                        </button>
                    )}
                    <button type="button" disabled={busy}
                        onClick={async () => {
                            const pinned = await promptDialog(
                                tr("الرسالة المثبتة (فارغة للإزالة)"),
                                safeText(room.pinned_message, 500));
                            if (pinned !== null) {
                                act({ action: "pin",
                                      pinned_message:
                                          safeText(pinned, 500) });
                            }
                        }}
                        className="rounded-xl border border-[var(--border)] px-4 py-2.5 font-bold text-sm text-[var(--text)] min-h-12">
                        {tr("تثبيت رسالة")}
                    </button>
                    <button type="button" disabled={busy}
                        onClick={() => act({
                            action: "slow_mode",
                            slow_mode_seconds:
                                room.slow_mode_seconds ? 0 : 30 })}
                        className="rounded-xl border border-[var(--border)] px-4 py-2.5 font-bold text-sm text-[var(--text)] min-h-12">
                        {room.slow_mode_seconds
                            ? tr("إيقاف الوضع البطيء")
                            : tr("تفعيل الوضع البطيء")}
                    </button>
                </div>
            )}
        </section>
    );
}
